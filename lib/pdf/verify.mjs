/**
 * lib/pdf/verify.mjs —— 生成结果自检（Node 版，替代原来的 Python 校验器）
 *
 * 覆盖三类真实故障（都实际踩过）：
 *   1. xref 偏移不对 → 阅读器打不开
 *   2. 字体资源引用非法 → 整页不渲染（空白页）
 *   3. /W 与嵌入字体 hmtx 错位 → 数字/标点间距异常
 * 另外统计可还原文字数，防止「能打开但没内容」。
 */
import fs from 'node:fs';
import zlib from 'node:zlib';

const u16 = (b, o) => b.readUInt16BE(o);
const s16 = (b, o) => b.readInt16BE(o);
const u32 = (b, o) => b.readUInt32BE(o);

/** 全部按 latin1 字符串解析：Buffer 直接喂正则会被转成 UTF-8，偏移就全废了 */
function readObjects(text) {
  const objs = new Map();
  const re = /(\d+) 0 obj\n/g;
  let m;
  while ((m = re.exec(text))) {
    const num = Number(m[1]);
    const start = m.index + m[0].length;
    const end = text.indexOf('endobj', start);
    const body = text.slice(start, end < 0 ? text.length : end);
    const sIdx = body.indexOf('stream\n');
    if (sIdx >= 0) {
      const head = body.slice(0, sIdx);
      const raw = body.slice(sIdx + 7);
      const cut = raw.lastIndexOf('\nendstream');
      objs.set(num, { head, raw: Buffer.from(cut >= 0 ? raw.slice(0, cut) : raw, 'latin1') });
    } else {
      objs.set(num, { head: body, raw: null });
    }
  }
  return objs;
}

const streamOf = (obj) => {
  if (!obj || !obj.raw) return Buffer.alloc(0);
  return obj.head.includes('FlateDecode') ? zlib.inflateSync(obj.raw) : obj.raw;
};

function parseToUnicode(text) {
  const map = new Map();
  for (const blk of text.match(/beginbfchar([\s\S]*?)endbfchar/g) || []) {
    for (const mm of blk.matchAll(/<([0-9A-Fa-f]{4})>\s*<([0-9A-Fa-f]+)>/g)) {
      map.set(parseInt(mm[1], 16), Buffer.from(mm[2], 'hex').toString('utf16le').replace(/\u0000/g, ''));
    }
  }
  return map;
}

function bracketArray(text, start) {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '[') depth++;
    else if (text[i] === ']') { depth--; if (depth === 0) return text.slice(start, i + 1); }
  }
  return '';
}

function parseW(text) {
  const out = new Map();
  const tokens = text.match(/\[|\]|-?\d+/g) || [];
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i];
    if (/^-?\d+$/.test(t)) {
      const cid = Number(t);
      if (tokens[i + 1] === '[') {
        let j = i + 2;
        const vals = [];
        while (j < tokens.length && tokens[j] !== ']') { vals.push(Number(tokens[j])); j++; }
        vals.forEach((w, k) => out.set(cid + k, w));
        i = j + 1;
        continue;
      }
      if (i + 2 < tokens.length) {
        const last = Number(tokens[i + 1]), w = Number(tokens[i + 2]);
        for (let c = cid; c <= last; c++) out.set(c, w);
        i += 3;
        continue;
      }
    }
    i++;
  }
  return out;
}

export function verifyPdf(path) {
  const checks = [];
  const add = (name, ok, detail = '') => checks.push({ name, ok, detail });
  const text = fs.readFileSync(path).toString('latin1');

  if (!text.startsWith('%PDF-')) {
    return { ok: false, checks: [{ name: 'PDF 头', ok: false, detail: '缺少 %PDF-' }] };
  }
  const objs = readObjects(text);

  // 1) xref 偏移
  const xrefStart = text.lastIndexOf('startxref');
  const offsets = [];
  if (xrefStart < 0) add('xref', false, '找不到 startxref');
  else {
    const xrefPos = Number(text.slice(xrefStart).match(/\d+/)[0]);
    const section = text.slice(xrefPos);
    const entries = [...section.matchAll(/(\d{10}) 00000 n /g)].map((m) => Number(m[1]));
    let bad = 0;
    entries.forEach((off, idx) => {
      const expect = `${idx + 1} 0 obj`;
      if (!text.startsWith(expect, off)) bad++;
    });
    add('xref 偏移', bad === 0, bad ? `${bad} 条偏移错误` : `${entries.length} 条全部正确`);
  }

  // 2) 字体资源引用
  const pages = [...objs.values()].filter((o) => o.head.includes('/Type /Page '));
  let resBad = 0, resTotal = 0;
  for (const p of pages) {
    const m = p.head.match(/\/Font << (.*?) >>/s);
    if (!m) continue;
    for (const mm of m[1].matchAll(/(\/\w+)\s+([^/]+?)(?=\s+\/|$)/g)) {
      resTotal++;
      const ref = mm[2].trim();
      if (!/^\d+ 0 R$/.test(ref)) { resBad++; continue; }
      const target = objs.get(Number(ref.split(' ')[0]));
      if (!target || !target.head.includes('/Subtype /Type0')) resBad++;
    }
  }
  add('字体资源引用', resBad === 0, resBad ? `${resBad}/${resTotal} 条非法` : `${resTotal} 条均指向 Type0`);

  // 3) /W 与嵌入字体 hmtx 对齐
  let wBad = 0, wChecked = 0;
  for (const [num, obj] of objs) {
    if (!obj.head.includes('/CIDFontType2')) continue;
    const wStart = obj.head.indexOf('/W [');
    const wArr = wStart >= 0 ? bracketArray(obj.head, obj.head.indexOf('[', wStart)) : '';
    const widths = parseW(wArr);
    const fd = obj.head.match(/\/FontDescriptor (\d+) 0 R/);
    if (!fd) continue;
    const ff = objs.get(Number(fd[1])).head.match(/\/FontFile2 (\d+) 0 R/);
    if (!ff) continue;
    const fb = streamOf(objs.get(Number(ff[1])));
    const numTables = u16(fb, 4);
    const tabs = {};
    for (let i = 0; i < numTables; i++) {
      const rec = 12 + i * 16;
      const tag = fb.toString('latin1', rec, rec + 4);
      tabs[tag] = { off: u32(fb, rec + 8), len: u32(fb, rec + 12) };
    }
    const upem = u16(fb, tabs.head.off + 18);
    const ng = u16(fb, tabs.maxp.off + 4);
    const nh = u16(fb, tabs.hhea.off + 34);
    for (let cid = 0; cid < Math.min(ng, 60); cid++) {
      const expected = Math.round(u16(fb, tabs.hmtx.off + Math.min(cid, nh - 1) * 4) * 1000 / upem);
      const got = widths.get(cid);
      if (got === undefined) continue;
      wChecked++;
      if (Math.abs(got - expected) > 1) wBad++;
    }
  }
  add('/W 宽度对齐', wBad === 0, wBad ? `${wBad}/${wChecked} 个 CID 错位` : `${wChecked} 个 CID 一致`);

  // 4) 文字可还原
  let chars = 0, tjs = 0;
  for (const obj of objs.values()) {
    if (!obj.raw) continue;
    let cs;
    try { cs = streamOf(obj); } catch { continue; }
    if (!cs.includes('BT')) continue;
    const tu = null;
    const text = cs.toString('latin1');
    for (const mm of text.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)) {
      tjs++;
      chars += mm[1].length / 4;
    }
  }
  add('内容存在', tjs > 10 && chars > 200, `${tjs} 次文字绘制，约 ${chars} 字`);

  return { ok: checks.every((c) => c.ok), checks, pages: pages.length };
}

/**
 * lib/pdf/layout.mjs —— Markdown → A4 版式页面（Node 版，等价移植 report_layout.py）
 *
 * 支持的子集：h1/h2/h3、段落、有序/无序列表、表格、引用、分隔线、**加粗**；
 * 整行加粗视为小标题。坐标语义为「基线」，与 PDF 一致。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TTFont, extractTtcFace } from './ttf.mjs';

export const W = 595.28;
export const H = 841.89;
export const ML = 56, MR = 56, MT = 54, MB = 52;
export const CONTENT_W = W - ML - MR;

export const INK = [0.169, 0.149, 0.129];
export const ACCENT = [0.549, 0.184, 0.141];
export const MUTED = [0.478, 0.435, 0.376];
export const PAPER = [0.98, 0.965, 0.933];
export const RULE = [0.788, 0.722, 0.604];
export const TABLE_BG = [0.941, 0.914, 0.855];
export const QUOTE_BG = [0.957, 0.941, 0.902];

const BODY_SIZE = 10.5, BODY_LEAD = 18.4;
const SMALL_SIZE = 8.6, SMALL_LEAD = 14.2;
const TABLE_SIZE = 9, TABLE_LEAD = 13.6;
const CLOSING = '，。、；：！？）」』】〉》';
const OPENING = '「『【〈（《';

/** 加载字体：正文/粗体都取微软雅黑，标题同族 */
export function loadFonts({ fontDir = null, cacheDir = null } = {}) {
  const dir = cacheDir || path.join(os.tmpdir(), 'dsh-bazi-report-fonts');
  fs.mkdirSync(dir, { recursive: true });

  // 跨平台候选：Windows 微软雅黑 / macOS 苹方 / Linux Noto CJK。
  // 可用 BAZI_FONT_DIR 指定目录（需含 regular.ttf 与 bold.ttf）。
  const custom = process.env.BAZI_FONT_DIR;
  const candidates = custom
    ? [[path.join(custom, 'regular.ttf'), path.join(custom, 'bold.ttf')]]
    : [
        ['C:\\Windows\\Fonts\\msyh.ttc', 'C:\\Windows\\Fonts\\msyhbd.ttc'],
        ['/System/Library/Fonts/PingFang.ttc', '/System/Library/Fonts/PingFang.ttc'],
        ['/System/Library/Fonts/Supplemental/Arial Unicode.ttf', '/System/Library/Fonts/Supplemental/Arial Unicode.ttf'],
        ['/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc', '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'],
        ['/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc', '/usr/share/fonts/truetype/noto/NotoSansCJK-Bold.ttc'],
      ];

  for (const [reg, bold] of candidates) {
    if (!fs.existsSync(reg)) continue;
    const regular = path.join(dir, 'regular.ttf');
    const boldOut = path.join(dir, 'bold.ttf');
    try {
      if (!fs.existsSync(regular)) extractFace(reg, regular);
      if (!fs.existsSync(boldOut)) extractFace(fs.existsSync(bold) ? bold : reg, boldOut);
      return {
        body: { font: new TTFont(regular), path: regular },
        bold: { font: new TTFont(boldOut), path: boldOut },
      };
    } catch { continue; }
  }
  throw new Error('找不到可用的中文字体：请安装微软雅黑 / 苹方 / Noto Sans CJK，或用 BAZI_FONT_DIR 指定字体目录');
}

/** TTC 取第 0 个字面；TTF 直接复制 */
function extractFace(src, dst) {
  const head = fs.readFileSync(src).subarray(0, 4).toString('latin1');
  if (head === 'ttcf') extractTtcFace(src, 0, dst);
  else fs.copyFileSync(src, dst);
}

class Meter {
  constructor(fonts) { this.fonts = fonts; }
  width(text, size, bold = false) {
    const f = (bold ? this.fonts.bold : this.fonts.body).font;
    let w = 0;
    for (const ch of text) w += f.advanceOfCp(ch.codePointAt(0));
    return (w / f.unitsPerEm) * size;
  }
  style(bold) { return bold ? 'bold' : 'body'; }
}

export function parseBlocks(md) {
  // CRLF 归一：`.` 不匹配 \r，行尾带 \r 会让 `(.*)$` 失配、列表死循环
  const src = md.replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, '');
  const lines = src.split('\n');
  const blocks = [];
  let i = 0;
  let guard = 0;
  while (i < lines.length) {
    if (++guard > 20000) throw new Error(`parseBlocks 未推进（第 ${i} 行）：${String(lines[i]).slice(0, 40)}`);
    const raw = lines[i];
    const s = raw.trim();
    if (!s) { i++; continue; }
    if (s.startsWith('> ')) {
      const buf = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        buf.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      blocks.push({ k: 'quote', lines: buf.map((x) => x.trim()).filter(Boolean) });
      continue;
    }
    if (/^#{1,3}\s/.test(s)) {
      const level = s.length - s.replace(/^#+/, '').length;
      blocks.push({ k: `h${Math.min(level, 3)}`, text: s.replace(/^#+\s*/, '').trim() });
      i++;
      continue;
    }
    if (/^-{3,}$/.test(s) || /^\*{3,}$/.test(s)) { blocks.push({ k: 'hr' }); i++; continue; }
    if (s.startsWith('|')) {
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        const cells = lines[i].trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
        const isSep = cells.every((c) => !c || /^:?-{2,}:?$/.test(c));
        if (!isSep) rows.push(cells);
        i++;
      }
      if (rows.length) blocks.push({ k: 'table', rows });
      continue;
    }
    const bold = s.match(/^\*\*(.+?)\*\*$/);
    if (bold) { blocks.push({ k: 'h3', text: bold[1] }); i++; continue; }
    if (/^\s*[-*]\s+/.test(raw)) {
      const items = [];
      while (i < lines.length) {
        const m = lines[i].match(/^(\s*)[-*]\s+(.*)$/);
        if (!m) break;
        items.push([m[1].length, m[2].trim()]);
        i++;
      }
      blocks.push({ k: 'ul', items });
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(raw)) {
      const items = [];
      while (i < lines.length) {
        const m = lines[i].match(/^(\s*)\d+[.)]\s+(.*)$/);
        if (!m) break;
        items.push([m[1].length, m[2].trim()]);
        i++;
      }
      blocks.push({ k: 'ol', items });
      continue;
    }
    blocks.push({ k: 'p', text: s });
    i++;
  }
  return blocks;
}

export function splitRuns(text) {
  const out = [];
  text.split('**').forEach((seg, i) => { if (seg) out.push([seg, i % 2 === 1]); });
  return out.length ? out : [['', false]];
}

export function wrapRuns(meter, runs, size, maxW) {
  const lines = [];
  let cur = [], curw = 0;
  for (const [text, bold] of runs) {
    for (const ch of text) {
      const cw = meter.width(ch, size, bold);
      if (cur.length && curw + cw > maxW) {
        if (CLOSING.includes(ch)) {
          const last = cur[cur.length - 1];
          cur[cur.length - 1] = [last[0] + ch, last[1]];
          lines.push(cur.filter(([x]) => x));
          cur = []; curw = 0;
          continue;
        }
        const last = cur[cur.length - 1];
        if (last[0] && OPENING.includes(last[0][last[0].length - 1])) {
          const carry = last[0][last[0].length - 1];
          cur[cur.length - 1] = [last[0].slice(0, -1), last[1]];
          lines.push(cur.filter(([x]) => x));
          cur = [[carry, last[1]]];
          curw = meter.width(carry, size, last[1]);
        } else {
          lines.push(cur.filter(([x]) => x));
          cur = []; curw = 0;
        }
      }
      cur.push([ch, bold]);
      curw += cw;
    }
  }
  if (cur.length) lines.push(cur.filter(([x]) => x));
  return lines.length ? lines : [[['', false]]];
}

class Page {
  constructor() { this.ops = []; this.y = MT; this.num = 0; }
  room() { return H - MB - this.y; }
  text(x, y, s, style, size, color = INK) { this.ops.push({ k: 'text', x, y, s, style, size, color }); }
  rect(x, y, w, h, fill = null, stroke = null, lw = 0.6) { this.ops.push({ k: 'rect', x, y, w, h, fill, stroke, lw }); }
  line(x1, y1, x2, y2, color = RULE, lw = 0.6) { this.ops.push({ k: 'line', x1, y1, x2, y2, color, lw }); }
}

export function buildPages(md, fonts, title = '个人命盘报告', leadScale = 1) {
  const S = leadScale;
  const meter = new Meter(fonts);
  const BodyLead = BODY_LEAD * S, SmallLead = SMALL_LEAD * S, TableLead = TABLE_LEAD * S;
  const blocks = parseBlocks(md);
  const pages = [new Page()];
  let page = pages[0];
  const newPage = () => { page = new Page(); pages.push(page); };

  const drawRuns = (x, baseline, runs, size, color) => {
    let cx = x;
    for (const [text, bold] of runs) {
      if (!text) continue;
      page.text(cx, baseline, text, meter.style(bold), size, color);
      cx += meter.width(text, size, bold);
    }
  };

  for (const blk of blocks) {
    switch (blk.k) {
      case 'h1': {
        if (page.y > MT + 1) newPage();
        const y0 = page.y;
        page.text(ML, y0 + 34, blk.text, 'body', 23, ACCENT);
        page.line(ML, y0 + 46, W - MR, y0 + 46, ACCENT, 1.4);
        page.y = y0 + 46 + 18 * S;
        break;
      }
      case 'h2': {
        if (page.room() < 130) newPage();
        const y0 = page.y + 16 * S;
        page.rect(ML, y0 + 1, 3.2, 16, ACCENT);
        page.text(ML + 11, y0 + 13, blk.text, 'bold', 14.5, INK);
        page.line(ML, y0 + 20, W - MR, y0 + 20, RULE, 0.5);
        page.y = y0 + 20 + 11 * S;
        break;
      }
      case 'h3': {
        if (page.room() < 30) newPage();
        const y0 = page.y + 6 * S;
        page.text(ML, y0 + 12, blk.text, 'bold', 11, INK);
        page.y = y0 + 16 * S;
        break;
      }
      case 'hr': {
        if (page.room() < 20) newPage();
        page.y += 8;
        page.line(ML, page.y, W - MR, page.y, RULE, 0.6);
        page.y += 10;
        break;
      }
      case 'quote': {
        const lines = [];
        for (const src of blk.lines) lines.push(...wrapRuns(meter, splitRuns(src), SMALL_SIZE, CONTENT_W - 22));
        const h = lines.length * SmallLead + 12;
        if (page.room() < h) newPage();
        page.rect(ML, page.y, CONTENT_W, h, QUOTE_BG);
        page.rect(ML, page.y, 2.4, h, RULE);
        let yy = page.y + 6;
        for (const runs of lines) {
          drawRuns(ML + 12, yy + SMALL_SIZE + 1, runs, SMALL_SIZE, MUTED);
          yy += SmallLead;
        }
        page.y += h + 7 * S;
        break;
      }
      case 'ul':
      case 'ol': {
        blk.items.forEach(([indent, item], idx) => {
          const marker = blk.k === 'ul' ? '·' : `${idx + 1}.`;
          const x0 = ML + Math.floor(indent / 2) * 12;
          const lines = wrapRuns(meter, splitRuns(item), BODY_SIZE, CONTENT_W - 22);
          const h = lines.length * BodyLead;
          if (page.room() < h) newPage();
          page.text(x0, page.y + BODY_SIZE + 2, marker, 'bold', BODY_SIZE, ACCENT);
          let yy = page.y;
          for (const runs of lines) {
            drawRuns(x0 + 14, yy + BODY_SIZE + 2, runs, BODY_SIZE, INK);
            yy += BodyLead;
          }
          page.y += h + 2.2 * S;
        });
        page.y += 4 * S;
        break;
      }
      case 'table': {
        const rows = blk.rows;
        const ncol = Math.max(...rows.map((r) => r.length));
        const norm = rows.map((r) => [...r, ...Array(ncol - r.length).fill('')]);
        const natural = [];
        for (let c = 0; c < ncol; c++) {
          const widest = Math.max(...norm.map((r) => meter.width(r[c].replace(/\*\*/g, ''), TABLE_SIZE)));
          natural.push(Math.max(widest + 16, 58));
        }
        const total = natural.reduce((a, b) => a + b, 0);
        const widths = natural.map((w) => (w * CONTENT_W) / total);
        const laid = norm.map((r) => {
          const cells = [];
          for (let c = 0; c < ncol; c++) {
            const raw = r[c];
            const bold = raw.startsWith('**') && raw.endsWith('**');
            cells.push([wrapRuns(meter, [[raw.replace(/^\*\*|\*\*$/g, ''), bold]], TABLE_SIZE, widths[c] - 12), bold]);
          }
          const hh = Math.max(...cells.map(([ls]) => ls.length)) * TableLead + 10;
          return [cells, hh];
        });
        const totalH = laid.reduce((n, [, h]) => n + h, 0);
        if (page.room() < totalH && totalH < H - MT - MB) newPage();
        let yy = page.y;
        laid.forEach(([cells, hh], ri) => {
          if (yy + hh > H - MB) { newPage(); yy = page.y; }
          if (ri === 0) page.rect(ML, yy, CONTENT_W, hh, TABLE_BG);
          let cx = ML;
          for (let c = 0; c < ncol; c++) {
            const [lines, bold] = cells[c];
            let ty = yy + 6;
            for (const runs of lines) {
              let cxr = cx + 6;
              for (const [text, rb] of runs) {
                page.text(cxr, ty + TABLE_SIZE, text, ri === 0 || rb ? 'bold' : 'body', TABLE_SIZE,
                  ri === 0 ? [0.35, 0.16, 0.13] : INK);
                cxr += meter.width(text, TABLE_SIZE, rb);
              }
              ty += TableLead;
            }
            cx += widths[c];
          }
          page.line(ML, yy + hh, W - MR, yy + hh, RULE, 0.5);
          page.line(ML, yy, W - MR, yy, RULE, 0.5);
          page.line(ML, yy, ML, yy + hh, RULE, 0.5);
          page.line(W - MR, yy, W - MR, yy + hh, RULE, 0.5);
          let vx = ML;
          for (let c = 0; c < ncol - 1; c++) {
            vx += widths[c];
            page.line(vx, yy, vx, yy + hh, RULE, 0.4);
          }
          yy += hh;
        });
        page.y = yy + 14 * S;
        break;
      }
      default: {
        const lines = wrapRuns(meter, splitRuns(blk.text), BODY_SIZE, CONTENT_W);
        for (const runs of lines) {
          if (page.room() < BodyLead) newPage();
          drawRuns(ML, page.y + BODY_SIZE + 2, runs, BODY_SIZE, INK);
          page.y += BodyLead;
        }
        page.y += 4.6 * S;
      }
    }
  }

  pages.forEach((p, i) => {
    p.num = i + 1;
    p.line(ML, H - 40, W - MR, H - 40, RULE, 0.5);
    p.text(ML, H - 28, title, 'body', SMALL_SIZE - 0.6, MUTED);
    p.text(W - MR - 24, H - 28, String(i + 1).padStart(2, '0'), 'body', SMALL_SIZE - 0.6, MUTED);
  });
  return pages;
}

/** 自动压缩行距：优先末页不空，其次页数最少 */
export function fitPages(md, fonts, title = '个人命盘报告') {
  const trials = [1, 0.97, 0.94, 0.91, 0.88, 0.85].map((s) => {
    const pages = buildPages(md, fonts, title, s);
    const fill = (pages[pages.length - 1].y - MT) / (H - MB - MT);
    return { s, pages, fill };
  });
  const roomy = trials.filter((t) => t.fill >= 0.35);
  const pool = roomy.length ? roomy : trials;
  pool.sort((a, b) => a.pages.length - b.pages.length || b.fill - a.fill);
  return pool[0];
}

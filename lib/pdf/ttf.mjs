/**
 * lib/pdf/ttf.mjs —— TrueType 解析与子集化（Node 版，由 Python 版等价移植）
 *
 * 只做 PDF 嵌入需要的事：
 *   - 读表目录 / head / hhea / maxp / hmtx / loca / cmap
 *   - 按用到的字符抽字形，复合字形的组件索引重映射
 *   - 重建 head/hhea/maxp/hmtx/loca/glyf，输出独立 sfnt
 *   - TTC 单字面抽取（微软雅黑是 .ttc）
 */
import fs from 'node:fs';

const u16 = (b, o) => b.readUInt16BE(o);
const s16 = (b, o) => b.readInt16BE(o);
const u32 = (b, o) => b.readUInt32BE(o);

export class TTFont {
  constructor(path) {
    this.path = path;
    const data = fs.readFileSync(path);
    if (data.toString('latin1', 0, 4) === 'ttcf') {
      throw new Error(`${path} 是字体集合（TTC），请先用 extractTtcFace()`);
    }
    this.data = data;
    this.tables = {};
    const num = u16(data, 4);
    for (let i = 0; i < num; i++) {
      const rec = 12 + i * 16;
      const tag = data.toString('latin1', rec, rec + 4);
      const off = u32(data, rec + 8);
      const len = u32(data, rec + 12);
      this.tables[tag] = data.subarray(off, off + len);
    }
    const head = this.tables.head;
    if (!head) throw new Error(`${path} 缺少 head 表`);
    this.unitsPerEm = u16(head, 18);
    this.xMin = s16(head, 36);
    this.yMin = s16(head, 38);
    this.xMax = s16(head, 40);
    this.yMax = s16(head, 42);
    this.indexToLoc = s16(head, 50);

    const hhea = this.tables.hhea;
    this.ascent = s16(hhea, 4);
    this.descent = s16(hhea, 6);
    this.numHmetrics = u16(hhea, 34);
    this.numGlyphs = u16(this.tables.maxp, 4);

    this._parseHmtx();
    this._parseLoca();
    this._parseCmap();
  }

  _parseHmtx() {
    const hmtx = this.tables.hmtx;
    const n = this.numHmetrics;
    const adv = [], lsb = [];
    let last = 0;
    for (let i = 0; i < this.numGlyphs; i++) {
      if (i < n) {
        last = u16(hmtx, i * 4);
        adv.push(last);
        lsb.push(s16(hmtx, i * 4 + 2));
      } else {
        adv.push(last);
        lsb.push(s16(hmtx, n * 4 + (i - n) * 2));
      }
    }
    this.advances = adv;
    this.lsbs = lsb;
  }

  _parseLoca() {
    const loca = this.tables.loca;
    const offs = [];
    for (let i = 0; i <= this.numGlyphs; i++) {
      offs.push(this.indexToLoc === 0 ? u16(loca, i * 2) * 2 : u32(loca, i * 4));
    }
    this.loca = offs;
  }

  _parseCmap() {
    const cmap = this.tables.cmap;
    const n = u16(cmap, 2);
    let best = null;
    for (let i = 0; i < n; i++) {
      const base = 4 + i * 8;
      const pid = u16(cmap, base), eid = u16(cmap, base + 2), off = u32(cmap, base + 4);
      if (pid === 3 && eid === 10) best = { off, fmt: 12 };
      else if (pid === 3 && eid === 1 && !best) best = { off, fmt: 4 };
    }
    if (!best) throw new Error('cmap 中没有 Unicode 子表');
    this.cmap = new Map();
    if (best.fmt === 12) {
      const ngroups = u32(cmap, best.off + 12);
      for (let g = 0; g < ngroups; g++) {
        const p = best.off + 16 + g * 12;
        const start = u32(cmap, p), end = u32(cmap, p + 4), gid = u32(cmap, p + 8);
        for (let cp = start; cp <= Math.min(end, start + 200000); cp++) this.cmap.set(cp, gid + (cp - start));
      }
    } else {
      const seg2 = u16(cmap, best.off + 6);
      const endP = best.off + 14;
      const startP = endP + seg2 + 2;
      const deltaP = startP + seg2;
      const rangeP = deltaP + seg2;
      for (let s = 0; s < seg2 / 2; s++) {
        const end = u16(cmap, endP + s * 2);
        const start = u16(cmap, startP + s * 2);
        const delta = s16(cmap, deltaP + s * 2);
        const ro = u16(cmap, rangeP + s * 2);
        if (start === 0xFFFF) continue;
        for (let cp = start; cp <= end; cp++) {
          let gid;
          if (ro === 0) gid = (cp + delta) & 0xFFFF;
          else {
            const gp = rangeP + s * 2 + ro + (cp - start) * 2;
            if (gp + 1 >= cmap.length) continue;
            gid = u16(cmap, gp);
            if (gid) gid = (gid + delta) & 0xFFFF;
          }
          if (gid) this.cmap.set(cp, gid);
        }
      }
    }
  }

  glyphData(gid) {
    return this.tables.glyf.subarray(this.loca[gid], this.loca[gid + 1]);
  }

  advanceOfCp(cp) {
    const gid = this.cmap.get(cp);
    if (gid === undefined) return 0;
    return this.advances[gid] ?? 0;
  }

  /** 复合字形的组件位置与 gid：[[字段偏移, 组件gid], ...] */
  static components(glyph) {
    const out = [];
    if (glyph.length < 10) return out;
    const nc = s16(glyph, 0);
    if (nc >= 0) return out;
    let p = 10;
    while (p + 4 <= glyph.length) {
      const flags = u16(glyph, p);
      const gid = u16(glyph, p + 2);
      out.push([p + 2, gid]);
      p += 4;
      p += flags & 0x0001 ? 4 : 2;
      if (flags & 0x0008) p += 2;
      else if (flags & 0x0040) p += 4;
      else if (flags & 0x0080) p += 8;
      if (!(flags & 0x0020)) break;
    }
    return out;
  }

  /** 子集：返回 { data: Buffer, cidOfChar: Map<char,cid>, widths: number[] } */
  subset(text) {
    const used = new Set();
    for (const ch of text) {
      const gid = this.cmap.get(ch.codePointAt(0));
      if (gid) used.add(gid);
    }
    const pending = [...used];
    while (pending.length) {
      const gid = pending.pop();
      for (const [, comp] of TTFont.components(this.glyphData(gid))) {
        if (!used.has(comp)) { used.add(comp); pending.push(comp); }
      }
    }
    const order = [0, ...[...used].filter((g) => g !== 0).sort((a, b) => a - b)];
    const old2new = new Map(order.map((old, idx) => [old, idx]));
    const cidOfChar = new Map();
    for (const ch of text) {
      const gid = this.cmap.get(ch.codePointAt(0));
      if (gid !== undefined && old2new.has(gid)) cidOfChar.set(ch, old2new.get(gid));
    }

    const glyfParts = [];
    const loca = [0];
    let cursor = 0;
    for (const old of order) {
      let g = Buffer.from(this.glyphData(old));
      for (const [pos, comp] of TTFont.components(g)) {
        if (old2new.has(comp)) g.writeUInt16BE(old2new.get(comp), pos);
      }
      if (g.length % 4) g = Buffer.concat([g, Buffer.alloc(4 - (g.length % 4))]);
      glyfParts.push(g);
      cursor += g.length;
      loca.push(cursor);
    }
    const glyf = Buffer.concat(glyfParts);

    const num = order.length;
    const head = Buffer.from(this.tables.head);
    head.writeUInt32BE(0, 8);
    head.writeInt16BE(1, 50);

    const hhea = Buffer.from(this.tables.hhea);
    hhea.writeUInt16BE(num, 34);

    const maxp = Buffer.from(this.tables.maxp);
    maxp.writeUInt16BE(num, 4);

    const hmtx = Buffer.alloc(num * 4);
    order.forEach((old, i) => {
      hmtx.writeUInt16BE(this.advances[old], i * 4);
      hmtx.writeInt16BE(this.lsbs[old], i * 4 + 2);
    });

    const locaBuf = Buffer.alloc((num + 1) * 4);
    loca.forEach((off, i) => locaBuf.writeUInt32BE(Math.min(off, glyf.length), i * 4));

    const data = buildSfnt({ head, hhea, maxp, hmtx, loca: locaBuf, glyf });

    // CID 0 = .notdef，必须占 widths[0]
    const orderChars = [...cidOfChar.entries()].sort((a, b) => a[1] - b[1]);
    const widths = [this.advances[0] ?? 0, ...orderChars.map(([ch]) => this.advanceOfCp(ch.codePointAt(0)))];
    return { data, cidOfChar, widths };
  }
}

function checksum(buf) {
  const padded = buf.length % 4 ? Buffer.concat([buf, Buffer.alloc(4 - (buf.length % 4))]) : buf;
  let total = 0;
  for (let i = 0; i < padded.length; i += 4) total = (total + padded.readUInt32BE(i)) >>> 0;
  return total;
}

export function buildSfnt(tables) {
  const tags = Object.keys(tables).sort();
  const n = tags.length;
  let p2 = 1;
  while (p2 * 2 <= n) p2 *= 2;
  const header = Buffer.alloc(12);
  header.writeUInt32BE(0x00010000, 0);
  header.writeUInt16BE(n, 4);
  header.writeUInt16BE(p2 * 16, 6);
  header.writeUInt16BE(Math.log2(p2), 8);
  header.writeUInt16BE(n * 16 - p2 * 16, 10);

  const dir = Buffer.alloc(16 * n);
  const bodies = [];
  let offset = 12 + 16 * n;
  tags.forEach((tag, i) => {
    const data = tables[tag];
    dir.write(tag, i * 16, 'latin1');
    dir.writeUInt32BE(checksum(data), i * 16 + 4);
    dir.writeUInt32BE(offset, i * 16 + 8);
    dir.writeUInt32BE(data.length, i * 16 + 12);
    const padded = data.length % 4 ? Buffer.concat([data, Buffer.alloc(4 - (data.length % 4))]) : data;
    bodies.push(padded);
    offset += padded.length;
  });
  const sfnt = Buffer.concat([header, dir, ...bodies]);
  const adjust = (0xB1B0AFBA - checksum(sfnt)) >>> 0;
  // head 表在 body 里的位置
  let headOff = 12 + 16 * n;
  for (const tag of tags) {
    if (tag === 'head') { sfnt.writeUInt32BE(adjust, headOff + 8); break; }
    const len = tables[tag].length;
    headOff += len + ((4 - (len % 4)) % 4);
  }
  return sfnt;
}

/** 从 TTC 抽出第 index 个字面 */
export function extractTtcFace(path, index = 0, outPath = null) {
  const d = fs.readFileSync(path);
  if (d.toString('latin1', 0, 4) !== 'ttcf') throw new Error('不是 TTC 文件');
  const n = u32(d, 8);
  if (index >= n) throw new Error(`字面索引越界：${index} >= ${n}`);
  const faceOff = u32(d, 12 + index * 4);
  const num = u16(d, faceOff + 4);
  const tables = {};
  for (let i = 0; i < num; i++) {
    const rec = faceOff + 12 + i * 16;
    const tag = d.toString('latin1', rec, rec + 4);
    const off = u32(d, rec + 8);
    const len = u32(d, rec + 12);
    tables[tag] = d.subarray(off, off + len);
  }
  const data = buildSfnt(tables);
  if (outPath) fs.writeFileSync(outPath, data);
  return data;
}

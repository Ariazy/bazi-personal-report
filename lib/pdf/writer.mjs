/**
 * lib/pdf/writer.mjs —— PDF 写入器（Node 版）
 *
 * 与 Python 版等价：对象表 + Flate 压缩流 + Type0/CIDFontType2 字体嵌入 + ToUnicode。
 * 不变式：/W 的索引就是 CID；CID 0 = .notdef；CIDToGIDMap 为 Identity。
 */
import fs from 'node:fs';
import zlib from 'node:zlib';

export class PDF {
  constructor() {
    this.objects = [null];
  }

  add(obj) {
    this.objects.push(obj);
    return this.objects.length - 1;
  }

  reserve() {
    this.objects.push(null);
    return this.objects.length - 1;
  }

  set(num, obj) {
    this.objects[num] = obj;
  }

  stream(data, extra = '') {
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
    const comp = zlib.deflateSync(raw);
    const head = Buffer.from(`<< /Length ${comp.length} /Filter /FlateDecode ${extra} >>\nstream\n`, 'latin1');
    return Buffer.concat([head, comp, Buffer.from('\nendstream', 'latin1')]);
  }

  save(path, root) {
    const chunks = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
    const offsets = new Array(this.objects.length).fill(0);
    let cursor = chunks[0].length;
    for (let i = 1; i < this.objects.length; i++) {
      offsets[i] = cursor;
      const obj = this.objects[i];
      const head = Buffer.from(`${i} 0 obj\n`, 'latin1');
      const body = obj == null ? Buffer.from('null', 'latin1')
        : Buffer.isBuffer(obj) ? obj : Buffer.from(String(obj), 'utf8');
      const tail = Buffer.from('\nendobj\n', 'latin1');
      chunks.push(head, body, tail);
      cursor += head.length + body.length + tail.length;
    }
    const xrefStart = cursor;
    const lines = [`xref\n0 ${this.objects.length}\n`, '0000000000 65535 f \n'];
    for (let i = 1; i < this.objects.length; i++) lines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
    lines.push(`trailer\n<< /Size ${this.objects.length} /Root ${root} 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`);
    chunks.push(Buffer.from(lines.join(''), 'latin1'));
    fs.writeFileSync(path, Buffer.concat(chunks));
    return Buffer.concat(chunks).length;
  }
}

function toUnicodeCMap(cidOfChar) {
  const items = [...cidOfChar.entries()]
    .map(([ch, cid]) => [cid, ch.codePointAt(0)])
    .sort((a, b) => a[0] - b[0]);
  const out = [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Adobe-Identity-UCS def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    '<0000> <FFFF>',
    'endcodespacerange',
  ];
  for (let i = 0; i < items.length; i += 100) {
    const chunk = items.slice(i, i + 100);
    out.push(`${chunk.length} beginbfchar`);
    for (const [cid, cp] of chunk) {
      if (cp > 0xFFFF) {
        const v = cp - 0x10000;
        const hi = 0xD800 + (v >> 10);
        const lo = 0xDC00 + (v & 0x3ff);
        out.push(`<${cid.toString(16).toUpperCase().padStart(4, '0')}> <${hi.toString(16).toUpperCase().padStart(4, '0')}${lo.toString(16).toUpperCase().padStart(4, '0')}>`);
      } else {
        out.push(`<${cid.toString(16).toUpperCase().padStart(4, '0')}> <${cp.toString(16).toUpperCase().padStart(4, '0')}>`);
      }
    }
    out.push('endbfchar');
  }
  out.push('endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end');
  return Buffer.from(out.join('\n'), 'ascii');
}

function widthArray(widths, scale) {
  const parts = [];
  let k = 0;
  while (k < widths.length) {
    let j = k;
    while (j + 1 < widths.length && widths[j + 1] === widths[k]) j++;
    const w = Math.round(widths[k] * scale);
    parts.push(j > k ? `${k} ${j} ${w}` : `${k} [${w}]`);
    k = j + 1;
  }
  return parts.length ? `[ ${parts.join(' ')} ]` : '[]';
}

export class Canvas {
  constructor(width, height) {
    this.w = width;
    this.h = height;
    this.ops = [];
  }

  text(x, y, text, style = 'body', size = 10.5, color = [0.17, 0.15, 0.13]) {
    if (!text) return;
    this.ops.push({ k: 'text', x, y, text, style, size, color });
  }

  rect(x, y, w, h, fill = null, stroke = null, lw = 0.6) {
    this.ops.push({ k: 'rect', x, y, w, h, fill, stroke, lw });
  }

  line(x1, y1, x2, y2, color = [0.79, 0.72, 0.6], lw = 0.6) {
    this.ops.push({ k: 'line', x1, y1, x2, y2, color, lw });
  }

  textsByStyle() {
    const out = {};
    for (const op of this.ops) {
      if (op.k !== 'text') continue;
      (out[op.style] ||= []).push(op.text);
    }
    return out;
  }

  emit(fontMap) {
    const cmds = [];
    for (const op of this.ops) {
      if (op.k === 'text') {
        const [name, , cid] = fontMap[op.style];
        const hex = [...op.text].map((ch) => (cid.get(ch) ?? 0).toString(16).toUpperCase().padStart(4, '0')).join('');
        const [r, g, b] = op.color;
        cmds.push(`BT ${r.toFixed(4)} ${g.toFixed(4)} ${b.toFixed(4)} rg`);
        cmds.push(`${name} ${op.size.toFixed(3)} Tf`);
        cmds.push(`1 0 0 1 ${op.x.toFixed(3)} ${(this.h - op.y).toFixed(3)} Tm`);
        cmds.push(`<${hex}> Tj`);
        cmds.push('ET');
      } else if (op.k === 'rect') {
        const yy = this.h - op.y - op.h;
        if (op.fill) cmds.push(`${op.fill[0].toFixed(4)} ${op.fill[1].toFixed(4)} ${op.fill[2].toFixed(4)} rg`);
        if (op.stroke) cmds.push(`${op.stroke[0].toFixed(4)} ${op.stroke[1].toFixed(4)} ${op.stroke[2].toFixed(4)} RG ${op.lw.toFixed(3)} w`);
        const mode = op.fill && op.stroke ? 'B' : op.fill ? 'f' : 'S';
        cmds.push(`${op.x.toFixed(3)} ${yy.toFixed(3)} ${op.w.toFixed(3)} ${op.h.toFixed(3)} re ${mode}`);
      } else {
        cmds.push(`${op.color[0].toFixed(4)} ${op.color[1].toFixed(4)} ${op.color[2].toFixed(4)} RG ${op.lw.toFixed(3)} w`);
        cmds.push(`${op.x1.toFixed(3)} ${(this.h - op.y1).toFixed(3)} m ${op.x2.toFixed(3)} ${(this.h - op.y2).toFixed(3)} l S`);
      }
    }
    return cmds.join('\n');
  }
}

export function buildPdf(path, pages, fonts, pageSize = [595.28, 841.89]) {
  const pdf = new PDF();
  const fontMap = {};
  Object.entries(fonts).forEach(([style, font], i) => {
    const text = pages.map((c) => (c.textsByStyle()[style] || []).join('')).join('');
    const { data, cidOfChar, widths } = font.subset(text);
    const fileObj = pdf.add(pdf.stream(data, `/Length1 ${data.length}`));
    const scale = 1000 / font.unitsPerEm;
    const bbox = [font.xMin, font.yMin, font.xMax, font.yMax].map((v) => Math.round(v * scale));
    const desc = pdf.add(
      `<< /Type /FontDescriptor /FontName /F${i}Sub /Flags 4 /FontBBox [${bbox.join(' ')}] `
      + `/ItalicAngle 0 /Ascent ${Math.round(font.ascent * scale)} /Descent ${Math.round(font.descent * scale)} `
      + `/CapHeight ${Math.round(font.ascent * scale)} /StemV 80 /FontFile2 ${fileObj} 0 R >>`,
    );
    const cidfont = pdf.add(
      `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /F${i}Sub `
      + `/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> `
      + `/FontDescriptor ${desc} 0 R /W ${widthArray(widths, scale)} /CIDToGIDMap /Identity >>`,
    );
    const tu = pdf.add(pdf.stream(toUnicodeCMap(cidOfChar)));
    const type0 = pdf.add(
      `<< /Type /Font /Subtype /Type0 /BaseFont /F${i}Sub /Encoding /Identity-H `
      + `/DescendantFonts [${cidfont} 0 R] /ToUnicode ${tu} 0 R >>`,
    );
    fontMap[style] = [`/F${i}`, type0, cidOfChar];
  });

  const pagesObj = pdf.reserve();
  const kids = pages.map((canvas) => {
    const cont = pdf.add(pdf.stream(canvas.emit(fontMap)));
    const resources = '<< /ProcSet [/PDF /Text] /Font << '
      + Object.values(fontMap).map(([name, obj]) => `${name} ${obj} 0 R`).join(' ')
      + ' >> >>';
    return pdf.add(
      `<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${pageSize[0].toFixed(2)} ${pageSize[1].toFixed(2)}] `
      + `/Resources ${resources} /Contents ${cont} 0 R >>`,
    );
  });
  pdf.set(pagesObj, `<< /Type /Pages /Count ${kids.length} /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] >>`);
  const catalog = pdf.add(`<< /Type /Catalog /Pages ${pagesObj} 0 R >>`);
  return pdf.save(path, catalog);
}

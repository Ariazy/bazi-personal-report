/**
 * lib/pdf/build.mjs —— 报告 Markdown → PDF（Node 版，零外部依赖）
 */
import fs from 'node:fs';
import path from 'node:path';
import { Canvas, buildPdf } from './writer.mjs';
import { loadFonts, fitPages, buildPages, W, H, PAPER } from './layout.mjs';

/**
 * @param {string} mdPath  Markdown 路径
 * @param {string} outPath PDF 输出路径
 * @param {{title?: string, fonts?: object, scale?: number}} opts
 * @returns {{bytes:number, pages:number, scale:number, fill:number}}
 */
export function buildReportPdf(mdPath, outPath, { title = '你的人生说明书', fonts = null, scale = 0 } = {}) {
  const md = fs.readFileSync(mdPath, 'utf8');
  const f = fonts || loadFonts();

  let pages, pickedScale, fill;
  if (scale > 0) {
    pages = buildPages(md, f, title, scale);
    pickedScale = scale;
    fill = (pages[pages.length - 1].y - 54) / (H - 52 - 54);
  } else {
    const picked = fitPages(md, f, title);
    pages = picked.pages;
    pickedScale = picked.s;
    fill = picked.fill;
  }

  const canvases = pages.map((p) => {
    const c = new Canvas(W, H);
    c.rect(0, 0, W, H, PAPER);
    for (const op of p.ops) {
      if (op.k === 'text') c.text(op.x, op.y, op.s, op.style, op.size, op.color);
      else if (op.k === 'rect') c.rect(op.x, op.y, op.w, op.h, op.fill, op.stroke, op.lw);
      else c.line(op.x1, op.y1, op.x2, op.y2, op.color, op.lw);
    }
    return c;
  });

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const bytes = buildPdf(outPath, canvases, { body: f.body.font, bold: f.bold.font }, [W, H]);
  return { bytes, pages: pages.length, scale: pickedScale, fill };
}

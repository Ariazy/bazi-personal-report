/**
 * web/lib/audit.mjs —— 评测层：内容质检 + PDF 三道闸（AGENT.md §2.2 / R4）
 *
 * 只调用既有 CLI，不重写任何检查规则；判定标准是「输出里没有 ✗」。
 */
import path from 'node:path';
import { run, runPython, resolvePython } from './proc.mjs';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ROOT = path.resolve(HERE, '../..');

function summarize(target, r) {
  const lines = r.log.split('\n').map((s) => s.trim()).filter(Boolean);
  const failed = lines.filter((l) => l.startsWith('✗'));
  const checked = lines.filter((l) => l.startsWith('✓')).length + failed.length;
  return {
    target,
    passed: r.code === 0 && failed.length === 0,
    checks: checked,
    failed: failed.length,
    detail: failed.join('\n').slice(0, 4000),
    log: r.log,
  };
}

/** 内容质检：node scripts/check.mjs <dir> [--pair] */
export async function auditContent(dir, { pair = false } = {}) {
  const args = [path.join(ROOT, 'scripts', 'check.mjs'), dir];
  if (pair) args.push('--pair');
  const r = await run(process.execPath, args, { cwd: ROOT });
  return summarize('content', r);
}

/** PDF 闸门 1：结构自检 */
export async function auditPdfStructure(pdfPath) {
  const py = await resolvePython();
  if (!py) return { target: 'pdf_structure', passed: false, checks: 0, failed: 1, detail: '找不到 Python', log: '' };
  const r = await runPython(py, [path.join(ROOT, 'tools', 'verify_pdf.py'), pdfPath], { cwd: ROOT });
  return summarize('pdf_structure', r);
}

/** PDF 闸门 2：pdf.js 独立解析 */
export async function auditPdfParse(pdfPath) {
  const r = await run(process.execPath,
    [path.join(ROOT, 'tools', 'check_pdf_pdfjs.mjs'), pdfPath], { cwd: ROOT });
  return summarize('pdf_parse', r);
}

/** PDF 闸门 3：真渲染（有墨面积 0.0% 即失败） */
export async function auditPdfRender(pdfPath, outDir) {
  const r = await run(process.execPath,
    [path.join(ROOT, 'tools', 'rasterize_pdf.mjs'), pdfPath, outDir, '3', '1.0'], { cwd: ROOT });
  const blank = /有墨面积 0\.0%/.test(r.log) || /✗ 空白/.test(r.log);
  const lines = r.log.split('\n').filter((l) => l.includes('有墨面积'));
  return {
    target: 'pdf_render',
    passed: r.code === 0 && !blank && lines.length > 0,
    checks: lines.length,
    failed: blank ? 1 : 0,
    detail: blank ? '存在空白页' : '',
    log: r.log,
  };
}

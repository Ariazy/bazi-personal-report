/**
 * web/lib/draft.mjs —— 会话内生成正文的交接层
 *
 * 职责边界（AGENT.md R13）：
 *   - Web 端**只写交接单**，不生成正文
 *   - 正文由 DSH 会话内的 LLM 写入 <报告目录>/report.plain.md 或 report.pair.md
 *   - 没有模板兜底：缺文件时收尾接口直接报 DRAFT_MISSING
 */
import fs from 'node:fs';
import path from 'node:path';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ROOT = path.resolve(HERE, '..');

export const DRAFT_FILES = {
  solo: 'report.plain.md',
  pair: 'report.pair.md',
};

/** 允许传绝对路径（插件运行时的目录来自 OUT_DIR） */
const abs = (dir) => (path.isAbsolute(dir) ? dir : path.join(ROOT, dir));

export function readDraftRequest(dir) {
  const file = path.join(abs(dir), 'draft_request.json');
  if (!fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

export function hasDraft(dir, mode) {
  return fs.existsSync(path.join(abs(dir), DRAFT_FILES[mode]));
}

/** 给会话内 LLM 的作业说明（纯文本，可直接贴进对话） */
export function draftInstructions(entry) {
  const req = readDraftRequest(entry.dir);
  if (!req) return `缺少交接单：${entry.dir}/draft_request.json`;
  const lines = [
    `【待写正文】${entry.kind === 'solo' ? '单人' : '合盘'} ${entry.shortId || entry.pairShortId}`,
    `目录：${entry.dir}`,
    `事实层：${req.factsPath || req.pairPath}`,
    `写作口径：${req.promptPath}`,
    `输出文件：${entry.dir}/${req.outPath}`,
    '要求：结论与数字全部取自事实层；零术语、零推导；写完调用收尾接口。',
  ];
  if (req.mode === 'pair') {
    lines.push(`甲方事实：${req.a.factsPath}；乙方事实：${req.b.factsPath}；交叉结果：${req.pairPath}`);
    lines.push('每条交叉结论必须带 <!-- claim: 键 -->，键要能在 pair.json 的 claimKeys 里找到。');
  }
  return lines.join('\n');
}

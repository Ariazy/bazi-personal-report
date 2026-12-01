/**
 * lib/pipeline.mjs —— 链路编排（插件版）
 *
 * 顺序不可变：②排盘 → ③事实层 →（④交叉）→ ⑤待写正文 →（会话内 LLM 写 md）
 *            → ⑥内容质检 → ⑦渲染 → ⑧自检 → ⑨交付
 * 正文只能由会话内 LLM 写入；缺文件即报 DRAFT_MISSING，无模板兜底。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as store from './store.mjs';
import { buildReportPdf } from './pdf/build.mjs';
import { verifyPdf } from './pdf/verify.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PKG_ROOT = path.resolve(HERE, '..');
export const OUT_DIR = process.env.BAZI_REPORT_DIR || path.join(os.homedir(), 'bazi-reports');

export const STATUS = {
  PENDING: 'pending', CHARTED: 'charted', CROSSED: 'crossed', AWAITING_DRAFT: 'awaiting_draft',
  AUDITED: 'audited', RENDERED: 'rendered', DELIVERED: 'delivered', FAILED: 'failed',
};

class StepError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const fail = (code, msg) => { throw new StepError(code, msg); };

/** 子进程：stdio 落文件，避免管道依赖 */
function run(cmd, args, { cwd = PKG_ROOT, timeoutMs = 90000 } = {}) {
  return new Promise((resolve) => {
    const logFile = path.join(os.tmpdir(), `bazi-${Date.now()}-${Math.random().toString(36).slice(2)}.log`);
    const fd = fs.openSync(logFile, 'w');
    let done = false;
    const finish = (code, extra = '') => {
      if (done) return;
      done = true;
      try { fs.closeSync(fd); } catch { /* ignore */ }
      let log = '';
      try { log = fs.readFileSync(logFile, 'utf8'); fs.unlinkSync(logFile); } catch { /* ignore */ }
      resolve({ code, log: log + extra });
    };
    let child;
    try { child = spawn(cmd, args, { cwd, stdio: ['ignore', fd, fd], windowsHide: true }); }
    catch (e) { finish(-1, String(e)); return; }
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } finish(-2, '\n[timeout]'); }, timeoutMs);
    child.on('error', (e) => { clearTimeout(timer); finish(-1, String(e)); });
    child.on('close', (code) => { clearTimeout(timer); finish(code ?? -1); });
  });
}

const script = (name) => path.join(PKG_ROOT, 'scripts', name);

function chartArgs(rep, dir) {
  const args = [script('fetch.mjs'), '--datetime', rep.civil_at, '--gender', rep.gender, '--out', dir];
  if (rep.address) args.push('--address', rep.address);
  if (!rep.hour_known) args.push('--hour-unknown');
  if (!rep.true_solar) args.push('--true-solar', 'false');
  return args;
}

function writeDraftRequest(dir, payload) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'draft_request.json');
  fs.writeFileSync(file, JSON.stringify(payload, null, 1), 'utf8');
  return file;
}

// ---------- 单人：排盘 + 事实层 ----------
export async function runChartStage(reportId) {
  const report = store.getReport(reportId);
  if (!report) fail('NOT_FOUND', `报告 ${reportId} 不存在`);
  const dir = path.join(OUT_DIR, report.slug);
  try {
    await store.addJob(report.id, '②chart', 'running');
    const r = await run(process.execPath, chartArgs(report, dir));
    if (r.code !== 0) fail('CHART_FAILED', '排盘失败：' + r.log.split('\n').slice(-3).join(' '));
    const facts = JSON.parse(fs.readFileSync(path.join(dir, 'facts.json'), 'utf8'));
    await store.updateReport(report.id, { short_id: facts.meta.shortId, status: STATUS.CHARTED });
    await store.addJob(report.id, '③facts', 'done');

    const draftRequest = writeDraftRequest(dir, {
      mode: 'solo', shortId: facts.meta.shortId, slug: report.slug,
      factsPath: 'facts.json', briefPath: 'brief.json',
      promptPath: 'prompts/report_prompt_plain.md', outPath: 'report.plain.md',
      note: '由会话内 LLM 按口径写正文；插件不生成正文，也不做模板兜底。',
    });
    await store.updateReport(report.id, { status: STATUS.AWAITING_DRAFT });
    return { ok: true, status: STATUS.AWAITING_DRAFT, shortId: facts.meta.shortId, dir, draftRequest };
  } catch (e) {
    await store.updateReport(report.id, { status: STATUS.FAILED, failed_reason: (e.message || '').slice(0, 400) });
    await store.addAlert({ report_id: report.id, level: 'error', code: e.code || 'CHART_FAILED', message: e.message });
    return { ok: false, code: e.code || 'CHART_FAILED', message: e.message, dir };
  }
}

// ---------- 单人：收尾 ----------
export async function finishReport(reportId) {
  const report = store.getReport(reportId);
  if (!report) return { ok: false, code: 'NOT_FOUND', message: `报告 ${reportId} 不存在` };
  const dir = path.join(OUT_DIR, report.slug);
  const mdPath = path.join(dir, 'report.plain.md');
  const pdfPath = path.join(dir, 'report.plain.pdf');

  if (!fs.existsSync(mdPath)) {
    const msg = '正文文件不存在：正文只能由会话内 LLM 写入 report.plain.md，插件不做模板兜底';
    await store.updateReport(report.id, { status: STATUS.FAILED, failed_reason: msg });
    await store.addAlert({ report_id: report.id, level: 'error', code: 'DRAFT_MISSING', message: msg });
    return { ok: false, code: 'DRAFT_MISSING', message: msg };
  }

  try {
    const aud = await run(process.execPath, [script('check.mjs'), dir]);
    const failedLines = aud.log.split('\n').filter((l) => l.trim().startsWith('✗'));
    await store.addAudit({ report_id: report.id, target: 'content', passed: aud.code === 0 && !failedLines.length,
      check_count: aud.log.split('\n').filter((l) => l.trim().startsWith('✓')).length + failedLines.length,
      failed_count: failedLines.length, detail: failedLines.join('\n').slice(0, 3000) });
    if (aud.code !== 0 || failedLines.length) fail('AUDIT_FAILED', '内容质检未通过：' + failedLines.slice(0, 3).join('；'));
    await store.updateReport(report.id, { status: STATUS.AUDITED });

    const built = buildReportPdf(mdPath, pdfPath, { title: '你的人生说明书' });
    await store.updateReport(report.id, { status: STATUS.RENDERED });

    const v = verifyPdf(pdfPath);
    await store.addAudit({ report_id: report.id, target: 'pdf', passed: v.ok,
      check_count: v.checks.length, failed_count: v.checks.filter((c) => !c.ok).length,
      detail: v.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`).join('\n') });
    if (!v.ok) fail('PDF_INVALID', 'PDF 自检未通过：' + v.checks.filter((c) => !c.ok).map((c) => c.name).join('、'));

    await store.updateReport(report.id, { status: STATUS.DELIVERED });
    return { ok: true, status: STATUS.DELIVERED, shortId: report.short_id, pages: built.pages, pdfPath };
  } catch (e) {
    await store.updateReport(report.id, { status: STATUS.FAILED, failed_reason: (e.message || '').slice(0, 400) });
    await store.addAlert({ report_id: report.id, level: 'error', code: e.code || 'FINISH_FAILED', message: e.message });
    return { ok: false, code: e.code || 'FINISH_FAILED', message: e.message };
  }
}

// ---------- 合盘：两盘 + 交叉 ----------
export async function runPairChartStage(pairId) {
  const pair = store.getPair(pairId);
  if (!pair) fail('NOT_FOUND', `合盘 ${pairId} 不存在`);
  const ra = store.getReport(pair.a_report_id);
  const rb = store.getReport(pair.b_report_id);
  if (!ra || !rb) fail('NOT_FOUND', '合盘成员记录缺失');
  const dirA = path.join(OUT_DIR, ra.slug);
  const dirB = path.join(OUT_DIR, rb.slug);
  const pairDir = path.join(OUT_DIR, pair.slug);

  try {
    await store.updatePair(pair.id, { status: STATUS.CHARTED });
    for (const rep of [ra, rb]) {
      const dir = rep.id === ra.id ? dirA : dirB;
      const r = await run(process.execPath, chartArgs(rep, dir));
      if (r.code !== 0) fail('CHART_FAILED', '排盘失败：' + r.log.split('\n').slice(-3).join(' '));
      const facts = JSON.parse(fs.readFileSync(path.join(dir, 'facts.json'), 'utf8'));
      await store.updateReport(rep.id, { short_id: facts.meta.shortId, status: STATUS.CHARTED });
    }

    const cross = await run(process.execPath,
      [script('cross.mjs'), '--a', dirA, '--b', dirB, '--out', pairDir, '--years', '25']);
    if (cross.code !== 0) fail('CROSS_FAILED', '双盘交叉失败：' + cross.log.slice(-300));
    const pairFacts = JSON.parse(fs.readFileSync(path.join(pairDir, 'pair.json'), 'utf8'));
    await store.updatePair(pair.id, { addressing_mode: pairFacts.addressing.mode, status: STATUS.CROSSED });

    const draftRequest = writeDraftRequest(pairDir, {
      mode: 'pair', pairShortId: pair.short_id, slug: pair.slug,
      a: { shortId: ra.short_id, factsPath: path.relative(pairDir, path.join(dirA, 'facts.json')) },
      b: { shortId: rb.short_id, factsPath: path.relative(pairDir, path.join(dirB, 'facts.json')) },
      pairPath: 'pair.json', promptPath: 'prompts/report_prompt_pair_plain.md', outPath: 'report.pair.md',
      note: '每条交叉结论要带 <!-- claim: 键 -->，键必须能在 pair.json 的 claimKeys 找到。',
    });
    await store.updatePair(pair.id, { status: STATUS.AWAITING_DRAFT });
    return { ok: true, status: STATUS.AWAITING_DRAFT, pairShortId: pair.short_id, dir: pairDir, draftRequest };
  } catch (e) {
    await store.updatePair(pair.id, { status: STATUS.FAILED, failed_reason: (e.message || '').slice(0, 400) });
    await store.addAlert({ report_id: ra?.id ?? null, level: 'error', code: e.code || 'PAIR_CHART_FAILED', message: e.message });
    return { ok: false, code: e.code || 'PAIR_CHART_FAILED', message: e.message };
  }
}

// ---------- 合盘：收尾 ----------
export async function finishPair(pairId) {
  const pair = store.getPair(pairId);
  if (!pair) return { ok: false, code: 'NOT_FOUND', message: `合盘 ${pairId} 不存在` };
  const ra = store.getReport(pair.a_report_id);
  const pairDir = path.join(OUT_DIR, pair.slug);
  const mdPath = path.join(pairDir, 'report.pair.md');
  const pdfPath = path.join(pairDir, 'report.pair.pdf');

  if (!fs.existsSync(mdPath)) {
    const msg = '合盘正文不存在：只能由会话内 LLM 写入 report.pair.md';
    await store.updatePair(pair.id, { status: STATUS.FAILED, failed_reason: msg });
    await store.addAlert({ report_id: ra?.id ?? null, level: 'error', code: 'DRAFT_MISSING', message: msg });
    return { ok: false, code: 'DRAFT_MISSING', message: msg };
  }

  try {
    const aud = await run(process.execPath, [script('check.mjs'), pairDir, '--pair']);
    const failedLines = aud.log.split('\n').filter((l) => l.trim().startsWith('✗'));
    await store.addAudit({ report_id: ra.id, target: 'content_pair', passed: aud.code === 0 && !failedLines.length,
      check_count: aud.log.split('\n').filter((l) => l.trim().startsWith('✓')).length + failedLines.length,
      failed_count: failedLines.length, detail: failedLines.join('\n').slice(0, 3000) });
    if (aud.code !== 0 || failedLines.length) fail('AUDIT_FAILED', '合盘质检未通过：' + failedLines.slice(0, 3).join('；'));
    await store.updatePair(pair.id, { status: STATUS.AUDITED });

    const built = buildReportPdf(mdPath, pdfPath, { title: '你们的关系说明书' });
    await store.updatePair(pair.id, { status: STATUS.RENDERED });

    const v = verifyPdf(pdfPath);
    await store.addAudit({ report_id: ra.id, target: 'pdf_pair', passed: v.ok,
      check_count: v.checks.length, failed_count: v.checks.filter((c) => !c.ok).length,
      detail: v.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`).join('\n') });
    if (!v.ok) fail('PDF_INVALID', 'PDF 自检未通过：' + v.checks.filter((c) => !c.ok).map((c) => c.name).join('、'));

    await store.updatePair(pair.id, { status: STATUS.DELIVERED });
    return { ok: true, status: STATUS.DELIVERED, pairShortId: pair.short_id, pages: built.pages, pdfPath };
  } catch (e) {
    await store.updatePair(pair.id, { status: STATUS.FAILED, failed_reason: (e.message || '').slice(0, 400) });
    await store.addAlert({ report_id: ra?.id ?? null, level: 'error', code: e.code || 'PAIR_FINISH_FAILED', message: e.message });
    return { ok: false, code: e.code || 'PAIR_FINISH_FAILED', message: e.message };
  }
}

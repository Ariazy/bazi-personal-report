/**
 * index.js —— dsh-bazi-report 的 Host 插件入口
 *
 * 注册三样东西，共用同一套服务实现：
 *   1) Agent 工具 bazi_report / bazi_pair  —— 对话里直接出报告
 *   2) Web 路由 /bazi 及其 /bazi/api/*     —— 插件自带页面
 *   3) 存储（ctx.storage 的 KV）           —— 报告索引与审计记录
 */
import fs from 'node:fs';
import path from 'node:path';
import * as store from './lib/store.mjs';
import { handle } from './lib/http.mjs';
import {
  runChartStage, finishReport, runPairChartStage, finishPair, OUT_DIR, STATUS,
} from './lib/pipeline.mjs';
import { normalizeInput, makeSlug, normalizePair } from './lib/intake.mjs';
import { listPendingDrafts } from './lib/store.mjs';
import { readDraftRequest, hasDraft } from './lib/draft.mjs';
import { openFileKv } from './lib/filekv.mjs';
import { autoDeliver } from './lib/auto.mjs';
import { setAutoRunner } from './lib/runtime.mjs';
import * as jobs from './lib/jobs.mjs';

export const name = 'bazi-report';
export const inject = ['tools', 'webServer', 'storage'];
// 说明：不导出 Config（Cordis 需要带 validate 的 schema 对象，这里用普通对象会激活失败）；
// 配置项仍可通过 patch 的 config 传入，缺省视为开启自动撰写。

const TABLES = ['reports', 'pairs', 'jobs', 'audits', 'alerts'];
const REPORT_ACTIONS = ['create', 'status', 'finish', 'auto', 'ask', 'pending', 'history', 'storage'];
const TEXT = (text) => [{ type: 'text', text }];
const textOutput = (schema) => ({
  schema,
  render: (_args, value) => TEXT(typeof value === 'string' ? value : JSON.stringify(value, null, 1)),
});

export async function apply(ctx, config = {}) {
  // 优先用 Harness 的 KV 数据形式；没有挂载时退回文件型 KV（接口一致）
  let kv = null;
  const hub = ctx.get?.('storage') ?? ctx.storage;
  if (hub?.kv?.open) {
    try {
      kv = await hub.kv.open({ name: 'bazi-report', version: 1, tables: TABLES, hasGlobal: true });
    } catch (e) {
      ctx.logger?.warn?.('bazi-report: storage.kv 打开失败，改用文件存储', e?.message);
    }
  }
  let backend = 'storage.kv';
  if (!kv) {
    // profile 未配置 storage-json 的 root 时没有 kv 数据形式；插件用自己的文件存储
    const dir = process.env.BAZI_DATA_DIR || path.join(OUT_DIR, '.data');
    kv = openFileKv(path.join(dir, 'store.json'), TABLES);
    backend = 'file';
    if (kv.recovered) {
      ctx.logger?.warn?.(`bazi-report: 存储文件损坏，已备份到 ${kv.recovered.backup} 并重建`);
    }
  }
  const runtime = { backend, dataFile: kv.filePath || null };
  ctx.logger?.info?.(`bazi-report: 存储后端 ${backend}`);
  await store.initStore(kv);
  ctx.effect(() => () => { kv.close().catch(() => {}); });

  // ---------- 自动撰写器 ----------
  const autoEnabled = config?.autoDraft !== false;
  const pickSelection = () => {
    if (config?.draftProvider && config?.draftModel) {
      return { provider: config.draftProvider, model: config.draftModel };
    }
    const base = ctx.get?.('agentDefaultModel')?.currentSelection?.();
    if (!base) return null;
    return { provider: base.provider, model: base.model, reasoningEffort: base.reasoningEffort };
  };
  const autoRunner = async (kind, { reportId = null, pairId = null } = {}) => {
    if (!autoEnabled) return null;
    const llm = ctx.get?.('llm');
    if (!llm?.stream) return { ok: false, code: 'LLM_UNAVAILABLE', message: '没有可用的模型服务' };
    const selection = pickSelection();
    if (!selection?.provider || !selection?.model) {
      return { ok: false, code: 'LLM_UNAVAILABLE', message: '没有默认模型选择' };
    }
    return autoDeliver({ llm, selection, reportId, pairId, mode: kind });
  };
  setAutoRunner(autoRunner);
  ctx.effect(() => () => setAutoRunner(null));

  // ---------- Web 路由 ----------
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/bazi',
    handler: async (req, res) => {
      try {
        await handle(req, res);
      } catch (e) {
        if (!res.headersSent) {
          const body = Buffer.from(JSON.stringify({ ok: false, code: e.code || 'INTERNAL', message: e.message || '内部错误' }), 'utf8');
          res.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'content-length': body.length });
          res.end(body);
        }
      }
    },
  }));

  // ---------- 工具：单人 ----------
  ctx.effect(() => ctx.tools.register({
    name: 'bazi_report',
    description: '个人八字命盘报告：排盘、生成正文（需会话内撰写）、质检、导出 PDF、逐年追问。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: REPORT_ACTIONS, description: 'create 新建（自动撰写并出 PDF）；status 查状态；auto 重新自动撰写；finish 正文写完后续跑；ask 追问；pending 待写清单；history 历史；storage 存储诊断' },
        datetime: { type: 'string', description: '公历出生时刻，YYYY-MM-DDTHH:mm' },
        gender: { type: 'string', enum: ['male', 'female'] },
        address: { type: 'string', description: '出生地（省/市），用于校正当地实际时间' },
        personName: { type: 'string', description: '称呼，可空' },
        hourKnown: { type: 'boolean', description: '是否知道具体出生时刻，默认 true' },
        shortId: { type: 'string', description: '报告编号，如 LY-C6NPACQ' },
        question: { type: 'string', description: '追问内容，建议「年份 + 方面」' },
        asOf: { type: 'string', description: '追问年份，YYYY 或 YYYY-MM-DD' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: textOutput({ type: 'object' }),
    timeoutMs: 120000,
    async execute(args) {
      const action = args?.action;
      if (action === 'pending') {
        const list = listPendingDrafts().map((e) => ({
          ...e,
          dir: path.join(OUT_DIR, e.slug),
          instructions: readDraftRequest(path.join(OUT_DIR, e.slug)),
        }));
        return { ok: true, count: list.length, entries: list };
      }
      if (action === 'history') return { ok: true, rows: store.listReports({ limit: 20 }) };
      if (action === 'storage') return { ok: true, ...runtime, dir: OUT_DIR, stats: store.stats() };

      if (action === 'create') {
        let v;
        try { v = normalizeInput(args); } catch (e) { return { ok: false, code: e.code || 'INVALID_INPUT', message: e.message }; }
        const slug = makeSlug(v);
        const existing = store.findReportBySlug(slug);
        if (existing) return { ok: true, shortId: existing.short_id, status: existing.status, reused: true, dir: path.join(OUT_DIR, existing.slug) };
        const rec = await store.createReport({
          mode: 'solo', name: v.name, civil_at: v.civilAt, gender: v.gender, address: v.address,
          hour_known: v.hourKnown ? 1 : 0, true_solar: v.trueSolar ? 1 : 0, slug,
        });
        // 排盘 + 自动撰写整体入队：模型两段生成可能分钟级，不能同步等待
        const q = jobs.enqueue(async () => {
          const chart = await runChartStage(rec.id);
          if (!chart.ok) return;
          await autoRunner('solo', { reportId: rec.id });
        });
        if (!q.ok) return { ok: false, code: 'BUSY', message: q.message };
        return { ok: true, queued: true, status: 'generating', id: rec.id, slug, shortId: null };
      }

      const rep = args?.shortId ? store.findReportByShortId(String(args.shortId)) : null;
      if (!rep) return { ok: false, code: 'NOT_FOUND', message: '没有这个编号的报告；先用 action=create' };

      if (action === 'status') {
        const dir = path.join(OUT_DIR, rep.slug);
        return {
          ...rep,
          dir,
          hasMd: fs.existsSync(path.join(dir, 'report.plain.md')),
          hasPdf: fs.existsSync(path.join(dir, 'report.plain.pdf')),
          draftRequest: readDraftRequest(dir),
        };
      }
      if (action === 'auto') {
        // 异步：模型两段生成可能超过工具超时，入队后立刻返回
        const q = jobs.enqueue(() => autoRunner('solo', { reportId: rep.id }));
        return q.ok ? { ok: true, queued: true, status: 'generating', shortId: rep.short_id } : { ok: false, code: 'BUSY', message: q.message };
      }
      if (action === 'finish') {
        if (!hasDraft(path.join(OUT_DIR, rep.slug), 'solo')) {
          return { ok: false, code: 'DRAFT_MISSING', message: '正文还没写：请先按 draft_request.json 写入 report.plain.md' };
        }
        return finishReport(rep.id);
      }
      if (action === 'ask') {
        const out = await askFollowup(rep, args);
        return out;
      }
      return { ok: false, code: 'UNKNOWN_ACTION', message: `不支持的 action：${action}` };
    },
  }));

  // ---------- 工具：合盘 ----------
  ctx.effect(() => ctx.tools.register({
    name: 'bazi_pair',
    description: '双人合盘：两人的盘、交叉关系、合盘正文（需会话内撰写）、导出 PDF。同性自动用甲/乙指代。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create', 'status', 'finish', 'auto'] },
        a: { type: 'object', description: '甲方：{datetime, gender, address?, name?}', properties: { datetime: { type: 'string' }, gender: { type: 'string', enum: ['male', 'female'] }, address: { type: 'string' }, name: { type: 'string' } }, required: ['datetime', 'gender'], additionalProperties: false },
        b: { type: 'object', description: '乙方：同上', properties: { datetime: { type: 'string' }, gender: { type: 'string', enum: ['male', 'female'] }, address: { type: 'string' }, name: { type: 'string' } }, required: ['datetime', 'gender'], additionalProperties: false },
        pairShortId: { type: 'string', description: '合盘编号，如 LP-88575EB' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: textOutput({ type: 'object' }),
    timeoutMs: 120000,
    async execute(args) {
      const action = args?.action;
      if (action === 'create') {
        let v;
        try { v = normalizePair(args); } catch (e) { return { ok: false, code: e.code || 'INVALID_INPUT', message: e.message }; }
        const existing = store.findPairByShortId(v.pairShortId);
        if (existing) return { ok: true, pairShortId: existing.short_id, status: existing.status, reused: true, dir: path.join(OUT_DIR, existing.slug) };
        const mk = async (cfg) => store.findReportBySlug(makeSlug(cfg)) || store.createReport({
          mode: 'solo', name: cfg.name, civil_at: cfg.civilAt, gender: cfg.gender, address: cfg.address,
          hour_known: cfg.hourKnown ? 1 : 0, true_solar: cfg.trueSolar ? 1 : 0, slug: makeSlug(cfg),
        });
        const ra = await mk(v.a);
        const rb = await mk(v.b);
        const pair = await store.createPair({
          short_id: v.pairShortId, a_report_id: ra.id, b_report_id: rb.id,
          addressing_mode: 'letter', slug: v.pairSlug,
        });
        const q = jobs.enqueue(async () => {
          const chart = await runPairChartStage(pair.id);
          if (!chart.ok) return;
          await autoRunner('pair', { pairId: pair.id });
        });
        if (!q.ok) return { ok: false, code: 'BUSY', message: q.message };
        return { ok: true, queued: true, status: 'generating', pairShortId: pair.short_id, slug: v.pairSlug };
      }

      const pr = args?.pairShortId ? store.findPairByShortId(String(args.pairShortId)) : null;
      if (!pr) return { ok: false, code: 'NOT_FOUND', message: '没有这个编号的合盘；先用 action=create' };
      const dir = path.join(OUT_DIR, pr.slug || '');
      if (action === 'status') {
        return {
          ...pr, dir,
          hasMd: fs.existsSync(path.join(dir, 'report.pair.md')),
          hasPdf: fs.existsSync(path.join(dir, 'report.pair.pdf')),
          draftRequest: readDraftRequest(dir),
        };
      }
      if (action === 'auto') {
        const q = jobs.enqueue(() => autoRunner('pair', { pairId: pr.id }));
        return q.ok ? { ok: true, queued: true, status: 'generating', pairShortId: pr.short_id } : { ok: false, code: 'BUSY', message: q.message };
      }
      if (action === 'finish') {
        if (!hasDraft(dir, 'pair')) return { ok: false, code: 'DRAFT_MISSING', message: '合盘正文还没写：请先写入 report.pair.md' };
        return finishPair(pr.id);
      }
      return { ok: false, code: 'UNKNOWN_ACTION', message: `不支持的 action：${action}` };
    },
  }));
}

async function askFollowup(rep, args) {
  const { spawn } = await import('node:child_process');
  const scriptPath = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'scripts', 'followup.mjs');
  const cli = [scriptPath, '--id', rep.short_id];
  if (args.question) cli.push('--question', String(args.question).slice(0, 120));
  if (args.asOf) cli.push('--as-of', String(args.asOf).slice(0, 10));
  const log = path.join(OUT_DIR, `.ask-${Date.now()}.log`);
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const fd = fs.openSync(log, 'w');
  const code = await new Promise((resolve) => {
    const c = spawn(process.execPath, cli, { stdio: ['ignore', fd, fd], windowsHide: true });
    c.on('error', () => resolve(-1));
    c.on('close', (x) => resolve(x ?? -1));
  });
  let raw = '';
  try { raw = fs.readFileSync(log, 'utf8'); fs.unlinkSync(log); } catch { /* ignore */ }
  if (code !== 0) return { ok: false, code: 'ASK_FAILED', message: raw.slice(-300) };
  const payload = JSON.parse(raw);
  return { ok: true, scope: payload.scope, year: payload.engineAnswer?.year || payload.year, answer: payload.engineAnswer?.answer || '', evidence: payload.engineAnswer?.evidence || [] };
}

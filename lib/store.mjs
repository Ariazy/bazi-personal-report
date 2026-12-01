/**
 * lib/store.mjs —— 存储层（DSH 插件版）
 *
 * 用 ctx.storage 的 KV 替代原型阶段的 SQLite：一张表一个记录集，
 * 对外函数签名与原型保持一致，上层（pipeline/api/tools）不需要改。
 */
let kv = null;
let db = { reports: {}, pairs: {}, jobs: {}, audits: {}, alerts: {} };
let seq = { report: 0, pair: 0, job: 0, audit: 0, alert: 0 };

export const now = () => new Date().toISOString();

/** index.js 在 apply 里调用：传入打开好的 KvUnit */
export async function initStore(unit) {
  kv = unit;
  const loaded = await unit.loadAll();
  db = {
    reports: loaded.tables.reports || {},
    pairs: loaded.tables.pairs || {},
    jobs: loaded.tables.jobs || {},
    audits: loaded.tables.audits || {},
    alerts: loaded.tables.alerts || {},
  };
  seq = { report: 0, pair: 0, job: 0, audit: 0, alert: 0, ...(loaded.global || {}) };
}

async function flush(table, key, value) {
  db[table][key] = value;
  await kv.putRecord(table, key, value);
}

async function setSeq(kind, value) {
  seq[kind] = value;
  await kv.setGlobal(seq);
}

const rows = (table) => Object.values(db[table]);

// ---------- 报告 ----------
export function getReport(id) { return db.reports[String(id)] || null; }
export function findReportBySlug(slug) { return rows('reports').find((r) => r.slug === slug) || null; }
export function findReportByShortId(sid) { return rows('reports').find((r) => r.short_id === sid) || null; }

export async function createReport(rec) {
  const id = seq.report + 1;
  await setSeq('report', id);
  const row = { id, short_id: null, status: 'pending', created_at: now(), updated_at: now(), failed_reason: null, ...rec };
  await flush('reports', String(id), row);
  return row;
}

export async function updateReport(id, patch) {
  const cur = getReport(id);
  if (!cur) return null;
  const row = { ...cur, ...patch, updated_at: now() };
  await flush('reports', String(id), row);
  return row;
}

export function listReports({ limit = 20, offset = 0 } = {}) {
  return rows('reports')
    .sort((a, b) => b.id - a.id)
    .slice(offset, offset + limit);
}

// ---------- 合盘 ----------
export function getPair(id) { return db.pairs[String(id)] || null; }
export function findPairByShortId(sid) { return rows('pairs').find((p) => p.short_id === sid) || null; }

export async function createPair(rec) {
  const id = seq.pair + 1;
  await setSeq('pair', id);
  const row = { id, status: 'pending', failed_reason: null, created_at: now(), ...rec };
  await flush('pairs', String(id), row);
  return row;
}

export async function updatePair(id, patch) {
  const cur = getPair(id);
  if (!cur) return null;
  const row = { ...cur, ...patch };
  await flush('pairs', String(id), row);
  return row;
}

export function listPairs({ limit = 20 } = {}) {
  return rows('pairs').sort((a, b) => b.id - a.id).slice(0, limit);
}

// ---------- 任务 ----------
export async function addJob(reportId, step, state = 'queued') {
  const id = seq.job + 1;
  await setSeq('job', id);
  await flush('jobs', String(id), { id, report_id: reportId, step, state, started_at: state === 'running' ? now() : null, finished_at: null, error_code: null });
  return id;
}

export async function finishJob(id, state, errorCode = null) {
  const cur = db.jobs[String(id)];
  if (!cur) return;
  await flush('jobs', String(id), { ...cur, state, finished_at: now(), error_code: errorCode });
}

export function listJobs(reportId) {
  return rows('jobs').filter((j) => j.report_id === reportId).sort((a, b) => a.id - b.id);
}

// ---------- 评测 ----------
export async function addAudit(rec) {
  const id = seq.audit + 1;
  await setSeq('audit', id);
  await flush('audits', String(id), { id, created_at: now(), ...rec });
  return id;
}

export function listAudits(reportId) {
  return rows('audits').filter((a) => a.report_id === reportId).sort((a, b) => a.id - b.id);
}

// ---------- 预警 ----------
export async function addAlert({ report_id = null, level = 'error', code, message }) {
  const id = seq.alert + 1;
  await setSeq('alert', id);
  await flush('alerts', String(id), { id, report_id, level, code, message: String(message).slice(0, 2000), created_at: now() });
  return id;
}

export function listAlerts({ limit = 20 } = {}) {
  return rows('alerts').sort((a, b) => b.id - a.id).slice(0, limit);
}

/** 待写正文清单（会话内 LLM 取活用） */
export function listPendingDrafts() {
  const solo = rows('reports').filter((r) => r.status === 'awaiting_draft')
    .map((r) => ({ kind: 'solo', shortId: r.short_id, slug: r.slug }));
  const pair = rows('pairs').filter((p) => p.status === 'awaiting_draft')
    .map((p) => ({ kind: 'pair', shortId: p.short_id, slug: p.slug }));
  return [...solo, ...pair];
}

/** 供路由与工具共用的统计 */
export function stats() {
  return {
    reports: rows('reports').length,
    pairs: rows('pairs').length,
    awaiting: listPendingDrafts().length,
  };
}

/**
 * lib/http.mjs —— /bazi 路由（页面 + JSON API）
 *
 * 挂在 DSH 自己的 Web 服务下（ctx.webServer.register），不另开端口。
 * 与服务层（tools）共用同一实现：页面按钮和 Agent 工具走的是同一批函数。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeInput, makeSlug, normalizePair } from './intake.mjs';
import * as store from './store.mjs';
import * as jobs from './jobs.mjs';
import { runChartStage, finishReport, runPairChartStage, finishPair, OUT_DIR, STATUS } from './pipeline.mjs';
import { hasDraft, readDraftRequest, draftInstructions } from './draft.mjs';
import { getAutoRunner } from './runtime.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PKG_ROOT = path.resolve(HERE, '..');
const PUBLIC = path.join(PKG_ROOT, 'web', 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.pdf': 'application/pdf',
  '.svg': 'image/svg+xml',
};

const json = (res, code, payload) => {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'content-length': body.length });
  res.end(body);
};
const ok = (res, data) => json(res, 200, { ok: true, data });
const bad = (res, code, message) => json(res, code >= 400 ? code : 400, { ok: false, code, message });

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 64 * 1024) { reject(Object.assign(new Error('请求体过大'), { code: 'PAYLOAD_TOO_LARGE' })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(Object.assign(new Error('请求体不是合法 JSON'), { code: 'INVALID_JSON' })); }
    });
    req.on('error', reject);
  });
}

function staticFile(res, rel) {
  const full = path.resolve(PUBLIC, '.' + rel);
  if (!full.startsWith(PUBLIC) || !fs.existsSync(full) || !fs.statSync(full).isFile()) return false;
  res.writeHead(200, { 'content-type': MIME[path.extname(full)] || 'application/octet-stream' });
  fs.createReadStream(full).pipe(res);
  return true;
}

function sendFile(res, full, downloadName, inline = false) {
  if (!fs.existsSync(full)) return bad(res, 'NOT_READY', '文件还没生成');
  const headers = { 'content-type': 'application/pdf', 'content-length': fs.statSync(full).size };
  // 内嵌预览需要 inline；下载才带 attachment
  if (downloadName && !inline) {
    // 头只能是 latin-1：ASCII 兜底 + RFC5987 传中文名，否则 writeHead 直接抛错
    const ascii = downloadName.replace(/[^\x20-\x7e]/g, '_');
    headers['content-disposition'] = `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`;
  }
  res.writeHead(200, headers);
  fs.createReadStream(full).pipe(res);
}

/** 供 index.js 注册到 webServer 的 prefix handler */
export async function handle(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1');
  const p = url.pathname.replace(/\/+$/, '') || '/bazi';
  const method = req.method || 'GET';

  // 页面与静态资源
  if (p === '/bazi') return staticFile(res, '/index.html') ? undefined : bad(res, 500, '页面缺失');
  if (method === 'GET' && /\/bazi\/(app\.js|style\.css)$/.test(p)) {
    return staticFile(res, p.replace('/bazi', '')) ? undefined : bad(res, 404, '资源不存在');
  }

  // 健康
  if (p === '/bazi/api/health' && method === 'GET') return ok(res, { ...store.stats(), dir: OUT_DIR });

  // 待写清单
  if (p === '/bazi/api/pending' && method === 'GET') {
    const entries = store.listPendingDrafts().map((e) => ({
      ...e,
      instructions: draftInstructions({ ...e, dir: path.join(OUT_DIR, e.slug) }),
    }));
    return ok(res, { count: entries.length, entries });
  }

  // 历史
  if (p === '/bazi/api/history' && method === 'GET') {
    const limit = Math.min(Number(url.searchParams.get('limit') || 20), 100);
    return ok(res, { rows: store.listReports({ limit }) });
  }

  // 新建单人
  if (p === '/bazi/api/reports' && method === 'POST') {
    let body;
    try { body = await readBody(req); } catch (e) { return bad(res, e.code || 'BAD_REQUEST', e.message); }
    let v;
    try { v = normalizeInput(body); } catch (e) { return bad(res, e.code || 'INVALID_INPUT', e.message); }
    const slug = makeSlug(v);
    const existing = store.findReportBySlug(slug);
    if (existing) return ok(res, { shortId: existing.short_id, status: existing.status, reused: true });
    const rec = await store.createReport({
      mode: 'solo', name: v.name, civil_at: v.civilAt, gender: v.gender,
      address: v.address, hour_known: v.hourKnown ? 1 : 0, true_solar: v.trueSolar ? 1 : 0, slug,
    });
    const q = jobs.enqueue(async () => {
      const chart = await runChartStage(rec.id);
      if (!chart.ok) return;
      const auto = getAutoRunner();
      if (auto) await auto('solo', { reportId: rec.id });
    });
    if (!q.ok) return bad(res, 429, q.message);
    return ok(res, { id: rec.id, slug, status: STATUS.PENDING });
  }

  // 单人：详情 / 收尾 / 文件 / 追问
  let m = p.match(/^\/bazi\/api\/reports\/([^/]+)(?:\/(finish|file|ask))?$/);
  if (m) {
    const rep = store.findReportByShortId(decodeURIComponent(m[1]));
    if (!rep) return bad(res, 404, '没有这个编号的报告');
    const dir = path.join(OUT_DIR, rep.slug);
    if (!m[2] && method === 'GET') {
      return ok(res, {
        ...rep, hasPdf: fs.existsSync(path.join(dir, 'report.plain.pdf')),
        hasMd: fs.existsSync(path.join(dir, 'report.plain.md')),
        awaitingDraft: rep.status === STATUS.AWAITING_DRAFT,
        draftRequest: readDraftRequest(dir),
        jobs: store.listJobs(rep.id), audits: store.listAudits(rep.id),
      });
    }
    if (m[2] === 'finish' && method === 'POST') {
      if (!hasDraft(dir, 'solo')) return bad(res, 'DRAFT_MISSING', '正文还没写：正文只能由会话内 LLM 写入 report.plain.md');
      const q = jobs.enqueue(() => finishReport(rep.id));
      if (!q.ok) return bad(res, 429, q.message);
      return ok(res, { queued: true });
    }
    if (m[2] === 'file' && method === 'GET') {
      const inline = url.searchParams.get('inline') === '1';
      return sendFile(res, path.join(dir, 'report.plain.pdf'), `${rep.slug}.pdf`, inline);
    }
    if (m[2] === 'ask' && method === 'POST') {
      const body = await readBody(req);
      const args = [path.join(PKG_ROOT, 'scripts', 'followup.mjs'), '--id', rep.short_id];
      if (body.question) args.push('--question', String(body.question).slice(0, 120));
      if (body.asOf) args.push('--as-of', String(body.asOf).slice(0, 10));
      const out = await runAsk(args);
      if (!out) return bad(res, 'ASK_FAILED', '追问失败');
      return ok(res, out);
    }
  }

  // 新建合盘
  if (p === '/bazi/api/pairs' && method === 'POST') {
    let body;
    try { body = await readBody(req); } catch (e) { return bad(res, e.code || 'BAD_REQUEST', e.message); }
    let v;
    try { v = normalizePair(body); } catch (e) { return bad(res, e.code || 'INVALID_INPUT', e.message); }
    const existing = store.findPairByShortId(v.pairShortId);
    if (existing) return ok(res, { pairShortId: existing.short_id, status: existing.status, reused: true });
    const mk = async (cfg) => store.findReportBySlug(makeSlug(cfg)) || store.createReport({
      mode: 'solo', name: cfg.name, civil_at: cfg.civilAt, gender: cfg.gender,
      address: cfg.address, hour_known: cfg.hourKnown ? 1 : 0, true_solar: cfg.trueSolar ? 1 : 0, slug: makeSlug(cfg),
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
      const auto = getAutoRunner();
      if (auto) await auto('pair', { pairId: pair.id });
    });
    if (!q.ok) return bad(res, 429, q.message);
    return ok(res, { pairShortId: pair.short_id, status: STATUS.PENDING });
  }

  // 合盘：详情 / 收尾 / 文件
  m = p.match(/^\/bazi\/api\/pairs\/([^/]+)(?:\/(finish|file))?$/);
  if (m) {
    const pr = store.findPairByShortId(decodeURIComponent(m[1]));
    if (!pr) return bad(res, 404, '没有这个编号的合盘');
    const dir = path.join(OUT_DIR, pr.slug || '');
    if (!m[2] && method === 'GET') {
      const ra = store.getReport(pr.a_report_id), rb = store.getReport(pr.b_report_id);
      return ok(res, {
        ...pr,
        a: ra && { shortId: ra.short_id, civilAt: ra.civil_at, gender: ra.gender, address: ra.address },
        b: rb && { shortId: rb.short_id, civilAt: rb.civil_at, gender: rb.gender, address: rb.address },
        hasPdf: fs.existsSync(path.join(dir, 'report.pair.pdf')),
        awaitingDraft: pr.status === STATUS.AWAITING_DRAFT,
        draftRequest: readDraftRequest(dir),
      });
    }
    if (m[2] === 'finish' && method === 'POST') {
      if (!hasDraft(dir, 'pair')) return bad(res, 'DRAFT_MISSING', '合盘正文还没写：只能由会话内 LLM 写入 report.pair.md');
      const q = jobs.enqueue(() => finishPair(pr.id));
      if (!q.ok) return bad(res, 429, q.message);
      return ok(res, { queued: true });
    }
    if (m[2] === 'file' && method === 'GET') {
      const inline = url.searchParams.get('inline') === '1';
      return sendFile(res, path.join(dir, 'report.pair.pdf'), `${pr.slug}.pdf`, inline);
    }
  }

  return bad(res, 404, '没有这个接口');
}

function runAsk(args) {
  return new Promise((resolve) => {
    import('./proc.mjs').then(({ run }) => run(process.execPath, args, { cwd: PKG_ROOT }))
      .then((r) => {
        if (r.code !== 0) return resolve(null);
        try {
          const payload = JSON.parse(r.log);
          const y = payload.engineAnswer?.year || payload.year;
          const ev = (payload.engineAnswer?.evidence || []).join(' ');
          const tier = (ev.match(/(大吉|吉|平|大忌)/) || [])[1] || '平';
          const WORD = { 大吉: '很顺', 吉: '偏顺', 平: '平缓', 大忌: '不顺' };
          const ACT = {
            大吉: '适合把想推进的事往前排，别只停在想法上。',
            吉: '顺着来，别把事务堆成负担。',
            平: '按节奏走，不用急着加码。',
            大忌: '宜守不宜进：把已有的事做厚，别在这一年换赛道或压大注。',
          };
          resolve({
            scope: payload.scope,
            year: y,
            answer: payload.scope === 'narrative'
              ? `这题算不出精确答案——能答的是「哪一年顺手、哪方面松紧」。换个问法会更准：「${new Date().getFullYear()} 年事业怎么样」。`
              : `${y} 年${WORD[tier]}。${tier === '大忌' ? '同样的力气，换回来的东西会比顺的年份少一些。' : ''}${ACT[tier]}`,
            evidence: payload.engineAnswer?.evidence || [],
          });
        } catch { resolve(null); }
      });
  });
}

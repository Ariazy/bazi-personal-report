/**
 * web/public/app.js —— 插件页面（原生模块 + hash 路由）
 *
 * 只做取数与渲染；所有业务判断在 Host 侧（lib/http.mjs + lib/pipeline.mjs）。
 * 路径全部相对（<base href="/bazi/">），因此不写死端口，也不依赖部署位置。
 */

const app = document.getElementById('app');

const STEP_LABEL = {
  '①intake': '输入校验', '②chart': '排盘', '③facts': '整理事实',
  '④cross': '双盘对照', '⑤draft': '撰写正文', '⑥audit_content': '内容质检',
  '⑦render': '排版生成 PDF', '⑧audit_pdf': '文件自检', '⑨deliver': '交付',
};
const STATUS_TEXT = {
  pending: '排队中', charted: '已排盘', crossed: '交叉完成', awaiting_draft: '待写正文',
  audited: '质检通过', rendered: 'PDF 已生成', delivered: '已完成', failed: '失败',
};

async function api(path, options = {}) {
  const res = await fetch(path, { headers: { 'content-type': 'application/json' }, ...options });
  const body = await res.json().catch(() => ({ ok: false, code: 'BAD_RESPONSE', message: '返回不是 JSON' }));
  if (!res.ok || body.ok === false) {
    const e = new Error(body.message || `请求失败（${res.status}）`);
    e.code = body.code || `HTTP_${res.status}`;
    throw e;
  }
  return body.data;
}

const el = (html) => {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
};
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const tag = (status) => `<span class="tag ${esc(status)}">${esc(STATUS_TEXT[status] || status)}</span>`;
const fmt = (iso) => (iso ? String(iso).replace('T', ' ').slice(0, 16) : '—');

// ---------- 首页 ----------
function viewHome() {
  app.replaceChildren(el(`
    <div>
      <h1>生成一份命盘报告<span class="sub">排盘 → 写正文 → 质检 → PDF，每一步都可追溯</span></h1>
      <div class="choices">
        <a class="choice" href="#/new/solo"><b>单人报告</b><span>性格、工作、钱、感情、健康、人生节奏</span></a>
        <a class="choice" href="#/new/pair"><b>双人合盘</b><span>互补与消耗、吸引力与摩擦、节奏同步</span></a>
      </div>
      <div class="card">
        <b>怎么用</b>
        <p class="hint">填完信息，插件会先排盘并停下来等你写正文——正文由会话里的助手按口径撰写，插件只做校验与排版。
        写好后回到本页点「继续生成 PDF」。也可以在对话里直接说「给某人生成报告」。</p>
      </div>
    </div>`));
}

// ---------- 表单 ----------
function personCard(prefix, title) {
  return `
    <div class="card">
      <b>${title}</b>
      <label for="${prefix}dt">出生时间（公历）</label>
      <input id="${prefix}_dt" type="datetime-local" required>
      <div class="row">
        <div><label for="${prefix}gender">性别</label>
          <select id="${prefix}_gender"><option value="male">男</option><option value="female">女</option></select></div>
        <div><label for="${prefix}address">出生地</label>
          <input id="${prefix}_address" type="text" placeholder="如：杭州"></div>
      </div>
    </div>`;
}

function viewNewSolo() {
  app.replaceChildren(el(`
    <div>
      <h1>新建单人报告</h1>
      <p class="sub">出生时间越准越好；不确定时辰也能排，报告会只按前三柱推断。</p>
      <form id="f">
        ${personCard('a', '出生信息')}
        <label class="check"><input id="hourKnown" type="checkbox" checked> 知道具体出生时刻</label>
        <label class="check"><input id="trueSolar" type="checkbox" checked> 用出生地校正当地实际时间</label>
        <div id="err"></div>
        <button id="submit" type="submit">开始排盘</button>
      </form>
    </div>`));

  const err = document.getElementById('err');
  document.getElementById('f').addEventListener('submit', async (e) => {
    e.preventDefault();
    err.innerHTML = '';
    const body = {
      datetime: document.getElementById('a_dt').value,
      gender: document.getElementById('a_gender').value,
      address: document.getElementById('a_address').value.trim(),
      hourKnown: document.getElementById('hourKnown').checked,
      trueSolar: document.getElementById('trueSolar').checked,
    };
    const btn = document.getElementById('submit');
    btn.disabled = true; btn.textContent = '排盘中…';
    try {
      const d = await api('api/reports', { method: 'POST', body: JSON.stringify(body) });
      location.hash = `#/pending/${encodeURIComponent(d.slug)}`;
    } catch (e2) {
      err.innerHTML = `<div class="error">${esc(e2.message)}</div>`;
      btn.disabled = false; btn.textContent = '开始排盘';
    }
  });
}

function viewNewPair() {
  app.replaceChildren(el(`
    <div>
      <h1>新建双人合盘</h1>
      <p class="sub">两个人各填一份。同性用「甲 / 乙」指代，异性用「他 / 她」。</p>
      <form id="f">
        ${personCard('a', '甲方')}
        ${personCard('b', '乙方')}
        <div id="err"></div>
        <button id="submit" type="submit">开始排盘</button>
      </form>
    </div>`));

  const err = document.getElementById('err');
  document.getElementById('f').addEventListener('submit', async (e) => {
    e.preventDefault();
    err.innerHTML = '';
    const pick = (p) => ({
      datetime: document.getElementById(`${p}_dt`).value,
      gender: document.getElementById(`${p}_gender`).value,
      address: document.getElementById(`${p}_address`).value.trim(),
    });
    const btn = document.getElementById('submit');
    btn.disabled = true; btn.textContent = '排盘中…';
    try {
      const d = await api('api/pairs', { method: 'POST', body: JSON.stringify({ a: pick('a'), b: pick('b') }) });
      location.hash = `#/p/${encodeURIComponent(d.pairShortId)}`;
    } catch (e2) {
      err.innerHTML = `<div class="error">${esc(e2.message)}</div>`;
      btn.disabled = false; btn.textContent = '开始排盘';
    }
  });
}

// ---------- 单人：等编号 ----------
async function viewPending(slug) {
  app.replaceChildren(el(`
    <div><h1>排盘中…</h1>
      <p class="sub">正在算四柱、事实层。通常几秒。</p>
      <div class="card"><b>进度</b><ul class="steps" id="steps"></ul></div>
    </div>`));
  const tick = async () => {
    try {
      const data = await api('api/history?limit=50');
      const row = data.rows.find((r) => r.slug === slug);
      if (row?.short_id) { location.hash = `#/r/${encodeURIComponent(row.short_id)}`; return; }
      if (row?.status === 'failed') { location.hash = '#/history'; return; }
    } catch { /* 继续轮询 */ }
    setTimeout(tick, 1200);
  };
  tick();
}

function stepsHtml(jobs) {
  if (!jobs?.length) return '';
  return `<ul class="steps">${jobs.map((j) => {
    const label = STEP_LABEL[j.step] || j.step;
    const cls = j.state === 'done' ? 'done' : j.state === 'failed' ? 'fail' : 'now';
    const mark = j.state === 'done' ? '✓' : j.state === 'failed' ? '✗' : '…';
    return `<li class="${cls}"><span class="dot">${mark}</span>${esc(label)}</li>`;
  }).join('')}</ul>`;
}

// ---------- 单人：报告页 ----------
async function viewReport(shortId) {
  let d;
  try { d = await api(`api/reports/${encodeURIComponent(shortId)}`); }
  catch (e) { app.replaceChildren(el(`<div class="error">${esc(e.message)}</div>`)); return; }

  const pdfUrl = `api/reports/${encodeURIComponent(shortId)}/file`;

  app.replaceChildren(el(`
    <div>
      <h1>报告 ${esc(d.short_id)}<span class="sub">${esc(d.civil_at)} 生 · ${d.gender === 'male' ? '男' : '女'}${d.address ? ' · ' + esc(d.address) : ''} · ${tag(d.status)}</span></h1>

      ${d.status === 'failed' ? `<div class="error">生成失败：${esc(d.failed_reason || '未知原因')}</div>` : ''}

      ${d.awaitingDraft ? `
        <div class="card">
          <b>等待撰写正文</b>
          <p class="hint">排盘与事实层已就绪。把下面这句话发给会话里的助手；写好后回来点按钮继续。</p>
          <div class="code" id="instr">请为报告 ${esc(d.short_id)} 写正文，目录：${esc(d.slug)}</div>
          <div class="actions">
            <button class="small ghost" id="copyBtn">复制这句话</button>
            <button id="finishBtn">正文已写好，继续生成 PDF</button>
          </div>
        </div>` : ''}

      ${d.hasPdf ? `
        <div class="card">
          <div class="actions" style="margin-top:0">
            <a href="${pdfUrl}" download><button>下载 PDF</button></a>
            <a href="${pdfUrl}" target="_blank" rel="noopener"><button class="ghost">新窗口打开</button></a>
          </div>
          <iframe class="pdf-frame" style="margin-top:14px" src="${pdfUrl}?inline=1#view=FitH" title="报告预览"></iframe>
        </div>` : ''}

      ${d.jobs?.length ? `<div class="card"><b>链路进度</b>${stepsHtml(d.jobs)}</div>` : ''}

      <div class="card">
        <b>继续追问</b>
        <p class="hint">凭编号提问，不用重报出生信息。问「年份 + 方面」最准。</p>
        <div class="suggest">
          <button class="ghost small" data-q="2028 年事业怎么样">2028 年事业</button>
          <button class="ghost small" data-q="2032 年财运怎么样">2032 年财运</button>
          <button class="ghost small" data-q="2035 年感情怎么样">2035 年感情</button>
        </div>
        <div class="ask">
          <input id="q" type="text" placeholder="例如：2028 年事业怎么样" maxlength="120">
          <button id="askBtn" class="ghost">提问</button>
        </div>
        <div id="ansWrap"></div>
      </div>
    </div>`));

  wireAsk(shortId);
  document.getElementById('finishBtn')?.addEventListener('click', async (e) => {
    e.currentTarget.disabled = true; e.currentTarget.textContent = '质检与排版中…';
    try { await api(`api/reports/${encodeURIComponent(shortId)}/finish`, { method: 'POST', body: '{}' }); setTimeout(() => viewReport(shortId), 1200); }
    catch (e2) { alert(e2.message); e.currentTarget.disabled = false; e.currentTarget.textContent = '正文已写好，继续生成 PDF'; }
  });
  document.getElementById('copyBtn')?.addEventListener('click', async (e) => {
    const text = document.getElementById('instr').textContent;
    try { await navigator.clipboard.writeText(text); e.currentTarget.textContent = '已复制'; }
    catch { e.currentTarget.textContent = '请手动复制'; }
  });

  if (d.status !== 'delivered' && d.status !== 'failed' && !d.awaitingDraft) {
    setTimeout(() => viewReport(shortId), 1500);
  }
}

// ---------- 合盘页 ----------
async function viewPair(pairShortId) {
  let d;
  try { d = await api(`api/pairs/${encodeURIComponent(pairShortId)}`); }
  catch (e) { app.replaceChildren(el(`<div class="error">${esc(e.message)}</div>`)); return; }

  const pdfUrl = `api/pairs/${encodeURIComponent(pairShortId)}/file`;
  const addr = { pronoun: '他 / 她', name: '姓名', letter: '甲 / 乙' }[d.addressing_mode] || d.addressing_mode;

  app.replaceChildren(el(`
    <div>
      <h1>合盘 ${esc(d.short_id)}<span class="sub">${esc(d.a?.civil_at || '')} · ${esc(d.b?.civil_at || '')} · 称谓 ${esc(addr)} · ${tag(d.status)}</span></h1>

      ${d.status === 'failed' ? `<div class="error">生成失败：${esc(d.failed_reason || '未知原因')}</div>` : ''}

      ${d.awaitingDraft ? `
        <div class="card">
          <b>等待撰写合盘正文</b>
          <p class="hint">两盘与交叉结果已就绪。把下面这句话发给会话里的助手。</p>
          <div class="code" id="instr">请为合盘 ${esc(d.short_id)} 写正文，目录：${esc(d.slug)}</div>
          <div class="actions">
            <button class="small ghost" id="copyBtn">复制这句话</button>
            <button id="finishBtn">正文已写好，继续生成 PDF</button>
          </div>
        </div>` : ''}

      ${d.hasPdf ? `
        <div class="card">
          <div class="actions" style="margin-top:0">
            <a href="${pdfUrl}" download><button>下载 PDF</button></a>
            <a href="${pdfUrl}" target="_blank" rel="noopener"><button class="ghost">新窗口打开</button></a>
          </div>
          <iframe class="pdf-frame" style="margin-top:14px" src="${pdfUrl}?inline=1#view=FitH" title="合盘预览"></iframe>
        </div>` : ''}
    </div>`));

  document.getElementById('finishBtn')?.addEventListener('click', async (e) => {
    e.currentTarget.disabled = true; e.currentTarget.textContent = '质检与排版中…';
    try { await api(`api/pairs/${encodeURIComponent(pairShortId)}/finish`, { method: 'POST', body: '{}' }); setTimeout(() => viewPair(pairShortId), 1200); }
    catch (e2) { alert(e2.message); e.currentTarget.disabled = false; e.currentTarget.textContent = '正文已写好，继续生成 PDF'; }
  });
  document.getElementById('copyBtn')?.addEventListener('click', async (e) => {
    try { await navigator.clipboard.writeText(document.getElementById('instr').textContent); e.currentTarget.textContent = '已复制'; }
    catch { e.currentTarget.textContent = '请手动复制'; }
  });

  if (d.status !== 'delivered' && d.status !== 'failed' && !d.awaitingDraft) {
    setTimeout(() => viewPair(pairShortId), 1500);
  }
}

function wireAsk(shortId) {
  const ask = async (q) => {
    const wrap = document.getElementById('ansWrap');
    wrap.innerHTML = '<p class="hint">查询中…</p>';
    try {
      const r = await api(`api/reports/${encodeURIComponent(shortId)}/ask`, { method: 'POST', body: JSON.stringify({ question: q }) });
      wrap.innerHTML = `<div class="answer">${esc(r.answer || '这个问法识别不出年份或方面，换个问法试试。')}</div>
        ${r.evidence?.length ? `<p class="hint">依据：${esc(r.evidence.join(' / '))}</p>` : ''}`;
    } catch (e) { wrap.innerHTML = `<div class="error">${esc(e.message)}</div>`; }
  };
  document.getElementById('askBtn')?.addEventListener('click', () => {
    const q = document.getElementById('q').value.trim();
    if (q) ask(q);
  });
  document.querySelectorAll('.suggest button').forEach((b) => {
    b.addEventListener('click', () => { document.getElementById('q').value = b.dataset.q; ask(b.dataset.q); });
  });
}

// ---------- 历史 ----------
async function viewHistory() {
  try {
    const data = await api('api/history?limit=50');
    if (!data.rows.length) {
      app.replaceChildren(el(`<div><h1>还没有报告</h1><div class="empty">先生成一份：<a href="#/new/solo">单人</a> · <a href="#/new/pair">合盘</a></div></div>`));
      return;
    }
    const rows = data.rows.map((r) => `
      <tr>
        <td>${r.short_id ? `<a href="#/r/${encodeURIComponent(r.short_id)}">${esc(r.short_id)}</a>` : '—'}</td>
        <td>${esc(fmt(r.civil_at))}</td>
        <td>${r.gender === 'male' ? '男' : '女'}</td>
        <td>${esc(r.address || '—')}</td>
        <td>${tag(r.status)}</td>
      </tr>`).join('');
    app.replaceChildren(el(`
      <div>
        <h1>历史报告<span class="sub">共 ${data.rows.length} 条</span></h1>
        <table class="history">
          <thead><tr><th>编号</th><th>出生时间</th><th>性别</th><th>出生地</th><th>状态</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`));
  } catch (e) {
    app.replaceChildren(el(`<div class="error">${esc(e.message)}</div>`));
  }
}

// ---------- 路由 ----------
function route() {
  const parts = (location.hash.replace(/^#/, '') || '/').split('/').filter(Boolean);
  if (!parts.length) return viewHome();
  if (parts[0] === 'new' && parts[1] === 'solo') return viewNewSolo();
  if (parts[0] === 'new' && parts[1] === 'pair') return viewNewPair();
  if (parts[0] === 'pending' && parts[1]) return viewPending(decodeURIComponent(parts[1]));
  if (parts[0] === 'r' && parts[1]) return viewReport(decodeURIComponent(parts[1]));
  if (parts[0] === 'p' && parts[1]) return viewPair(decodeURIComponent(parts[1]));
  if (parts[0] === 'history') return viewHistory();
  return viewHome();
}

window.addEventListener('hashchange', route);
route();

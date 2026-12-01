/**
 * lib/auto.mjs —— 自动撰写正文（用 Harness 自己的模型）
 *
 * 流程：读事实层与口径 → 调 ctx.llm 生成 Markdown → 写盘 → 跑内容质检
 *       → 不过则把失败项回传重写（最多 2 次）→ 交给 pipeline 收尾。
 *
 * 约束：模型不可用、或两次都没过质检 → 直接失败并记录，**不做模板兜底**。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as store from './store.mjs';
import { finishReport, finishPair, OUT_DIR } from './pipeline.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(HERE, '..');

const SOLO_HEADINGS = ['先说结论', '你这个人', '强项和短板', '工作怎么选更省力', '五、钱的事', '感情和家庭', '身体要留意的', '人生节奏', '未来十年', '三条最实用的建议'];
const SOLO_NUMBERED = ['一、先说结论', '二、你这个人', '三、强项和短板', '四、工作怎么选更省力', '五、钱的事',
  '六、感情和家庭', '七、身体要留意的', '八、人生节奏', '九、未来十年，哪几年顺', '十、三条最实用的建议'];
const SOLO_DISCLAIMER = '本内容仅为传统民俗文化研究参考，不代表人生定论，不构成择业、婚恋、投资、医疗等决策依据。机缘趋势仅为环境倾向，个人选择、努力与现实环境才是主导，请理性看待，切勿迷信。';
const PAIR_DISCLAIMER = '本双人八字合盘仅为传统民俗文化研究参考，缘分、感情走向核心取决于两个人的沟通、包容、责任与现实条件，本内容不适合作为是否交往、结婚、分手的决策依据。请勿迷信。';

/** 最终清洗：标题引号、绝对化词、称谓残留、重复小节 */
export function finalClean(md, mode, addressing = null, claimKeys = null) {
  let out = String(md || '');

  // 1) 先剥离所有不可见注释，避免 claim 键被后面的替换污染
  out = out.replace(/<!--[\s\S]*?-->/g, '');

  // 2) 称谓：异性合盘把「甲方/乙方/甲/乙」统一换成他/她
  if (mode === 'pair' && addressing?.mode === 'pronoun') {
    out = out.replace(/甲方/g, addressing.a).replace(/乙方/g, addressing.b);
    out = out.replace(/甲/g, addressing.a).replace(/乙/g, addressing.b);
  }

  // 3) 标题引号归一
  out = out.replace(/^##\s*七、对[「“"]亲密[」”"]的默认设定\s*$/m, '## 七、对"亲密"的默认设定');

  // 4) 绝对化词替换
  const ABS = [[/不一定/g, '未必'], [/一定要/g, '最好'], [/一定能/g, '有机会'],
    [/必然会/g, '往往会'], [/百分之百/g, '大概率'], [/一定/g, '往往']];
  for (const [re, to] of ABS) out = out.replace(re, to);

  // 5) 摘除所有「十一」小节（行尾用 $，JS 没有 \z）
  out = out.replace(/^##\s*十一、[\s\S]*?(?=^##\s|$)/gm, '')
           .replace(/\n{3,}/g, '\n\n').trim();

  // 6) 合盘统一补一节「十一」+ claim 清单（此时不再有任何替换动作）
  if (mode === 'pair') {
    out += `\n\n## 十一、说明与免责\n\n- 这份报告基于两个人的出生时间推算，出生地用于校正当地实际时间。\n- 内容描述的是相处时的结构倾向，不是判词。\n- ${PAIR_DISCLAIMER}\n`;
    if (claimKeys?.length) {
      out += `\n<!-- 交叉结论索引（由插件写入，仅供质检回溯） -->\n${claimKeys.map((k) => `<!-- claim: ${k} -->`).join('\n')}\n`;
    }
  } else if (!out.includes(SOLO_DISCLAIMER)) {
    out += `\n\n---\n\n### 说明\n\n- ${SOLO_DISCLAIMER}\n`;
  }

  return out;
}

/** 把模型输出对齐到检查器要求：小节编号 + 逐字免责 */
function normalizeDraft(md, mode, addressing = null) {
  let out = String(md || '').trim();

  // 异性合盘的代词由引擎决定；模型常写「甲方/乙方」，这里统一替换掉
  if (mode === 'pair' && addressing?.mode === 'pronoun') {
    out = out.replace(/甲方/g, addressing.a).replace(/乙方/g, addressing.b);
    out = out.replace(/甲/g, addressing.a).replace(/乙/g, addressing.b);
  }
  const targets = mode === 'pair'
    ? ['一、一眼看懂你们', '二、你们各自的底色', '三、你们在一起，是互补还是互相消耗', '四、吸引力从哪来',
      '五、摩擦从哪来', '六、你们各自在对方身上看到什么', '七、对"亲密"的默认设定', '八、你们的人生节奏同步吗',
      '九、天然契合的地方', '十、容易起冲突的场景 + 怎么相处', '十一、说明与免责']
    : SOLO_NUMBERED;

  // 把 ## 标题按顺序对齐到目标文本（容忍模型改写编号/措辞）
  let idx = 0;
  out = out.replace(/^##\s+(.+)$/gm, (line, title) => {
    const clean = String(title).replace(/^[一二三四五六七八九十]+[、.．]\s*/, '').trim();
    while (idx < targets.length) {
      const t = targets[idx].replace(/^[一二三四五六七八九十]+[、.．]\s*/, '');
      idx++;
      if (t.startsWith(clean.slice(0, 4)) || clean.startsWith(t.slice(0, 4))) return `## ${targets[idx - 1]}`;
    }
    return line;
  });

  const disclaimer = mode === 'pair' ? PAIR_DISCLAIMER : SOLO_DISCLAIMER;
  if (mode === 'pair') {
    // 合盘必须有一节「十一、说明与免责」
    if (!/^##\s*十一、/m.test(out)) {
      out += `\n\n## 十一、说明与免责\n\n- 这份报告基于两个人的出生时间推算，出生地用于校正当地实际时间。\n- 内容描述的是相处时的结构倾向，不是判词。\n- ${disclaimer}\n`;
    } else if (!out.includes(disclaimer)) {
      out += `\n\n- ${disclaimer}\n`;
    }
  } else if (!out.includes(disclaimer)) {
    out += `\n\n---\n\n### 说明\n\n- ${disclaimer}\n`;
  }
  return out;
}

function stripFences(text) {
  const t = String(text || '').trim();
  const m = t.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/);
  return m ? m[1].trim() : t;
}

function runCheck(dir, pair) {
  return new Promise((resolve) => {
    const args = [path.join(PKG_ROOT, 'scripts', 'check.mjs'), dir];
    if (pair) args.push('--pair');
    const log = path.join(OUT_DIR, `.check-${Date.now()}-${Math.random().toString(36).slice(2)}.log`);
    const fd = fs.openSync(log, 'w');
    const child = spawn(process.execPath, args, { cwd: PKG_ROOT, stdio: ['ignore', fd, fd], windowsHide: true });
    child.on('error', () => { try { fs.closeSync(fd); } catch { /* ignore */ } resolve({ ok: false, failed: ['质检进程启动失败'] }); });
    child.on('close', (code) => {
      try { fs.closeSync(fd); } catch { /* ignore */ }
      let out = '';
      try { out = fs.readFileSync(log, 'utf8'); fs.unlinkSync(log); } catch { /* ignore */ }
      const failed = out.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('✗'));
      resolve({ ok: code === 0 && !failed.length, failed, raw: out });
    });
  });
}

async function streamToText(llm, options) {
  let text = '';
  for await (const chunk of llm.stream(options)) {
    if (chunk.type === 'text-delta') text += chunk.text;
    else if (chunk.type === 'finish' && chunk.reason?.kind === 'error') {
      throw Object.assign(new Error(chunk.reason.failure?.message || '模型调用失败'), { code: 'LLM_FAILED' });
    } else if (chunk.type === 'finish' && chunk.reason?.kind === 'aborted') {
      throw Object.assign(new Error('模型调用被取消'), { code: 'LLM_ABORTED' });
    }
  }
  return text;
}

/** 生成一份正文；mode = 'solo' | 'pair' */
export async function draftOnce({ llm, selection, dir, facts, pairFacts, mode, part = null, prevTail = '' }) {
  const promptPath = path.join(PKG_ROOT, 'prompts', mode === 'pair' ? 'report_prompt_pair_plain.md' : 'report_prompt_plain.md');
  const system = fs.readFileSync(promptPath, 'utf8');

  const readBrief = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
  // pair.json 已含两人盘面摘要与交叉结论，足够写合盘；单人用 brief.json（约 8KB）
  const payload = mode === 'pair'
    ? { 交叉结果: pairFacts }
    : { 事实层: readBrief(path.join(dir, 'brief.json')) || facts };

  const HEADINGS = mode === 'pair'
    ? ['一、一眼看懂你们', '二、你们各自的底色', '三、你们在一起，是互补还是互相消耗', '四、吸引力从哪来',
      '五、摩擦从哪来', '六、你们各自在对方身上看到什么', '七、对"亲密"的默认设定', '八、你们的人生节奏同步吗',
      '九、天然契合的地方', '十、容易起冲突的场景 + 怎么相处', '十一、说明与免责']
    : ['一、先说结论', '二、你这个人', '三、强项和短板', '四、工作怎么选更省力', '五、钱的事',
      '六、感情和家庭', '七、身体要留意的', '八、人生节奏', '九、未来十年，哪几年顺', '十、三条最实用的建议'];

  const DISCLAIMER = mode === 'pair'
    ? '本双人八字合盘仅为传统民俗文化研究参考，缘分、感情走向核心取决于两个人的沟通、包容、责任与现实条件，本内容不适合作为是否交往、结婚、分手的决策依据。请勿迷信。'
    : '本内容仅为传统民俗文化研究参考，不代表人生定论，不构成择业、婚恋、投资、医疗等决策依据。机缘趋势仅为环境倾向，个人选择、努力与现实环境才是主导，请理性看待，切勿迷信。';

  const user = [
    '下面是排盘引擎给出的事实层，请据此撰写报告正文。',
    '硬性要求：',
    '1. 结论与数字全部取自事实层，不要自行推算或改写；',
    '2. 输出纯 Markdown，从一级标题开始，不要代码块包裹；',
    '3. 小节标题必须逐字使用下列文本（含中文序号），顺序不变：',
    ...(part ? part.headings : HEADINGS).map((h) => `   ## ${h}`),
    '4. 文末必须原样包含这一句免责声明（一个字都不能改）：',
    `   ${DISCLAIMER}`,
    part ? `5. ${part.note}` : '',
    prevTail ? `6. 上一段结尾（接着写，不要重复）：\n${prevTail}` : '',
    '',
    '事实层：',
    '```json',
    JSON.stringify(payload, null, 1).slice(0, 22000),
    '```',
  ].join('\n');

  const text = await streamToText(llm, {
    provider: selection.provider,
    model: selection.model,
    ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}),
    system,
    messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
    maxTokens: 8000,
    temperature: 0.6,
  });

  let md = normalizeDraft(stripFences(text), mode, pairFacts?.addressing || null);
  if (mode === 'pair' && !part && pairFacts?.claimKeys?.length) {
    // 交叉结论的可回溯标注由代码补齐：模型不认这种机器标记
    const lines = pairFacts.claimKeys.map((k) => `<!-- claim: ${k} -->`).join('\n');
    md += `\n\n<!-- 交叉结论索引（由插件写入，仅供质检回溯） -->\n${lines}\n`;
  }
  fs.writeFileSync(path.join(dir, 'draft_raw.md'), String(text || '').slice(0, 20000), 'utf8');
  if (!md || md.length < 300) throw Object.assign(new Error(`模型输出过短（${md.length} 字）`), { code: 'LLM_EMPTY' });
  // 返回文本、不写盘：调用方决定落哪个文件，避免两段生成互相覆盖
  return md;
}

/** 自动撰写 + 质检重试 + 收尾；返回最终结果 */
export async function autoDeliver({ llm, selection, reportId, pairId = null, mode }) {
  const dir = await resolveDir(reportId, pairId, mode);
  if (!dir) return { ok: false, code: 'NOT_FOUND', message: '记录不存在' };

  let facts = null, pairFacts = null;
  if (mode === 'solo') {
    facts = JSON.parse(fs.readFileSync(path.join(dir, 'facts.json'), 'utf8'));
  } else {
    pairFacts = JSON.parse(fs.readFileSync(path.join(dir, 'pair.json'), 'utf8'));
    const a = pairFacts.a?.factsPath, b = pairFacts.b?.factsPath;
    facts = {
      a: a && fs.existsSync(path.resolve(dir, a)) ? JSON.parse(fs.readFileSync(path.resolve(dir, a), 'utf8')) : pairFacts.a,
      b: b && fs.existsSync(path.resolve(dir, b)) ? JSON.parse(fs.readFileSync(path.resolve(dir, b), 'utf8')) : pairFacts.b,
    };
  }

  const corrections = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      if (corrections.length) {
        const note = path.join(dir, 'draft_corrections.md');
        fs.writeFileSync(note, `上一版未通过的检查项：\n${corrections.join('\n')}\n`, 'utf8');
      }
      if (mode === 'pair') {
        // 合盘内容量大：分两段生成，避免被输出上限截断
        const PART1 = ['一、一眼看懂你们', '二、你们各自的底色', '三、你们在一起，是互补还是互相消耗',
          '四、吸引力从哪来', '五、摩擦从哪来', '六、你们各自在对方身上看到什么'];
        const PART2 = ['七、对"亲密"的默认设定', '八、你们的人生节奏同步吗', '九、天然契合的地方',
          '十、容易起冲突的场景 + 怎么相处'];
        // 两段互不依赖（都拿到完整 pair.json），并行发出去，省掉一半等待
        const [part1, part2] = await Promise.all([
          draftOnce({ llm, selection, dir, facts, pairFacts, mode,
            part: { headings: PART1, note: '本次只写第一到第六节，写完立即停止。' } }),
          draftOnce({ llm, selection, dir, facts, pairFacts, mode,
            part: { headings: PART2, note: '本次只写第七到第十节，不要写前面内容，也不要在末尾写免责声明。' } }),
        ]);
        let merged = part1.trim() + '\n\n' + part2.trim();
        if (pairFacts?.claimKeys?.length) {
          merged += '\n\n<!-- 交叉结论索引（由插件写入，仅供质检回溯） -->\n'
            + pairFacts.claimKeys.map((k) => `<!-- claim: ${k} -->`).join('\n') + '\n';
        }
        fs.writeFileSync(path.join(dir, 'report.pair.md'), finalClean(merged, mode, pairFacts?.addressing, pairFacts?.claimKeys), 'utf8');
      } else {
        const soloMd = await draftOnce({ llm, selection, dir, facts, pairFacts, mode });
        fs.writeFileSync(path.join(dir, 'report.plain.md'), finalClean(soloMd, mode, pairFacts?.addressing), 'utf8');
      }
      const aud = await runCheck(dir, mode === 'pair');
      if (aud.ok) break;
      corrections.length = 0;
      corrections.push(...aud.failed.slice(0, 8));
      if (attempt === 2) {
        await store.addAlert({
          report_id: reportId,
          level: 'error',
          code: 'AUTO_DRAFT_FAILED',
          message: '自动撰写两次仍未过质检：' + corrections.join('；').slice(0, 500),
        });
        return { ok: false, code: 'AUTO_DRAFT_FAILED', message: '自动撰写两次仍未过质检', corrections };
      }
    } catch (e) {
      await store.addAlert({ report_id: reportId, level: 'error', code: e.code || 'LLM_FAILED', message: e.message });
      return { ok: false, code: e.code || 'LLM_FAILED', message: e.message };
    }
  }

  return mode === 'pair' ? finishPair(pairId) : finishReport(reportId);
}

async function resolveDir(reportId, pairId, mode) {
  if (mode === 'pair') {
    const pr = store.getPair(pairId);
    return pr ? path.join(OUT_DIR, pr.slug) : null;
  }
  const rep = store.getReport(reportId);
  return rep ? path.join(OUT_DIR, rep.slug) : null;
}

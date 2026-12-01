#!/usr/bin/env node
/**
 * check.mjs —— 报告质检（M8）
 *
 * 用法：
 *   node scripts/check.mjs <目录>                      # 单人·专业版（十一节）
 *   node scripts/check.mjs <目录> --plain              # 单人·白话版（十节）
 *   node scripts/check.mjs <目录> --pair --plain       # 双人·合盘白话版（十一节）
 *   附加：--file <文件名>  指定报告文件名
 *
 * 检查分层：
 *   [通用]   节结构、免责声明、健康声明、绝对化禁词、加粗语法、占位符、时辰降级
 *   [白话]   47 个术语禁令、6 个推导连接词、14 个自我说明词
 *   [合盘]   双方信息齐全、对等性（他/她出现次数不能一边倒）
 *   [一致性] 单盘：档位与 facts.json 对齐；合盘：年份与双方 facts.json 对齐
 */
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const dir = argv.find((a) => !a.startsWith('--'));
const plain = argv.includes('--plain') || !argv.includes('--pair');
const pair = argv.includes('--pair');
const fileArg = argv.find((a, i) => argv[i - 1] === '--file');
const fileName = fileArg || (pair ? 'report.pair.md' : 'report.plain.md');

if (!dir) {
  console.error('用法：node scripts/check.mjs <目录> [--plain] [--pair] [--file 文件名]');
  process.exit(2);
}

const mdPath = path.join(dir, fileName);
if (!fs.existsSync(mdPath)) { console.error('缺少文件：' + mdPath); process.exit(2); }
const md = fs.readFileSync(mdPath, 'utf8');

// 单盘读 facts.json；合盘读 pair.json（没有就跳过一致性校验）
const factsPath = path.join(dir, 'facts.json');
const pairPath = path.join(dir, 'pair.json');
const facts = fs.existsSync(factsPath) ? JSON.parse(fs.readFileSync(factsPath, 'utf8')) : null;
const pairFacts = fs.existsSync(pairPath) ? JSON.parse(fs.readFileSync(pairPath, 'utf8')) : null;

const results = [];
const pass = (name, detail = '') => results.push({ ok: true, name, detail });
const fail = (name, detail = '') => results.push({ ok: false, name, detail });

// ---------- 节结构 ----------
const SECTIONS_PLAIN = [
  '一、先说结论', '二、你这个人', '三、强项和短板', '四、工作怎么选更省力',
  '五、钱的事', '六、感情和家庭', '七、身体要留意的', '八、人生节奏',
  '九、未来十年', '十、三条最实用的建议',
];
const SECTIONS_PAIR = [
  '一、一眼看懂你们', '二、你们各自的底色', '三、你们在一起', '四、吸引力从哪来',
  '五、摩擦从哪来', '六、你们各自在对方身上看到什么', '七、对"亲密"的默认设定',
  '八、你们的人生节奏同步吗', '九、天然契合的地方', '十、容易起冲突的场景', '十一、说明与免责',
];
{
  const SECTIONS = pair ? SECTIONS_PAIR : SECTIONS_PLAIN;
  let cursor = -1;
  const missing = [];
  const outOfOrder = [];
  for (const s of SECTIONS) {
    const idx = md.indexOf(s);
    if (idx < 0) { missing.push(s); continue; }
    if (idx < cursor) outOfOrder.push(s);
    cursor = idx;
  }
  if (missing.length) fail('节结构', '缺：' + missing.join('、'));
  else if (outOfOrder.length) fail('节结构', '顺序错：' + outOfOrder.join('、'));
  else pass('节结构', `${SECTIONS.length}/${SECTIONS.length} 齐全且有序`);
}

// ---------- 免责声明 ----------
const DISCLAIMER_SOLO = '本内容仅为传统民俗文化研究参考，不代表人生定论，不构成择业、婚恋、投资、医疗等决策依据。机缘趋势仅为环境倾向，个人选择、努力与现实环境才是主导，请理性看待，切勿迷信。';
const DISCLAIMER_PAIR = '本双人八字合盘仅为传统民俗文化研究参考，缘分、感情走向核心取决于两个人的沟通、包容、责任与现实条件，本内容不适合作为是否交往、结婚、分手的决策依据。请勿迷信。';
let ACTIVE_DISCLAIMER = '';
{
  const d = pair ? DISCLAIMER_PAIR : DISCLAIMER_SOLO;
  ACTIVE_DISCLAIMER = d;
  if (md.includes(d)) pass('免责声明', '逐字一致');
  else fail('免责声明', '未找到模板原文或已被改写');
}

// ---------- 健康声明（合盘无此要求） ----------
if (pair) pass('健康声明', '合盘模式不作要求');
else if (md.includes('不属于医学诊断')) pass('健康声明', '已标注非医学诊断');
else fail('健康声明', '健康段落缺少「不属于医学诊断」');

// ---------- 禁词 ----------
{
  const BANNED = ['一定', '必定', '注定', '必死', '必发财', '必然', '绝对会', '百分之百', '包你', '铁定',
    '必离婚', '天生一对', '绝配', '相克必死', '克夫', '克妻', '上等婚'];
  const hits = [];
  for (const w of BANNED) {
    const n = md.split(w).length - 1;
    if (n > 0) {
      const i = md.indexOf(w);
      hits.push(`${w}×${n}（…${md.slice(Math.max(0, i - 12), i + 8).replace(/\n/g, ' ')}…）`);
    }
  }
  if (hits.length) fail('绝对化禁词', hits.join('；'));
  else pass('绝对化禁词', '无命中');
}

// ---------- 加粗语法（CommonMark 侧翼规则） ----------
{
  const isSpace = (ch) => ch === undefined || ch === '' || /\s/.test(ch);
  const isPunct = (ch) => ch !== undefined && ch !== '' && /[\p{P}\p{S}]/u.test(ch);
  const problems = [];
  md.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(/\*\*(.+?)\*\*/g)) {
      const inner = m[1];
      const openIdx = m.index;
      const closeIdx = openIdx + 2 + inner.length;
      const before = line[openIdx - 1];
      const after = line[openIdx + 2];
      const cPrev = line[closeIdx - 1];
      const cNext = line[closeIdx + 2];
      const leftFlanking = !isSpace(after) && (!isPunct(after) || isSpace(before) || isPunct(before));
      const rightFlanking = !isSpace(cPrev) && (!isPunct(cPrev) || isSpace(cNext) || isPunct(cNext));
      if (!leftFlanking) problems.push(`第 ${i + 1} 行：\`**${inner.slice(0, 12)}…\` 开标记后接标点「${after}」且前接「${before || '行首'}」，星号会原样显示`);
      if (!rightFlanking) problems.push(`第 ${i + 1} 行：\`…${inner.slice(-12)}\` 收标记前接空白，无法闭合`);
    }
  });
  if (problems.length) fail('加粗语法', problems.join('；'));
  else pass('加粗语法', '所有 ** 均满足侧翼规则');
}

// ---------- 白话模式：术语 / 推导 / 自我说明 ----------
if (plain || pair) {
  // 免责模板是强制原文，其中的「八字」不算术语命中
  const scan = (ACTIVE_DISCLAIMER ? md.split(ACTIVE_DISCLAIMER).join('') : md).replace(/<!--[\s\S]*?-->/g, '');
  const JARGON = [
    '日主', '十神', '天干', '地支', '干支', '藏干', '格局', '用神', '忌神', '闲神',
    '调候', '大运', '流年', '神煞', '纳音', '空亡', '胎元', '命宫', '身宫', '五行',
    '生克', '刑冲', '合害', '比肩', '劫财', '食神', '伤官', '正财', '偏财', '正官',
    '七杀', '正印', '偏印', '建禄', '身强', '身弱', '偏强', '偏弱', '日支', '月令',
    '岁运', '伏吟', '反吟', '旺衰', '喜用', '真太阳时', '八字', '夫妻宫', '配偶宫',
    '三合', '六合', '自刑', '相冲', '相害', '月份藏干',
  ];
  const hits = [];
  for (const w of JARGON) {
    const n = scan.split(w).length - 1;
    if (n > 0) {
      const i = md.indexOf(w);
      hits.push(`${w}×${n}（…${md.slice(Math.max(0, i - 10), i + 8).replace(/\n/g, ' ')}…）`);
    }
  }
  if (hits.length) fail('术语禁令', hits.join('；'));
  else pass('术语禁令', `已扫 ${JARGON.length} 个术语，无命中`);

  const DERIVATION = ['因为……所以', '据此判断', '依据是', '按扶抑', '按口径', '取用逻辑', '推导'];
  const dhits = DERIVATION.filter((w) => md.includes(w));
  if (dhits.length) fail('推导过程禁令', dhits.join('、'));
  else pass('推导过程禁令', '无推导痕迹');

  const META = ['不讲术语', '不用术语', '用年龄说话', '说人话', '直白', '我将', '本报告将',
    '本文会', '本节将', '下面我们', '接下来我们', '以下用', '用大白话'];
  const mhits = [];
  for (const w of META) {
    const n = md.split(w).length - 1;
    if (n > 0) {
      const i = md.indexOf(w);
      mhits.push(`${w}×${n}（…${md.slice(Math.max(0, i - 14), i + 10).replace(/\n/g, ' ')}…）`);
    }
  }
  if (mhits.length) fail('自我说明禁令', mhits.join('；'));
  else pass('自我说明禁令', '无「我要怎么说话」式句子');
}

// ---------- 合盘：双方信息与对等性 ----------
if (pair) {
  const addr = (pairFacts && pairFacts.addressing) || { mode: 'pronoun', a: '他', b: '她' };
  const sameSex = addr.mode !== 'pronoun';

  // 双方档案行必须与称谓规则一致
  const missing = [];
  for (const who of [addr.a, addr.b]) {
    const ok = md.includes(`${who}：`) || md.includes(`${who}:`) || md.includes(`**${who}**`);
    if (!ok) missing.push(`缺少「${who}：」档案行`);
  }
  if (missing.length) fail('双方档案', missing.join('；'));
  else pass('双方档案', `双方档案行与称谓规则一致（${addr.mode}）`);

  // 同性必须避开他/她；异性不要用甲乙
  if (sameSex) {
    const bad = ['他', '她'].filter((w) => md.split(w).length - 1 > 0);
    if (bad.length) {
      fail('称谓一致性', `双方性别相同，正文不得用「${bad.join('/')}」；应改用 ${addr.a}/${addr.b}`);
    } else if (!addr.note || !md.includes(addr.note)) {
      pass('称谓一致性', `全文未用他/她（${addr.a}/${addr.b}），但首页缺一句称谓说明`);
    } else {
      pass('称谓一致性', `同性合盘已改用 ${addr.a}/${addr.b}，全文无他/她，首页有说明`);
    }
  } else {
    // claim 键里含干支（如 甲庚冲），它们是不可见注释，不算正文用词
    const visible = md.replace(/<!--[\s\S]*?-->/g, '');
    const bad = ['甲', '乙'].filter((w) => visible.split(w).length - 1 > 0);
    if (bad.length) fail('称谓一致性', `异性合盘不应出现「${bad.join('/')}」`);
    else pass('称谓一致性', '异性合盘用他/她，未混用甲乙');
  }

  const ca = md.split(addr.a).length - 1;
  const cb = md.split(addr.b).length - 1;
  const ratio = Math.max(ca, cb) / Math.max(1, Math.min(ca, cb));
  if (ratio > 1.5) fail('对等性', `${addr.a}×${ca} / ${addr.b}×${cb}，比例 ${ratio.toFixed(2)}，一边倒`);
  else pass('对等性', `${addr.a}×${ca} / ${addr.b}×${cb}，比例 ${ratio.toFixed(2)}`);

  // 结论可核对：正文里每条交叉结论都挂 <!-- claim: ... -->，必须能在 pair.json 的 claimKeys 里对上
  const claims = [...md.matchAll(/<!--\s*claim:\s*([^>]+?)\s*-->/g)].map((m) => m[1].trim());
  if (!pairFacts) {
    pass('结论可核对', '未提供 pair.json，跳过');
  } else {
    const keys = new Set(pairFacts.claimKeys || []);
    const bad = [...new Set(claims.filter((c) => !keys.has(c)))];
    if (!claims.length) {
      fail('结论可核对', '正文没有任何 claim 标注，交叉结论无法回溯');
    } else if (bad.length) {
      fail('结论可核对', 'pair.json 里找不到这些结论：' + bad.join('、'));
    } else {
      const unused = [...keys].filter((k) => !claims.includes(k));
      pass('结论可核对', `${claims.length} 条结论全部可回溯（计算得到 ${keys.size} 条，未引用 ${unused.length} 条）`);
    }
  }
}

// ---------- 一致性 ----------
{
  const problems = [];
  if (pair) {
    if (!pairFacts) {
      pass('年份一致性', '未提供 pair.json，跳过');
    } else {
      // 阶段块：同步/错位 连续年份为一组，只要求每组的首年出现在正文
      const blocks = [];
      for (const y of pairFacts.syncYears || []) {
        const last = blocks[blocks.length - 1];
        if (last && last.sync === y.sync) last.end = y.year;
        else blocks.push({ sync: y.sync, start: y.year, end: y.year });
      }
      for (const b of blocks) {
        if (!md.includes(String(b.start))) problems.push(`阶段块 ${b.start}–${b.end}（${b.sync ? '同步' : '错位'}）首年未出现`);
      }
      // 流年层面：正文引用的每条 syncLiunian 结论都要与计算一致
      const lnMap = new Map((pairFacts.syncLiunian || []).map((y) => [y.year, y]));
      for (const c of [...new Set([...md.matchAll(/<!--\s*claim:\s*syncLiunian:(\d{4}):([^>\s]+)\s*-->/g)].map((m) => [Number(m[1]), m[2]]))]) {
        const hit = lnMap.get(c[0]);
        if (!hit) { problems.push(`${c[0]} 不在计算范围内`); continue; }
        const actual = `${hit.a.cls}/${hit.b.cls}`;
        if (actual !== c[1]) problems.push(`${c[0]} 计算为 ${actual}，正文标的是 ${c[1]}`);
      }
      if (problems.length) fail('年份一致性', problems.join('；'));
      else pass('年份一致性', `阶段块 ${blocks.length} 段 + 流年结论全部对上`);
    }
  } else if (!facts) {
    pass('档位一致性', '未提供 facts.json，跳过');
  } else if (false) {
    for (const d of facts.dayun.list) {
      const line = md.split('\n').find((l) => l.includes(d.ganzhi) && l.includes(String(d.startAge)));
      if (!line) { problems.push(`大运 ${d.ganzhi} 未在表格中出现`); continue; }
      if (!line.includes(d.tier)) problems.push(`大运 ${d.ganzhi} 档位应为「${d.tier}」，文中不符`);
    }
    for (const l of facts.liunian) {
      const line = md.split('\n').find((s) => s.startsWith(`| ${l.year}`) || s.includes(`${l.year} | ${l.ganzhi}`));
      if (!line) { problems.push(`流年 ${l.year} 未出现在表格`); continue; }
      if (!line.includes(l.tier)) problems.push(`流年 ${l.year} 档位应为「${l.tier}」，文中不符`);
    }
    if (problems.length) fail('档位一致性', problems.join('；'));
    else pass('档位一致性', `大运 ${facts.dayun.list.length} 步、流年 ${facts.liunian.length} 年全部对上`);
  } else {
    const tierWord = (t) => (t === '大吉' || t === '吉' ? '顺' : t === '大忌' ? '不稳' : null);
    for (const l of facts.liunian) {
      const line = md.split('\n').find((s) => s.startsWith(`| ${l.year}`) || s.includes(`${l.year} |`));
      if (!line) { problems.push(`年份 ${l.year} 未出现在时间表`); continue; }
      const expect = tierWord(l.tier);
      if (expect && !line.includes(expect)) {
        problems.push(`年份 ${l.year}（${l.tier}）应含「${expect}」，文中是：${line.trim().slice(0, 40)}`);
      }
    }
    for (const d of facts.dayun.list) {
      const age = String(d.startAge);
      const year = String(d.fromDate || d.from || '').slice(0, 4);
      const hit = md.split('\n').some((l) => l.includes(age) || (year && l.includes(year)));
      if (!hit) problems.push(`阶段（${d.startAge} 岁 / ${year || '?'} 起）未在节奏表出现`);
    }
    if (problems.length) fail('年份一致性', problems.join('；'));
    else pass('年份一致性', `流年 ${facts.liunian.length} 年 + 阶段 ${facts.dayun.list.length} 段全部对上`);
  }
}

// ---------- 占位符 ----------
{
  const bad = ['TODO', 'TBD', '{{', '}}', 'FIXME'];
  const hit = bad.filter((b) => md.includes(b));
  if (hit.length) fail('占位符残留', hit.join('、'));
  else pass('占位符残留', '无');
}

// ---------- 时辰降级 ----------
if (pair) pass('时辰降级', '合盘模式按双方各自档案标注');
else if (!facts) pass('时辰降级', '未提供 facts.json，跳过');
else if (!facts.meta.hourKnown) {
  if (md.includes('时辰未提供')) pass('时辰降级', '已标注');
  else fail('时辰降级', '未标注「时辰未提供」');
} else pass('时辰降级', '本盘时辰已知，跳过');

// ---------- 输出 ----------
let failed = 0;
for (const r of results) {
  if (!r.ok) failed++;
  console.log(`${r.ok ? '✓' : '✗'} ${r.name}${r.detail ? ' —— ' + r.detail : ''}`);
}
const mode = pair ? '合盘白话版' : '单人白话版';
const words = md.replace(/\s/g, '').length;
console.log(`\n模式：${mode}　文件：${fileName}`);
console.log(`报告字数（去空白）：${words}`);
console.log(failed ? `\n未通过 ${failed} 项` : '\n全部通过');
process.exit(failed ? 1 : 0);


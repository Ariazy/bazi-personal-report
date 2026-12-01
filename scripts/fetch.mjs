#!/usr/bin/env node
/**
 * fetch.mjs —— 个人八字盘报告：事实层
 *
 * 用法：
 *   node fetch.mjs --datetime 1995-08-17T14:30 --gender male --address 杭州 \
 *                  --name 张三 --out out/1995-08-17-male-hangzhou
 *
 * 可选：
 *   --hour-unknown        出生时刻未知（只排三柱）
 *   --true-solar false    关闭真太阳时
 *   --as-of 2026-12-01    流年起点（默认今天）
 *
 * 输出：
 *   <out>/facts.json   结构化命盘事实（给渲染层/校验层用，单一数据源）
 *   <out>/brief.json   精简事实摘要（给 LLM 写正文用，约 6–8KB）
 *
 * 说明：排盘全部来自本地 dsh-metaphysics 引擎（compute()），本脚本不做任何命理判断，
 * 只做「取数 + 裁剪 + 命名」。任何结论性文字都来自引擎字段，不做二次推断。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOCAL_ENGINE = path.resolve(HERE, '../vendor/node_modules/dsh-metaphysics/engine');

const ENGINE_CANDIDATES = [
  process.env.BAZI_ENGINE_DIR,
  LOCAL_ENGINE,
  process.env.DSH_PROFILE_DIR && `${process.env.DSH_PROFILE_DIR}/node_modules/dsh-metaphysics/engine`,
  '~/.dsh/profiles/desktop/node_modules/dsh-metaphysics/engine',
  '~/.dsh/profiles/web/node_modules/dsh-metaphysics/engine',
  '~/.dsh/node_modules/dsh-metaphysics/engine',
].filter(Boolean);

function resolveEngineDir() {
  const home = process.env.USERPROFILE || process.env.HOME || '';
  for (const raw of ENGINE_CANDIDATES) {
    const dir = raw.replace(/^~/, home);
    if (fs.existsSync(path.join(dir, 'index.js'))) return dir;
  }
  return null;
}

const ENGINE_DIR = resolveEngineDir();
if (!ENGINE_DIR) {
  console.error([
    '找不到排盘引擎（dsh-metaphysics）。',
    '它需要先安装到当前 DSH profile，或通过环境变量指定：',
    '  PowerShell:  $env:BAZI_ENGINE_DIR="C:\\path\\to\\dsh-metaphysics\\engine"',
    `已尝试：${ENGINE_CANDIDATES.join('  |  ')}`,
  ].join('\n'));
  process.exit(4);
}


// ---------- 参数解析 ----------
function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[key] = true;
    else { out[key] = next; i++; }
  }
  return out;
}

const args = parseArgs(process.argv);
if (!args.datetime || !args.gender) {
  console.error('缺少必要参数：--datetime 1995-08-17T14:30 --gender male|female [--address 杭州]');
  process.exit(2);
}

const gender = String(args.gender).toLowerCase();
if (!['male', 'female'].includes(gender)) {
  console.error('--gender 只接受 male / female');
  process.exit(2);
}

const input = {
  system: 'bazi',
  datetime: String(args.datetime),
  gender,
  address: args.address ? String(args.address) : undefined,
  hourUnknown: args['hour-unknown'] === true,
  trueSolar: args['true-solar'] === undefined ? true : String(args['true-solar']) !== 'false',
  asOf: args['as-of'] ? String(args['as-of']) : undefined,
  withInterpret: true,
  detail: 'lean',
};

// ---------- 调用引擎 ----------
const { compute } = await import(pathToFileURL(path.join(ENGINE_DIR, 'index.js')).href);
const { solarToLunar } = await import(pathToFileURL(path.join(ENGINE_DIR, 'lunar.js')).href);

const chart = compute(input);
if (chart && chart.system !== 'bazi') {
  console.error('引擎返回的不是 bazi 盘：', chart && chart.system);
  process.exit(3);
}

// ---------- 农历 ----------
const CN_MONTH = { 1: '正月', 2: '二月', 3: '三月', 4: '四月', 5: '五月', 6: '六月', 7: '七月', 8: '八月', 9: '九月', 10: '十月', 11: '十一月', 12: '十二月' };
const GAN = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'];
const ZHI = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
function lunarYearGanzhi(y) {
  const n = ((y - 1984) % 60 + 60) % 60;
  return GAN[n % 10] + ZHI[n % 12];
}
function CN_DAY(d) {
  const ten = ['初', '十', '廿', '三'];
  if (d === 10) return '初十';
  if (d === 20) return '二十';
  if (d === 30) return '三十';
  const k = Math.floor(d / 10);
  const u = d % 10;
  const uu = { 1: '一', 2: '二', 3: '三', 4: '四', 5: '五', 6: '六', 7: '七', 8: '八', 9: '九' }[u];
  return (ten[k] || '') + uu;
}

const civil = chart.input.civil;
let lunarText = '';
try {
  const l = solarToLunar(civil.year, civil.month, civil.day);
  // 引擎 lunar.js 的 year 字段是「农历年-1」，真正的农历年用 lunarYear
  const ly = l.lunarYear ?? l.year;
  const lm = l.lunarMonth ?? l.month;
  const ld = l.lunarDay ?? l.day;
  const leap = l.isLeap ?? l.leap;
  if (ly && lm && ld) {
    lunarText = `农历${lunarYearGanzhi(ly)}年（${ly}）${leap ? '闰' : ''}${CN_MONTH[lm] || lm + '月'}${CN_DAY(ld)}`;
  } else {
    lunarText = JSON.stringify(l);
  }
} catch (e) {
  lunarText = `（农历换算失败：${e.message}）`;
}

// ---------- 裁剪 ----------
const PILLAR_ORDER = ['year', 'month', 'day', 'hour'];
const PILLAR_LABEL = { year: '年柱', month: '月柱', day: '日柱', hour: '时柱' };

const pillars = PILLAR_ORDER
  .filter((k) => chart.pillars && chart.pillars[k])
  .map((k) => {
    const p = chart.pillars[k];
    return {
      key: k,
      label: PILLAR_LABEL[k],
      ganzhi: p.ganzhi,
      stem: p.stem,
      branch: p.branch,
      stemElement: p.stemElement,
      branchElement: p.branchElement,
      tenGod: p.stemTenGod,
      hidden: (p.hidden || []).map((h) => ({ stem: h.stem, element: h.element, tenGod: h.tenGod, role: h.role })),
      nayin: p.nayin,
      dishi: p.dishi,
      zizuo: p.zizuo,
      kongwang: p.kongwang,
      shensha: p.shensha || [],
    };
  });

const shenshaGroups = ((chart.shensha && chart.shensha.groups) || []).map((g) => ({
  cat: g.cat,
  items: (g.items || []).map((it) => ({ name: it.name, pillars: it.pillars, via: it.via })),
}));

const geju = ((chart.frame && chart.frame.geju) || []).map((g) => ({
  name: g.name, kind: g.kind, evidence: g.evidence,
}));

const yong = chart.frame.yongshen;
const dayunList = ((chart.dayun && chart.dayun.list) || []).map((d) => ({
  step: d.step,
  startAge: d.startAge,
  ganzhi: d.ganzhi,
  stemTenGod: d.stemTenGod,
  fromDate: d.fromDate,
  toDate: d.toDate,
  relations: d.relations,
  tier: d.luck && d.luck.tier,
  score: d.luck && d.luck.score,
  reasons: (d.luck && d.luck.reasons) || [],
}));

const liunian = (chart.liunian || []).map((l) => ({
  year: l.year,
  age: l.age,
  ganzhi: l.ganzhi,
  stemTenGod: l.stemTenGod,
  relations: l.relations,
  tier: l.luck && l.luck.tier,
  reasons: (l.luck && l.luck.reasons) || [],
  suiyun: ((l.suiyun && l.suiyun.signals) || []).map((s) => `${s.type}:${s.detail || ''}`),
}));

const facts = {
  generatedAt: new Date().toISOString(),
  name: args.name ? String(args.name) : null,
  meta: {
    gender,
    genderText: gender === 'male' ? '男' : '女',
    address: chart.input.address || null,
    civilText: chart.solarTime.civilText,
    trueSolarText: chart.solarTime.trueSolarText,
    trueSolarOffsetMinutes: chart.solarTime.offsetMinutes,
    trueSolarNote: chart.solarTime.note,
    lunarText,
    lateZi: chart.input.lateZi,
    dst: chart.input.dst,
    jieqi: chart.jieqi,
    dayMaster: chart.dayMaster,
    kongwang: chart.kongwang,
    palaces: chart.palaces,
    handle: chart.handle,
    shortId: chart.shortId,
    hourKnown: !input.hourUnknown,
  },
  pillars,
  wuxing: chart.wuxing,
  strength: {
    level: chart.strength.level,
    score: chart.strength.score,
    basis: chart.strength.basis,
    detail: chart.strength.detail,
    parts: chart.strength.parts,
  },
  geju,
  primaryGeju: chart.frame.primaryName,
  yongshen: {
    method: yong.method,
    favor: yong.favor,
    avoid: yong.avoid,
    neutral: yong.neutral,
    favorRoles: yong.favorRoles,
    avoidRoles: yong.avoidRoles,
    neutralRoles: yong.neutralRoles,
    favorTenGods: yong.favorTenGods,
    avoidTenGods: yong.avoidTenGods,
    detail: yong.detail,
    tiaohou: { kind: yong.tiaohou && yong.tiaohou.kind, narration: yong.tiaohou && yong.tiaohou.narration, text: yong.tiaohou && yong.tiaohou.text },
    qiongtong: yong.qt ? { label: yong.qt.label, yong: yong.qt.yong, quote: yong.qt.quote } : null,
    alignment: yong.alignment,
  },
  godStats: chart.frame.godStats,
  caiKu: chart.frame.caiKu,
  bingyao: chart.frame.bingyao,
  xianshen: chart.frame.xianshen,
  balance: chart.frame.balance,
  relations: {
    stems: chart.relations.stems,
    branches: chart.relations.branches,
    anhe: chart.relations.anhe,
    hehuaText: chart.relations.hehua && chart.relations.hehua.text,
  },
  dayun: {
    direction: chart.dayun.direction,
    rule: chart.dayun.rule,
    startAge: chart.dayun.startAge,
    startAgeExact: chart.dayun.startAgeExact,
    jiaoAt: chart.dayun.jiao && chart.dayun.jiao.at,
    list: dayunList,
  },
  liunian,
  shensha: { groups: shenshaGroups, count: chart.shensha && chart.shensha.count },
  // 引擎自带的解读材料（只做参考素材，正文由 LLM 按报告 prompt 重写）
  engineDimensions: ((chart.interpret && chart.interpret.dimensions) || []).map((d) => ({
    label: d.label, text: d.text, advice: d.advice, evidence: d.evidence,
  })),
  disclaimer: (chart.interpret && chart.interpret.disclaimer) || null,
  limits: (chart.interpret && chart.interpret.limits) || null,
};

// ---------- 输出 ----------
const outDir = path.resolve(args.out || `out/${slug(args)}`);
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'facts.json'), JSON.stringify(facts, null, 1), 'utf8');

// ---------- 登记本地编号映射（短 ID，不含出生信息） ----------
const shortId = registerIndex(facts, outDir);

const brief = buildBrief(facts);
fs.writeFileSync(path.join(outDir, 'brief.json'), JSON.stringify(brief, null, 1), 'utf8');

console.log(`facts  -> ${path.join(outDir, 'facts.json')}`);
console.log(`brief  -> ${path.join(outDir, 'brief.json')}  (${JSON.stringify(brief).length} 字符)`);
console.log(`四柱   : ${pillars.map((p) => p.ganzhi).join(' ')}`);
console.log(`农历   : ${lunarText}`);
console.log(`编号   : ${shortId}   （追问时凭此编号，不用重报出生信息）`);

/** 把短 ID → 出生信息/句柄的映射写进本地索引；短 ID 本身不含任何出生信息 */
function registerIndex(f, dir) {
  const dataDir = path.resolve(HERE, '../data');
  fs.mkdirSync(dataDir, { recursive: true });
  const indexPath = path.join(dataDir, 'index.json');
  const projectRoot = path.resolve(HERE, '..');

  let index = { version: 1, entries: {} };
  if (fs.existsSync(indexPath)) {
    try { index = JSON.parse(fs.readFileSync(indexPath, 'utf8')); } catch { /* 损坏则重建 */ }
    if (!index.entries) index.entries = {};
  }

  // 优先用引擎短 ID（纯指纹，不含出生信息）；缺失时用句柄哈希生成
  let id = f.meta.shortId;
  if (!id) {
    const h = crypto.createHash('sha256').update(String(f.meta.handle)).digest('hex').slice(0, 8).toUpperCase();
    id = `LY-${h}`;
  }
  // 撞号则加后缀（同一句柄重复运行会命中同一 ID，保持幂等）
  const existing = index.entries[id];
  if (existing && existing.handle !== f.meta.handle) {
    let n = 2;
    while (index.entries[`${id}-${n}`] && index.entries[`${id}-${n}`].handle !== f.meta.handle) n++;
    id = `${id}-${n}`;
  }

  index.entries[id] = {
    handle: f.meta.handle,
    dir: path.relative(projectRoot, dir).replace(/\\/g, '/'),
    name: f.name || null,
    civil: f.meta.civilText,
    gender: f.meta.genderText,
    address: f.meta.address,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(indexPath, JSON.stringify(index, null, 1), 'utf8');
  return id;
}

function slug(a) {
  const t = String(a.datetime).replace(/[:T]/g, '-').slice(0, 16);
  return `${t}-${a.gender}${a.address ? '-' + a.address : ''}`;
}

/** brief：给 LLM 的最小充分事实集，去掉一切校验用但写作不需要的字段 */
function buildBrief(f) {
  return {
    meta: {
      name: f.name, gender: f.meta.genderText, address: f.meta.address,
      civil: f.meta.civilText, trueSolar: f.meta.trueSolarText,
      trueSolarNote: f.meta.trueSolarNote, lunar: f.meta.lunarText,
      jieqiPrev: f.meta.jieqi && `${f.meta.jieqi.previous.name} ${f.meta.jieqi.previous.time}`,
      jieqiNext: f.meta.jieqi && `${f.meta.jieqi.next.name} ${f.meta.jieqi.next.time}`,
      hourKnown: f.meta.hourKnown,
      handle: f.meta.handle,
    },
    pillars: f.pillars.map((p) => ({
      label: p.label, ganzhi: p.ganzhi, tenGod: p.tenGod,
      stemElement: p.stemElement, branchElement: p.branchElement,
      hidden: p.hidden.map((h) => `${h.stem}(${h.tenGod})`),
      nayin: p.nayin, dishi: p.dishi, zizuo: p.zizuo,
      shensha: p.shensha,
    })),
    dayMaster: `${f.meta.dayMaster.stem}${f.meta.dayMaster.element}（${f.meta.dayMaster.yinYang}）`,
    yangWeak: { level: f.strength.level, score: f.strength.score, basis: f.strength.basis, detail: f.strength.detail },
    geju: f.geju.map((g) => `${g.name}（${g.kind}：${g.evidence}）`),
    yongshen: {
      method: f.yongshen.method,
      favor: f.yongshen.favor, avoid: f.yongshen.avoid, neutral: f.yongshen.neutral,
      favorRoles: f.yongshen.favorRoles, avoidRoles: f.yongshen.avoidRoles,
      tiaohouKind: f.yongshen.tiaohou.kind, tiaohouText: f.yongshen.tiaohou.text,
      qiongtong: f.yongshen.qiongtong,
      detail: f.yongshen.detail,
    },
    tenGodWeights: f.godStats && f.godStats.groups,
    tenGodByGod: f.godStats && f.godStats.byGod,
    wuxing: f.wuxing,
    caiKu: f.caiKu && f.caiKu.detail,
    bingyao: f.bingyao && f.bingyao.detail,
    xianshen: f.xianshen && f.xianshen.detail,
    balance: f.balance && f.balance.text,
    relations: { stems: f.relations.stems, branches: f.relations.branches, anhe: f.relations.anhe, hehua: f.relations.hehuaText },
    palaces: f.meta.palaces,
    dayun: {
      direction: f.dayun.direction, rule: f.dayun.rule,
      startAgeExact: f.dayun.startAgeExact, jiaoAt: f.dayun.jiaoAt,
      list: f.dayun.list.map((d) => ({
        step: d.step, age: d.startAge, ganzhi: d.ganzhi, tenGod: d.stemTenGod,
        from: d.fromDate, to: d.toDate, tier: d.tier, reasons: d.reasons, relations: d.relations,
      })),
    },
    liunian: f.liunian.map((l) => ({
      year: l.year, age: l.age, ganzhi: l.ganzhi, tenGod: l.stemTenGod,
      tier: l.tier, relations: l.relations, reasons: l.reasons, suiyun: l.suiyun,
    })),
    shensha: f.shensha.groups.map((g) => ({ cat: g.cat, items: g.items.map((i) => `${i.name}(${(i.pillars || []).join('/')})`) })),
    engineMaterials: f.engineDimensions.map((d) => ({ label: d.label, text: d.text, advice: d.advice, evidence: d.evidence })),
  };
}



#!/usr/bin/env node
/**
 * cross.mjs —— 双人合盘：交叉计算层
 *
 * 用法：
 *   node cross.mjs --a samples/1995-08-17-male-hangzhou --b samples/1997-03-12-female-shanghai
 *   node cross.mjs --a-id LY-C6NPACQ --b-id LY-YMR9N8C --out samples/pair-1995m-1997f --years 15
 *
 * 输出 pair.json：
 *   a / b        双方盘面摘要（四柱、日主、喜忌、五行、夫妻宫、节奏）
 *   cross        交叉结论（全部可复算，不含任何叙述）
 *   syncYears    逐年节奏对照（引擎档位 → 顺/平/逆，判断同频或错位）
 *
 * 设计原则：这里只算不算命——所有关系都按固定的干支表判定；
 * 叙述层只能引用 pair.json 里出现过的结论，不得自行增加交叉判断。
 */
import fs from 'node:fs';
import path from 'node:path';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

// ---------- 参数 ----------
const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (!a.startsWith('--')) continue;
  const next = process.argv[i + 1];
  if (next === undefined || next.startsWith('--')) args[a.slice(2)] = true;
  else { args[a.slice(2)] = next; i++; }
}

const INDEX_PATH = path.resolve(HERE, '../data/index.json');
function idToDir(id) {
  if (!fs.existsSync(INDEX_PATH)) return null;
  const idx = JSON.parse(fs.readFileSync(INDEX_PATH, 'utf8'));
  const e = (idx.entries || {})[String(id).toUpperCase()];
  return e ? path.resolve(HERE, '..', e.dir) : null;
}
const dirA = args.a ? path.resolve(args.a) : args['a-id'] ? idToDir(args['a-id']) : null;
const dirB = args.b ? path.resolve(args.b) : args['b-id'] ? idToDir(args['b-id']) : null;
if (!dirA || !dirB) {
  console.error('用法：node cross.mjs --a <甲目录> --b <乙目录>  (或 --a-id / --b-id 用本地编号) [--years 15] [--out <目录>]');
  process.exit(2);
}

const fa = JSON.parse(fs.readFileSync(path.join(dirA, 'facts.json'), 'utf8'));
const fb = JSON.parse(fs.readFileSync(path.join(dirB, 'facts.json'), 'utf8'));

// ---------- 基础表 ----------
const ELEM_CYCLE = ['木', '火', '土', '金', '水'];
const ELEM_OF_STEM = {
  甲: '木', 乙: '木', 丙: '火', 丁: '火', 戊: '土', 己: '土', 庚: '金', 辛: '金', 壬: '水', 癸: '水',
};
const YANG_STEMS = new Set(['甲', '丙', '戊', '庚', '壬']);
const SHENG = { 木: '火', 火: '土', 土: '金', 金: '水', 水: '木' };
const KE = { 木: '土', 土: '水', 水: '火', 火: '金', 金: '木' };

const LIU_HE = { 子丑: '土', 寅亥: '木', 卯戌: '火', 辰酉: '金', 巳申: '水', 午未: '火' };
const LIU_CHONG = ['子午', '丑未', '寅申', '卯酉', '辰戌', '巳亥'];
const LIU_HAI = ['子未', '丑午', '寅巳', '卯辰', '申亥', '酉戌'];
const LIU_PO = ['子酉', '午卯', '申巳', '寅亥', '辰丑', '戌未'];
const SAN_HE = { 申子辰: '水', 亥卯未: '木', 寅午戌: '火', 巳酉丑: '金' };
const SAN_XING = [['寅', '巳', '申']];  // 丑戌未 两字相遇按冲/破论，另计刑会与冲重复
const ZI_XING = new Set(['辰', '午', '酉', '亥']);
const WU_HE = { 甲己: '土', 乙庚: '金', 丙辛: '水', 丁壬: '木', 戊癸: '火' };
const STEM_CHONG = ['甲庚', '乙辛', '丙壬', '丁癸'];

const PALACE = { year: '家庭长辈宫', month: '同辈日常宫', day: '夫妻核心宫', hour: '子女长远宫' };
const PALACE_PLAIN = { year: '家庭与早年', month: '同辈与日常', day: '亲密关系', hour: '长远与子女' };

const CANON_CHONG = ['子午', '丑未', '寅申', '卯酉', '辰戌', '巳亥'];
const CANON_HAI = ['子未', '丑午', '寅巳', '卯辰', '申亥', '酉戌'];
const CANON_PO = ['子酉', '卯午', '寅亥', '巳申', '丑辰', '未戌'];

/** 按传统表的书写顺序给出规范标签 */
function canon(table, x, y) {
  for (const k of table) if (k[0] === x && k[1] === y) return k;
  for (const k of table) if (k[0] === y && k[1] === x) return k;
  return x + y;
}

const pairKey = (x, y) => (x < y ? x + y : y + x);
const inList = (list, x, y) => list.includes(x + y) || list.includes(y + x);

// ---------- 日主关系 ----------
function elementRelation(a, b) {
  if (a === b) return { type: '同', label: `双方同为${a}` };
  if (SHENG[a] === b) return { type: 'a生b', label: `${a}生${b}` };
  if (SHENG[b] === a) return { type: 'b生a', label: `${b}生${a}` };
  if (KE[a] === b) return { type: 'a克b', label: `${a}克${b}` };
  if (KE[b] === a) return { type: 'b克a', label: `${b}克${a}` };
  return { type: '?', label: '未判定' };
}

// ---------- 十神：S 在 D（日主）眼里是什么 ----------
function tenGodOf(dayStem, otherStem) {
  const de = ELEM_OF_STEM[dayStem];
  const se = ELEM_OF_STEM[otherStem];
  if (!de || !se) return null;
  const same = YANG_STEMS.has(dayStem) === YANG_STEMS.has(otherStem);
  if (de === se) return same ? '比肩' : '劫财';
  if (SHENG[de] === se) return same ? '食神' : '伤官';   // 我生
  if (SHENG[se] === de) return same ? '偏印' : '正印';   // 生我
  if (KE[de] === se) return same ? '偏财' : '正财';      // 我克
  if (KE[se] === de) return same ? '七杀' : '正官';      // 克我
  return null;
}

const TEN_GOD_PLAIN = {
  比肩: '平辈、同伴，像照镜子',
  劫财: '同类竞争，容易争同一个东西',
  食神: '放松、享受、被照顾的那一面',
  伤官: '有趣、有想法、也让人操心',
  偏财: '外部机会、资源与热闹',
  正财: '踏实的收入与过日子',
  七杀: '压力、约束、被要求',
  正官: '规矩、名分、被托付',
  偏印: '想得多、需要自己消化的支持',
  正印: '靠山、保护、被兜住',
};

// ---------- 干支交叉 ----------
function pillarList(f) {
  return f.pillars.map((p) => ({ key: p.key, label: p.label, ganzhi: p.ganzhi, stem: p.stem, branch: p.branch }));
}

function crossStems(pa, pb) {
  const out = [];
  for (const x of pa) for (const y of pb) {
    if (pairKey(x.stem, y.stem) in WU_HE || `${x.stem}${y.stem}` in WU_HE) {
      // 五合（顺序敏感，用无序键反查）
      const key = `${x.stem}${y.stem}`;
      const rev = `${y.stem}${x.stem}`;
      if (WU_HE[key] || WU_HE[rev]) {
        out.push({
          type: '天干五合',
          label: `${x.stem}${y.stem}合化${WU_HE[key] || WU_HE[rev]}`,
          a: { pillar: x.label, stem: x.stem, palace: PALACE[x.key] },
          b: { pillar: y.label, stem: y.stem, palace: PALACE[y.key] },
        });
      }
    }
    if (inList(STEM_CHONG, x.stem, y.stem)) {
      out.push({
        type: '天干相冲',
        label: `${x.stem}${y.stem}冲`,
        a: { pillar: x.label, stem: x.stem, palace: PALACE[x.key] },
        b: { pillar: y.label, stem: y.stem, palace: PALACE[y.key] },
      });
    }
  }
  return out;
}

function crossBranches(pa, pb) {
  const out = [];
  const allA = pa.map((p) => p.branch);
  const allB = pb.map((p) => p.branch);

  for (const x of pa) for (const y of pb) {
    const k = pairKey(x.branch, y.branch);

    // 六合（同支不算合）
    if (x.branch !== y.branch) {
      const heKey = Object.keys(LIU_HE).find((s) => pairKey(s[0], s[1]) === k);
      if (heKey) {
        out.push({
          type: '地支六合', label: `${x.branch}${y.branch}合${LIU_HE[heKey]}`,
          a: { pillar: x.label, branch: x.branch, palace: PALACE[x.key] },
          b: { pillar: y.label, branch: y.branch, palace: PALACE[y.key] },
        });
      }
    }
    if (inList(LIU_CHONG, x.branch, y.branch)) {
      out.push({
        type: '地支相冲', label: [canon(CANON_CHONG, x.branch, y.branch), '冲'].join(''),
        a: { pillar: x.label, branch: x.branch, palace: PALACE[x.key] },
        b: { pillar: y.label, branch: y.branch, palace: PALACE[y.key] },
      });
    }
    if (inList(LIU_HAI, x.branch, y.branch)) {
      out.push({
        type: '地支相害', label: [canon(CANON_HAI, x.branch, y.branch), '害'].join(''),
        a: { pillar: x.label, branch: x.branch, palace: PALACE[x.key] },
        b: { pillar: y.label, branch: y.branch, palace: PALACE[y.key] },
      });
    }
    if (inList(LIU_PO, x.branch, y.branch) && x.branch !== y.branch) {
      out.push({
        type: '地支相破', label: [canon(CANON_PO, x.branch, y.branch), '破'].join(''),
        a: { pillar: x.label, branch: x.branch, palace: PALACE[x.key] },
        b: { pillar: y.label, branch: y.branch, palace: PALACE[y.key] },
      });
    }
    // 自刑（同支相遇）
    if (x.branch === y.branch && ZI_XING.has(x.branch)) {
      out.push({
        type: '自刑', label: `${x.branch}${y.branch}自刑`,
        a: { pillar: x.label, branch: x.branch, palace: PALACE[x.key] },
        b: { pillar: y.label, branch: y.branch, palace: PALACE[y.key] },
      });
    }
    // 三刑中的两字（如寅巳、巳申、寅申、丑戌、戌未、丑未以外）
    for (const group of SAN_XING) {
      if (group.includes(x.branch) && group.includes(y.branch) && x.branch !== y.branch) {
        if (!out.some((o) => o.type === '地支相刑' && o.label === `${x.branch}${y.branch}刑`)) {
          out.push({
            type: '地支相刑', label: `${x.branch}${y.branch}刑`,
            a: { pillar: x.label, branch: x.branch, palace: PALACE[x.key] },
            b: { pillar: y.label, branch: y.branch, palace: PALACE[y.key] },
          });
        }
      }
    }
    // 子卯刑
    if ((x.branch === '子' && y.branch === '卯') || (x.branch === '卯' && y.branch === '子')) {
      out.push({
        type: '地支相刑', label: `${x.branch}${y.branch}刑`,
        a: { pillar: x.label, branch: x.branch, palace: PALACE[x.key] },
        b: { pillar: y.label, branch: y.branch, palace: PALACE[y.key] },
      });
    }
  }

  // 三合局：需要两盘合并后凑齐三支
  for (const [combo, elem] of Object.entries(SAN_HE)) {
    const members = [...combo];
    const haveA = members.filter((m) => allA.includes(m));
    const haveB = members.filter((m) => allB.includes(m));
    const union = new Set([...haveA, ...haveB]);
    if (union.size === 3) {
      out.push({
        type: '三合局',
        label: `${members.join('')}三合${elem}`,
        detail: {
          aHas: haveA, bHas: haveB,
          fromA: pa.filter((p) => haveA.includes(p.branch)).map((p) => `${p.label}${p.branch}`),
          fromB: pb.filter((p) => haveB.includes(p.branch)).map((p) => `${p.label}${p.branch}`),
        },
      });
    } else if (union.size === 2) {
      out.push({
        type: '半合',
        label: `${[...union].join('')}半合${elem}`,
        detail: {
          fromA: pa.filter((p) => union.has(p.branch)).map((p) => `${p.label}${p.branch}`),
          fromB: pb.filter((p) => union.has(p.branch)).map((p) => `${p.label}${p.branch}`),
        },
      });
    }
  }
  // 去重：同一对柱子的同一类关系只保留一条；半合不重复报三合已含的局
  const threeHe = new Set(out.filter((o) => o.type === '三合局').map((o) => o.label.slice(0, 3)));
  const seen = new Set();
  return out.filter((o) => {
    if (o.type === '半合' && threeHe.has(o.label.slice(0, 2))) return false;
    const key = [o.type, o.a ? o.a.pillar : '', o.b ? o.b.pillar : '', o.label].join('|');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ---------- 喜忌互补 ----------
function supply(from, to) {
  // from 带哪些五行（按权重），正好在 to 的喜用/忌神里
  const rows = Object.entries(from.wuxing || {}).map(([elem, w]) => {
    let verdict = '中性';
    if ((to.yongshen.favor || []).includes(elem)) verdict = '喜用';
    else if ((to.yongshen.avoid || []).includes(elem)) verdict = '忌神';
    return { element: elem, weight: w, verdict };
  });
  const favorWeight = rows.filter((r) => r.verdict === '喜用').reduce((s, r) => s + r.weight, 0);
  const avoidWeight = rows.filter((r) => r.verdict === '忌神').reduce((s, r) => s + r.weight, 0);
  return { rows, favorWeight: Number(favorWeight.toFixed(2)), avoidWeight: Number(avoidWeight.toFixed(2)) };
}

// ---------- 节奏同步 ----------
const FAV = new Set(['大吉', '吉']);
const UNFAV = new Set(['大忌']);
function tierClass(t) {
  if (FAV.has(t)) return '顺';
  if (UNFAV.has(t)) return '逆';
  return '平';
}
function dayunAt(f, year) {
  return (f.dayun.list || []).find((d) => {
    const from = Number(String(d.fromDate || '').slice(0, 4));
    const to = Number(String(d.toDate || '').slice(0, 4));
    return year >= from && year < to;
  }) || null;
}
function syncLiunian(fa, fb) {
  const mb = new Map((fb.liunian || []).map((l) => [l.year, l]));
  return (fa.liunian || []).filter((l) => mb.has(l.year)).map((l) => {
    const other = mb.get(l.year);
    const ca = tierClass(l.tier);
    const cb = tierClass(other.tier);
    return {
      year: l.year,
      a: { ganzhi: l.ganzhi, tier: l.tier, cls: ca },
      b: { ganzhi: other.ganzhi, tier: other.tier, cls: cb },
      sync: ca === cb,
    };
  });
}

function syncYears(fa, fb, years) {
  const start = new Date().getFullYear();
  const out = [];
  for (let y = start; y < start + years; y++) {
    const da = dayunAt(fa, y);
    const db = dayunAt(fb, y);
    const ca = da ? tierClass(da.tier) : '未知';
    const cb = db ? tierClass(db.tier) : '未知';
    out.push({
      year: y,
      a: { ganzhi: da ? da.ganzhi : null, tier: da ? da.tier : null, cls: ca },
      b: { ganzhi: db ? db.ganzhi : null, tier: db ? db.tier : null, cls: cb },
      sync: ca === cb,
      shape: ca === cb ? '同频' : (ca === '顺' && cb !== '顺') || (cb === '顺' && ca !== '顺') ? '一顺一不顺' : '一个稳一个动',
    });
  }
  return out;
}

// ---------- 汇总 ----------
const pa = pillarList(fa);
const pb = pillarList(fb);
const dmRel = elementRelation(fa.meta.dayMaster.element, fb.meta.dayMaster.element);
const aSeesB = tenGodOf(fa.meta.dayMaster.stem, fb.meta.dayMaster.stem);
const bSeesA = tenGodOf(fb.meta.dayMaster.stem, fa.meta.dayMaster.stem);

const dayA = fa.pillars.find((p) => p.key === 'day');
const dayB = fb.pillars.find((p) => p.key === 'day');
const dayBranchRel = crossBranches([{ key: 'day', label: '日支', branch: dayA.branch }], [{ key: 'day', label: '日支', branch: dayB.branch }]);

const pair = {
  generatedAt: new Date().toISOString(),
  a: {
    id: fa.meta.shortId, name: fa.name, civil: fa.meta.civilText, gender: fa.meta.genderText, address: fa.meta.address,
    pillars: pa.map((p) => p.ganzhi),
    dayMaster: fa.meta.dayMaster,
    strength: { level: fa.strength.level, score: fa.strength.score },
    yongshen: { favor: fa.yongshen.favor, avoid: fa.yongshen.avoid },
    wuxing: fa.wuxing,
    dayBranch: dayA.branch,
    dayun: (fa.dayun.list || []).map((d) => ({ ganzhi: d.ganzhi, from: d.fromDate, to: d.toDate, tier: d.tier })),
  },
  b: {
    id: fb.meta.shortId, name: fb.name, civil: fb.meta.civilText, gender: fb.meta.genderText, address: fb.meta.address,
    pillars: pb.map((p) => p.ganzhi),
    dayMaster: fb.meta.dayMaster,
    strength: { level: fb.strength.level, score: fb.strength.score },
    yongshen: { favor: fb.yongshen.favor, avoid: fb.yongshen.avoid },
    wuxing: fb.wuxing,
    dayBranch: dayB.branch,
    dayun: (fb.dayun.list || []).map((d) => ({ ganzhi: d.ganzhi, from: d.fromDate, to: d.toDate, tier: d.tier })),
  },
  cross: {
    dayMaster: { ...dmRel, aElement: fa.meta.dayMaster.element, bElement: fb.meta.dayMaster.element },
    supply: { aToB: supply(fa, fb), bToA: supply(fb, fa) },
    roles: {
      aSeesB: { tenGod: aSeesB, plain: TEN_GOD_PLAIN[aSeesB] || null },
      bSeesA: { tenGod: bSeesA, plain: TEN_GOD_PLAIN[bSeesA] || null },
    },
    stems: crossStems(pa, pb),
    branches: crossBranches(pa, pb),
    dayBranchRelation: dayBranchRel,
    sharedAvoid: (fa.yongshen.avoid || []).filter((e) => (fb.yongshen.avoid || []).includes(e)),
  },
  // 称谓规则：异性用他/她；同性用姓名或甲/乙，避免"两个他都指谁"的混淆
  addressing: (() => {
    const same = fa.meta.gender === fb.meta.gender;
    const na = fa.name || null, nb = fb.name || null;
    if (!same) {
      // 异性：按各自性别给代词，不能默认 A 是男方
      const aMale = fa.meta.gender === 'male';
      return {
        mode: 'pronoun',
        a: aMale ? '他' : '她',
        b: aMale ? '她' : '他',
        note: '两人性别不同，用他/她区分',
      };
    }
    if (na && nb) return { mode: 'name', a: na, b: nb, note: `两人性别相同，用姓名区分（${na} / ${nb}）` };
    return {
      mode: 'letter', a: '甲', b: '乙',
      note: `两人性别相同，用甲、乙指代（甲 = ${fa.meta.civilText}，乙 = ${fb.meta.civilText}）`,
    };
  })(),
  syncYears: syncYears(fa, fb, Number(args.years || 10)),
  syncLiunian: syncLiunian(fa, fb),
};

// 可核对的结论键：报告里每条交叉结论都挂一个键，质检器按它验证
pair.claimKeys = Array.from(new Set([
  `dayMaster:${dmRel.type}`,
  `role:aSeesB:${aSeesB}`,
  `role:bSeesA:${bSeesA}`,
  ...pair.cross.stems.map((s) => `stem:${s.label}`),
  ...pair.cross.branches.map((s) => `branch:${s.label}`),
  ...pair.cross.sharedAvoid.map((e) => `sharedAvoid:${e}`),
  ...pair.syncLiunian.map((y) => `syncLiunian:${y.year}:${y.a.cls}/${y.b.cls}`),
]));
const outDir = args.out ? path.resolve(args.out) : dirA;
fs.mkdirSync(outDir, { recursive: true });
const outPath = path.join(outDir, 'pair.json');
fs.writeFileSync(outPath, JSON.stringify(pair, null, 1), 'utf8');

// ---------- 控制台摘要 ----------
console.log(`pair -> ${outPath}`);
console.log(`日主   : ${fa.meta.dayMaster.stem}${dmRel.label}${fb.meta.dayMaster.stem}  (${dmRel.type})`);
console.log(`角色   : ${fa.meta.dayMaster.stem}看${fb.meta.dayMaster.stem} 是 ${aSeesB}；${fb.meta.dayMaster.stem}看${fa.meta.dayMaster.stem} 是 ${bSeesA}`);
console.log(`天干   : ${pair.cross.stems.map((s) => s.label).join('、') || '无'}`);
console.log(`地支   : ${pair.cross.branches.map((s) => s.label).join('、') || '无'}`);
console.log(`共同忌 : ${pair.cross.sharedAvoid.join('、') || '无'}`);
console.log(`称谓   : ${pair.addressing.mode} → ${pair.addressing.a} / ${pair.addressing.b}（${pair.addressing.note}）`);
const syn = pair.syncYears.filter((y) => y.sync).map((y) => y.year);
const unsyn = pair.syncYears.filter((y) => !y.sync).map((y) => y.year);
console.log(`同步年 : ${syn.join('、') || '无'}`);
console.log(`错位年 : ${unsyn.join('、') || '无'}`);


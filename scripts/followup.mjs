#!/usr/bin/env node
/**
 * followup.mjs —— 报告交付后的追问
 *
 * 用法：
 *   node followup.mjs --dir samples/1995-08-17-male-hangzhou --as-of 2028-06-01
 *   node followup.mjs --dir <报告目录> --as-of 2028 --question "2028 年事业怎么样"
 *   node followup.mjs --handle mc1.xxx --as-of 2027
 *
 * 输出一份 JSON：
 *   {
 *     year, question,
 *     engineAnswer:  引擎能识别时的结构化回答（含依据），否则 null
 *     scope:         'engine' | 'narrative'   —— 这次回答是引擎算的，还是要靠叙述层
 *     digest:        该年的事实摘要（大运、流年档位、地支关系、喜忌），供叙述层写白话答案
 *   }
 *
 * 设计原则：
 *   1. 引擎能答的，答案与依据都来自引擎（scope=engine）；
 *   2. 引擎答不了的（自由提问、综合判断），只给事实摘要，由叙述层写答案并标注 scope=narrative；
 *   3. 两种都不得脱离原盘另起一套说法。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ENGINE_DIR = path.resolve(HERE, '../vendor/node_modules/dsh-metaphysics/engine');

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (!a.startsWith('--')) continue;
  const next = process.argv[i + 1];
  if (next === undefined || next.startsWith('--')) args[a.slice(2)] = true;
  else { args[a.slice(2)] = next; i++; }
}

// ---------- 取句柄：--handle > --id（本地编号） > --dir ----------
const INDEX_PATH = path.resolve(HERE, '../data/index.json');

function readIndex() {
  if (!fs.existsSync(INDEX_PATH)) return { version: 1, entries: {} };
  try { return JSON.parse(fs.readFileSync(INDEX_PATH, 'utf8')); } catch { return { version: 1, entries: {} }; }
}

if (args.list) {
  const idx = readIndex();
  const rows = Object.entries(idx.entries || {}).map(([id, e]) => ({
    id, civil: e.civil, gender: e.gender, address: e.address, name: e.name, dir: e.dir,
  }));
  console.log(JSON.stringify({ count: rows.length, entries: rows }, null, 1));
  process.exit(0);
}

let handle = args.handle;
let resolvedId = args.handle ? null : (args.id ? String(args.id).toUpperCase() : null);
let resolvedDir = args.dir || null;

if (!handle && resolvedId) {
  const idx = readIndex();
  const entry = (idx.entries || {})[resolvedId];
  if (!entry) {
    console.error(`本地索引里没有编号 ${resolvedId}。可用编号：${Object.keys(idx.entries || {}).join('、') || '（空）'}`);
    process.exit(3);
  }
  handle = entry.handle;
  resolvedDir = resolvedDir || entry.dir;
}

if (!handle && resolvedDir) {
  const factsPath = path.join(resolvedDir, 'facts.json');
  if (!fs.existsSync(factsPath)) {
    console.error('报告目录里没有 facts.json：' + factsPath);
    process.exit(2);
  }
  handle = JSON.parse(fs.readFileSync(factsPath, 'utf8')).meta.handle;
}

if (!handle) {
  console.error('用法：node followup.mjs --id LY-XXXXXXX | --dir <报告目录> | --handle mc1.xxx  [--as-of 2028] [--question "..."]   另：--list 列出本地编号');
  process.exit(2);
}

const { compute } = await import(pathToFileURL(path.join(ENGINE_DIR, 'index.js')).href);
const { followup } = await import(pathToFileURL(path.join(ENGINE_DIR, 'followup.js')).href);

// ---------- 重排到指定年份 ----------
// 引擎的 asOf 要求完整时刻，这里允许只给年份或年月，补成该年的年中
function normalizeAsOf(v) {
  if (!v) return undefined;
  const s = String(v).trim();
  if (/^\d{4}$/.test(s)) return `${s}-06-15T12:00`;
  if (/^\d{4}-\d{1,2}$/.test(s)) {
    const [y, m] = s.split('-');
    return `${y}-${String(m).padStart(2, '0')}-15T12:00`;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `${s}T12:00`;
  return s;
}

const asOf = normalizeAsOf(args['as-of']);
const chart = compute({ handle, asOf });
// 追问指向的年份：优先 asOf，其次本次流年表首年；不要用出生年
const year = asOf ? Number(String(asOf).slice(0, 4)) : ((chart.liunian && chart.liunian[0] && chart.liunian[0].year) ?? chart.input.civil.year);

// ---------- 当年事实摘要 ----------
const pillars = ['year', 'month', 'day', 'hour']
  .filter((k) => chart.pillars && chart.pillars[k])
  .map((k) => chart.pillars[k].ganzhi)
  .join(' ');

const ln = (chart.liunian || []).find((l) => l.year === year) || (chart.liunian || [])[0];
const dy = (chart.dayun && chart.dayun.list || []).find((d) => {
  const from = Number(String(d.fromDate).slice(0, 4));
  const to = Number(String(d.toDate).slice(0, 4));
  return year >= from && year < to;
}) || null;

const digest = {
  asOf: year,
  fourPillars: pillars,
  dayMaster: chart.dayMaster,
  strength: chart.strength && { level: chart.strength.level, basis: chart.strength.basis },
  yongshen: chart.frame && chart.frame.yongshen && {
    favor: chart.frame.yongshen.favor,
    avoid: chart.frame.yongshen.avoid,
  },
  dayun: dy && {
    step: dy.step, ganzhi: dy.ganzhi, tenGod: dy.stemTenGod,
    from: dy.fromDate, to: dy.toDate,
    tier: dy.luck && dy.luck.tier, reasons: (dy.luck && dy.luck.reasons) || [],
  },
  liunian: ln && {
    year: ln.year, age: ln.age, ganzhi: ln.ganzhi, tenGod: ln.stemTenGod,
    tier: ln.luck && ln.luck.tier, reasons: (ln.luck && ln.luck.reasons) || [],
    relations: ln.relations || [],
    suiyun: ((ln.suiyun && ln.suiyun.signals) || []).map((s) => `${s.type}:${s.detail || ''}`),
  },
  nextYears: (chart.liunian || []).slice(0, 5).map((l) => ({ year: l.year, ganzhi: l.ganzhi, tier: l.luck && l.luck.tier })),
};

// ---------- 引擎回答（能识别才答） ----------
let engineAnswer = null;
let scope = 'narrative';
if (args.question) {
  const a = followup(chart, String(args.question));
  if (a && a.ok) {
    engineAnswer = a;
    scope = 'engine';
  } else if (a) {
    engineAnswer = {
      rejected: true,
      message: a.answer || '引擎没有识别出年份或方面，交由叙述层基于 digest 回答',
      evidence: a.evidence || [],
    };
  }
}

const out = {
  id: resolvedId,
  dir: resolvedDir,
  handle: args.handle ? undefined : undefined, // 不回显句柄，避免出生信息随输出外流
  year,
  question: args.question ? String(args.question) : null,
  scope,
  engineAnswer,
  digest,
  // 叙述层怎么用这份数据
  guidance: scope === 'engine'
    ? '引擎已给出结构化结论与依据；叙述层只负责翻译成白话，不得改动档位与依据。'
    : '引擎未识别此问法；叙述层可基于 digest 回答，但必须限定为「结构倾向」，不得编造逐年吉凶，并说明可换个问法。',
};

console.log(JSON.stringify(out, null, 1));

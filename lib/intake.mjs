/**
 * web/lib/intake.mjs —— 输入校验与字段归一（AGENT.md §2.2）
 *
 * 只做校验与归一，不调引擎、不写库（写库由 pipeline 负责）。
 * 错误码集中在 ERROR_CODES，避免各处散写字符串。
 */

import { createHash } from 'node:crypto';

export const ERROR_CODES = {
  INVALID_DATETIME: 'INVALID_DATETIME',
  INVALID_GENDER: 'INVALID_GENDER',
  INVALID_ADDRESS: 'INVALID_ADDRESS',
  FUTURE_DATETIME: 'FUTURE_DATETIME',
  TOO_OLD: 'TOO_OLD',
};

const MIN_YEAR = 1900;

/** 把任意输入归一成 {civilAt, gender, address, name, hourKnown, trueSolar}，失败抛 {code} */
export function normalizeInput(body = {}) {
  const raw = String(body.datetime || body.civil_at || '').trim();
  const m = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[T ](\d{1,2}):(\d{2})$/);
  if (!m) throw fail(ERROR_CODES.INVALID_DATETIME, '出生时间格式应为 YYYY-MM-DDTHH:mm');

  const [_, y, mo, d, h, mi] = m;
  const year = Number(y), month = Number(mo), day = Number(d), hour = Number(h), minute = Number(mi);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) {
    throw fail(ERROR_CODES.INVALID_DATETIME, '出生时间超出合法范围');
  }
  if (year < MIN_YEAR) throw fail(ERROR_CODES.TOO_OLD, `引擎仅支持 ${MIN_YEAR} 年之后的出生时间`);

  const civil = new Date(`${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00`);
  if (Number.isNaN(civil.getTime())) throw fail(ERROR_CODES.INVALID_DATETIME, '出生时间无法解析');
  if (civil.getTime() > Date.now()) throw fail(ERROR_CODES.FUTURE_DATETIME, '出生时间不能晚于当前时间');

  const gender = String(body.gender || '').toLowerCase();
  if (!['male', 'female'].includes(gender)) throw fail(ERROR_CODES.INVALID_GENDER, '性别只能是 male 或 female');

  const address = body.address == null ? '' : String(body.address).trim();
  if (address.length > 40) throw fail(ERROR_CODES.INVALID_ADDRESS, '出生地过长（上限 40 字）');

  const pad = (n) => String(n).padStart(2, '0');
  return {
    civilAt: `${y}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}`,
    datePart: `${y}-${pad(month)}-${pad(day)}`,
    gender,
    address,
    name: body.name ? String(body.name).slice(0, 20) : null,
    hourKnown: body.hourKnown !== false && body['hour-unknown'] !== true,
    trueSolar: body.trueSolar !== false,
    mode: body.mode === 'pair' ? 'pair' : 'solo',
  };
}

/** slug：日期-性别-出生地；用于目录名与 URL，保证同输入命中同一 slug */
export function makeSlug(v) {
  const city = (v.address || 'unknown')
    .replace(/[\\/:*?"<>|\s]+/g, '')
    .slice(0, 20) || 'unknown';
  return `${v.datePart}-${v.gender}-${city}`;
}

/** 合盘输入：两个人各跑一遍归一，再生成确定性 slug 与编号 */
export function normalizePair(body = {}) {
  const a = normalizeInput({ ...body.a, mode: 'solo' });
  const b = normalizeInput({ ...body.b, mode: 'solo' });
  if (a.civilAt === b.civilAt && a.gender === b.gender) {
    throw fail('SAME_PERSON', '两个人的出生时间与性别完全相同，请确认是否填错');
  }
  const slugA = makeSlug(a);
  const slugB = makeSlug(b);
  const key = [slugA, slugB].sort().join('|');
  const hash = createHash('sha1').update(key).digest('hex').toUpperCase();
  return {
    a, b, slugA, slugB,
    pairSlug: `pair-${hash.slice(0, 12).toLowerCase()}`,
    pairShortId: `LP-${hash.slice(12, 19)}`,
  };
}

export function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

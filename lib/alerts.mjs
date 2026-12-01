/**
 * web/lib/alerts.mjs —— 异常分级与记录（AGENT.md §2.2 / R10）
 *
 * 所有 catch 都必须经过这里落库，禁止静默吞错。
 */
import { addAlert } from './store.mjs';

export const ALERT_LEVELS = ['info', 'warn', 'error', 'fatal'];

export const ALERT_CODES = {
  BUSY: 'BUSY',
  ENGINE_MISSING: 'ENGINE_MISSING',
  INTAKE_INVALID: 'INTAKE_INVALID',
  CHART_FAILED: 'CHART_FAILED',
  NARRATE_FAILED: 'NARRATE_FAILED',
  AUDIT_FAILED: 'AUDIT_FAILED',
  RENDER_FAILED: 'RENDER_FAILED',
  PDF_INVALID: 'PDF_INVALID',
  INTERNAL: 'INTERNAL',
};

export function record(level, code, message, reportId = null) {
  const lv = ALERT_LEVELS.includes(level) ? level : 'error';
  try {
    addAlert({ report_id: reportId, level: lv, code, message: String(message).slice(0, 2000) });
  } catch {
    // 连告警都写不进去时只能打到 stderr，但不改变主流程结果
    console.error('[alert]', lv, code, message);
  }
  if (lv === 'error' || lv === 'fatal') console.error('[alert]', code, message);
}

/** 把异常转成 {code, message}，供 HTTP 层统一返回 */
export function toFailure(err, fallback = ALERT_CODES.INTERNAL) {
  return {
    ok: false,
    code: err?.code || fallback,
    message: err?.message ? String(err.message) : '内部错误',
  };
}

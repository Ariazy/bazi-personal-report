/**
 * web/lib/jobs.mjs —— 串行任务队列（AGENT.md R2：全局单 worker，队列上限 5）
 *
 * 只负责排队与串行执行；具体步骤在 pipeline.mjs。
 */
export const QUEUE_MAX = 5;
export const JOB_TIMEOUT_MS = 180000;

const queue = [];
let running = false;
let current = null;

export function enqueue(task, meta = {}) {
  if (running && queue.length >= QUEUE_MAX) {
    return { ok: false, code: 'BUSY', message: `队列已满（上限 ${QUEUE_MAX}），请稍后再试` };
  }
  queue.push({ task, meta });
  pump();
  return { ok: true, queued: queue.length, running };
}

async function pump() {
  if (running) return;
  const item = queue.shift();
  if (!item) return;
  running = true;
  current = item.meta;
  const timer = setTimeout(() => {
    // 超时不打断线程，只记录；单步自身还有 proc 级超时
    console.error('[job] 超过', JOB_TIMEOUT_MS, 'ms 未完成', item.meta);
  }, JOB_TIMEOUT_MS);
  try {
    await item.task();
  } catch (e) {
    console.error('[job] 未捕获异常', e?.message || e);
  } finally {
    clearTimeout(timer);
    running = false;
    current = null;
    pump();
  }
}

export function stats() {
  return { running, queued: queue.length, current, max: QUEUE_MAX };
}

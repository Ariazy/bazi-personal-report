/**
 * lib/runtime.mjs —— 进程内共享的自动撰写器
 *
 * index.js 在 apply 时注册；http.mjs 创建任务后调用，二者共用同一实现。
 */
let runner = null;

export function setAutoRunner(fn) { runner = fn; }
export function getAutoRunner() { return runner; }

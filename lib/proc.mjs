/**
 * web/lib/proc.mjs —— 子进程执行（stdio 重定向到文件，避免管道依赖）
 *
 * 为什么不用管道：受限环境下管道会 EPERM；同时日志落文件也更方便排错。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TMP = path.join(os.tmpdir(), 'bazi-web-logs');
fs.mkdirSync(TMP, { recursive: true });

export function run(cmd, args, { cwd, timeoutMs = 180000, env } = {}) {
  return new Promise((resolve) => {
    const logPath = path.join(TMP, `run-${Date.now()}-${Math.random().toString(36).slice(2)}.log`);
    const fd = fs.openSync(logPath, 'w');
    let done = false;
    const finish = (code, extra = '') => {
      if (done) return;
      done = true;
      try { fs.closeSync(fd); } catch { /* ignore */ }
      let log = '';
      try { log = fs.readFileSync(logPath, 'utf8'); } catch { /* ignore */ }
      try { fs.unlinkSync(logPath); } catch { /* ignore */ }
      resolve({ code, log: log + extra });
    };
    let child;
    try {
      child = spawn(cmd, args, { cwd, env: env || process.env, stdio: ['ignore', fd, fd], windowsHide: true });
    } catch (e) {
      finish(-1, String(e));
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      finish(-2, '\n[timeout]');
    }, timeoutMs);
    child.on('error', (e) => { clearTimeout(timer); finish(-1, String(e)); });
    child.on('close', (code) => { clearTimeout(timer); finish(code ?? -1); });
  });
}

/** 跑 Python：强制 UTF-8 模式，避免 GBK 控制台把 ✓ 打成异常 */
export function runPython(py, args, opts = {}) {
  return run(py, ['-X', 'utf8', ...args], {
    ...opts,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
  });
}

let cachedPython = null;

/** 找可用的 Python：环境变量优先，其次常见命令，最后 DSH 运行时自带 */
export async function resolvePython() {
  if (cachedPython) return cachedPython;
  // 必须能 import PIL 才算可用：机器上可能同时存在多个 python，缺 Pillow 的那个渲染会失败
  const PROBE = ['-c', 'import PIL, zlib, struct; print(1)'];
  const candidates = [
    process.env.BAZI_PYTHON,
    'C:\\Users\\Lenovo\\.dsh\\dsh-runtimes\\dsh-primary-runtime\\dependencies\\python\\python.exe',
    'python',
    'py',
    'python3',
  ].filter(Boolean);
  const tried = [];
  for (const c of candidates) {
    const r = await run(c, PROBE, { timeoutMs: 10000 });
    tried.push(`${c}(${r.code})`);
    if (r.code === 0) {
      cachedPython = c;
      return c;
    }
  }
  console.error('[python] 没有可用解释器：', tried.join(' '));
  return null;
}

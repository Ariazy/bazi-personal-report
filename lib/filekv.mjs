/**
 * lib/filekv.mjs —— 插件私有 KV 存储（正式方案）
 *
 * 为什么不用 ctx.storage.kv：
 *   profile 里的 `dsh-storage-json` 需要全局配置 `root` 才会挂载 `kv` 数据形式，
 *   而那是整个 profile 共用的配置项，插件不应占用或改写它。
 *   插件自己的数据量很小（几十条记录），用独立文件最省事、也最可预期。
 *
 * 实现要点：
 *   - 单文件 JSON，带 version 字段，升级时按 version 迁移
 *   - 写盘走「临时文件 + rename」，避免半截文件
 *   - 解析失败自动备份为 .corrupt-<时间戳>，再以空库启动，不静默丢数据
 *   - 仍提供与 KvUnit 完全一致的接口，将来若有 kv 数据形式可直接替换
 */
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA_VERSION = 1;

export function openFileKv(filePath, tables, { version = SCHEMA_VERSION } = {}) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });

  let state = { version, tables: {}, global: null };
  let recovered = null;

  if (fs.existsSync(filePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || !parsed.tables) throw new Error('结构不符');
      state = { version: parsed.version ?? version, tables: parsed.tables, global: parsed.global ?? null };
    } catch (e) {
      const backup = `${filePath}.corrupt-${Date.now()}`;
      try { fs.renameSync(filePath, backup); } catch { /* ignore */ }
      recovered = { from: filePath, backup, reason: e.message };
      state = { version, tables: {}, global: null };
    }
  }
  for (const t of tables) state.tables[t] ||= {};

  let pending = null;
  const flushNow = () => {
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state), 'utf8');
    fs.renameSync(tmp, filePath);
    pending = null;
  };
  // 同一 tick 内多次写入只落盘一次
  const schedule = () => { if (!pending) pending = setImmediate(flushNow); };

  return {
    recovered,
    backend: 'file',
    filePath,
    async loadAll() { return { tables: state.tables, global: state.global }; },
    async putRecord(table, key, value) {
      state.tables[table] ||= {};
      state.tables[table][key] = value;
      schedule();
    },
    async deleteRecord(table, key) {
      delete state.tables[table]?.[key];
      schedule();
    },
    async deleteRecords(table, keys) {
      for (const k of keys) delete state.tables[table]?.[k];
      schedule();
    },
    async setGlobal(value) {
      state.global = value;
      schedule();
    },
    async close() {
      if (pending) { clearImmediate(pending); pending = null; }
      flushNow();
    },
  };
}

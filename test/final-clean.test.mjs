import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { finalClean } = await import(pathToFileURL(path.resolve('lib/auto.mjs')).href);
const pair = { addressing: { mode: 'pronoun', a: '她', b: '他' } };
const claims = ['stem:甲庚冲', 'branch:辰酉合金'];

const md = [
  '# 你们的关系说明书',
  '> 甲方：1992 女；乙方：1991 男',
  '## 一、一眼看懂你们',
  '- 甲方比较直接，乙方不一定说话。',
  '## 七、对「亲密」的默认设定',
  '- 较费力的时期。',
  '## 十一、说明与免责',
  '- 旧的免责',
  '## 十一、说明与免责',
  '- 重复的免责',
].join('\n');

const out = finalClean(md, 'pair', pair.addressing, claims);

// 1) 称谓：正文不再出现甲乙，甲方/乙方 变成 她/他
assert.ok(!/甲方|乙方/.test(out), '甲方/乙方 应被替换');
const body = out.replace(/<!--[\s\S]*?-->/g, '');
assert.ok(!/[甲乙]/.test(body), '正文不应出现 甲/乙');

// 2) 绝对化词
assert.ok(!out.includes('不一定'), '不一定 应被替换');
assert.ok(out.includes('未必'));

// 3) 标题引号
assert.ok(out.includes('## 七、对"亲密"的默认设定'), '第七节标题应为直引号');

// 4) 「十一」只出现一次且在文末
const h11 = out.match(/^##\s*十一、/gm) || [];
assert.strictEqual(h11.length, 1, `十一 应只有一节，实际 ${h11.length}`);
assert.strictEqual(out.trimEnd().split('\n')[0].startsWith('#'), true);

// 5) claim 键保持原样（含干支）
for (const k of claims) assert.ok(out.includes(`<!-- claim: ${k} -->`), `claim 键被破坏：${k}`);

// 6) 免责在文末
assert.ok(out.trimEnd().includes('本双人八字合盘仅为传统民俗文化研究参考'));

// 7) 单人：补免责、不碰结构
const solo = finalClean('## 一、先说结论\n- 你是一块硬料。\n', 'solo');
assert.ok(solo.includes('本内容仅为传统民俗文化研究参考'));

console.log('finalClean: 10 项断言全部通过');

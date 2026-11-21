#!/usr/bin/env node
/**
 * 生成内置示例风格的预计算 DNA
 *
 * 用法：npx tsx scripts/gen-sample-profiles.ts
 *
 * 做法：从 lib/sample-profiles.ts 的 SAMPLE_SOURCES 提取真实 DNA，
 *      回写到同文件的 SAMPLE_PROFILES 常量里。
 *
 * 为什么要预计算：
 *   1. jieba-wasm 在浏览器首次调用有 WASM 初始化时序风险 → 不让前端碰
 *   2. 用户点「试试示例风格」要立刻能用 → 不能等一次 LLM 分析
 *   3. DNA 是纯规则计算 → 预计算后是静态数据，零运行时成本
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { SAMPLE_SOURCES } from '../lib/sample-profiles';
import { extractStyleDNA } from '../lib/style-dna';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const TARGET = join(ROOT, 'lib', 'sample-profiles.ts');

const profiles = Object.entries(SAMPLE_SOURCES).map(([id, cfg]) => {
  const dna = extractStyleDNA(cfg.samples);
  return {
    id,
    name: cfg.name,
    description: cfg.description,
    samples: cfg.samples,
    dna,
  };
});

// 生成 TS 字面量
const ts = `export const SAMPLE_PROFILES: SampleProfile[] = ${JSON.stringify(profiles, null, 2)};`;

let src = readFileSync(TARGET, 'utf8');
// 幂等：既能替换空占位，也能替换上一轮生成的结果
const re = /export const SAMPLE_PROFILES: SampleProfile\[\] = \[[\s\S]*?\];/;
if (!re.test(src)) {
  console.error('✗ 找不到 SAMPLE_PROFILES 定义 —— 源文件结构变了，请手动处理');
  process.exit(1);
}
src = src.replace(re, ts);
writeFileSync(TARGET, src, 'utf8');

console.log(`✓ 已生成 ${profiles.length} 套示例档案`);
for (const p of profiles) {
  console.log(`  - ${p.id} (${p.name})`);
  console.log(`      样本 ${p.samples.length} 段 · ${p.dna.totalChars} 字 · 平均句长 ${p.dna.avgSentenceLen}`);
  console.log(`      第一人称 ${(p.dna.viewpoint.firstPersonRatio * 100).toFixed(2)}% · 比喻 ${p.dna.rhetoricalDevices.metaphor} 处`);
}

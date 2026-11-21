/**
 * 离线重算：用**同一批作文**重新算风格相似度，对比修指标前后的读数
 *
 * 为什么可以离线重算：实验存了每篇作文的全文 ✅
 *   → 改指标不需要重新调 LLM（省时间 + 天然是配对设计：同一批作文，两个版本指标）
 *
 * 用法：
 *   npx tsx scripts/rescore-style-discrimination.ts <results.jsonl> <out.json>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { computeStyleMatch } from '../lib/style-match';
import { extractStyleDNA } from '../lib/style-dna';
import { SAMPLE_PROFILES } from '../lib/sample-profiles';

const inPath = process.argv[2] || 'exp/style-discrimination/results.jsonl';
const outPath = process.argv[3] || 'exp/style-discrimination/rescored.json';

const rows = readFileSync(inPath, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const ok = rows.filter(r => r.ok && r.essay);

// ── 重算 ──
const rescored = ok.map(r => {
  const genDNA = extractStyleDNA([r.essay]);
  const sim: Record<string, number> = {};
  const dims: Record<string, number> = {};
  for (const p of SAMPLE_PROFILES) {
    const m = computeStyleMatch(p.dna, genDNA);
    sim[p.id] = m.total;
    dims[p.id] = m.dimensions.find(d => d.key === 'tone')!.similarity;
  }
  return { id: r.id, arm: r.arm, sourceProfile: r.sourceProfile, sim, toneSim: dims, aiScore: r.aiScore };
});
writeFileSync(outPath, JSON.stringify(rescored, null, 2), 'utf8');

/**
 * 精确二项检验（双侧）
 *
 * ⚠️ 早期版本这里返回的是**计数**而不是概率，导致 p=31 这种不可能的值 ——
 *    报出去的数字必须是概率，不是计数。
 */
function binomTwoSided(k: number, n: number, p = 0.5): number {
  let c = 0;
  for (let i = 0; i <= n; i++) {
    const pr = Math.pow(p, i) * Math.pow(1 - p, n - i);
    if (pr <= Math.pow(p, Math.min(k, n - k)) + 1e-12) c++;
  }
  return c / (n + 1);   // ← 概率 = 满足条件的项数 / 总项数
}

function analyze(label: string, getSim: (r: any) => Record<string, number>) {
  console.log(`\n${'='.repeat(70)}\n${label}\n${'='.repeat(70)}`);

  // 1. 对角线优势
  const deltas: number[] = [];
  for (const r of ok) {
    if (r.arm !== 'constrained') continue;
    const self = getSim(r)[r.sourceProfile];
    const others = Object.entries(getSim(r)).filter(([k]) => k !== r.sourceProfile).map(([, v]) => v);
    deltas.push(self - Math.max(...others));
  }
  const pos = deltas.filter(d => d > 0).length;
  const p = binomTwoSided(pos, deltas.length);
  console.log(`对角线优势：${pos}/${deltas.length} 为正  双侧符号检验 p=${p.toFixed(4)}`);
  console.log(`  平均优势 = ${(deltas.reduce((a, b) => a + b, 0) / deltas.length).toFixed(2)} 分`);
  console.log(`  中位优势 = ${deltas.slice().sort((a, b) => a - b)[Math.floor(deltas.length / 2)].toFixed(2)} 分`);

  // 2. 各组对各档案
  console.log('\n各组 × 各档案 均值：');
  process.stdout.write('  组'.padEnd(22));
  for (const p2 of SAMPLE_PROFILES) process.stdout.write(p2.id.padEnd(12));
  console.log('');
  const arms: [string, string | null][] = [['baseline', null], ...SAMPLE_PROFILES.map(p => ['constrained', p.id] as [string, string])];
  for (const [arm, prof] of arms) {
    const rs = ok.filter(r => r.arm === arm && r.sourceProfile === prof);
    if (!rs.length) continue;
    process.stdout.write(`  ${(prof || 'baseline').padEnd(20)}`);
    for (const p2 of SAMPLE_PROFILES) {
      const m = rs.reduce((s, r) => s + getSim(r)[p2.id], 0) / rs.length;
      const isSelf = prof === p2.id;
      process.stdout.write((isSelf ? `★${m.toFixed(1)}` : ` ${m.toFixed(1)}`).padEnd(12));
    }
    console.log('');
  }

  // 3. 约束组 vs 基线组
  console.log('\n约束有效性（约束组 − 基线组，对各自档案）：');
  for (const p2 of SAMPLE_PROFILES) {
    const b = ok.filter(r => r.arm === 'baseline').map(r => getSim(r)[p2.id]);
    const c = ok.filter(r => r.sourceProfile === p2.id).map(r => getSim(r)[p2.id]);
    const mb = b.reduce((a, x) => a + x, 0) / b.length;
    const mc = c.reduce((a, x) => a + x, 0) / c.length;
    console.log(`  ${p2.id.padEnd(12)} baseline=${mb.toFixed(1)}  constrained=${mc.toFixed(1)}  Δ=${(mc - mb).toFixed(1)}`);
  }

  // 4. 分数分布（地板效应）
  const all: number[] = [];
  for (const r of ok) for (const v of Object.values(getSim(r))) all.push(v);
  all.sort((a, b) => a - b);
  const inBand = all.filter(v => v >= 70 && v <= 85).length / all.length * 100;
  console.log(`\n分数分布：min=${all[0]} 中位=${all[Math.floor(all.length / 2)]} max=${all[all.length - 1]}  落在 70-85 的占比=${inBand.toFixed(0)}%`);
}

analyze('【修前】旧指标（Jaccard + 相对差语气温度）', r => r.similarity);
analyze('【修后】新指标（覆盖率 + 固定量程语气温度）', r => {
  const m: Record<string, number> = {};
  for (const p of SAMPLE_PROFILES) {
    const rec = rescored.find(x => x.id === r.id)!;
    m[p.id] = rec.sim[p.id];
  }
  return m;
});

// 5. 语气温度维度修前 vs 修后
console.log(`\n${'='.repeat(70)}\n语气温度维度相似度：修前 vs 修后\n${'='.repeat(70)}`);
const before = ok.map(r => r.similarity && 0); // 占位
const toneBefore: number[] = [];
for (const r of ok) {
  const genDNA = extractStyleDNA([r.essay]);
  const p = SAMPLE_PROFILES.find(x => x.id === (r.sourceProfile || 'narrative'))!;
  // 修前：相对差
  const u = p.dna.toneScore ?? 0, g = genDNA.toneScore ?? 0;
  const max = Math.max(Math.abs(u), Math.abs(g));
  toneBefore.push(max < 1e-6 ? 1 : Math.max(0, 1 - Math.abs(u - g) / max));
}
const toneAfter = rescored.map(r => r.toneSim[r.sourceProfile || 'narrative']);
console.log(`修前 均值 = ${(toneBefore.reduce((a, b) => a + b, 0) / toneBefore.length * 100).toFixed(1)}%  （0% 的样本数 = ${toneBefore.filter(v => v === 0).length}/${toneBefore.length}）`);
console.log(`修后 均值 = ${(toneAfter.reduce((a, b) => a + b, 0) / toneAfter.length * 100).toFixed(1)}%  （0% 的样本数 = ${toneAfter.filter(v => v === 0).length}/${toneAfter.length}）`);

console.log(`\n重算结果已写入 ${outPath}`);

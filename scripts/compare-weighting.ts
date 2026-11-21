/**
 * 对比实验：等权平均 vs 数据驱动权重（判别力加权）
 *
 * 动机（2026-11-22 真实数据实验发现）
 * ------------------------------------
 * 风格相似度在跨风格区分上**不可分辨**（对角线优势 18-20/30，p=1.00）。
 * 逐层归因发现根因：**14 维等权平均把区分度抹平了** ——
 *   - 真正能区分风格的维度（句长 / 节奏 / 正式度）只占 3/14
 *   - 其余维度（第一人称比例、对话密度…）谁都一样，贡献不了区分度，
 *     还带集合不同的随机噪声
 *   - 结果：连「句长 7.1 vs 41.2」的两个档案，距离也只有 71
 *
 * 权重不是拍脑袋 —— 用**档案间该维度的判别力**（标准差）来定：
 *   w_d ∝ std(档案1..N 在维度 d 上的值)
 *
 * ★ 关键：权重**只用档案数据**算（5 个档案 × 14 维），
 *   完全不看生成的作文 → 不是「用同一批数据定权重又验证权重」的循环论证。
 *
 * 用法：npx tsx scripts/compare-weighting.ts
 */
import { readFileSync } from 'node:fs';
import { extractStyleDNA } from '../lib/style-dna';
import { computeStyleMatch, type DimensionScore } from '../lib/style-match';
import { SAMPLE_PROFILES } from '../lib/sample-profiles';

const rows = readFileSync('exp/style-discrimination/results.jsonl', 'utf8')
  .split('\n').filter(Boolean).map(l => JSON.parse(l));
const ok = rows.filter(r => r.ok && r.essay);

// ── 1. 从**档案数据**算每个维度的判别力（标准差）──
const archiveDNA = SAMPLE_PROFILES.map(p => extractStyleDNA(p.samples));
const dimKeys = computeStyleMatch(archiveDNA[0], archiveDNA[1]).dimensions.map(d => d.key);

const stats: { key: string; label: string; std: number; vals: number[] }[] = dimKeys.map(key => {
  const vals = archiveDNA.map(dna => {
    // 用一个「自己 vs 自己」的矩阵取该维度在每个档案上的值
    const self = computeStyleMatch(dna, dna).dimensions.find(d => d.key === key)!;
    return self.userValue;
  });
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const std = Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length);
  const label = computeStyleMatch(archiveDNA[0], archiveDNA[0]).dimensions.find(d => d.key === key)!.label;
  return { key, label, std, vals };
});

console.log('=== 各维度的档案间判别力（标准差；只用档案数据）===');
const sorted = [...stats].sort((a, b) => b.std - a.std);
for (const s of sorted) {
  const bar = '█'.repeat(Math.min(40, Math.round(s.std * 20)));
  console.log(`${s.label.padEnd(10)} std=${s.std.toFixed(4).padStart(8)}  ${bar}`);
}

// ── 2. 构造加权总分 ──
// 归一化权重：w_d = std_d / Σstd
const sumStd = stats.reduce((a, s) => a + s.std, 0);
const weights = new Map(stats.map(s => [s.key, sumStd > 0 ? s.std / sumStd : 1 / stats.length]));

// 权重的锐度参数：^gamma。gamma=0 → 等权；gamma=1 → 完全按判别力
const GAMMA = Number(process.env.EXP_GAMMA || 1);
const wOf = (key: string) => {
  const base = weights.get(key)!;
  const eq = 1 / stats.length;
  return Math.pow(base / eq, GAMMA);
};
const wSum = dimKeys.reduce((a, k) => a + wOf(k), 0);

console.log(`\n=== 权重（gamma=${GAMMA}）===\n` + dimKeys
  .map(k => {
    const st = stats.find(s => s.key === k)!;
    const w = wOf(k) / wSum;
    return `${st.label.padEnd(10)} ${(w * 100).toFixed(1).padStart(5)}%  (等权 ${(100 / dimKeys.length).toFixed(1)}%)`;
  }).join('\n'));

function weightedTotal(dims: DimensionScore[]): number {
  let num = 0, den = 0;
  for (const d of dims) {
    if (d.skipped) continue;
    const w = wOf(d.key);
    num += w * d.similarity;
    den += w;
  }
  return den > 0 ? Math.round((num / den) * 100) : 0;
}

// ── 3. 在作文上算两种口径 ──
function binomTwoSided(k: number, n: number, p = 0.5): number {
  let c = 0;
  for (let i = 0; i <= n; i++) {
    const pr = Math.pow(p, i) * Math.pow(1 - p, n - i);
    if (pr <= Math.pow(p, Math.min(k, n - k)) + 1e-12) c++;
  }
  return c / (n + 1);
}

interface Cell { id: string; arm: string; sourceProfile: string | null; eq: Record<string, number>; wt: Record<string, number>; }

const cells: Cell[] = [];
for (const r of ok) {
  const genDNA = extractStyleDNA([r.essay]);
  const eq: Record<string, number> = {}, wt: Record<string, number> = {};
  for (const p of SAMPLE_PROFILES) {
    const m = computeStyleMatch(p.dna, genDNA);
    eq[p.id] = m.total;
    wt[p.id] = weightedTotal(m.dimensions);
  }
  cells.push({ id: r.id, arm: r.arm, sourceProfile: r.sourceProfile, eq, wt });
}

function report(label: string, get: (c: Cell) => Record<string, number>) {
  console.log(`\n${'='.repeat(72)}\n${label}\n${'='.repeat(72)}`);

  const deltas: number[] = [];
  const perArm: Record<string, number[]> = {};
  for (const c of cells) {
    if (c.arm !== 'constrained' || !c.sourceProfile) continue;
    const self = get(c)[c.sourceProfile];
    const others = Object.entries(get(c)).filter(([k]) => k !== c.sourceProfile).map(([, v]) => v);
    const d = self - Math.max(...others);
    deltas.push(d);
    (perArm[c.sourceProfile] ||= []).push(d);
  }
  const pos = deltas.filter(d => d > 0).length;
  console.log(`对角线优势：${pos}/${deltas.length} 为正   双侧符号检验 p=${binomTwoSided(pos, deltas.length).toFixed(4)}`);
  console.log(`平均优势 = ${(deltas.reduce((a, b) => a + b, 0) / deltas.length).toFixed(2)} 分`);
  console.log('\n分组看（哪套档案被区分出来了）：');
  for (const [arm, ds] of Object.entries(perArm)) {
    const p = ds.filter(d => d > 0).length;
    console.log(`  ${arm.padEnd(12)} ${p}/${ds.length} 为正  平均优势=${(ds.reduce((a, b) => a + b, 0) / ds.length).toFixed(2)}`);
  }

  console.log('\n各组 × 各档案（★ = 该组自己的档案）：');
  process.stdout.write('  组'.padEnd(20));
  for (const p of SAMPLE_PROFILES) process.stdout.write(p.id.padEnd(11));
  console.log('');
  const arms: [string, string | null][] = [['baseline', null], ...SAMPLE_PROFILES.map(p => ['constrained', p.id] as [string, string])];
  for (const [arm, prof] of arms) {
    const cs = cells.filter(c => c.arm === arm && c.sourceProfile === prof);
    if (!cs.length) continue;
    process.stdout.write(`  ${(prof || 'baseline').padEnd(18)}`);
    for (const p of SAMPLE_PROFILES) {
      const m = cs.reduce((s, c) => s + get(c)[p.id], 0) / cs.length;
      process.stdout.write((prof === p.id ? `★${m.toFixed(1)}` : ` ${m.toFixed(1)}`).padEnd(11));
    }
    console.log('');
  }

  const all: number[] = [];
  for (const c of cells) for (const v of Object.values(get(c))) all.push(v);
  all.sort((a, b) => a - b);
  console.log(`\n分数分布：min=${all[0]} 中位=${all[Math.floor(all.length / 2)]} max=${all[all.length - 1]}`);
}

report('【A】等权平均（当前实现）', c => c.eq);
report(`【B】判别力加权（gamma=${GAMMA}）`, c => c.wt);

// 灵敏度：gamma 扫描
console.log(`\n${'='.repeat(72)}\ngamma 灵敏度扫描\n${'='.repeat(72)}`);
for (const g of [0, 0.5, 1, 2, 3]) {
  process.env.EXP_GAMMA = String(g);
  const deltas: number[] = [];
  for (const r of ok) {
    if (r.arm !== 'constrained' || !r.sourceProfile) continue;
    const genDNA = extractStyleDNA([r.essay]);
    const sims: Record<string, number> = {};
    for (const p of SAMPLE_PROFILES) {
      const m = computeStyleMatch(p.dna, genDNA);
      let num = 0, den = 0;
      for (const d of m.dimensions) {
        if (d.skipped) continue;
        const base = weights.get(d.key)!;
        const w = Math.pow(base / (1 / stats.length), g);
        num += w * d.similarity; den += w;
      }
      sims[p.id] = den > 0 ? Math.round((num / den) * 100) : 0;
    }
    const self = sims[r.sourceProfile];
    const others = Object.entries(sims).filter(([k]) => k !== r.sourceProfile).map(([, v]) => v);
    deltas.push(self - Math.max(...others));
  }
  const pos = deltas.filter(d => d > 0).length;
  console.log(`gamma=${g.toFixed(1)}  ${pos}/${deltas.length} 为正  p=${binomTwoSided(pos, deltas.length).toFixed(4)}  平均优势=${(deltas.reduce((a, b) => a + b, 0) / deltas.length).toFixed(2)}`);
}

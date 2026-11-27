/**
 * 分析：量化风格指令的效果（V0 生产 prompt / V1 +量化指令 / V2 +量化+few-shot强化）
 *
 * 读数（每个变体 × 档案）
 *   1. 对自己档案的相似度（绝对提升）
 *   2. **对角线优势**（能否定向到具体那个风格，而不是"整体变得更像短句/长句"）
 *   3. **AI 味分**（★ 关键：追求"像"会不会推高 AI 味？两者是否对立？）
 *   4. 与基线组（v0.7.1 的无约束组）的差 —— 风格复现强度
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const V071 = readFileSync(join(ROOT, 'exp', 'style-discrimination', 'results.jsonl'), 'utf8')
  .split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(r => r.ok);
const VD = readFileSync(join(ROOT, 'exp', 'quant-directive', 'results.jsonl'), 'utf8')
  .split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(r => r.ok);

function binomTwoSided(k: number, n: number, p = 0.5): number {
  if (n === 0) return 1;
  let c = 0;
  for (let i = 0; i <= n; i++) {
    const pr = Math.pow(p, i) * Math.pow(1 - p, n - i);
    if (pr <= Math.pow(p, Math.min(k, n - k)) + 1e-12) c++;
  }
  return c / (n + 1);
}

interface Agg {
  n: number; self: number; diag: number; diagPos: number; ai: number;
}

function agg(rows: any[], profile: string): Agg {
  const rs = rows.filter(r => r.sourceProfile === profile || r.profile === profile);
  if (!rs.length) return { n: 0, self: 0, diag: 0, diagPos: 0, ai: 0 };
  let self = 0, diag = 0, diagPos = 0, ai = 0;
  for (const r of rs) {
    const sim = r.similarity ?? r.sim;
    if (!sim) continue;
    const s = sim[profile];
    const others = Object.entries(sim).filter(([k]) => k !== profile).map(([, v]) => v as number);
    const maxOther = Math.max(...others);
    self += s; diag += s - maxOther; if (s > maxOther) diagPos++;
    ai += r.aiScore ?? 0;
  }
  return { n: rs.length, self: self / rs.length, diag: diag / rs.length, diagPos, ai: ai / rs.length };
}

const PROFILES = ['plain', 'formal'];

console.log('='.repeat(96));
console.log('量化风格指令的效果（V0 = 当前生产 prompt，V1 = +量化指令，V2 = +量化+few-shot 强化）');
console.log('='.repeat(96));

for (const pid of PROFILES) {
  const v0 = agg(V071, pid);
  const v1 = agg(VD.filter(r => r.variant === 'V1'), pid);
  const v2 = agg(VD.filter(r => r.variant === 'V2'), pid);
  // 基线组（无风格约束）
  const base = V071.filter(r => r.arm === 'baseline');
  const bSelf = base.reduce((s, r) => s + r.similarity[pid], 0) / base.length;
  const bAi = base.reduce((s, r) => s + r.aiScore, 0) / base.length;

  console.log(`\n【${pid}】`);
  console.log(`  ${'变体'.padEnd(22)}${'对自己档案'.padEnd(14)}${'对角线优势'.padEnd(14)}${'对角线正向'.padEnd(12)}AI 味分`);
  const rowsOut = [
    ['基线（无约束）', { self: bSelf, diag: NaN, diagPos: NaN, ai: bAi }, base.length],
    ['V0 当前生产 prompt', v0, v0.n],
    ['V1 +量化指令', v1, v1.n],
    ['V2 +量化+few-shot 强化', v2, v2.n],
  ] as const;
  for (const [name, a, n] of rowsOut) {
    if (!n) { console.log(`  ${name.padEnd(22)}（无数据）`); continue; }
    const diagTxt = Number.isNaN(a.diag) ? '—' : (a.diag >= 0 ? `+${a.diag.toFixed(2)}` : a.diag.toFixed(2));
    const posTxt = Number.isNaN(a.diagPos) ? '—' : `${a.diagPos}/${n}`;
    console.log(`  ${name.padEnd(22)}${(a.self.toFixed(1)).padEnd(14)}${diagTxt.padEnd(14)}${posTxt.padEnd(12)}${a.ai.toFixed(1)}`);
  }

  // 相对 V0 的变化
  if (v1.n && v0.n) {
    console.log(`  → V1 vs V0：对自己档案 ${(v1.self - v0.self >= 0 ? '+' : '')}${(v1.self - v0.self).toFixed(2)} 分　` +
                `对角线优势 ${(v1.diag - v0.diag >= 0 ? '+' : '')}${(v1.diag - v0.diag).toFixed(2)} 分　` +
                `AI 味 ${(v1.ai - v0.ai >= 0 ? '+' : '')}${(v1.ai - v0.ai).toFixed(1)} 分`);
  }
  if (v2.n && v1.n) {
    console.log(`  → V2 vs V1：对自己档案 ${(v2.self - v1.self >= 0 ? '+' : '')}${(v2.self - v1.self).toFixed(2)} 分　` +
                `对角线优势 ${(v2.diag - v1.diag >= 0 ? '+' : '')}${(v2.diag - v1.diag).toFixed(2)} 分　` +
                `AI 味 ${(v2.ai - v1.ai >= 0 ? '+' : '')}${(v2.ai - v1.ai).toFixed(1)} 分`);
  }
  // 符号检验：V1/V2 的对角线方向
  for (const [vn, vv] of [['V1', v1], ['V2', v2]] as const) {
    if (!vv.n) continue;
    const rs = VD.filter(r => r.variant === vn && (r.profile === pid));
    let pos = 0;
    for (const r of rs) {
      const sim = r.similarity;
      const s = sim[pid];
      const others = Object.entries(sim).filter(([k]) => k !== pid).map(([, v]) => v as number);
      if (s > Math.max(...others)) pos++;
    }
    const p = binomTwoSided(pos, rs.length);
    console.log(`  → ${vn} 对角线符号检验：${pos}/${rs.length} 正，P(X≥${pos}) = ${p.toFixed(4)} ${p < 0.05 ? '✓ 显著' : '✗ 不显著'}`);
  }
}

console.log(`\n${'='.repeat(96)}`);
console.log('★ 关键交叉读数：「像用户」与「不像 AI」在两个方向上是否一致？');
console.log('='.repeat(96));
for (const pid of PROFILES) {
  const v0 = agg(V071, pid);
  const v1 = agg(VD.filter(r => r.variant === 'V1'), pid);
  const v2 = agg(VD.filter(r => r.variant === 'V2'), pid);
  const dSelf = (v1.self - v0.self) + (v2.self - v0.self);
  const dAi = (v1.ai - v0.ai) + (v2.ai - v0.ai);
  const verdict = dSelf > 0 && dAi < 0 ? '★ 同向（既更像又更不像 AI）'
    : dSelf > 0 && dAi > 0 ? '⚠️ 对立（更像了，但 AI 味也涨了）'
    : dSelf <= 0 && dAi < 0 ? '仅 AI 味改善' : '无改善';
  console.log(`  ${pid.padEnd(10)} Δ更像=${dSelf.toFixed(2)}　ΔAI味=${dAi.toFixed(1)}　⇒ ${verdict}`);
}

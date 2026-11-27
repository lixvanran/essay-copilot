/**
 * 分析：LLM 成对判定 vs 规则指标（同一批作文）
 *
 * 读数
 * ----
 * 1. 位置一致率（**硬闸**）：< 0.5 ⇒ 该对比判「不可用」（判官在随机作答）
 * 2. 两票合并后的准确率（把 A/B 顺序的两票合并成一个结论）
 * 3. 符号检验（逐题方向）
 * 4. 与规则指标在**同一批作文**上的读数对照
 *
 * 用法：npx tsx scripts/analyze-llm-judge.ts
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const OUT_DIR = join(process.cwd(), 'exp', 'llm-judge');
const RESULTS = join(OUT_DIR, 'results.jsonl');
const RESCORE = join(process.cwd(), 'exp', 'style-discrimination', 'rescored.json');

type Row = {
  id: string; essayId: string; pair: string; order: 'AB' | 'BA';
  ok: boolean; answer?: 'A' | 'B' | 'C'; failureKind?: string;
};

const rows: Row[] = readFileSync(RESULTS, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const okRows = rows.filter(r => r.ok);
const fails = rows.filter(r => !r.ok);

console.log(`判定记录：${rows.length} 条，成功 ${okRows.length}，失败 ${fails.length}`);
if (fails.length) {
  const byKind: Record<string, number> = {};
  for (const f of fails) byKind[f.failureKind || '?'] = (byKind[f.failureKind || '?'] || 0) + 1;
  console.log(`  失败分类：${JSON.stringify(byKind)}`);
}

function binomTwoSided(k: number, n: number, p = 0.5): number {
  if (n === 0) return 1;
  let c = 0;
  for (let i = 0; i <= n; i++) {
    const pr = Math.pow(p, i) * Math.pow(1 - p, n - i);
    if (pr <= Math.pow(p, Math.min(k, n - k)) + 1e-12) c++;
  }
  return c / (n + 1);
}

// 规则指标读数（v0.7.1 的 rescored.json）
const rescored: any[] = existsSync(RESCORE) ? JSON.parse(readFileSync(RESCORE, 'utf8')) : [];

function ruleAdvantage(essayId: string, pair: string): number | null {
  const rec = rescored.find(r => r.id === essayId);
  if (!rec) return null;
  const [a, b] = pair.split('-');
  return rec.sim[a] - rec.sim[b];
}

const pairs = [...new Set(okRows.map(r => r.pair))];
const overallCorrect: number[] = [];
const overallUnusable: string[] = [];

console.log(`\n${'='.repeat(74)}`);
console.log('LLM 成对判定 vs 规则指标（同一批 v0.7.1 真实生成作文）');
console.log('='.repeat(74));

for (const pair of pairs) {
  const [a, b] = pair.split('-');
  const pr = okRows.filter(r => r.pair === pair);

  // ── 位置一致率（硬闸）──
  const byEssay = new Map<string, Row[]>();
  for (const r of pr) {
    if (!byEssay.has(r.essayId)) byEssay.set(r.essayId, []);
    byEssay.get(r.essayId)!.push(r);
  }
  let bothOrders = 0, consistent = 0;
  const merged: { essayId: string; pick: 'A' | 'B' | 'C'; correct: boolean; ruleAdv: number | null }[] = [];

  for (const [essayId, rs] of byEssay) {
    const ab = rs.find(r => r.order === 'AB');
    const ba = rs.find(r => r.order === 'BA');
    if (!ab || !ba) continue;
    bothOrders++;
    // 换算到统一坐标系（BA 顺序下 A/B 标签相反）
    const pickAB = ab.answer!;
    const pickBA = ba.answer === 'C' ? 'C' : (ba.answer === 'A' ? 'B' : 'A');
    if (pickAB === pickBA) consistent++;

    // 两票合并：C 需要两票都是 C 才算 C；否则取一致方
    let pick: 'A' | 'B' | 'C';
    if (pickAB === pickBA) pick = pickAB;
    else pick = pickAB === 'C' ? pickBA : pickAB;

    // 该作文「本该」像谁：它是用哪套档案生成的
    const src = rows.find(r => r.essayId === essayId);
    void src;
    const ruleAdv = ruleAdvantage(essayId, pair);
    merged.push({ essayId, pick, correct: false, ruleAdv });
  }

  // 「正确答案」需要知道作文是用哪套档案生成的 → 从 style-discrimination 的原始记录取
  const srcRows = readFileSync(join(process.cwd(), 'exp', 'style-discrimination', 'results.jsonl'), 'utf8')
    .split('\n').filter(Boolean).map(l => JSON.parse(l));
  const srcOf = new Map<string, string>();
  for (const r of srcRows) if (r.ok) srcOf.set(r.id, r.sourceProfile);

  let correct = 0, cVotes = 0;
  for (const m of merged) {
    const truth = srcOf.get(m.essayId);
    m.correct = truth === a ? m.pick === 'A' : truth === b ? m.pick === 'B' : false;
    if (m.pick === 'C') cVotes++;
    if (m.correct) correct++;
  }

  const agreement = bothOrders > 0 ? consistent / bothOrders : 0;

  // ★★ 位置偏差检测（2026-11-27 实测补上）
  //   一致率 < 0.5 只能抓住「随机作答」；
  //   但**一致率高恰恰可能是稳定的位置偏好**（判官总选第二个 ⇒ 两序都一致）
  //   ⇒ 必须另查：AB 序选 A 的比例 vs BA 序选 A 的比例
  //   两者差得远 ⇒ 判官有位置偏好 ⇒ 该对比的「判对率」被基线污染 ⇒ 不可用
  // ⚠️ 这里曾经写成「非 C 的数量」⇒ 与分母恒等 ⇒ 偏差永远 0（自检发现）
  const pickAinAB = pr.filter(r => r.order === 'AB' && r.answer === 'A').length;
  const nonC_AB = pr.filter(r => r.order === 'AB' && r.answer !== 'C').length;
  const pickAinBA = pr.filter(r => r.order === 'BA' && r.answer === 'A').length;
  const nonC_BA = pr.filter(r => r.order === 'BA' && r.answer !== 'C').length;
  // ★ 自检：分子/分母若恒等，说明 filter 写错了（本脚本曾栽在这）⇒ 响亮失败
  if (nonC_AB > 0 && pickAinAB === nonC_AB && nonC_BA > 0 && pickAinBA === nonC_BA) {
    console.error('✗ 位置偏差自检失败：AB 与 BA 的「选 A」比例都恒为 1 —— filter 写错了');
    process.exit(1);
  }
  const pA_AB = nonC_AB > 0 ? pickAinAB / nonC_AB : 0.5;
  const pA_BA = nonC_BA > 0 ? pickAinBA / nonC_BA : 0.5;
  const positionBias = Math.abs(pA_AB - pA_BA);

  // 位置偏好基线下的期望判对率：
  //   恒选某一侧 ⇒ 每对的 10 篇一半来自 A 档案、一半来自 B 档案 ⇒ 期望 50%
  const baseline = 0.5;

  const usable = agreement >= 0.5 && positionBias < 0.4;
  if (!usable) overallUnusable.push(pair);
  const biased = positionBias >= 0.4;

  // 规则指标在同一批上的优势方向
  const ruleDeltas = merged.map(m => m.ruleAdv).filter((x): x is number => x !== null);
  const rulePos = ruleDeltas.filter(d => d > 0).length;

  const unusableReason = agreement < 0.5
    ? '位置一致率 < 0.5 ⇒ 判官在随机作答'
    : biased ? `位置偏好过强（偏差 ${(positionBias * 100).toFixed(0)} 个点）⇒ 判对率被基线污染` : '未知';
  console.log(`\n【${pair}】  ${usable ? '✓ 可用' : `✗ 不可用（${unusableReason}）`}`);
  console.log(`  样本：${merged.length} 篇（两序都有）｜位置一致率 = ${(agreement * 100).toFixed(0)}%（${consistent}/${bothOrders}）`);
  console.log(`  ★ 位置偏差：AB序选A ${(pA_AB * 100).toFixed(0)}% · BA序选A ${(pA_BA * 100).toFixed(0)}% ⇒ 偏差 ${(positionBias * 100).toFixed(0)} 个点${biased ? '  ← ⚠️ 有位置偏好' : ''}`);
  console.log(`  LLM 判官：判对 ${correct}/${merged.length} = ${((correct / Math.max(merged.length, 1)) * 100).toFixed(0)}%　｜选 C（都不像）${cVotes} 次`);
  console.log(`  位置偏好基线下的期望判对率 = ${(baseline * 100).toFixed(0)}% ⇒ 实测超出基线 ${(((correct / Math.max(merged.length, 1)) - baseline) * 100).toFixed(0)} 个点`);
  if (usable) {
    const p = binomTwoSided(correct, merged.length);
    console.log(`  符号检验（支持尾）：P(X≥${correct}) = ${p.toFixed(4)}  ${p < 0.05 ? '✓ 显著' : '✗ 不显著'}`);
  } else if (biased) {
    console.log(`  ✗ 该对比判为不可用 —— 位置偏好过强（偏差 ${(positionBias * 100).toFixed(0)} 个点），判对率被基线污染`);
  }
  console.log(`  规则指标（同批）：${rulePos}/${ruleDeltas.length} 方向为正  平均优势=${ruleDeltas.length ? (ruleDeltas.reduce((a, b) => a + b, 0) / ruleDeltas.length).toFixed(2) : '—'} 分`);
  // ★ 不可用的对比**不计入总读数**（否则总读数被污染的对比拉高）
  if (usable) overallCorrect.push(...merged.map(m => (m.correct ? 1 : 0)));
}

console.log(`\n${'='.repeat(74)}`);
if (overallUnusable.length) {
  console.log(`⚠️ 以下对比按位置一致率硬闸判为不可用：${overallUnusable.join('、')}`);
  console.log('   （不可用的对比不计入总读数）');
}
const usablePairs = pairs.filter(p => !overallUnusable.includes(p));
console.log(`\n【总读数（仅计可用对比）】`);
const n = overallCorrect.length;
const k = overallCorrect.reduce((a, b) => a + b, 0);
console.log(`  判对 ${k}/${n} = ${((k / Math.max(n, 1)) * 100).toFixed(0)}%`);
console.log(`  符号检验（支持尾）P(X≥${k}) = ${binomTwoSided(k, n).toFixed(4)}  ${binomTwoSided(k, n) < 0.05 ? '✓ 显著 —— LLM 判官能区分风格' : '✗ 不显著'}`);
console.log(`  可用对比：${usablePairs.join('、') || '（无）'}`);

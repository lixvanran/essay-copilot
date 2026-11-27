/**
 * 统计函数（跨项目可复用）
 *
 * ★ 为什么要抽出来：2026-11-27 实测发现，**连续两轮实验都用了同一个错误的
 *   二项分布实现**（漏了组合数 C(n,i)）⇒ 所有 p 值恒为 1.0000，
 *   把「10/10 全对」这种极显著的结果也报成了不显著。
 *   ⇒ 统计函数必须**独立实现 + 独立测试**，不能每个脚本各写一份。
 */

/**
 * 组合数 C(n, k)
 */
export function comb(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  let c = 1;
  for (let i = 0; i < k; i++) c = (c * (n - i)) / (i + 1);
  return Math.round(c);
}

/**
 * 二项分布 pmf：P(X = k)
 */
export function binomPmf(k: number, n: number, p = 0.5): number {
  if (k < 0 || k > n) return 0;
  return comb(n, k) * Math.pow(p, k) * Math.pow(1 - p, n - k);
}

/**
 * 精确二项检验（双侧）
 *
 * 做法：把所有 **概率不大于观察值** 的结果都算进来
 *      ⇒ p = Σ_{i: pmf(i) ≤ pmf(k)} pmf(i)
 * 这是 R 的 `binom.test` 的双侧定义。
 *
 * ⚠️ 旧实现（已废弃，别用）：`pr <= p**min(k, n-k)` —— **漏了组合数**，
 *   导致所有 pmf 被算成同一个值 ⇒ p 恒为 1.0。
 */
export function binomTwoSided(k: number, n: number, p = 0.5): number {
  if (n === 0) return 1;
  if (k < 0 || k > n) return 1;
  const obs = binomPmf(k, n, p);
  let total = 0;
  for (let i = 0; i <= n; i++) {
    const pi = binomPmf(i, n, p);
    if (pi <= obs + 1e-15) total += pi;
  }
  return Math.min(1, Math.max(0, total));
}

/**
 * 单侧（支持尾）精确二项检验：P(X >= k)
 */
export function binomUpperTail(k: number, n: number, p = 0.5): number {
  if (n === 0) return 1;
  if (k <= 0) return 1;
  if (k > n) return 0;
  let total = 0;
  for (let i = k; i <= n; i++) total += binomPmf(i, n, p);
  return Math.min(1, Math.max(0, total));
}

/**
 * 单侧（反驳尾）精确二项检验：P(X <= k)
 */
export function binomLowerTail(k: number, n: number, p = 0.5): number {
  if (n === 0) return 1;
  if (k >= n) return 1;
  if (k < 0) return 0;
  let total = 0;
  for (let i = 0; i <= k; i++) total += binomPmf(i, n, p);
  return Math.min(1, Math.max(0, total));
}

/**
 * 符号检验（逐题方向）的便捷包装
 *
 * @param positives 正向的题数
 * @param total     总题数
 * @returns { twoSided, upperTail, lowerTail }
 */
export function signTest(positives: number, total: number): {
  twoSided: number; upperTail: number; lowerTail: number;
} {
  return {
    twoSided: binomTwoSided(positives, total),
    upperTail: binomUpperTail(positives, total),
    lowerTail: binomLowerTail(positives, total),
  };
}

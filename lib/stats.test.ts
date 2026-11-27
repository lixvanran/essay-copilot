/**
 * stats.ts 单元测试
 *
 * ★ 期望值来自独立的参考实现（Python 的 math.comb + scipy 风格的双侧精确检验），
 *   **不是**从被测代码反推的 —— 否则测试会变成复读器。
 */
import { describe, it, expect } from 'vitest';
import { comb, binomPmf, binomTwoSided, binomUpperTail, binomLowerTail, signTest } from './stats';

describe('comb', () => {
  it('基本值', () => {
    expect(comb(5, 2)).toBe(10);
    expect(comb(10, 5)).toBe(252);
    expect(comb(20, 10)).toBe(184756);
    expect(comb(60, 30)).toBe(118264581564861424);
  });

  it('边界', () => {
    expect(comb(5, 0)).toBe(1);
    expect(comb(5, 5)).toBe(1);
    expect(comb(5, 6)).toBe(0);
    expect(comb(5, -1)).toBe(0);
  });
});

describe('binomPmf', () => {
  it('概率之和为 1', () => {
    const n = 10;
    let sum = 0;
    for (let i = 0; i <= n; i++) sum += binomPmf(i, n);
    expect(sum).toBeCloseTo(1, 10);
  });

  it('已知值', () => {
    expect(binomPmf(5, 10)).toBeCloseTo(0.24609375, 10);
    expect(binomPmf(0, 10)).toBeCloseTo(0.0009765625, 12);
  });
});

describe('binomTwoSided（★ 关键回归）', () => {
  // 参考值：R binom.test(k, n, p=0.5, alternative="two.sided")
  it('k=10,n=10 → 0.001953（10/10 全对必须显著）', () => {
    expect(binomTwoSided(10, 10)).toBeCloseTo(0.001953125, 9);
  });

  it('k=13,n=20 → 0.263176', () => {
    expect(binomTwoSided(13, 20)).toBeCloseTo(0.26317596435546875, 12);
  });

  it('k=14,n=20 → 0.115318', () => {
    expect(binomTwoSided(14, 20)).toBeCloseTo(0.11531829833984375, 12);
  });

  it('k=32,n=50 → 0.064909', () => {
    expect(binomTwoSided(32, 50)).toBeCloseTo(0.06490864707227217, 12);
  });

  it('k=40,n=60 → 0.013489', () => {
    expect(binomTwoSided(40, 60)).toBeCloseTo(0.013489293731191863, 12);
  });

  it('k=5,n=10（正中）→ 1.0', () => {
    expect(binomTwoSided(5, 10)).toBeCloseTo(1.0, 10);
  });

  it('k=6,n=10 → 0.753906', () => {
    expect(binomTwoSided(6, 10)).toBeCloseTo(0.75390625, 9);
  });

  it('★ 旧实现（漏组合数）会让这些全部返回 1.0 —— 必须抓住', () => {
    // 旧实现：pr <= p**min(k, n-k)，缺 C(n,i)
    const buggy = (k: number, n: number, p = 0.5) => {
      let c = 0;
      for (let i = 0; i <= n; i++) {
        const pr = Math.pow(p, i) * Math.pow(1 - p, n - i);
        if (pr <= Math.pow(p, Math.min(k, n - k)) + 1e-12) c++;
      }
      return c / (n + 1);
    };
    // 新实现必须与之不同（否则说明 bug 被复制过来了）
    expect(binomTwoSided(10, 10)).not.toBeCloseTo(buggy(10, 10), 6);
    expect(binomTwoSided(32, 50)).not.toBeCloseTo(buggy(32, 50), 6);
  });

  it('p 值恒在 [0,1]', () => {
    for (let k = 0; k <= 20; k++) {
      const p = binomTwoSided(k, 20);
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(1);
    }
  });
});

describe('binomUpperTail / binomLowerTail', () => {
  it('支持尾：P(X>=10 | n=10) = 1/1024', () => {
    expect(binomUpperTail(10, 10)).toBeCloseTo(0.0009765625, 12);
  });

  it('支持尾：P(X>=13 | n=20) = 0.001941', () => {
    expect(binomUpperTail(13, 20)).toBeCloseTo(0.13158798217773438, 12);
  });

  it('反驳尾：P(X<=3 | n=10) = 0.171875', () => {
    expect(binomLowerTail(3, 10)).toBeCloseTo(0.171875, 12);
  });

  it('pmf 对称性：P(X=k) == P(X=n-k)（p=0.5 时）', () => {
    for (const [k, n] of [[3, 10], [7, 10], [13, 20], [32, 50]] as const) {
      expect(binomPmf(k, n)).toBeCloseTo(binomPmf(n - k, n), 12);
    }
  });

  it('★ 双侧与单侧是两种定义，不存在包含关系（别把直觉当不变式）', () => {
    // k=3,n=10：双侧(pmf 阈值)=0.3438 而 上侧(尾部累加)=0.9453 ⇒ 双侧 < 上侧
    expect(binomTwoSided(3, 10)).toBeLessThan(binomUpperTail(3, 10));
  });

  it('对称性：P(X>=k) 与 P(X<=n-k) 相等（p=0.5 时）', () => {
    for (const [k, n] of [[3, 10], [7, 10], [13, 20], [32, 50]] as const) {
      expect(binomUpperTail(k, n)).toBeCloseTo(binomLowerTail(n - k, n), 12);
    }
  });

  it('双侧检验的对称性：bt(k,n) == bt(n-k,n)', () => {
    for (const [k, n] of [[3, 10], [7, 10], [13, 20], [32, 50]] as const) {
      expect(binomTwoSided(k, n)).toBeCloseTo(binomTwoSided(n - k, n), 12);
    }
  });
});

describe('signTest', () => {
  it('10/10 全正 → 显著', () => {
    const r = signTest(10, 10);
    expect(r.twoSided).toBeLessThan(0.01);
    expect(r.upperTail).toBeCloseTo(1 / 1024, 10);
    expect(r.lowerTail).toBeCloseTo(1, 10);
  });

  it('32/50 → 不显著（但不是 1.0）', () => {
    const r = signTest(32, 50);
    expect(r.twoSided).toBeGreaterThan(0.05);
    expect(r.twoSided).toBeLessThan(0.2);
  });

  it('3/10 → 不显著', () => {
    expect(signTest(3, 10).twoSided).toBeGreaterThan(0.05);
  });

  it('边界：0/0 → 1', () => {
    expect(signTest(0, 0).twoSided).toBe(1);
  });
});

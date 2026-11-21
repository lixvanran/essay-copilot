/**
 * style-match.ts 单元测试
 *
 * 原则：用 extractStyleDNA 从**真实文本**构造 DNA，不用 mock ——
 *      这样测的是"两个真实文风的距离"，而不是"两个对象的字段差"。
 */
import { describe, it, expect } from 'vitest';
import { extractStyleDNA } from './style-dna';
import { computeStyleMatch, rankCandidateScore } from './style-match';

// ── 测试用真实文风文本 ──

/** 朴素实在型：短句、直白、少修辞 */
const PLAIN = [
  '今天天气很好。我去学校上课。下午体育课打了篮球。玩得很开心。回家路上买了一瓶牛奶。这就是普通的一天，没有什么特别。'
];

/** 文艺感性型：长句、比喻、抒情 */
const LITERARY = [
  '晚春的黄昏像一匹被水浸透的绸缎，软软地搭在校园的梧桐树上。我独自站在操场边，看着那些被风卷起的落叶，忽然觉得，青春大约就是这样的时刻——美丽，寂静，并且正在悄悄逝去。'
];

const PLAIN_DNA = extractStyleDNA(PLAIN);
const LITERARY_DNA = extractStyleDNA(LITERARY);

describe('computeStyleMatch', () => {
  it('自比应得满分 100', () => {
    const r = computeStyleMatch(PLAIN_DNA, PLAIN_DNA);
    expect(r.total).toBe(100);
    expect(r.verdict).toBe('strong-match');
    expect(r.verdictLabel).toBe('很像你');
  });

  it('两次独立提取同一文本，风格应高度一致', () => {
    // 同一文本提取两次（内部有随机性可能，用相近文本）
    const r = computeStyleMatch(PLAIN_DNA, extractStyleDNA(PLAIN));
    expect(r.total).toBeGreaterThanOrEqual(95);
  });

  it('两种迥异文风之间应得低分', () => {
    const r = computeStyleMatch(PLAIN_DNA, LITERARY_DNA);
    expect(r.total).toBeLessThan(80);
  });

  it('输出 14 个维度，每维都有可读解释', () => {
    const r = computeStyleMatch(PLAIN_DNA, LITERARY_DNA);
    expect(r.dimensions.length).toBe(14);
    for (const d of r.dimensions) {
      expect(d.label).toBeTruthy();
      expect(d.explanation).toBeTruthy();
      expect(d.similarity).toBeGreaterThanOrEqual(0);
      expect(d.similarity).toBeLessThanOrEqual(1);
    }
  });

  it('维度 key 唯一且覆盖核心风格面', () => {
    const r = computeStyleMatch(PLAIN_DNA, LITERARY_DNA);
    const keys = r.dimensions.map(d => d.key);
    expect(new Set(keys).size).toBe(keys.length);
    // 关键维度必须存在
    for (const k of ['sentenceLen', 'firstPerson', 'sentencePatterns', 'rhythm', 'functionalWords', 'punctuation']) {
      expect(keys).toContain(k);
    }
  });

  it('总分只对有效维度求等权平均', () => {
    const r = computeStyleMatch(PLAIN_DNA, LITERARY_DNA);
    expect(r.dimensionCount.total).toBe(14);
    expect(r.dimensionCount.valid).toBeLessThanOrEqual(14);
    // 手工复算：等权平均 × 100 四舍五入
    const valid = r.dimensions.filter(d => !d.skipped);
    const manual = Math.round((valid.reduce((s, d) => s + d.similarity, 0) / valid.length) * 100);
    expect(r.total).toBe(manual);
  });

  it('缺失数据的一侧该维度被跳过，且不静默当 0 拉低总分', () => {
    // 构造一个残缺 DNA：抹掉 viewpoint / rhythm / topFunctionalWords
    const broken = {
      ...PLAIN_DNA,
      viewpoint: undefined as any,
      rhythm: undefined as any,
      topFunctionalWords: undefined as any,
      topConnectives: undefined as any,
    };
    const r = computeStyleMatch(broken, PLAIN_DNA);

    const skippedDims = r.dimensions.filter(d => d.skipped);
    expect(skippedDims.length).toBeGreaterThan(0);
    expect(r.dimensionCount.valid).toBeLessThan(r.dimensionCount.total);
    // 关键：有效维度的平均分不该因为跳过的维度而塌下来
    const valid = r.dimensions.filter(d => !d.skipped);
    const manual = Math.round((valid.reduce((s, d) => s + d.similarity, 0) / valid.length) * 100);
    expect(r.total).toBe(manual);
    expect(r.total).toBeGreaterThan(70);
  });

  it('跳过维度的 explanation 明示未计入总分', () => {
    const broken = { ...PLAIN_DNA, viewpoint: undefined as any };
    const r = computeStyleMatch(broken, PLAIN_DNA);
    const skipped = r.dimensions.filter(d => d.skipped);
    expect(skipped.length).toBeGreaterThan(0);
    for (const d of skipped) {
      expect(d.explanation).toContain('未计入总分');
    }
  });

  it('verdict 阈值正确：>=80 strong / >=60 moderate / else weak', () => {
    const r = computeStyleMatch(PLAIN_DNA, LITERARY_DNA);
    if (r.total >= 80) expect(r.verdict).toBe('strong-match');
    else if (r.total >= 60) expect(r.verdict).toBe('moderate-match');
    else expect(r.verdict).toBe('weak-match');
  });

  it('strengths / weaknesses 各不超过 3 个且来自有效维度', () => {
    const r = computeStyleMatch(PLAIN_DNA, LITERARY_DNA);
    expect(r.strengths.length).toBeLessThanOrEqual(3);
    expect(r.weaknesses.length).toBeLessThanOrEqual(3);
    const labels = r.dimensions.filter(d => !d.skipped).map(d => d.label);
    for (const s of r.strengths) expect(labels).toContain(s);
    for (const w of r.weaknesses) expect(labels).toContain(w);
  });

  it('strengths 与 weaknesses 不重叠（有效维度不足 6 时也不能重复报同一项）', () => {
    // 只留 1 个有效维度 —— 若不排除，weaknesses 会把 strengths 原样再报一遍
    const lean = {
      avgSentenceLen: 10,
      sampleCount: 1,
      totalChars: 100
    } as any;
    const r = computeStyleMatch(lean, PLAIN_DNA);
    expect(r.dimensionCount.valid).toBe(1);
    for (const w of r.weaknesses) {
      expect(r.strengths).not.toContain(w);
    }
  });

  it('带免责声明 —— 不能让用户误以为是 AI 平台判定', () => {
    const r = computeStyleMatch(PLAIN_DNA, LITERARY_DNA);
    expect(r.disclaimer).toBeTruthy();
    expect(r.disclaimer).toContain('不等于');
  });

  it('句长相近应高于句长悬殊（相对差而非绝对差语义）', () => {
    const dnaA = extractStyleDNA([
      '这是第一句短话。这是第二句短话。这是第三句稍微长一点点的话，用来凑字数。'
    ]);
    const dnaB = extractStyleDNA([
      '这是第一句短话。这是第二句短话。这是第三句稍微长一点点的话，用来凑字数。'
    ]);
    const dnaC = extractStyleDNA([
      '这是一个非常非常长的句子，它包含了大量的从句和修饰成分，用来把平均句长拉到完全不同的另一个区间，从而验证相对差语义确实不同于绝对差语义，是一个有效的检验方法，需要足够长度。'
    ]);
    const near = computeStyleMatch(dnaA, dnaB);
    const far = computeStyleMatch(dnaA, dnaC);
    expect(near.total).toBeGreaterThan(far.total);
  });

  it('【相对差语义·精确】小差异应严格优于大差异（绝对差语义下二者会相等）', () => {
    // 精确控制句长：用户 20 字
    const user = { ...PLAIN_DNA, avgSentenceLen: 20 };
    // 生成 A：22 字（差 2）　生成 B：30 字（差 10）
    const genA = { ...PLAIN_DNA, avgSentenceLen: 22 };
    const genB = { ...PLAIN_DNA, avgSentenceLen: 30 };

    const simA = computeStyleMatch(user, genA).dimensions.find(d => d.key === 'sentenceLen')!.similarity;
    const simB = computeStyleMatch(user, genB).dimensions.find(d => d.key === 'sentenceLen')!.similarity;

    // 相对差：0.909 > 0.333
    expect(simA).toBeGreaterThan(simB);
    // 绝对差语义下两者都会被 clamp 到 0 → 0 > 0 为假 → 本断言能抓住该变异
    expect(simA).toBeGreaterThan(0);
    expect(simB).toBeGreaterThan(0);
  });

  it('【Jaccard·精确】集合大小不同时，分母必须是并集而非交集/较小集', () => {
    // 用户 10 个功能词，生成 5 个，且生成的 5 个全在用户集合里
    const userWords = Array.from({ length: 10 }, (_, i) => ({ word: `w${i}`, pos: 'x', freq: 1 }));
    const genWords = Array.from({ length: 5 }, (_, i) => ({ word: `w${i}`, pos: 'x', freq: 1 }));

    const user = { ...PLAIN_DNA, topFunctionalWords: userWords };
    const gen = { ...PLAIN_DNA, topFunctionalWords: genWords };

    const sim = computeStyleMatch(user, gen).dimensions.find(d => d.key === 'functionalWords')!.similarity;

    // 正确 Jaccard = 交集5 / 并集10 = 0.5
    expect(sim).toBeCloseTo(0.5, 5);
    // 分母误用 min(size)=5 → 5/5=1.0 → 本断言能抓住该变异
    expect(sim).not.toBe(1);
  });

  it('高频功能词完全相同的一侧 Jaccard 满分，不同则更低', () => {
    const same = computeStyleMatch(PLAIN_DNA, PLAIN_DNA);
    const diff = computeStyleMatch(PLAIN_DNA, LITERARY_DNA);
    const sameFw = same.dimensions.find(d => d.key === 'functionalWords')!;
    const diffFw = diff.dimensions.find(d => d.key === 'functionalWords')!;
    expect(sameFw.similarity).toBe(1);
    expect(diffFw.similarity).toBeLessThanOrEqual(sameFw.similarity);
  });

  it('相同功能词集合应得满分（真实文本同源抽取）', () => {
    const r = computeStyleMatch(PLAIN_DNA, extractStyleDNA(PLAIN));
    const fw = r.dimensions.find(d => d.key === 'functionalWords')!;
    expect(fw.similarity).toBe(1);
  });

  it('不抛异常：任意两个 DNA 都能算出结果', () => {
    const r = computeStyleMatch(PLAIN_DNA, LITERARY_DNA);
    expect(r).toBeDefined();
    expect(typeof r.total).toBe('number');
    expect(Number.isFinite(r.total)).toBe(true);
  });

  // ============================================================
  // 以下三条是 v0.7.0 真实数据实验暴露出来的**指标缺陷**（2026-11-22）
  // 装置：MiniMax-M3 真实生成 40 篇作文，跨 3 套档案互比
  // ============================================================

  it('【缺陷1·已修】语气温度：符号微小时不能直接归零', () => {
    // 缺陷：toneScore 实际值域很小（-0.1~0.1），却用相对差
    //       → 档案 -0.1 vs 生成 +0.1 时，1 - 0.2/0.1 = -1 → clamp 到 0
    // 实测：真实生成的三组里「语气温度」相似度全是 0%
    const user = { ...PLAIN_DNA, toneScore: -0.1 };
    const gen = { ...PLAIN_DNA, toneScore: 0.1 };
    const sim = computeStyleMatch(user, gen).dimensions.find(d => d.key === 'tone')!.similarity;
    expect(sim).toBeGreaterThan(0.5);
  });

  it('【缺陷1·已修】语气温度：完全相反时仍应接近 0', () => {
    const user = { ...PLAIN_DNA, toneScore: -1 };
    const gen = { ...PLAIN_DNA, toneScore: 1 };
    const sim = computeStyleMatch(user, gen).dimensions.find(d => d.key === 'tone')!.similarity;
    expect(sim).toBeLessThan(0.2);
  });

  it('【缺陷1·已修】语气温度：完全相同应满分', () => {
    const user = { ...PLAIN_DNA, toneScore: -0.05 };
    const gen = { ...PLAIN_DNA, toneScore: -0.05 };
    const sim = computeStyleMatch(user, gen).dimensions.find(d => d.key === 'tone')!.similarity;
    expect(sim).toBe(1);
  });

  it('【缺陷2·已修】高频功能词：档案的特征词全覆盖时应满分（不能被并集稀释）', () => {
    // 缺陷：用 Jaccard（交集/并集），但档案 12 词 vs 作文 20 词
    //       → 档案词全被覆盖也只有 12/20 = 60%，系统性偏低
    // 实测：真实生成里「高频功能词」只有 36-42%
    const userWords = Array.from({ length: 12 }, (_, i) => ({ word: `w${i}`, pos: 'x', freq: 1 }));
    const genWords = Array.from({ length: 20 }, (_, i) => ({ word: `w${i}`, pos: 'x', freq: 1 }));
    const user = { ...PLAIN_DNA, topFunctionalWords: userWords };
    const gen = { ...PLAIN_DNA, topFunctionalWords: genWords };
    const sim = computeStyleMatch(user, gen).dimensions.find(d => d.key === 'functionalWords')!.similarity;
    expect(sim).toBe(1);
  });

  it('【缺陷2·已修】高频功能词：覆盖一半应得 0.5（不是 Jaccard 的 12 分母稀释值）', () => {
    const userWords = Array.from({ length: 12 }, (_, i) => ({ word: `w${i}`, pos: 'x', freq: 1 }));
    const genWords = Array.from({ length: 20 }, (_, i) => ({ word: `w${i < 6 ? i : i + 100}`, pos: 'x', freq: 1 }));
    const user = { ...PLAIN_DNA, topFunctionalWords: userWords };
    const gen = { ...PLAIN_DNA, topFunctionalWords: genWords };
    const sim = computeStyleMatch(user, gen).dimensions.find(d => d.key === 'functionalWords')!.similarity;
    expect(sim).toBeCloseTo(0.5, 5);
  });

  it('【缺陷2·已修】常用连接词：同样按覆盖率算，不被并集稀释', () => {
    const userConn = Array.from({ length: 15 }, (_, i) => ({ word: `c${i}`, freq: 1 }));
    const genConn = Array.from({ length: 15 }, (_, i) => ({ word: `c${i}`, freq: 1 }));
    const user = { ...PLAIN_DNA, topConnectives: userConn };
    const gen = { ...PLAIN_DNA, topConnectives: genConn };
    const sim = computeStyleMatch(user, gen).dimensions.find(d => d.key === 'connectives')!.similarity;
    expect(sim).toBe(1);
  });
});

describe('rankCandidateScore（多采样候选排序）', () => {
  // 档位边界直接取自 lib/ai-detector.ts 的 level 分类，不是拍脑袋：
  //   score < 25 → 'human-like'；< 45 → 'slight-ai'；< 65 → 'obvious-ai'
  it('AI 味更低档位的候选一定排在更高档位之前（哪怕后者更像你）', () => {
    const humanLike = rankCandidateScore(10, 50);   // AI 味 10（像人），风格像 50
    const slightAi = rankCandidateScore(40, 95);    // AI 味 40，风格像 95
    expect(humanLike).toBeGreaterThan(slightAi);
  });

  it('同档位内按风格相似度排序（更像你的在前）', () => {
    const moreLike = rankCandidateScore(20, 90);
    const lessLike = rankCandidateScore(20, 60);
    expect(moreLike).toBeGreaterThan(lessLike);
  });

  it('档位边界严格对齐 ai-detector 的 level 阈值', () => {
    // 24.9（human-like）必须高于 25.0（slight-ai）
    expect(rankCandidateScore(24.9, 0)).toBeGreaterThan(rankCandidateScore(25.0, 100));
    // 44.9（slight-ai）必须高于 45.0（obvious-ai）
    expect(rankCandidateScore(44.9, 0)).toBeGreaterThan(rankCandidateScore(45.0, 100));
    // 64.9（obvious-ai）必须高于 65.0（heavy-ai）
    expect(rankCandidateScore(64.9, 0)).toBeGreaterThan(rankCandidateScore(65.0, 100));
  });

  it('全部候选都是重 AI 味时，退化为按风格相似度排序', () => {
    const a = rankCandidateScore(80, 70);
    const b = rankCandidateScore(90, 40);
    expect(a).toBeGreaterThan(b);
  });

  it('分数单调：档位固定时风格像分越高分数越高', () => {
    let prev = -Infinity;
    for (const s of [0, 20, 40, 60, 80, 100]) {
      const v = rankCandidateScore(30, s);
      expect(v).toBeGreaterThan(prev);
      prev = v;
    }
  });

  it('分数是有限数（不会 NaN / Infinity）', () => {
    for (const ai of [0, 25, 50, 75, 100]) {
      for (const st of [0, 50, 100]) {
        expect(Number.isFinite(rankCandidateScore(ai, st))).toBe(true);
      }
    }
  });
});

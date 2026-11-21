/**
 * 风格相似度评分器（v0.7.0）
 *
 * 背景：产品宣称"写得像你"，但此前没有任何东西能证明它像。
 *       lib/ai-detector.ts 里已有一个 styleConsistency，但只用 2 个维度
 *       （句长 + 词汇丰富度）、且是单向的（只看差多少，看不出哪儿不像）。
 *
 * 本模块：
 * - 复用 lib/style-dna.ts 的 extractStyleDNA（不造新仪器）
 * - 对比「用户 DNA」与「生成结果 DNA」，逐维度给相似度 0-1 + 人话解释
 * - 总分 = 等权平均（刻意不做加权 —— 权重是拍脑袋的，见 README 风险说明）
 *
 * 设计约束：
 * 1. 每个维度必须**归一化到可比量纲**再比（比率类直接比，计数类除以 max）
 * 2. 相似度用「相对差」而非绝对差：|a-b| / max(|a|,|b|,ε)
 * 3. 某一侧缺数据 → 该维度不计入总分（标 'skipped'），不静默当 0
 */

import type { StyleDNA } from './style-dna';

export type DimensionVerdict = 'like' | 'partial' | 'unlike';

export type DimensionScore = {
  key: string;
  /** 维度中文名（给用户看） */
  label: string;
  /** 用户 DNA 的值 */
  userValue: number;
  /** 生成结果的对应值 */
  genValue: number;
  /** 值单位（用于显示） */
  unit: string;
  /** 相似度 0-1 */
  similarity: number;
  /** 一句话解释：像在哪 / 不像在哪 */
  explanation: string;
  /** 数据不足时为 true（不计入总分） */
  skipped: boolean;
};

export type StyleMatchResult = {
  /** 总分 0-100（等权平均，只对有效维度） */
  total: number;
  /** 有效维度数 / 总维度数 */
  dimensionCount: { valid: number; total: number };
  dimensions: DimensionScore[];
  /** 总结论 */
  verdict: 'strong-match' | 'moderate-match' | 'weak-match';
  verdictLabel: string;
  /** 最像的 3 个维度 */
  strengths: string[];
  /** 最不像的 3 个维度 */
  weaknesses: string[];
  /** 免责说明（务必随结果展示） */
  disclaimer: string;
};

const EPS = 1e-6;

/**
 * 可能缺失的数值 —— undefined 表示「该侧没有这项数据」，
 * 与「有数据但值是 0」是**两回事**（这是本模块最关键的区分）
 */
type MaybeNum = number | undefined;

/**
 * 相对差相似度：1 = 完全一致，0 = 完全不同
 * 用相对差而非绝对差，这样「用户 20 字 vs 生成 21 字」比「用户 200 字 vs 生成 21 字」更接近
 */
function relSimilarity(a: number, b: number): number {
  const max = Math.max(Math.abs(a), Math.abs(b));
  if (max < EPS) return 1; // 两边都是 0 → 一样
  return Math.max(0, 1 - Math.abs(a - b) / max);
}

/**
 * 有界相似度：适用于取值范围已知的比例类（0-1），用差值直接比
 */
function boundedSimilarity(a: number, b: number): number {
  return Math.max(0, 1 - Math.abs(a - b));
}

/**
 * 有符号量程的有界相似度（值域 [min, max]）
 *
 * v0.7.0 真实数据实验发现的问题：toneScore 用相对差算 →
 *   档案 -0.1 vs 生成 +0.1：max=0.1，|a-b|=0.2 → 1-2 = -1 → clamp 到 0
 *   真实生成的三组里「语气温度」相似度**全是 0%** —— 白送一个零分维度。
 * 原因：toneScore 实际值域只有 -0.1~0.1，但相对差假设量级可比。
 *
 * 修法：按**固定量程**归一化（toneScore 的量程是 [-1, 1]，跨度 2）
 *   -0.1 vs +0.1 → 1 - 0.2/2 = 0.9（合理）
 *   -1   vs +1   → 1 - 2/2   = 0 （合理）
 */
function signedRangeSimilarity(a: number, b: number, range: number): number {
  return Math.max(0, 1 - Math.abs(a - b) / range);
}

/**
 * 覆盖率：|基准 ∩ 被测| / |基准|
 *
 * v0.7.0 真实数据实验发现的问题：功能词/连接词用 Jaccard（交集/并集）
 *   但档案 12 词 vs 作文 20 词 → 档案特征词**全覆盖**也只有 12/20 = 60%
 *   真实生成里「高频功能词」只有 36-42%。
 *
 * 修法：以**档案为基准**算覆盖率 —— 语义更清楚：
 *   「你的风格特征词，有多少被生成作文复现了」
 */
function coverage(base: Set<string>, probe: Set<string>): number {
  if (base.size === 0) return 1; // 基准为空 → 无从违反
  if (probe.size === 0) return 0;
  let hit = 0;
  for (const x of base) if (probe.has(x)) hit++;
  return hit / base.size;
}

/**
 * 把值格式化成可读字符串
 */
function fmt(v: number, unit: string): string {
  switch (unit) {
    case '字': return `${v.toFixed(1)} 字`;
    case '%': return `${(v * 100).toFixed(1)}%`;
    case '次': return `${v.toFixed(1)} 次/百字`;
    case '‰': return `${(v * 1000).toFixed(1)}‰`;
    case '级': return v.toFixed(2);
    default: return v.toFixed(2);
  }
}

/**
 * 判断一个维度是不是"像"
 */
function verdictOf(sim: number): DimensionVerdict {
  if (sim >= 0.85) return 'like';
  if (sim >= 0.6) return 'partial';
  return 'unlike';
}

/**
 * 构造一个维度评分
 *
 * 关键：任一侧为 undefined → 该维度 skipped（不计入总分）。
 * 绝不能把 undefined 兜成 0 参与平均 —— 那会把「没测到」算成「测到很差」，
 * 是失败路径静默归零的典型形态。
 */
function dim(
  key: string,
  label: string,
  userValue: MaybeNum,
  genValue: MaybeNum,
  unit: string,
  similarity: MaybeNum,
  hint: string
): DimensionScore {
  const skipped =
    userValue === undefined || genValue === undefined ||
    !Number.isFinite(userValue) || !Number.isFinite(genValue) ||
    similarity === undefined || !Number.isFinite(similarity);

  const u = userValue ?? 0;
  const g = genValue ?? 0;
  const sim = skipped ? 0 : Math.max(0, Math.min(1, similarity as number));

  let explanation: string;
  if (skipped) {
    explanation = '数据不足，未计入总分';
  } else if (sim >= 0.85) {
    explanation = `很接近：你是 ${fmt(u, unit)}，生成的是 ${fmt(g, unit)}${hint}`;
  } else if (sim >= 0.6) {
    explanation = `大致接近：你是 ${fmt(u, unit)}，生成的是 ${fmt(g, unit)}${hint}`;
  } else {
    explanation = `差得较多：你是 ${fmt(u, unit)}，生成的是 ${fmt(g, unit)}${hint}`;
  }
  return { key, label, userValue: u, genValue: g, unit, similarity: sim, explanation, skipped };
}

/**
 * 多采样候选排序分（v0.7.0）
 *
 * 目标：用户要的是「既不被判定为 AI，又像我」—— 这两个目标会冲突。
 * 处置：**先分档（AI 味档位），档内再按风格相似度排序**。
 *
 * 档位边界**直接取自 lib/ai-detector.ts 的 level 分类**（<25 / <45 / <65），
 * 不是另拍一套阈值 —— 避免两处口径漂移。
 */
export function rankCandidateScore(aiTotal: number, styleTotal: number): number {
  const ai = Number.isFinite(aiTotal) ? aiTotal : 100;
  const st = Number.isFinite(styleTotal) ? styleTotal : 0;
  // 档位基数间隔 400 > 风格分上限 100 → 保证跨档位**严格**不倒挂
  // （间隔必须严格大于风格分上限，否则相邻两档会出现「相等」而非「有序」）
  let tier: number;
  if (ai < 25) tier = 1000;       // human-like —— 最优先
  else if (ai < 45) tier = 600;   // slight-ai
  else if (ai < 65) tier = 200;   // obvious-ai
  else tier = 0;                  // heavy-ai —— 全员不可用时退化为按风格像排
  return tier + st;
}

/**
 * 计算风格相似度
 *
 * @param userDNA  用户范文提取的风格 DNA（基准）
 * @param genDNA   生成作文提取的风格 DNA（被测）
 */
export function computeStyleMatch(userDNA: StyleDNA, genDNA: StyleDNA): StyleMatchResult {
  const dimensions: DimensionScore[] = [];

  // ── 1. 平均句长 ──
  dimensions.push(dim(
    'sentenceLen', '句子长度', userDNA.avgSentenceLen, genDNA.avgSentenceLen, '字',
    relSimilarity(userDNA.avgSentenceLen, genDNA.avgSentenceLen),
    ''
  ));

  // ── 2. 句长波动（标准差）──
  dimensions.push(dim(
    'sentenceStd', '句长波动', userDNA.sentenceLenStd, genDNA.sentenceLenStd, '字',
    relSimilarity(userDNA.sentenceLenStd, genDNA.sentenceLenStd),
    ''
  ));

  // ── 3. 视角偏好（第一人称比例）──
  dimensions.push(dim(
    'firstPerson', '第一人称',
    userDNA.viewpoint?.firstPersonRatio, genDNA.viewpoint?.firstPersonRatio, '%',
    userDNA.viewpoint && genDNA.viewpoint
      ? boundedSimilarity(userDNA.viewpoint.firstPersonRatio, genDNA.viewpoint.firstPersonRatio)
      : undefined,
    ''
  ));

  // ── 4. 第三人称比例 ──
  dimensions.push(dim(
    'thirdPerson', '第三人称',
    userDNA.viewpoint?.thirdPersonRatio, genDNA.viewpoint?.thirdPersonRatio, '%',
    userDNA.viewpoint && genDNA.viewpoint
      ? boundedSimilarity(userDNA.viewpoint.thirdPersonRatio, genDNA.viewpoint.thirdPersonRatio)
      : undefined,
    ''
  ));

  // ── 5. 对话密度 ──
  dimensions.push(dim(
    'dialogue', '对话密度',
    userDNA.dialogueRatio, genDNA.dialogueRatio, '%',
    userDNA.dialogueRatio !== undefined && genDNA.dialogueRatio !== undefined
      ? boundedSimilarity(userDNA.dialogueRatio, genDNA.dialogueRatio)
      : undefined,
    ''
  ));

  // ── 6. 句式偏好（5 个子项取平均）──
  const spKeys = ['parallelRatio', 'contrastRatio', 'rhetoricalQuestionRatio', 'exclamatoryRatio', 'progressiveRatio'] as const;
  const spUser = userDNA.sentencePatterns;
  const spGen = genDNA.sentencePatterns;
  const spAvg: MaybeNum = (spUser && spGen)
    ? spKeys.map(k => boundedSimilarity(spUser[k] ?? 0, spGen[k] ?? 0)).reduce((a, b) => a + b, 0) / spKeys.length
    : undefined;
  dimensions.push(dim(
    'sentencePatterns', '句式偏好',
    spUser?.parallelRatio, spGen?.parallelRatio, '%',
    spAvg,
    '（排比/对比/反问/感叹/渐进 五项综合）'
  ));

  // ── 7. 修辞密度 ──
  const rdKeys = ['metaphor', 'personification', 'parallelism'] as const;
  const rdUser = userDNA.rhetoricalDevices;
  const rdGen = genDNA.rhetoricalDevices;
  const rdAvg: MaybeNum = (rdUser && rdGen)
    ? rdKeys.map(k => relSimilarity(rdUser[k] ?? 0, rdGen[k] ?? 0)).reduce((a, b) => a + b, 0) / rdKeys.length
    : undefined;
  dimensions.push(dim(
    'rhetoric', '修辞密度',
    rdUser?.metaphor, rdGen?.metaphor, '次',
    rdAvg,
    '（比喻/拟人/排比 三项综合）'
  ));

  // ── 8. 标点习惯（感叹号 + 问号 + 省略号 + 破折号，取平均）──
  const pKeys = ['exclamation', 'question', 'ellipsis', 'dash'] as const;
  const pUser = userDNA.punctuation;
  const pGen = genDNA.punctuation;
  const pAvg: MaybeNum = (pUser && pGen)
    ? pKeys.map(k => relSimilarity(pUser[k] ?? 0, pGen[k] ?? 0)).reduce((a, b) => a + b, 0) / pKeys.length
    : undefined;
  dimensions.push(dim(
    'punctuation', '标点习惯',
    pUser?.exclamation, pGen?.exclamation, '‰',
    pAvg,
    '（感叹/问号/省略号/破折号 四项综合）'
  ));

  // ── 9. 节奏（长短句交替 + 句长变异）──
  const rUser = userDNA.rhythm;
  const rGen = genDNA.rhythm;
  const rhythmSim: MaybeNum = (rUser && rGen)
    ? (relSimilarity(rUser.longShortAlternation, rGen.longShortAlternation) +
       relSimilarity(rUser.sentenceVariability, rGen.sentenceVariability)) / 2
    : undefined;
  dimensions.push(dim(
    'rhythm', '句子节奏',
    rUser?.longShortAlternation, rGen?.longShortAlternation, '%',
    rhythmSim,
    '（长短交替 + 句长变化 综合）'
  ));

  // ── 10. 语气温度 ──
  dimensions.push(dim(
    'tone', '语气温度',
    userDNA.toneScore, genDNA.toneScore, '级',
    userDNA.toneScore !== undefined && genDNA.toneScore !== undefined
      ? signedRangeSimilarity(userDNA.toneScore, genDNA.toneScore, 2)  // 值域 [-1,1]
      : undefined,
    ''
  ));

  // ── 11. 正式度 ──
  dimensions.push(dim(
    'formality', '正式度',
    userDNA.formalityScore, genDNA.formalityScore, '级',
    userDNA.formalityScore !== undefined && genDNA.formalityScore !== undefined
      ? boundedSimilarity(userDNA.formalityScore, genDNA.formalityScore)
      : undefined,
    ''
  ));

  // ── 12. 高频功能词重合度（Jaccard）──
  const uFunc = userDNA.topFunctionalWords;
  const gFunc = genDNA.topFunctionalWords;
  const userFuncWords = new Set((uFunc ?? []).slice(0, 20).map(w => w.word));
  const genFuncWords = new Set((gFunc ?? []).slice(0, 20).map(w => w.word));
  const funcSim: MaybeNum = (uFunc && gFunc) ? coverage(userFuncWords, genFuncWords) : undefined;
  dimensions.push(dim(
    'functionalWords', '高频功能词',
    uFunc ? userFuncWords.size : undefined,
    gFunc ? genFuncWords.size : undefined,
    '个',
    funcSim,
    `（你的：${[...userFuncWords].slice(0, 8).join('、') || '无'}）`
  ));

  // ── 13. 常用连接词重合度（Jaccard）──
  const uConn = userDNA.topConnectives;
  const gConn = genDNA.topConnectives;
  const userConn = new Set((uConn ?? []).slice(0, 15).map(c => c.word));
  const genConn = new Set((gConn ?? []).slice(0, 15).map(c => c.word));
  const connSim: MaybeNum = (uConn && gConn) ? coverage(userConn, genConn) : undefined;
  dimensions.push(dim(
    'connectives', '常用连接词',
    uConn ? userConn.size : undefined,
    gConn ? genConn.size : undefined,
    '个',
    connSim,
    `（你的：${[...userConn].slice(0, 6).join('、') || '无'}）`
  ));

  // ── 14. 词汇丰富度 ──
  dimensions.push(dim(
    'vocab', '词汇丰富度',
    userDNA.vocabRichness, genDNA.vocabRichness, '级',
    userDNA.vocabRichness !== undefined && genDNA.vocabRichness !== undefined
      ? relSimilarity(userDNA.vocabRichness, genDNA.vocabRichness)
      : undefined,
    ''
  ));

  // 总分：只对有效维度求平均（跳过 skipped 的）
  const valid = dimensions.filter(d => !d.skipped);
  const total = valid.length > 0
    ? Math.round((valid.reduce((sum, d) => sum + d.similarity, 0) / valid.length) * 100)
    : 0;

  // 排序取最强 / 最弱
  const sorted = [...valid].sort((a, b) => b.similarity - a.similarity);
  const top3 = sorted.slice(0, 3);
  const strengths = top3.map(d => d.label);
  // 最弱项要排除已进 strengths 的 —— 否则有效维度不足 6 时会重复报同一项
  const topKeys = new Set(top3.map(d => d.key));
  const weaknesses = sorted
    .filter(d => !topKeys.has(d.key))
    .slice(-3)
    .reverse()
    .map(d => d.label);

  const verdict: StyleMatchResult['verdict'] =
    total >= 80 ? 'strong-match' : total >= 60 ? 'moderate-match' : 'weak-match';
  const verdictLabel =
    verdict === 'strong-match' ? '很像你'
      : verdict === 'moderate-match' ? '部分像你'
        : '不太像你';

  return {
    total,
    dimensionCount: { valid: valid.length, total: dimensions.length },
    dimensions,
    verdict,
    verdictLabel,
    strengths,
    weaknesses,
    disclaimer: '风格相似度是启发式自检（基于字数、句式、标点、虚词等客观指标），不等于 AI 检测平台的判定结果。'
  };
}

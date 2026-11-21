/**
 * 作文评分聚合（v0.7.0）
 *
 * 抽出来是因为 generate / score / deauto / polish 四处都需要同一套口径：
 *   AI 味分（lib/ai-detector）  +  风格相似度（lib/style-match）
 *
 * 放在**服务端**算（而不是前端），原因：
 *   1. lib/style-dna.ts 依赖 jieba-wasm，前端首次调用有 WASM 初始化时序风险
 *   2. 用户 DNA 在 analyze 阶段已在服务端算过，不必重复
 */

import { scoreAITrace, type AITraceScore } from './ai-detector';
import { extractStyleDNA, type StyleDNA } from './style-dna';
import { computeStyleMatch, type StyleMatchResult } from './style-match';
import { logger } from './logger';

export type EssayScoreBundle = {
  aiScore: AITraceScore;
  /**
   * 风格相似度；DNA 提取失败时为 null（**不静默当 0 分**——
   * 「没测到」和「测到很差」必须能被下游区分）
   */
  styleMatch: StyleMatchResult | null;
};

/**
 * 作文评分的最小有效长度。
 * 取 50 —— 与 app/api/score/route.ts 已有的 essay 长度门槛一致（不是另拍一套）。
 * 低于此长度的文本会产出退化的 DNA（分词结果为空），相似度分数毫无意义，
 * 必须标记为「没测到」而不是给一个假分数。
 */
const MIN_ESSAY_CHARS = 50;

/**
 * 给一段作文打分：AI 味 + 风格相似度
 */
export function scoreEssayAgainstDNA(essay: string, dna?: StyleDNA | null): EssayScoreBundle {
  const aiScore = scoreAITrace(essay, dna ?? undefined);
  if (!dna) {
    return { aiScore, styleMatch: null };
  }
  // 太短 → 不测风格（否则会给出「假分数」而不是「没测到」）
  if (!essay || essay.trim().length < MIN_ESSAY_CHARS) {
    logger.warn('styleMatch: essay too short, skipped', {
      chars: essay?.length ?? 0,
      min: MIN_ESSAY_CHARS
    });
    return { aiScore, styleMatch: null };
  }
  try {
    const genDNA = extractStyleDNA([essay]);
    const styleMatch = computeStyleMatch(dna, genDNA);
    return { aiScore, styleMatch };
  } catch (e: any) {
    // DNA 提取失败不能让整个请求 500 —— AI 味分仍然可用
    logger.warn('styleMatch: DNA extraction failed', { error: e?.message });
    return { aiScore, styleMatch: null };
  }
}

/**
 * 候选作文的统一形状（v0.7.0）
 *
 * 起因：v0.6.1 存在一个真 bug —— /api/generate 的 multiSample 分支返回
 *   `{ essay, score, styleMatch }`（字段名 score，缺 model/durationMs），
 * 而前端 CompareStep 读的是 `alt.model` / `alt.aiScore.level`
 *   → 一进多采样页面就 TypeError 白屏。
 *   根因：**API 与前端各写各的字段名，没有任何一层锁住这个契约**。
 *
 * 解法：类型与转换函数都放这里，**前后端共用**。
 *       字段名改一处就编译不过，不存在「以为改了其实没改」。
 */

import type { AITraceScore } from './ai-detector';
import type { StyleDNA } from './style-dna';
import type { StyleMatchResult } from './style-match';
import { scoreEssayAgainstDNA } from './essay-scoring';
import type { GenerateResult } from './llm';

/** 一个候选作文（含全部评分） */
export type EssayCandidate = {
  essay: string;
  model: string;
  /** AI 味分：越低越像人写的 */
  aiScore: AITraceScore;
  /** 风格相似度：越高越像你；null = 没测到（不是 0 分） */
  styleMatch: StyleMatchResult | null;
  durationMs: number;
};

/**
 * 把 LLM 原始结果转成带评分的候选列表
 */
export function toEssayCandidates(
  results: GenerateResult[],
  dna?: StyleDNA | null
): EssayCandidate[] {
  return results.map(r => {
    const bundle = scoreEssayAgainstDNA(r.essay, dna);
    return {
      essay: r.essay,
      model: r.model,
      aiScore: bundle.aiScore,
      styleMatch: bundle.styleMatch,
      durationMs: r.durationMs,
    };
  });
}

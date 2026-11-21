/**
 * essay-scoring.ts 单元测试
 */
import { describe, it, expect } from 'vitest';
import { scoreEssayAgainstDNA } from './essay-scoring';
import { extractStyleDNA } from './style-dna';

const ESSAY = '今天天气很好。我去学校上课。下午体育课打了篮球。玩得很开心。回家路上买了一瓶牛奶。这就是普通的一天，没有什么特别。';
const DNA = extractStyleDNA([ESSAY]);

describe('scoreEssayAgainstDNA', () => {
  it('返回 AI 味分与风格相似度', () => {
    const r = scoreEssayAgainstDNA(ESSAY, DNA);
    expect(r.aiScore).toBeDefined();
    expect(typeof r.aiScore.total).toBe('number');
    expect(r.styleMatch).not.toBeNull();
    expect(typeof r.styleMatch!.total).toBe('number');
  });

  it('无 DNA 时仍给 AI 味分，风格相似度为 null（不是 0 分）', () => {
    const r = scoreEssayAgainstDNA(ESSAY, undefined);
    expect(r.aiScore).toBeDefined();
    expect(r.styleMatch).toBeNull();
  });

  it('DNA 提取失败时降级为 styleMatch=null，而不是让整个调用抛错', () => {
    // 空文本 → extractStyleDNA 抛错 → 必须被吞掉
    const r = scoreEssayAgainstDNA('', DNA);
    expect(r.aiScore).toBeDefined();
    expect(r.styleMatch).toBeNull();
  });

  it('自比时风格相似度为满分', () => {
    const r = scoreEssayAgainstDNA(ESSAY, DNA);
    expect(r.styleMatch!.total).toBe(100);
  });
});

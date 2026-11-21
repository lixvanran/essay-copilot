/**
 * essay-result.ts 单元测试
 *
 * 重点：锁住 **API 与前端之间的字段契约** ——
 * 这正是 v0.6.1 多采样白屏的根因所在。
 */
import { describe, it, expect } from 'vitest';
import { toEssayCandidates } from './essay-result';
import type { GenerateResult } from './llm';
import { extractStyleDNA } from './style-dna';

const ESSAY = '今天天气很好。我去学校上课。下午体育课打了篮球。玩得很开心。回家路上买了一瓶牛奶。这就是普通的一天，没有什么特别。';
const DNA = extractStyleDNA([ESSAY]);

function raw(over: Partial<GenerateResult> = {}): GenerateResult {
  return {
    essay: ESSAY,
    model: 'moonshotai/kimi-k2',
    usage: { prompt_tokens: 100, completion_tokens: 200, total_tokens: 300 },
    durationMs: 1234,
    ...over,
  };
}

describe('toEssayCandidates', () => {
  it('输出字段名与前端 GenerateResult 完全一致（回归：v0.6.1 多采样白屏）', () => {
    const [c] = toEssayCandidates([raw()], DNA);
    // 前端 CompareStep 读的就是这几个字段 —— 缺一个就白屏
    expect(c.essay).toBe(ESSAY);
    expect(c.model).toBe('moonshotai/kimi-k2');
    expect(c.aiScore).toBeDefined();
    expect(c.aiScore.level).toBeTruthy();
    expect(c.durationMs).toBe(1234);
    expect('styleMatch' in c).toBe(true);
  });

  it('aiScore 必须带 level（前端用 LEVEL_COLOR[alt.aiScore.level] 上色）', () => {
    const [c] = toEssayCandidates([raw()], DNA);
    expect(['human-like', 'slight-ai', 'obvious-ai', 'heavy-ai']).toContain(c.aiScore.level);
    expect(typeof c.aiScore.total).toBe('number');
  });

  it('model 必须存在（前端调 alt.model.split("/")）', () => {
    const [c] = toEssayCandidates([raw({ model: 'deepseek/deepseek-chat' })], DNA);
    expect(c.model.split('/').pop()).toBe('deepseek-chat');
  });

  it('保留原顺序与长度', () => {
    const cands = toEssayCandidates([
      raw({ model: 'a/1' }),
      raw({ model: 'b/2' }),
      raw({ model: 'c/3' }),
    ], DNA);
    expect(cands).toHaveLength(3);
    expect(cands.map(c => c.model)).toEqual(['a/1', 'b/2', 'c/3']);
  });

  it('无 DNA 时 styleMatch 为 null（不是 0 分）', () => {
    const [c] = toEssayCandidates([raw()], undefined);
    expect(c.styleMatch).toBeNull();
    expect(c.aiScore).toBeDefined();
  });

  it('有 DNA 时 styleMatch 被算出且自比为满分', () => {
    const [c] = toEssayCandidates([raw()], DNA);
    expect(c.styleMatch).not.toBeNull();
    expect(c.styleMatch!.total).toBe(100);
  });

  it('空输入返回空数组', () => {
    expect(toEssayCandidates([], DNA)).toEqual([]);
  });
});

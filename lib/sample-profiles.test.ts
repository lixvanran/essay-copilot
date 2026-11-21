/**
 * sample-profiles.ts 单元测试
 */
import { describe, it, expect } from 'vitest';
import { SAMPLE_PROFILES, SAMPLE_SOURCES } from './sample-profiles';
import { extractStyleDNA } from './style-dna';

describe('内置示例风格档案', () => {
  it('预计算的档案数量与源配置一致', () => {
    expect(SAMPLE_PROFILES.length).toBe(Object.keys(SAMPLE_SOURCES).length);
    expect(SAMPLE_PROFILES.length).toBeGreaterThanOrEqual(2);
  });

  it('每套档案都有名字、说明、样本与完整 DNA', () => {
    for (const p of SAMPLE_PROFILES) {
      expect(p.id).toBeTruthy();
      expect(p.name).toBeTruthy();
      expect(p.description).toBeTruthy();
      expect(p.samples.length).toBeGreaterThan(0);
      expect(p.dna).toBeDefined();
      expect(p.dna.avgSentenceLen).toBeGreaterThan(0);
      expect(p.dna.totalChars).toBeGreaterThan(100);
    }
  });

  it('DNA 与源文本一致（预计算没有过期）', () => {
    // 重新从源文本提取，与提交进仓库的预计算值比对
    for (const p of SAMPLE_PROFILES) {
      const fresh = extractStyleDNA(p.samples);
      expect(p.dna.avgSentenceLen).toBe(fresh.avgSentenceLen);
      expect(p.dna.totalChars).toBe(fresh.totalChars);
      expect(p.dna.viewpoint.firstPersonRatio).toBe(fresh.viewpoint.firstPersonRatio);
      expect(p.dna.rhetoricalDevices.metaphor).toBe(fresh.rhetoricalDevices.metaphor);
    }
  });

  it('档案的 id 与源配置的 key 对得上', () => {
    expect(SAMPLE_PROFILES.map(p => p.id).sort()).toEqual(Object.keys(SAMPLE_SOURCES).sort());
  });

  it('两套风格确实不同（不是同一份 DNA 换了个名字）', () => {
    expect(SAMPLE_PROFILES.length).toBeGreaterThanOrEqual(2);
    const a = SAMPLE_PROFILES[0];
    const b = SAMPLE_PROFILES[1];
    expect(a.dna.avgSentenceLen).not.toBe(b.dna.avgSentenceLen);
  });

  it('示例文本本身不带 AI 高频词（否则示例的 AI 味分会误导用户）', () => {
    const AI_WORDS = [
      '至关重要', '不言而喻', '毋庸置疑', '引人深思', '发人深省', '耐人寻味', '历久弥新',
      '显而易见', '不言自明', '举足轻重', '首当其冲', '无可替代', '不可分割',
      '紧密相连', '相辅相成', '息息相关', '密不可分', '环环相扣', '层层递进',
      '在当今社会', '在当今时代', '综上所述', '总而言之', '令我们', '值得我们',
      '正所谓', '常言道', '古语云', '不可置否', '无可否认', '实践证明', '赋能', '彰显'
    ];
    for (const p of SAMPLE_PROFILES) {
      const text = p.samples.join('\n');
      for (const w of AI_WORDS) {
        expect(text.includes(w), `${p.id} 含 AI 高频词「${w}」`).toBe(false);
      }
    }
  });

  it('示例文本是片段而非完整作文（不误导用户以为是范文答案）', () => {
    for (const p of SAMPLE_PROFILES) {
      // 每段不超过 600 字 → 是「片段」不是「整篇范文」
      for (const s of p.samples) {
        expect(s.length).toBeLessThan(600);
      }
    }
  });
});

/**
 * 严格模仿模式（strictStyle）契约测试
 *
 * 关键约定：**默认关闭**，且开启时必须带上量化硬指标。
 * 理由见 exp/quant-directive/：开启后「更像」但 AI 味分上升（+12.6），
 * 用户的首要诉求是低 AI 味 ⇒ 默认关闭，由用户显式选择。
 */
import { describe, it, expect } from 'vitest';
import { buildSystemPrompt, buildQuantifiedStyleDirective } from './prompts';
import { extractStyleDNA } from './style-dna';
import { SAMPLE_PROFILES } from './sample-profiles';

const prof = SAMPLE_PROFILES.find(p => p.id === 'plain')!;

describe('buildQuantifiedStyleDirective', () => {
  it('从 DNA 算出可执行的量化指标', () => {
    const d = buildQuantifiedStyleDirective(prof.dna);
    expect(d).toContain('硬性量化指标');
    // 句长区间必须围绕档案平均句长（10.9 → 7–15）
    expect(d).toContain('7–15 字');
    expect(d).toContain('10.9 字');
  });

  it('长句档案给出明显更高的句长下限（formal 平均 41.2 → 27–56）', () => {
    const f = SAMPLE_PROFILES.find(p => p.id === 'formal')!;
    const d = buildQuantifiedStyleDirective(f.dna);
    expect(d).toContain('27–56 字');
  });

  it('DNA 没有句长时返回空串（不产出无意义的指令）', () => {
    expect(buildQuantifiedStyleDirective({ avgSentenceLen: 0 } as any)).toBe('');
  });

  it('比喻密度低时明确要求「少用比喻」', () => {
    const d = buildQuantifiedStyleDirective(prof.dna);
    expect(d).toContain('比喻');
    expect(d).toMatch(/最多 0–1 处|每百字约/);
  });
});

describe('strictStyle 的默认行为', () => {
  it('★ 默认（不传 strictStyle）→ prompt 里没有量化硬指标', () => {
    const p = buildSystemPrompt(prof.dna, null);
    expect(p).not.toContain('硬性量化指标');
  });

  it('★ 开启 strictStyle → prompt 里出现量化硬指标 + 模仿要求', () => {
    const p = buildSystemPrompt(prof.dna, null, { strictStyle: true });
    expect(p).toContain('硬性量化指标');
    expect(p).toContain('模仿要求（加强）');
  });

  it('★ 两种模式的 prompt 必须不同（否则开关无效）', () => {
    const off = buildSystemPrompt(prof.dna, null);
    const on = buildSystemPrompt(prof.dna, null, { strictStyle: true });
    expect(on.length).toBeGreaterThan(off.length);
    expect(on).not.toBe(off);
  });

  it('开启后仍然保留原有的 DNA 描述与负面清单（不是替换，是追加）', () => {
    const on = buildSystemPrompt(prof.dna, null, { strictStyle: true });
    expect(on).toContain('绝对禁止');      // NEGATIVE_LIST
    expect(on).toContain('情感基调');        // DNA 描述
  });

  it('档案没有 fingerprint 段落时，开启后仍能生成合法 prompt', () => {
    const noFp = { ...prof.dna, fingerprintParagraphs: [] };
    const on = buildSystemPrompt(noFp, null, { strictStyle: true });
    expect(on).toContain('硬性量化指标');
    expect(on.length).toBeGreaterThan(0);
  });
});

/**
 * llm-json.ts 单元测试（v0.7.2）
 *
 * 背景：2026-11-27 实测 MiniMax-M3 的 content 混入 <think> 思考链
 *      → JSON.parse 100% 失败（5/5）→ 风格画像提取 100% 挂掉。
 */
import { describe, it, expect } from 'vitest';
import { parseJsonLenient, extractJsonObject, stripThink } from './llm-json';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

describe('stripThink', () => {
  it('剥离完整 think 块', () => {
    expect(stripThink('<think>reasoning here</think>{"a":1}')).toBe('{"a":1}');
  });

  it('剥离残留的孤立标签', () => {
    expect(stripThink('</think>{"a":1}')).toBe('{"a":1}');
  });

  it('无 think 时原样返回（只 trim）', () => {
    expect(stripThink('  {"a":1}  ')).toBe('{"a":1}');
  });
});

describe('extractJsonObject', () => {
  it('取出第一个完整对象', () => {
    expect(extractJsonObject('prefix {"a":1} suffix')).toBe('{"a":1}');
  });

  it('字符串里的花括号不算嵌套', () => {
    expect(extractJsonObject('x {"a":"}"} y')).toBe('{"a":"}"}');
  });

  it('转义引号不影响配对', () => {
    expect(extractJsonObject('{"a":"\\"{"}')).toBe('{"a":"\\"{"}');
  });

  it('括号没配平返回 null', () => {
    expect(extractJsonObject('{"a":1')).toBeNull();
  });

  it('没有对象返回 null', () => {
    expect(extractJsonObject('no json here')).toBeNull();
  });
});

describe('parseJsonLenient', () => {
  it('L1：干净的 JSON 直接解析', () => {
    expect(parseJsonLenient('{"a":1}')).toEqual({ a: 1 });
  });

  it('L2：think 混入时剥离后解析', () => {
    const raw = '<think>We need answer strict JSON Chinese. Need analyze.</think>\n{"perspective":"first_person","summary":"x"}';
    expect(parseJsonLenient(raw)).toEqual({ perspective: 'first_person', summary: 'x' });
  });

  it('L3：JSON 后面跟多余文字时仍能取出', () => {
    const raw = '{"a":1}\n\n以上是我的分析，希望有帮助。';
    expect(parseJsonLenient(raw)).toEqual({ a: 1 });
  });

  it('L3：think + 多余文字（实测 MiniMax 的组合形态）', () => {
    const raw = '<think>Need analyze essay expression only.</think>\n{"perspective":"mixed","summary":"s"}\n解释一下';
    expect(parseJsonLenient(raw)).toEqual({ perspective: 'mixed', summary: 's' });
  });

  it('解析不出来返回 null（**不补造数据**）', () => {
    expect(parseJsonLenient('completely not json')).toBeNull();
    expect(parseJsonLenient('')).toBeNull();
    expect(parseJsonLenient('{"a":1')).toBeNull();
  });

  it('非字符串输入安全返回 null', () => {
    expect(parseJsonLenient(null as any)).toBeNull();
    expect(parseJsonLenient(undefined as any)).toBeNull();
    expect(parseJsonLenient(123 as any)).toBeNull();
  });

  it('★ 测试环境下不落盘（否则每次跑单测都在仓库里产生垃圾文件）', () => {
    // 实测踩到：llm-json.test.ts 的两个失败用例各落一份，跑一次多两个文件
    const dir = join(process.cwd(), 'exp', 'llm-raw');
    const existed = existsSync(dir) ? readdirSync(dir).length : 0;
    parseJsonLenient('completely not json', 'test-dump');
    parseJsonLenient('{"a":1', 'test-dump');
    const now = existsSync(dir) ? readdirSync(dir).length : 0;
    expect(now).toBe(existed);
  });

  it('不会把缺字段的对象补成完整结构', () => {
    // 只修结构不补造：解析出啥就是啥
    const r = parseJsonLenient<any>('{"a":1}');
    expect(r).toEqual({ a: 1 });
    expect(r.summary).toBeUndefined();
  });
});

/**
 * LLM JSON 宽容解析（v0.7.2）
 *
 * 为什么需要
 * ----------
 * 2026-11-27 实测：MiniMax-M3 返回的 content 里**混进了 `<think>…</think>` 思考链**，
 * 导致 `JSON.parse(content)` 100% 失败（5/5 全挂，实测报
 * "Failed to parse JSON: <think>We need answer strict JSON…"）。
 * 另一层：JSON 后面跟着多余解释文字 → "Unexpected non-whitespace character after JSON"。
 *
 * ★ 这不是模型坏了，是**格式不可靠是常态** —— 解析层必须假设输入脏。
 *
 * 三层策略（从严到宽）
 * ------------------
 *   L1 直接 JSON.parse
 *   L2 剥离 think 标签后再 parse
 *   L3 括号配对扫描，取第一个**完整**的 JSON 对象
 *
 * ★ 纪律：
 *   - **只修结构，不补造数据** —— 解析不出来就返回 null，让调用方明确失败
 *   - **原始返回落盘** —— 便于事后排查「模型到底返回了什么」
 *   - 落盘失败不能影响主流程
 */
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

/** 剥离思考链标签 */
export function stripThink(s: string): string {
  return s
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<\/?think>/gi, '')
    .trim();
}

/**
 * 从脏文本里提取第一个**完整**的 JSON 对象（括号配对扫描，正确处理字符串里的花括号）
 */
export function extractJsonObject(s: string): string | null {
  const start = s.indexOf('{');
  if (start < 0) return null;

  let depth = 0;
  let inStr = false;
  let escaped = false;

  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (escaped) { escaped = false; continue; }
    if (c === '\\') { escaped = true; continue; }
    if (c === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return s.slice(start, i + 1);
    }
  }
  return null; // 括号没配平
}

/** 原始返回落盘目录（只写一次，避免刷屏） */
const RAW_DIR = join(process.cwd(), 'exp', 'llm-raw');

export function dumpRaw(label: string, raw: string): void {
  // ★ 测试环境下**不落盘** —— 否则每次跑单元测试都会在仓库里产生垃圾文件
  //   （实测踩到：llm-json.test.ts 的两个用例各落一份，跑一次多两个文件）
  if (process.env.VITEST || process.env.NODE_ENV === 'test') return;
  try {
    if (!existsSync(RAW_DIR)) mkdirSync(RAW_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    writeFileSync(join(RAW_DIR, `${label}-${stamp}.txt`), raw, 'utf8');
  } catch {
    // 落盘失败不能影响主流程
  }
}

/**
 * 宽容解析一个 JSON 对象
 * @returns 解析成功返回对象；失败返回 null（**不补造**）
 */
export function parseJsonLenient<T = any>(raw: string, label = 'llm'): T | null {
  if (!raw || typeof raw !== 'string') return null;

  // L1：直接 parse
  try {
    return JSON.parse(raw) as T;
  } catch { /* 继续下一层 */ }

  // L2：剥 think 后 parse
  const cleaned = stripThink(raw);
  if (cleaned !== raw) {
    try {
      return JSON.parse(cleaned) as T;
    } catch { /* 继续下一层 */ }
  }

  // L3：括号配对扫描
  const obj = extractJsonObject(cleaned) ?? extractJsonObject(raw);
  if (obj) {
    try {
      return JSON.parse(obj) as T;
    } catch { /* 落到落盘 */ }
  }

  // 三层都失败 → 原始返回落盘，方便事后查
  dumpRaw(label, raw);
  return null;
}

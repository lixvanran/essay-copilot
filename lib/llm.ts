/**
 * OpenRouter LLM 客户端
 * 文档：https://openrouter.ai/docs
 */

import type { GenerateOptions } from './prompts';
import { buildSystemPrompt, buildUserPrompt } from './prompts';

const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';

/**
 * v0.6.1：重试策略
 *
 * transient（可重试）：429 限流 / 5xx 服务端错误 / 网络超时
 * 不可恢复（直接抛）：401 未授权 / 402 欠费 / 403 禁止 / 404 模型不存在
 *   —— 这些重试也没用，只会浪费时间
 */
const MAX_RETRIES = 3;
const REQUEST_TIMEOUT_MS = 60_000;
const BASE_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 8000;

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * 指数退避 + 抖动（jitter），避免多个并发请求同时重试打爆上游
 * 若服务端给了 Retry-After，优先采用（但封顶）
 */
function backoffMs(attempt: number, retryAfterHeader: string | null): number {
  if (retryAfterHeader) {
    const seconds = parseInt(retryAfterHeader, 10);
    if (!Number.isNaN(seconds) && seconds > 0) {
      return Math.min(seconds * 1000, MAX_BACKOFF_MS);
    }
  }
  const exponential = BASE_BACKOFF_MS * Math.pow(2, attempt);
  const jitter = Math.floor(Math.random() * 500);
  return Math.min(exponential + jitter, MAX_BACKOFF_MS);
}

/**
 * 判断错误是否 transient（值得重试）
 */
export function isTransientError(e: any): boolean {
  if (!e) return false;
  const name = e.name || '';
  // fetch 网络错误 / AbortError（超时）
  if (name === 'TypeError' || name === 'AbortError' || name === 'TimeoutError') return true;
  const msg = String(e.message || '');
  // OpenRouter 429 / 5xx
  const m = msg.match(/OpenRouter error (\d+)/);
  if (m) {
    const status = parseInt(m[1], 10);
    return status === 429 || status >= 500;
  }
  // fetch failed / network
  if (/fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up/i.test(msg)) return true;
  return false;
}

type OpenRouterMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string;
};

type OpenRouterRequest = {
  model: string;
  messages: OpenRouterMessage[];
  temperature?: number;
  max_tokens?: number;
  top_p?: number;
};

type OpenRouterChoice = {
  index: number;
  message: { role: string; content: string };
  finish_reason: string;
};

type OpenRouterResponse = {
  id: string;
  model: string;
  choices: OpenRouterChoice[];
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
};

export type GenerateResult = {
  essay: string;
  model: string;
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
  durationMs: number;
};

/**
 * 默认模型
 * 重要：国区 OpenRouter 账户无法访问 Anthropic Claude / 部分 OpenAI 模型
 * 默认走国产模型，中文写作质量强 + 国区可用
 */
export const DEFAULT_MODELS = {
  best: 'moonshotai/kimi-k2',                     // 主选：Kimi K2（中文写作实测最佳）
  fast: 'deepseek/deepseek-chat',                  // 快速：DeepSeek V3
} as const;

/**
 * 国区友好 Fallback 模型链（按推荐顺序）
 * 优先国产模型 → 国际开源模型 → 国际闭源（可能国区不可用）
 * v0.2.0 更新：实测 Kimi K2 风格匹配最好（18 分），提到首位
 *
 * ⚠️ v0.6.1：模型 ID 全部对着 OpenRouter /models 实际列表核对过。
 * 之前有 5 个 ID 已失效（qwen-2.5-32b / qwen-2.5-14b / zhipu/glm-4-32b /
 * gemini-2.0-flash-exp:free / claude-3-5-sonnet-20241022），
 * 而 400 "not a valid model ID" 会直接抛错中断整条链 ⇒ 请求全挂。
 * ⇒ 现在 400 也走 skip（见下方），并加了 lib/llm-models.test.ts 离线守卫。
 */
export const FALLBACK_CHAIN = [
  'moonshotai/kimi-k2',                            // 月之暗面 Kimi K2（中文写作实测最佳）
  'deepseek/deepseek-chat',                        // DeepSeek V3（速度最快）
  'qwen/qwen-2.5-72b-instruct',                    // 通义千问 72B
  'qwen/qwen3-32b',                                // 通义千问 32B（v3）
  'qwen/qwen3-14b',                                // 通义千问 14B（v3，更快）
  'z-ai/glm-4.5',                                  // 智谱 GLM-4.5（v0.6.1：zhipu/ 已迁到 z-ai/）
  'meta-llama/llama-3.1-70b-instruct',             // Meta Llama 70B（国际开源）
  'meta-llama/llama-3.1-8b-instruct',              // Meta Llama 8B
  'google/gemini-2.5-flash',                       // Google Gemini（国区可能不可用）
  'anthropic/claude-sonnet-4.5',                   // Anthropic（国区大概率 404）
  'openai/gpt-4o-mini'                             // OpenAI（国区大概率 404）
] as const;

/**
 * 调用 OpenRouter 生成作文
 */
export async function generateEssay(
  opts: GenerateOptions & { model?: string; apiKey?: string; withFallback?: boolean }
): Promise<GenerateResult> {
  const apiKey = opts.apiKey || process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    throw new Error('OPENROUTER_API_KEY is not set. Provide via opts.apiKey or env var.');
  }

  // 决定模型链
  let modelsToTry: string[];
  if (opts.model) {
    // 用户指定了具体模型
    modelsToTry = opts.withFallback ? [opts.model, ...FALLBACK_CHAIN.filter(m => m !== opts.model)] : [opts.model];
  } else {
    // 默认走 fallback chain
    modelsToTry = opts.withFallback !== false
      ? [...FALLBACK_CHAIN]
      : [process.env.OPENROUTER_MODEL || DEFAULT_MODELS.best];
  }

  const systemPrompt = buildSystemPrompt(opts.dna, opts.profile, { strictStyle: opts.strictStyle });
  const userPrompt = buildUserPrompt(opts);

  const errors: string[] = [];

  for (const model of modelsToTry) {
    const requestBody: OpenRouterRequest = {
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ],
      temperature: 0.85,
      max_tokens: 2000,
      top_p: 0.95
    };

    const start = Date.now();
    // v0.6.1：对 transient 错误（429 / 5xx / 网络抖动）做指数退避重试
    // 不可恢复错误（401 / 404 / 402 / 403）直接抛出，不浪费重试预算
    let lastTransientError: Error | null = null;
    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      try {
        const response = await fetch(`${OPENROUTER_BASE}/chat/completions`, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            'HTTP-Referer': 'https://zuowen-copilot.local',
            'X-Title': 'Zuowen Co-Pilot'
          },
          body: JSON.stringify(requestBody),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        });

        if (!response.ok) {
          const errText = await response.text();
          // 404 / 402 / 403 都视为"不可用"，尝试下一个
          if (response.status === 404 || response.status === 402 || response.status === 403) {
            errors.push(`${model} (${response.status})`);
            lastTransientError = null;
            break;
          }
          // 400：多数是 "not a valid model ID"（模型下架/ID 写错）
          //   → 该模型不可用，跳到下一个，绝不能中断整条链
          if (response.status === 400 && /model/i.test(errText)) {
            errors.push(`${model} (400 invalid model)`);
            lastTransientError = null;
            break;
          }
          // 429 / 5xx 视为 transient → 重试
          if (response.status === 429 || response.status >= 500) {
            lastTransientError = new Error(`OpenRouter error ${response.status}: ${errText}`);
            if (attempt < MAX_RETRIES - 1) {
              await sleep(backoffMs(attempt, response.headers.get('retry-after')));
              continue;
            }
            errors.push(`${model} (${response.status} after ${MAX_RETRIES} retries)`);
            break;
          }
          // 其他错误（401 等）直接抛出
          throw new Error(`OpenRouter error ${response.status}: ${errText}`);
        }

        const data: OpenRouterResponse = await response.json();
        const durationMs = Date.now() - start;

        if (!data.choices || data.choices.length === 0) {
          errors.push(`${model} (no choices)`);
          break;
        }

        const essay = data.choices[0].message.content.trim();
        return {
          essay,
          model: data.model,
          usage: data.usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
          durationMs
        };
      } catch (e: any) {
        // 超时 / 网络错误 → transient，可重试
        if (isTransientError(e)) {
          lastTransientError = e;
          if (attempt < MAX_RETRIES - 1) {
            await sleep(backoffMs(attempt, null));
            continue;
          }
          errors.push(`${model} (${e.name || 'network error'} after ${MAX_RETRIES} retries)`);
          break;
        }
        // 不可恢复错误（401 等）→ 透传
        throw e;
      }
    }
    // 走到这里 = 本 model 试完了（不可用 / 重试耗尽）
    // → 继续 for 循环，尝试下一个 model
    // （lastTransientError 仅用于调试信息，不影响控制流）
    void lastTransientError;
  }

  // 所有模型都失败
  throw new Error(`All models failed. Tried: ${errors.join(', ')}. Your OpenRouter account may not have access to any of these models. Check https://openrouter.ai/models for available models.`);
}

/**
 * 多次采样挑最好的（用 AI 自检器打分）
 */
export async function generateBestEssay(
  opts: GenerateOptions & { model?: string; apiKey?: string; attempts?: number; scorer?: (essay: string) => number }
): Promise<{ best: GenerateResult; all: GenerateResult[] }> {
  const attempts = opts.attempts || 3;
  const scorer = opts.scorer || ((essay: string) => -essay.length);
  const all: GenerateResult[] = [];
  const errors: Error[] = [];
  let firstFailFast = false;  // 第一次失败后立即停止（模型问题不会自愈）

  for (let i = 0; i < attempts; i++) {
    if (firstFailFast) break;
    try {
      const result = await generateEssay(opts);
      all.push(result);
    } catch (e: any) {
      console.error(`Attempt ${i + 1} failed:`, e);
      errors.push(e);
      // 如果错误是"所有模型都失败"或类似的不可恢复错误，立即停止
      if (/All models failed|OpenRouter error (401|402|403|404)/.test(e.message)) {
        firstFailFast = true;
      }
    }
  }

  if (all.length === 0) {
    const lastErr = errors[errors.length - 1];
    if (lastErr) {
      throw lastErr;
    }
    throw new Error('All attempts failed');
  }

  const scored = all.map(r => ({ ...r, _score: scorer(r.essay) }));
  scored.sort((a, b) => b._score - a._score);
  const best = scored[0];
  const { _score, ...bestClean } = best;
  return { best: bestClean, all };
}

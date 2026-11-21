/**
 * 实验：风格相似度指标的**区分度检验**（v0.7.0 核心指标的外部效度）
 *
 * 背景
 * ----
 * v0.7.0 做了风格相似度评分器（14 维），单元测试全绿、变异自检全过。
 * 但**从没在真实生成结果上检验过它**：
 *   - 如果所有作文对所有档案都打 75-85 分 → 指标没有区分度 = 废
 *   - 如果风格相似度和 AI 味分高度正相关 → 它没带来新信息
 *
 * 设计（配对设计，每个作文是自己的对照）
 * --------------------------------------
 *   3 个内置档案（narrative / plain / literary），各有预计算 DNA
 *   每个档案用**同一题目**生成 N 篇作文
 *   然后把每篇作文分别与 3 个档案的 DNA 比对 → 得到 3×N 的分数矩阵
 *
 *   核心判据（对角线 vs 非对角线）：
 *     对角线（作文 i 用档案 X 生成 → 与档案 X 比对）应显著高于非对角线
 *     如果对角线不显著更高 → 指标**不能区分风格**，无论总分多好看
 *
 *   基线对照：
 *     无风格约束组（不给 DNA，直接让模型写）→ 其风格相似度应显著低于约束组
 *     这一条检验「风格约束真的起作用了吗」
 *
 *   第二读数（信息增量）：
 *     风格相似度 与 AI 味分 的相关性
 *     若 |r| 极高 → 两个指标在测同一件事 → 风格相似度没带来新信息
 *
 * 纪律
 * ----
 * - 复用**生产链路**：buildSystemPrompt / buildUserPrompt / extractStyleDNA /
 *   computeStyleMatch / scoreAITrace —— 只把 LLM 端点换成 MiniMax
 *   （不自己造 prompt，否则测的不是产品）
 * - 失败必须记账（api_failure / empty_content / think_leak / timeout），
 *   **分母里不许剔除失败题**
 * - 增量落盘 + --resume（被沙箱重置也不丢）
 * - 用 `text/chatcompletion_v2` 端点：思考链分离到 reasoning_content，
 *   正文干净；`/v1/chat/completions` 会把 <think> 混进 content
 * - 抽样人眼看正文（验 think 没污染、验不是空壳）
 * - 硬墙钟 deadline（MiniMax 有「慢滴」倾向）
 */

import { writeFileSync, appendFileSync, existsSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildSystemPrompt, buildUserPrompt } from '../lib/prompts';
import { extractStyleDNA } from '../lib/style-dna';
import { computeStyleMatch } from '../lib/style-match';
import { scoreAITrace } from '../lib/ai-detector';
import { SAMPLE_PROFILES } from '../lib/sample-profiles';

const OUT_DIR = join(process.cwd(), 'exp', 'style-discrimination');
const RESULTS = join(OUT_DIR, 'results.jsonl');
const META = join(OUT_DIR, 'meta.json');

const MM_BASE = 'https://api.minimax.chat/v1/text/chatcompletion_v2';
const MODEL = process.env.EXP_MODEL || 'MiniMax-M3';
const KEY = process.env.MINIMAX_SUBSCRIPTION_KEY;

const TOPIC = process.env.EXP_TOPIC || '窗边';
const REPEATS = Number(process.env.EXP_REPEATS || 3);
const REQUEST_TIMEOUT_MS = Number(process.env.EXP_TIMEOUT_MS || 120_000);
const HARD_DEADLINE_MS = Number(process.env.EXP_DEADLINE_MS || 45 * 60 * 1000);

/** 失败分类 —— 分母必须包含这些，不能静默丢 */
type FailureKind = 'api_failure' | 'empty_content' | 'think_leak' | 'timeout' | 'parse_error';

type Record_ = {
  id: string;
  arm: 'constrained' | 'baseline';
  sourceProfile: string | null; // constrained 时是档案 id
  repeat: number;
  ok: boolean;
  failureKind?: FailureKind;
  failureDetail?: string;
  essay?: string;
  charCount?: number;
  finishReason?: string;
  usage?: { prompt: number; completion: number; total: number };
  durationMs?: number;
  /** 各档案的相似度（constrained/baseline 都算，便于交叉比对） */
  similarity?: Record<string, number>;
  aiScore?: number;
  aiLevel?: string;
  timestamp: string;
};

mkdirSync(OUT_DIR, { recursive: true });

function log(msg: string) {
  console.log(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);
}

/** 读已完成的结果（resume 用） */
function loadDone(): Set<string> {
  const done = new Set<string>();
  if (!existsSync(RESULTS)) return done;
  for (const line of readFileSync(RESULTS, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as Record_;
      // 只有成功且有正文的才算完成；失败的要重试
      if (r.ok && r.essay && r.essay.length > 50) done.add(r.id);
    } catch { /* 跳过坏行 */ }
  }
  return done;
}

/** 从正文里剥掉思考链（防御性 —— 即使用 v2 端点也不信任） */
function stripThink(s: string): string {
  return s
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<\/?think>/gi, '')
    .trim();
}

/** 硬墙钟：独立计时器 + Promise.race */
function withDeadline<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`DEADLINE_TIMEOUT:${label}`)), ms);
    p.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); }
    );
  });
}

async function callMiniMax(system: string, user: string): Promise<{
  content: string; finishReason: string; usage: any; durationMs: number;
}> {
  const start = Date.now();
  const res = await fetch(MM_BASE, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: MODEL,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user }
      ],
      temperature: 0.85,
      // 探针结论（scripts/probe-minimax-params.ts）：
      //   max_tokens=2000/4500 且不禁用思考 → 推理吃光预算 → 正文 0 字、
      //   HTTP 200、finish=length（整批静默作废，9/9 复现）
      //   thinking:{type:'disabled'} + max_tokens>=4500 → 正文正常，且快 5 倍
      max_tokens: 4500,
      thinking: { type: 'disabled' },
      top_p: 0.95
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });

  const durationMs = Date.now() - start;
  if (!res.ok) {
    const t = await res.text();
    throw new Error(`API_${res.status}:${t.slice(0, 200)}`);
  }
  const data = await res.json();
  const choice = data?.choices?.[0];
  const raw = choice?.message?.content ?? '';
  return {
    content: typeof raw === 'string' ? raw : JSON.stringify(raw),
    finishReason: choice?.finish_reason ?? 'unknown',
    usage: data?.usage ?? null,
    durationMs
  };
}

/** 算一篇作文对所有档案的相似度 */
function scoreAgainstAll(essay: string): Record<string, number> {
  const genDNA = extractStyleDNA([essay]);
  const out: Record<string, number> = {};
  for (const p of SAMPLE_PROFILES) {
    out[p.id] = computeStyleMatch(p.dna, genDNA).total;
  }
  return out;
}

async function runOne(
  id: string,
  arm: Record_['arm'],
  sourceProfile: string | null,
  repeat: number
): Promise<Record_> {
  const base: Record_ = {
    id, arm, sourceProfile, repeat,
    ok: false,
    timestamp: new Date().toISOString()
  };

  let system: string;
  let user: string;

  if (arm === 'constrained') {
    const prof = SAMPLE_PROFILES.find(p => p.id === sourceProfile)!;
    // ★ 复用生产 prompt 链路
    system = buildSystemPrompt(prof.dna, null);
    user = buildUserPrompt({ dna: prof.dna, topic: TOPIC, targetLength: 800 });
  } else {
    // 基线：不给风格约束，直接写
    system = '你是一位资深的中文写作陪练老师，正在帮一位学生写作文。请按题目写一篇 800 字左右的作文。';
    user = `# 作文题\n${TOPIC}\n\n# 目标字数\n800 字左右\n\n请开始写作。`;
  }

  try {
    const r = await withDeadline(callMiniMax(system, user), REQUEST_TIMEOUT_MS + 5000, id);
    const content = stripThink(r.content);

    if (content.length < 100) {
      return { ...base, failureKind: 'empty_content', failureDetail: `chars=${content.length}`, finishReason: r.finishReason, durationMs: r.durationMs };
    }
    // think 泄漏检查：剥完还有 think 残留 → 记账（不是丢弃，是标记）
    const thinkLeak = /<think>|<\/think>|reasoning/i.test(content);

    const similarity = scoreAgainstAll(content);
    const ai = scoreAITrace(content);

    return {
      ...base,
      ok: true,
      essay: content,
      charCount: content.length,
      finishReason: r.finishReason,
      usage: r.usage,
      durationMs: r.durationMs,
      similarity,
      aiScore: ai.total,
      aiLevel: ai.level,
      ...(thinkLeak ? { failureKind: 'think_leak' as FailureKind, failureDetail: '正文残留 think 标记' } : {})
    };
  } catch (e: any) {
    const msg = String(e?.message || e);
    let kind: FailureKind = 'api_failure';
    if (msg.includes('DEADLINE_TIMEOUT')) kind = 'timeout';
    else if (msg.includes('API_')) kind = 'api_failure';
    else kind = 'parse_error';
    return { ...base, failureKind: kind, failureDetail: msg.slice(0, 300) };
  }
}

function append(r: Record_) {
  appendFileSync(RESULTS, JSON.stringify(r) + '\n', 'utf8');
}

async function main() {
  if (!KEY) {
    console.error('✗ MINIMAX_SUBSCRIPTION_KEY 未设置');
    process.exit(1);
  }

  const done = loadDone();
  log(`已完成的样本：${done.size}`);

  // 预先写 meta（装置信息 —— 跨轮对比必须知道装置变没变）
  writeFileSync(META, JSON.stringify({
    model: MODEL,
    endpoint: MM_BASE,
    topic: TOPIC,
    repeats: REPEATS,
    profiles: SAMPLE_PROFILES.map(p => ({ id: p.id, name: p.name, dnaChars: p.dna.totalChars, avgSentenceLen: p.dna.avgSentenceLen })),
    startedAt: new Date().toISOString(),
    requestTimeoutMs: REQUEST_TIMEOUT_MS,
    maxTokens: 4500,
    thinkingDisabled: true
  }, null, 2), 'utf8');

  // 任务表：先跑基线（1 组 × repeats），再跑每个档案（3 组 × repeats）
  const tasks: { id: string; arm: Record_['arm']; sourceProfile: string | null; repeat: number }[] = [];
  for (let i = 0; i < REPEATS; i++) tasks.push({ id: `baseline-${i}`, arm: 'baseline', sourceProfile: null, repeat: i });
  for (const p of SAMPLE_PROFILES) {
    for (let i = 0; i < REPEATS; i++) tasks.push({ id: `${p.id}-${i}`, arm: 'constrained', sourceProfile: p.id, repeat: i });
  }

  const deadline = Date.now() + HARD_DEADLINE_MS;
  let okCount = 0;
  let failCount = 0;

  for (const t of tasks) {
    if (done.has(t.id)) { log(`跳过 ${t.id}（已完成）`); continue; }
    if (Date.now() > deadline) {
      log('⏰ 到达硬墙钟，停止');
      break;
    }
    log(`生成 ${t.id} …`);
    const r = await runOne(t.id, t.arm, t.sourceProfile, t.repeat);
    append(r);
    if (r.ok) {
      okCount++;
      log(`  ✓ ok  ${r.charCount} 字 · AI味 ${r.aiScore} · 相似度 ${Object.entries(r.similarity!).map(([k, v]) => `${k}:${v}`).join(' ')}`);
    } else {
      failCount++;
      log(`  ✗ ${r.failureKind} — ${r.failureDetail}`);
    }
    // 串行：不并发压 API（记忆里的纪律：探针与主跑批不并行）
    await new Promise(res => setTimeout(res, 1500));
  }

  log(`完成：ok=${okCount} fail=${failCount}`);
  log(`结果文件：${RESULTS}`);
}

main().catch(e => { console.error(e); process.exit(1); });

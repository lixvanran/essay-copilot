/**
 * 实验：LLM 成对判定能否突破规则指标的区分度天花板？
 *
 * 动机（v0.7.1 实测结论）
 * ------------------------
 * 规则指标（14 维 DNA）对角线优势 32/50 正、p=1.0000 ⇒ **完全不可分辨**。
 * 归因定位到两个边界，其中一个是「档案间距边界」：
 *   narrative（句长 19.0）与 literary（句长 19.1）**句长几乎相同** ⇒ 分不开。
 *
 * ★ 本实验要回答的问题：
 *   **这两套风格是真的接近，还是规则指标只测得出量化特征？**
 *
 * 假设：规则 DNA 只能测「可量化」的 HOW（句长/标点/虚词），
 *      而「质化」特征（克制 vs 抒情、少年老成 vs 老气横秋、口语化程度）
 *      **规则测不出，但 LLM 能** —— 项目里 lib/style-extractor.ts 已经在做质化画像。
 *
 * 判据形态：**成对判定**（我的记忆：判据形态只有成对判定分得开）
 *   - 给判官两份**纯风格描述**（由 style-extractor 从档案原文提取，不含题材内容）
 *   - 给判官待测作文
 *   - 问：更接近 A 还是 B？只看 HOW，不看 WHAT
 *   - ★ 不给档案原文 —— 否则判官会靠**题材/意象**匹配（v0.7.1 里
 *     narrative 组正是栽在这：生成作文有"奶奶"意象 → 靠内容而非风格）
 *
 * 位置去偏：同一对交换 A/B 顺序各跑一次，两票合并。
 *   ★ 一致率 < 0.5 ⇒ 该对比判**不可用**（判官在随机作答）
 *
 * 纪律
 * ----
 * - 复用 v0.7.1 的 60 篇真实生成作文（已落盘）⇒ 不重跑生成
 * - 判官 temperature=0（判官类调用必须 temp=0，否则不是确定量）
 * - 失败必须记账（不静默丢、不进分母而不报）
 * - 增量落盘 + --resume
 * - 对照组：同一批作文在**规则指标**上的读数（v0.7.1 的 rescored.json）
 */
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { extractStyleProfile, profileToPromptSection, EXTRACTION_PROMPT } from '../lib/style-extractor';
import { SAMPLE_PROFILES } from '../lib/sample-profiles';

const OUT_DIR = join(process.cwd(), 'exp', 'llm-judge');
const RESULTS = join(OUT_DIR, 'results.jsonl');
const PROFILES = join(OUT_DIR, 'profiles.json');

const MM_BASE = 'https://api.minimax.chat/v1';
const MODEL = process.env.EXP_MODEL || 'MiniMax-M3';
const KEY = process.env.MINIMAX_SUBSCRIPTION_KEY;

const REQUEST_TIMEOUT_MS = 120_000;

/** 三对档案：从最难到最易 */
const PAIRS: [string, string][] = [
  ['narrative', 'literary'],  // 最难：句长 19.0 vs 19.1
  ['plain', 'terse'],         // 中：10.9 vs 7.1
  ['formal', 'terse'],        // 易：41.2 vs 7.1
];

mkdirSync(OUT_DIR, { recursive: true });
const log = (m: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`);

async function callMiniMax(messages: { role: string; content: string }[], maxTokens = 2000, temp = 0): Promise<string> {
  const res = await fetch(`${MM_BASE}/chat/completions`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      messages,
      temperature: temp,
      max_tokens: maxTokens,
      thinking: { type: 'disabled' },
      top_p: 0.95,
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) {
    const t = await res.text();
    throw new Error(`API_${res.status}:${t.slice(0, 200)}`);
  }
  const data: any = await res.json();
  let content: string = data?.choices?.[0]?.message?.content ?? '';
  // 防御性剥离（即使禁了思考，端点仍可能混入）
  content = content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  return content;
}

// ── 阶段 1：为每套档案提取质化风格画像（用生产 prompt）──
async function buildProfiles(): Promise<Record<string, string>> {
  if (existsSync(PROFILES)) {
    log('档案画像已存在，直接复用');
    return JSON.parse(readFileSync(PROFILES, 'utf8'));
  }
  if (!KEY) { console.error('✗ MINIMAX_SUBSCRIPTION_KEY 未设置'); process.exit(1); }

  const out: Record<string, string> = {};
  for (const p of SAMPLE_PROFILES) {
    log(`提取档案画像：${p.id}（${p.name}）…`);
    try {
      // ★ 复用生产的提取器（同一份 EXTRACTION_PROMPT）
      const profile = await extractStyleProfile(p.samples, KEY!, {
        model: MODEL,
        useCache: false,
        baseUrl: MM_BASE,
        disableThinking: true,   // ★ MiniMax 强制推理，不关就正文全空
      });
      // 只保留**风格描述**，去掉题材相关内容
      out[p.id] = profileToPromptSection(profile);
      log(`  ✓ ${profile.voicePersonality} / ${profile.emotionalTone}`);
    } catch (e: any) {
      log(`  ✗ 失败：${e?.message?.slice(0, 150)}`);
      out[p.id] = '';
    }
  }
  writeFileSync(PROFILES, JSON.stringify(out, null, 2), 'utf8');
  return out;
}

// ── 阶段 2：成对判定 ──
const JUDGE_PROMPT = (a: string, b: string, essay: string) => `你是一位中文写作风格鉴定专家。

下面描述了两位学生的写作风格（**只有风格，没有题材内容**）：

【风格 A】
${a}

【风格 B】
${b}

下面是一篇待鉴定的作文：
---
${essay}
---

请判断这篇作文的**写作风格**更接近哪一位？

**只看「怎么写」（HOW）：** 句式习惯、语气口吻、口语化程度、用词偏好、节奏、段落组织方式。
**完全忽略「写什么」（WHAT）：** 题材、意象、人物、事件一概不作为判断依据。

只回答一个字母，不要任何解释：
- A —— 更接近风格 A
- B —— 更接近风格 B
- C —— 两者同样接近，或同样不像`;

function loadDone(): Set<string> {
  const done = new Set<string>();
  if (!existsSync(RESULTS)) return done;
  for (const line of readFileSync(RESULTS, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (r.ok) done.add(r.id);
    } catch { /* skip */ }
  }
  return done;
}

type Row = {
  id: string;
  essayId: string;
  pair: string;
  order: 'AB' | 'BA';
  ok: boolean;
  answer?: 'A' | 'B' | 'C';
  failureKind?: string;
  failureDetail?: string;
  timestamp: string;
};

async function judge(essay: string, aDesc: string, bDesc: string): Promise<'A' | 'B' | 'C'> {
  const raw = await callMiniMax([
    { role: 'user', content: JUDGE_PROMPT(aDesc, bDesc, essay) }
  ], 64, 0);
  const m = raw.match(/^\s*([ABC])/i) || raw.match(/\b([ABC])\b/);
  if (!m) throw new Error(`无法解析判定：${raw.slice(0, 60)}`);
  return m[1].toUpperCase() as 'A' | 'B' | 'C';
}

async function main() {
  if (!KEY) { console.error('✗ MINIMAX_SUBSCRIPTION_KEY 未设置'); process.exit(1); }

  const profiles = await buildProfiles();
  const missing = Object.entries(profiles).filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) { console.error('✗ 档案画像缺失：' + missing.join(',')); process.exit(1); }

  // 载入 v0.7.1 的真实生成作文
  const src = join(process.cwd(), 'exp', 'style-discrimination', 'results.jsonl');
  const all = readFileSync(src, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const ok = all.filter(r => r.ok && r.essay);
  log(`载入真实生成作文：${ok.length} 篇`);

  const done = loadDone();
  let okCount = 0, failCount = 0;

  for (const [a, b] of PAIRS) {
    // 只取「用档案 a 或 b 生成的」作文（每组 10 篇）
    const essays = ok.filter(r => r.sourceProfile === a || r.sourceProfile === b);
    log(`\n--- 对 ${a} vs ${b}（${essays.length} 篇 × 2 顺序 = ${essays.length * 2} 次判定）---`);

    for (const e of essays) {
      for (const order of ['AB', 'BA'] as const) {
        const id = `${e.id}|${a}-${b}|${order}`;
        if (done.has(id)) continue;

        const descA = order === 'AB' ? profiles[a] : profiles[b];
        const descB = order === 'AB' ? profiles[b] : profiles[a];
        const row: Row = { id, essayId: e.id, pair: `${a}-${b}`, order, ok: false, timestamp: new Date().toISOString() };
        try {
          row.answer = await judge(e.essay, descA, descB);
          row.ok = true;
          okCount++;
          // ★ BA 顺序下 A/B 标签是互换的 —— 判定「答对没」必须先换算到统一坐标系，
          //   否则日志里的 ✓/· 会系统性标错（数据本身没错，是显示层的事）
          const pickedProfile =
            order === 'AB'
              ? (row.answer === 'A' ? a : row.answer === 'B' ? b : null)
              : (row.answer === 'B' ? a : row.answer === 'A' ? b : null);
          const correct = pickedProfile !== null && pickedProfile === e.sourceProfile;
          log(`  ${e.id.padEnd(14)} ${order} → ${row.answer}（判为 ${pickedProfile ?? '都不像'}，真值 ${e.sourceProfile}）${correct ? '✓' : '·'}`);
        } catch (err: any) {
          row.failureKind = String(err?.message || '').startsWith('API_') ? 'api_failure' : 'parse_error';
          row.failureDetail = String(err?.message || err).slice(0, 200);
          failCount++;
          log(`  ✗ ${e.id} ${order}: ${row.failureKind}`);
        }
        appendFileSync(RESULTS, JSON.stringify(row) + '\n', 'utf8');
        await new Promise(r => setTimeout(r, 400));
      }
    }
  }

  log(`\n完成：ok=${okCount} fail=${failCount}`);
  log(`结果文件：${RESULTS}`);
}

main().catch(e => { console.error(e); process.exit(1); });

/**
 * 实验：量化风格指令能否让生成侧真的学会风格？
 *
 * 背景（v0.7.1 + 2026-11-27 实验）
 * --------------------------------
 * 给模型「DNA 描述 + few-shot 参考片段」之后：
 *   plain +13.4、terse +11.5  ← 短句/节奏型**学得会**
 *   narrative +1.9、literary +1.4、formal 对角线 +0.30  ← **学不会**
 * ⇒ 瓶颈在**生成侧没被真正约束住**，不在指标。
 *
 * 假设：把「描述」变成**可执行的量化硬指标**（句长区间/段长/比喻上限/
 *       对话上限/视角），模型会真的落进那个区间。
 *
 * 变体
 * ----
 *   V0 = 当前生产 prompt（不重跑，直接用 v0.7.1 的 60 篇当对照）
 *   V1 = V0 + buildQuantifiedStyleDirective(dna)
 *   V2 = V1 + few-shot 强化（要求逐句模仿参考段落的句式长度）
 *
 * 档案（取两个极端）
 *   plain  —— 约束效果最好的（学得会）⇒ 看量化指令能否**再提升**
 *   formal —— 对角线优势最差的（学不会）⇒ 看量化指令能否**突破上限**
 *
 * 读数
 * ----
 *   1. 对自己档案的相似度（V1/V2 vs V0）—— 绝对提升
 *   2. **对角线优势**（关键）：formal 组能否从 +0.30 变成明显为正
 *   3. 约束组 vs 基线组的差 —— 风格复现强度
 */
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildSystemPrompt, buildUserPrompt, buildQuantifiedStyleDirective } from '../lib/prompts';
import { extractStyleDNA } from '../lib/style-dna';
import { computeStyleMatch } from '../lib/style-match';
import { SAMPLE_PROFILES } from '../lib/sample-profiles';

const OUT_DIR = join(process.cwd(), 'exp', 'quant-directive');
const RESULTS = join(OUT_DIR, 'results.jsonl');
const MM_BASE = 'https://api.minimax.chat/v1/text/chatcompletion_v2';
const MODEL = process.env.EXP_MODEL || 'MiniMax-M3';
const KEY = process.env.MINIMAX_SUBSCRIPTION_KEY;
const TOPIC = process.env.EXP_TOPIC || '窗边';
const REPEATS = Number(process.env.EXP_REPEATS || 10);
const PROFILES = (process.env.EXP_PROFILES || 'plain,formal').split(',');

mkdirSync(OUT_DIR, { recursive: true });
const log = (m: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`);

async function callMiniMax(system: string, user: string): Promise<string> {
  const res = await fetch(MM_BASE, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      temperature: 0.85,
      max_tokens: 4500,
      thinking: { type: 'disabled' },
      top_p: 0.95,
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`API_${res.status}:${(await res.text()).slice(0, 200)}`);
  const data: any = await res.json();
  const raw: string = data?.choices?.[0]?.message?.content ?? '';
  const content = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (!content) throw new Error(`EMPTY_CONTENT:finish_reason=${data?.choices?.[0]?.finish_reason}`);
  return content;
}

/** 构建各变体的 system prompt */
function buildSystem(variant: 'V0' | 'V1' | 'V2', dna: any, profile: any): string {
  const base = buildSystemPrompt(dna, profile);
  if (variant === 'V0') return base;
  const directive = buildQuantifiedStyleDirective(dna);
  if (variant === 'V1') return base + '\n---\n\n' + directive;
  // V2：V1 + few-shot 强化
  const fp = dna.fingerprintParagraphs ?? [];
  const reinforce = fp.length > 0
    ? `\n---\n\n# 模仿要求（加强）\n请**逐句**对照下面的参考段落，模仿它的**句子长度、停顿位置、语气轻重**，但写你自己的内容：\n\n${fp.slice(0, 2).map((p: string, i: number) => `【参考段落 ${i + 1}】\n${p}`).join('\n\n')}\n\n⚠️ 只模仿**怎么写**，绝不模仿**写什么** —— 主题必须是「${TOPIC}」。\n`
    : '';
  return base + '\n---\n\n' + directive + reinforce;
}

type Row = {
  id: string; variant: string; profile: string; repeat: number;
  ok: boolean; failureKind?: string; failureDetail?: string;
  essay?: string; charCount?: number;
  similarity?: Record<string, number>; aiScore?: number;
  timestamp: string;
};

function loadDone(): Set<string> {
  const done = new Set<string>();
  if (!existsSync(RESULTS)) return done;
  for (const line of readFileSync(RESULTS, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line); if (r.ok && r.essay) done.add(r.id); } catch { /* skip */ }
  }
  return done;
}

async function main() {
  if (!KEY) { console.error('✗ MINIMAX_SUBSCRIPTION_KEY 未设置'); process.exit(1); }
  const done = loadDone();
  log(`已完成 ${done.size} 条`);

  for (const pid of PROFILES) {
    const prof = SAMPLE_PROFILES.find(p => p.id === pid)!;
    for (const variant of ['V1', 'V2'] as const) {
      for (let i = 0; i < REPEATS; i++) {
        const id = `${variant}-${pid}-${i}`;
        if (done.has(id)) continue;

        const system = buildSystem(variant, prof.dna, null);
        const user = buildUserPrompt({ dna: prof.dna, topic: TOPIC, targetLength: 800 });
        const row: Row = { id, variant, profile: pid, repeat: i, ok: false, timestamp: new Date().toISOString() };

        try {
          const essay = await callMiniMax(system, user);
          const genDNA = extractStyleDNA([essay]);
          const sim: Record<string, number> = {};
          for (const p of SAMPLE_PROFILES) sim[p.id] = computeStyleMatch(p.dna, genDNA).total;
          const { scoreAITrace } = await import('../lib/ai-detector');
          row.ok = true;
          row.essay = essay;
          row.charCount = essay.length;
          row.similarity = sim;
          row.aiScore = scoreAITrace(essay, prof.dna).total;
          log(`  ✓ ${id.padEnd(16)} ${String(row.charCount).padStart(5)}字 AI味${row.aiScore} self=${sim[pid]}  ` +
              Object.entries(sim).filter(([k]) => k !== pid).map(([k, v]) => `${k}:${v}`).join(' '));
        } catch (e: any) {
          row.failureKind = String(e?.message || '').includes('EMPTY_CONTENT') ? 'empty_content' : 'api_failure';
          row.failureDetail = String(e?.message || e).slice(0, 200);
          log(`  ✗ ${id}: ${row.failureKind}`);
        }
        appendFileSync(RESULTS, JSON.stringify(row) + '\n', 'utf8');
        await new Promise(r => setTimeout(r, 400));
      }
    }
  }
  log(`结果文件：${RESULTS}`);
}

main().catch(e => { console.error(e); process.exit(1); });

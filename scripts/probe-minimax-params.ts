/**
 * 探针：MiniMax-M3 在**生产 system prompt**（长）下的可用参数组合
 *
 * 背景：主跑批 9/9 全部 finish_reason=length + 正文 0 字（HTTP 200、usage 正常）
 *       → 推理 token 吃光了 max_tokens=2000 → 整批静默作废
 *
 * 本探针只测「能不能拿到正文」，不测内容质量。
 * 纪律：探针单独跑，不与主跑批并行（避免两边互相 429）。
 */
import { buildSystemPrompt, buildUserPrompt } from '../lib/prompts';
import { SAMPLE_PROFILES } from '../lib/sample-profiles';

const MM_BASE = 'https://api.minimax.chat/v1/text/chatcompletion_v2';
const KEY = process.env.MINIMAX_SUBSCRIPTION_KEY;
const MODEL = process.env.EXP_MODEL || 'MiniMax-M3';

// 用最长的那种 system prompt（生产链路真实长度）
const prof = SAMPLE_PROFILES.find(p => p.id === 'plain')!;
const system = buildSystemPrompt(prof.dna, null);
const user = buildUserPrompt({ dna: prof.dna, topic: '窗边', targetLength: 800 });

console.log(`system prompt 长度：${system.length} 字符`);
console.log(`model: ${MODEL}\n`);

const CONFIGS = [
  { name: 'A max=2000 无 thinking 设置', max_tokens: 2000, extra: {} },
  { name: 'B max=4500 无 thinking 设置', max_tokens: 4500, extra: {} },
  { name: 'C max=8000 无 thinking 设置', max_tokens: 8000, extra: {} },
  { name: 'D max=4500 thinking=disabled', max_tokens: 4500, extra: { thinking: { type: 'disabled' } } },
  { name: 'E max=8000 thinking=disabled', max_tokens: 8000, extra: { thinking: { type: 'disabled' } } },
];

async function main() {
  for (const cfg of CONFIGS) {
    const start = Date.now();
    try {
      const res = await fetch(MM_BASE, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: MODEL,
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
          temperature: 0.85,
          top_p: 0.95,
          max_tokens: cfg.max_tokens,
          ...cfg.extra
        }),
        signal: AbortSignal.timeout(180_000)
      });
      const dur = Date.now() - start;

      if (!res.ok) {
        const t = await res.text();
        console.log(`${cfg.name.padEnd(34)} HTTP ${res.status}  ${dur}ms  ${t.slice(0, 120)}`);
        continue;
      }
      const data: any = await res.json();
      const choice = data?.choices?.[0];
      const raw = choice?.message?.content ?? '';
      const content = typeof raw === 'string' ? raw : '';
      const reasoning = choice?.message?.reasoning_content ?? '';
      const u = data?.usage ?? {};

      console.log(
        `${cfg.name.padEnd(34)} ${String(dur).padStart(6)}ms  finish=${choice?.finish_reason}  ` +
        `正文=${String(content.length).padStart(5)}字  思考=${String((reasoning || '').length).padStart(5)}字  ` +
        `usage(completion=${u.completion_tokens ?? '?'}, reasoning=${u.completion_tokens_details?.reasoning_tokens ?? u.reasoning_tokens ?? '?'})`
      );
    } catch (e: any) {
      console.log(`${cfg.name.padEnd(34)} ERROR ${e?.message?.slice(0, 120)}`);
    }
    await new Promise(r => setTimeout(r, 1200));
  }
}

main().catch(e => { console.error(e); process.exit(1); });

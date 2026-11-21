/**
 * 大纲展开成全文（v0.5.0）
 *
 * 输入：{dna, profile, topic, outline, requirements?}
 * 输出：完整 essay（按 outline 顺序展开，每段 1 个核心点）
 */

import { NextRequest, NextResponse } from 'next/server';
import { buildSystemPrompt } from '@/lib/prompts';
import { scoreEssayAgainstDNA } from '@/lib/essay-scoring';
import type { StyleDNA } from '@/lib/style-dna';
import { validateDNA } from '@/lib/style-dna';
import type { StyleProfile } from '@/lib/style-extractor';
import { checkRateLimit, RATE_LIMITS, getClientIP, rateLimitHeaders } from '@/lib/rate-limit';
import { logger } from '@/lib/logger';
import { detectInjection } from '@/lib/sanitize';

const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';

const EXPAND_INSTRUCTIONS = `# 你的任务

把下面的**大纲**展开成一篇完整作文。

# 关键原则

1. **严格遵循大纲** — 不能改变立意、不能增减段落、不能改段顺序
2. **每段 1 个核心点** — 不要重复强调大纲已经说过的
3. **承上启下** — 段与段之间要有过渡（不是生硬切换）
4. **具体细节** — 大纲里提到的事例/论据，要写出具体内容（人物、动作、对话、心理）
5. **保持风格** — 严格遵守 system prompt 里的 DNA + 风格画像
6. **不引入 AI 词** — 严禁：深刻/至关重要/不言而喻/引人深思 等

# 大纲

{OUTLINE}

# 题目
{TOPIC}

# 输出格式

直接输出完整文章，按大纲段落顺序写。段与段之间用空行分隔。不要任何前缀/后缀。`;

export async function POST(req: NextRequest) {
  const ip = getClientIP(req);
  const rl = checkRateLimit(`outline-expand:${ip}`, RATE_LIMITS.generate);
  if (!rl.ok) {
    return NextResponse.json(
      { error: `请求太频繁，${Math.ceil(rl.resetIn / 1000)} 秒后重试` },
      { status: 429, headers: rateLimitHeaders(rl) }
    );
  }

  try {
    let body: any;
    try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }); }

    const dna: StyleDNA = body.dna;
    const profile: StyleProfile | null = body.profile || null;
    const topic: string = body.topic || '';
    const outline: any = body.outline;
    const requirements: string = body.requirements || '';
    const targetLength: number = body.targetLength || 800;
    const model: string = body.model || 'moonshotai/kimi-k2';

    if (!dna || !outline?.paragraphs?.length) {
    // v0.6.1：dna 结构校验（客户端可能传裁剪过的旧 schema）
    const dnaCheck = validateDNA(dna);
    if (!dnaCheck.ok) {
      logger.warn('outline-to-essay: invalid dna', { missing: dnaCheck.missing });
      return NextResponse.json(
        { error: `dna 结构不完整（缺少 ${dnaCheck.missing.join(', ')}），请重新上传范文` },
        { status: 400 }
      );
    }

      return NextResponse.json({ error: 'dna and outline.paragraphs required' }, { status: 400 });
    }

    // v0.6.1 安全：prompt injection 检测 + 大纲体积上限
    if (topic) {
      const check = detectInjection(topic, { maxLength: 200, maxLineBreaks: 20 });
      if (check.suspicious) {
        logger.warn('outline-to-essay: suspicious topic', { reasons: check.reasons });
        return NextResponse.json(
          { error: `题目包含可疑内容：${check.reasons.join('; ')}` },
          { status: 400 }
        );
      }
    }
    if (requirements) {
      const check = detectInjection(requirements, { maxLength: 2000, maxLineBreaks: 50 });
      if (check.suspicious) {
        logger.warn('outline-to-essay: suspicious requirements', { reasons: check.reasons });
        return NextResponse.json(
          { error: `额外要求包含可疑内容：${check.reasons.join('; ')}` },
          { status: 400 }
        );
      }
    }
    // 大纲是 LLM 生成的 JSON，整体也做长度限制（防撑爆 context）
    if (JSON.stringify(outline).length > 20000) {
      return NextResponse.json({ error: '大纲过长（> 20000 字符）' }, { status: 400 });
    }

    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) return NextResponse.json({ error: 'OPENROUTER_API_KEY not configured' }, { status: 500 });
    if (/your-key-here|placeholder|xxx/i.test(apiKey)) {
      return NextResponse.json({ error: 'OPENROUTER_API_KEY is placeholder' }, { status: 500 });
    }

    const systemPrompt = buildSystemPrompt(dna, profile) + '\n\n' + EXPAND_INSTRUCTIONS;

    const outlineText = JSON.stringify(outline, null, 2);
    const reqLine = requirements ? `\n\n# 额外要求\n${requirements}` : '';

    const userPrompt = `# 大纲\n${outlineText}\n\n# 题目\n${topic}\n\n# 目标字数\n${targetLength} 字${reqLine}\n\n请直接输出完整作文。`;

    const start = Date.now();
    const res = await fetch(`${OPENROUTER_BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://essay-copilot.local',
        'X-Title': 'Essay Co-Pilot Expand'
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: systemPrompt.replace('{OUTLINE}', outlineText).replace('{TOPIC}', topic) },
          { role: 'user', content: userPrompt }
        ],
        temperature: 0.85,
        max_tokens: 3000,
        top_p: 0.95
      })
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`OpenRouter error ${res.status}: ${errText.slice(0, 200)}`);
    }

    const data: any = await res.json();
    const essay = data.choices?.[0]?.message?.content?.trim();
    if (!essay) throw new Error('Empty response');

    logger.info('outline-to-essay success', {
      model: data.model || model,
      durationMs: Date.now() - start
    });
    const finalEssay = essay.replace(/^["「『]+|["」』]+$/g, '').trim();
    return NextResponse.json({
      essay: finalEssay,
      model: data.model || model,
      usage: data.usage || {},
      durationMs: Date.now() - start,
      styleMatch: scoreEssayAgainstDNA(finalEssay, dna).styleMatch
    });
  } catch (e: any) {
    logger.error('outline-to-essay failed', { error: e.message });
    return NextResponse.json({ error: e.message || 'Internal error' }, { status: 500 });
  }
}
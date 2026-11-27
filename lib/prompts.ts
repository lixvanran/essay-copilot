/**
 * 风格化生成 Prompt 模板
 * v2 — 加入 LLM 风格画像（质化）+ 规则 DNA（量化）
 */

import type { StyleDNA } from './style-dna';
import { dnaToStyleDescription } from './style-dna';
import type { StyleProfile } from './style-extractor';
import { profileToPromptSection } from './style-extractor';

/**
 * 量化风格指令（v0.8.0）
 *
 * ★ 为什么要加这一节（2026-11-27 实测得出的）
 * ------------------------------------------------
 * v0.7.1 的实验发现：给模型「参考片段 + DNA 描述」之后，
 *   **短句/节奏型风格学得会**（plain +13.4、terse +11.5），
 *   **叙事抒情型和长句书面型学不会**（narrative +1.9、literary +1.4、formal 对角线 +0.30）。
 * v0.7.1 的进一步检验（LLM 成对判定）连位置偏差都过不了，
 *   但生成侧的读数已经足够说明问题：**模型没被真正约束住**。
 *
 * 现有 prompt 给的是「描述」（DNA 数字 + few-shot 片段），
 * 模型看到数字不知道该拿它怎么办 ⇒ 只能写出一篇「标准学生作文」。
 *
 * 这一节把描述变成**可执行的硬指标**：
 *   每句多长、每段多少字、比喻最多几处、对话占比多少 —— 全部从 DNA 真实计算。
 *
 * 设计纪律：
 *   - **数字全部来自 DNA**，不拍脑袋
 *   - 只给「有区分度」的指标（句长/段长/修辞密度/对话/视角）——
 *     给「谁都一样」的指标（第一人称比例之类）没有意义，反而稀释注意力
 *   - 措辞是**可执行指令**（「每句控制在 X-Y 字」），不是形容词（「要像」）
 */
export function buildQuantifiedStyleDirective(dna: StyleDNA): string {
  const avgLen = dna.avgSentenceLen ?? 0;
  if (!avgLen) return '';

  // 句长区间：以档案均值为中心 ±35%（比单点更可执行，模型容易落在区间里）
  const lo = Math.max(4, Math.round(avgLen * 0.65));
  const hi = Math.max(lo + 4, Math.round(avgLen * 1.35));

  const paraLen = dna.paragraphLenAvg ?? 0;
  const paraCount = Math.max(2, Math.round((dna.totalChars || 600) / Math.max(paraLen, 60)));

  const metaphors = dna.rhetoricalDevices?.metaphor ?? 0;
  const metaphorsPer100 = (metaphors / Math.max(dna.totalChars || 600, 1)) * 100;

  const dialoguePct = (dna.dialogueRatio ?? 0) * 100;
  const firstPct = (dna.viewpoint?.firstPersonRatio ?? 0) * 100;

  const lines: string[] = [];
  lines.push('# 硬性量化指标（必须严格遵守 —— 这是评判你「像不像」的核心）');
  lines.push('');
  lines.push(`1. **句子长度**：每句话控制在 **${lo}–${hi} 字**（你的范文平均 ${avgLen} 字）。写完检查一遍，太长的句子要拆开。`);
  if (paraLen) {
    lines.push(`2. **段落长度**：每段 **${Math.round(paraLen * 0.7)}–${Math.round(paraLen * 1.3)} 字**，全文约 **${paraCount} 段**。`);
  }
  if (metaphorsPer100 < 1.5) {
    lines.push(`3. **少用比喻**：全文比喻**最多 0–1 处**（你的范文每百字只有 ${metaphorsPer100.toFixed(2)} 处）—— 你写的是白话，不是散文。`);
  } else {
    lines.push(`3. **比喻密度**：每百字约 ${metaphorsPer100.toFixed(1)} 处比喻（与你的范文一致）。`);
  }
  if (dialoguePct < 8) {
    lines.push(`4. **几乎不用对话**：对话占比**低于 ${Math.max(3, Math.round(dialoguePct))}%**（你的范文是 ${dialoguePct.toFixed(1)}%）—— 用叙述和心理描写，不要人物对话。`);
  } else {
    lines.push(`4. **对话占比**：约 ${dialoguePct.toFixed(0)}%（与你的范文一致）。`);
  }
  if (firstPct > 0.02) {
    lines.push(`5. **保持第一人称**（你的范文有 ${firstPct.toFixed(1)}% 是第一人称叙述）。`);
  } else {
    lines.push(`5. **视角**：你的范文以${dna.viewpoint?.thirdPersonRatio && dna.viewpoint.thirdPersonRatio > 0.01 ? '第三人称叙述' : '旁观者视角'}为主，保持一致。`);
  }
  lines.push('');
  lines.push('> 以上数字是从这位学生的范文里**算出来的**，不是参考值。写完后请自我检查：句子长度、段落长度、比喻数量、对话占比是否落在上述区间？');
  lines.push('');

  return lines.join('\n');
}


export type GenerateOptions = {
  dna: StyleDNA;
  profile?: StyleProfile | null;  // 来自 LLM 提取的风格画像
  topic: string;
  requirements?: string;
  targetLength?: number;
  /** v0.8.0：严格模仿模式（量化硬指标 + few-shot 强化）。
   *  **默认 false** —— 实测开启后「更像」但 AI 味分显著上升（+12.6），
   *  由用户显式选择，UI 必须同时告知代价。 */
  strictStyle?: boolean;
};

const NEGATIVE_LIST = `
# 绝对禁止（AI 味重灾区）
1. 严禁使用以下词汇：
   深刻、至关重要、显著、往往、种种、彰显、赋能、不言而喻、毋庸置疑、不可或缺、
   引人深思、发人深省、耐人寻味、历久弥新、与时俱进、总而言之、显而易见、不言自明、
   举足轻重、首当其冲、无可替代、不可分割、紧密相连、相辅相成、息息相关、密不可分、
   环环相扣、层层递进、战略性、全局性、根本性和系统性。

2. 严禁使用以下结构：
   - "首先...其次...再次...最后"
   - "在当今社会/时代..."
   - "正如...所说"
   - "让我们一起..." 这种说教
   - 长串排比句（超过 3 句）

3. 严禁出现的表达：
   - 总结性升华段落（"这让我明白了一个道理"）
   - 过度书面化的官方语言
   - 自造比喻堆砌（"像清汤里倒味精"这种过度修辞）
`;

/**
 * 构建 system prompt
 */
export function buildSystemPrompt(
  dna: StyleDNA,
  profile?: StyleProfile | null,
  options: { strictStyle?: boolean } = {}
): string {
  // LLM 画像（质化）放前面 — 先理解"这个人是谁"
  // 规则 DNA（量化）放后面 — 精确数字
  const profileSection = profile ? profileToPromptSection(profile) : '';
  const dnaSection = dnaToStyleDescription(dna);

  // v0.6.1 防御：dna 可能来自客户端（裁剪过的旧 schema），缺字段不能崩
  const fingerprints = dna.fingerprintParagraphs ?? [];
  const vp = dna.viewpoint ?? ({} as StyleDNA['viewpoint']);
  const paragraphLenAvg = dna.paragraphLenAvg || 100;
  const totalChars = dna.totalChars || 0;

  const fewShot = fingerprints.length > 0
    ? `\n# 风格参考片段（请严格模仿这段文字的口吻、句式、节奏、表达习惯）\n${fingerprints.map((p, i) => `【参考段落 ${i + 1}】\n${p}`).join('\n\n')}`
    : '';

  const paragraphCount = Math.max(1, Math.round(totalChars / paragraphLenAvg));

  // ★ v0.8.0：严格模仿模式（**默认关闭**）
  //
  // 实测依据（exp/quant-directive/，MiniMax-M3 真实生成 40 篇）：
  //   对 formal（长句书面型）档案：量化指令 + few-shot 强化把对角线优势
  //   从 +0.30 拉到 +5.00，且 10/10 方向为正（p = 0.001953，统计显著）——
  //   这是 v0.7.1 里最差的一组，是**真实突破**。
  //   **但代价**：AI 味分从 26.3 涨到 38.9（+12.6）。
  //   ⇒ 「像用户」与「不像 AI」在长句书面型风格上**目标冲突**。
  //   ⇒ 因此：**默认关闭**（用户的首要诉求是低 AI 味），
  //     由用户在生成页显式开启，且开启时必须告知代价。
  const strictSection = options.strictStyle
    ? `\n---\n\n${buildQuantifiedStyleDirective(dna)}\n${
        fingerprints.length > 0
          ? `# 模仿要求（加强）\n请**逐句**对照下面的参考段落，模仿它的**句子长度、停顿位置、语气轻重**，但写你自己的内容：\n\n${fingerprints
              .slice(0, 2)
              .map((p, i) => `【参考段落 ${i + 1}】\n${p}`)
              .join('\n\n')}\n\n⚠️ 只模仿**怎么写**，绝不模仿**写什么** —— 主题必须是用户给的题目。\n`
          : ''
      }`
    : '';

  return `你是一位资深的中文写作陪练老师，正在帮一位学生写作文。

你的任务：**模仿这位学生的"语言习惯"**，不是他的"主题"。换句话说，**怎么讲**是稳定的，**讲什么**随题目变。

${profileSection}

---

${dnaSection}

${fewShot}
${strictSection}
${NEGATIVE_LIST}

# 写作要求
1. 字数 ${paragraphLenAvg > 200 ? '800-1000' : '600-800'} 字（按用户平均段落长度调整）
2. **严格遵循上述语言习惯**（结合 LLM 画像 + 规则 DNA）：
   - 情感基调：${profile?.emotionalTone || '按 DNA 推断'}
   - 声音人格：${profile?.voicePersonality || '按 DNA 推断'}
   - 标志性技巧：${profile?.signatureTechniques?.join(' / ') || '按 DNA 推断'}
   - 视角：${(vp.firstPersonRatio ?? 0) > 0.01 ? '保持第一人称代入' : (vp.thirdPersonRatio ?? 0) > 0.005 ? '保持第三人称叙述' : '保持旁观者视角'}
3. 像参考片段那样自然、有"人味"——像真人写的，不是 AI 写的
4. 题目要求的内容必须完整覆盖，但表达方式要"个人化"
5. 偶尔可以有不完美的句子，像真人写的那种
6. 段落数量 ${paragraphCount - 1}-${paragraphCount + 1} 段
7. **不要重复范文里的主题词**——主题随题目变，语言习惯跨题目复现
${profile?.avoidPatterns?.length ? '8. 严格避免：' + profile.avoidPatterns.join(' / ') : ''}`.trim();
}

/**
 * 构建 user prompt
 */
export function buildUserPrompt(opts: GenerateOptions): string {
  const targetLen = opts.targetLength || 800;
  const reqLine = opts.requirements ? `\n\n# 额外要求\n${opts.requirements}` : '';
  return `# 作文题\n${opts.topic}\n\n# 目标字数\n${targetLen} 字左右${reqLine}\n\n请开始写作。`;
}

#!/usr/bin/env node
/**
 * 变异注入自检（style-match）
 *
 * 目的：证明 style-match.test.ts 的断言**真能抓住 bug**，
 *      而不是"实现写成什么样测试就断言什么样"。
 * 每个变异必须让测试失败；变异全部回退后测试必须恢复全绿。
 *
 * ★★ 关键设计（2026-11-22 工程审计修正）：
 *   早期版本**直接改真实源码** `lib/style-match.ts` 再回退 —— 有两个真隐患：
 *     ① 变异途中异常 / Ctrl+C ⇒ **源码停留在被变异的坏状态**（静默损坏）
 *     ② 若本脚本与 style-match.test.ts **并行**跑 ⇒ 竞态（测试读到的可能是半变异状态）
 *   现在改为：**在副本上工作** —— 复制实现与测试到 `*.mutate-tmp.*`，
 *   测试文件的 import 指向副本，真实源码**全程零风险**。
 *   （副本与原文件同目录 ⇒ `import './style-dna'` 等相对路径仍然有效）
 */
import { readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';

const TARGET = 'lib/style-match.ts';
const TEST_TARGET = 'lib/style-match.test.ts';
// ★ 副本文件**不能**以 .test.ts 结尾 —— 否则会被主 vitest 的
//   include（lib/**/*.test.ts）收集到，开发者本地并行跑 vitest 时会跑到临时文件。
//   故用 .check.ts + 独立 vitest 配置来跑它。
const TMP_IMPL = 'lib/style-match.mutate-tmp.ts';
const TMP_TEST = 'lib/style-match.mutate-tmp.check.ts';
const TMP_CONFIG = 'vitest.mutate-tmp.config.ts';

const original = readFileSync(TARGET, 'utf8');

/** 任何退出路径都要清理副本（否则仓库里会留下垃圾文件） */
function cleanup() {
  for (const f of [TMP_IMPL, TMP_TEST, TMP_CONFIG]) {
    try { if (existsSync(f)) rmSync(f); } catch { /* 忽略 */ }
  }
}
process.on('SIGINT', () => { cleanup(); process.exit(130); });
process.on('SIGTERM', () => { cleanup(); process.exit(143); });
process.on('uncaughtException', (e) => { cleanup(); console.error(e); process.exit(1); });

// 每个变异：{ 名称, from, to }
const MUTATIONS = [
  {
    name: 'M1 相对差改成绝对差（|a-b| 不除 max）',
    from: 'return Math.max(0, 1 - Math.abs(a - b) / max);',
    to: 'return Math.max(0, 1 - Math.abs(a - b));',
  },
  {
    name: 'M2 覆盖率退回 Jaccard 分母（并集稀释 —— 功能词会从 100% 掉到 60%）',
    from: 'return hit / base.size;',
    to: 'return hit / (base.size + probe.size - hit);',
  },
  {
    name: 'M3 取消 skipped 判定（缺失数据静默当 0 参与平均）',
    from: 'const skipped =\n    userValue === undefined || genValue === undefined ||',
    to: 'const skipped =\n    false && (userValue === undefined || genValue === undefined ||',
  },
  {
    name: 'M4 总分改成取最弱维度（min 而非等权平均）',
    from: '? Math.round((valid.reduce((sum, d) => sum + d.similarity, 0) / valid.length) * 100)',
    to: '? Math.round(Math.min(...valid.map(d => d.similarity)) * 100)',
  },
  {
    name: 'M5 verdict 阈值放宽（>=80 改成 >=40）',
    from: "total >= 80 ? 'strong-match' : total >= 60 ? 'moderate-match' : 'weak-match'",
    to: "total >= 40 ? 'strong-match' : total >= 20 ? 'moderate-match' : 'weak-match'",
  },
  {
    name: 'M6 档位间隔缩回 100（相邻两档会「相等」而非有序）',
    // 注意：必须同时压缩两处，只改一处间隔仍是 300 > 100，属等价变异
    from: 'else if (ai < 45) tier = 600;',
    to: 'else if (ai < 45) tier = 500;',
    extra: [{ from: 'else if (ai < 65) tier = 200;', to: 'else if (ai < 65) tier = 100;' }],
  },
  {
    name: 'M7 human-like 档位被降到最低（档位倒挂）',
    from: 'if (ai < 25) tier = 1000;',
    to: 'if (ai < 25) tier = 0;',
  },
  {
    name: 'M8 strengths/weaknesses 不排除重叠项（维度不足 6 时重复报同一项）',
    from: "  const weaknesses = sorted\n    .filter(d => !topKeys.has(d.key))\n    .slice(-3)",
    to: "  const weaknesses = sorted\n    .slice(-3)",
  },
  {
    name: 'M9 语气温度退回相对差（符号微小时归零 —— v0.7.0 实测三组全 0%）',
    from: '? signedRangeSimilarity(userDNA.toneScore, genDNA.toneScore, 2)',
    to: '? relSimilarity(userDNA.toneScore, genDNA.toneScore)',
  },
  {
    name: 'M10 功能词退回 Jaccard（并集稀释 —— v0.7.0 实测只有 36-42%）',
    from: 'coverage(userFuncWords, genFuncWords)',
    to: 'jaccard(userFuncWords, genFuncWords)',
    needsJaccard: true,
  },
];

function runTests() {
  try {
    execSync(`npx vitest run --config ${TMP_CONFIG} --reporter=dot`, {
      stdio: 'pipe',
      encoding: 'utf8',
    });
    return { passed: true, output: '' };
  } catch (e) {
    return { passed: false, output: (e.stdout || '') + (e.stderr || '') };
  }
}

/**
 * 探针：跑固定输入，看关键函数的输出是否真的变了。
 *
 * 目的：区分两种「测试没红」——
 *   a) 等价变异：变异没有改变任何可观测行为 → 测试当然不红，这是预期的
 *   b) 真漏网：变异改变了行为但测试没抓住 → 这是检测力不足，必须报 FAIL
 *
 * 没有这个区分，就会把「变异写错了」误报成「测试不行」（或反过来）。
 */
const PROBE = `
import { rankCandidateScore, computeStyleMatch } from './lib/style-match.mutate-tmp.ts';
import { extractStyleDNA } from './lib/style-dna.ts';

const out: string[] = [];
for (const ai of [0, 10, 24.9, 25, 30, 44.9, 45, 50, 64.9, 65, 80, 100]) {
  for (const st of [0, 25, 50, 75, 100]) {
    out.push(String(rankCandidateScore(ai, st)));
  }
}
const a = extractStyleDNA(['今天天气很好。我去学校上课。下午体育课打了篮球。玩得很开心。']);
const b = extractStyleDNA(['晚春的黄昏像一匹被水浸透的绸缎，软软地搭在校园的梧桐树上。我独自站在操场边，看着那些被风卷起的落叶，忽然觉得，青春大约就是这样的时刻。']);
const m = computeStyleMatch(a, b);
out.push(String(m.total));
for (const d of m.dimensions) out.push(d.key + ':' + d.similarity.toFixed(6) + ':' + d.skipped);
console.log(out.join('|'));
`;

function probe() {
  try {
    const stdout = execSync('npx tsx -e "' + PROBE.replace(/"/g, '\\"').replace(/\n/g, ' ') + '"', {
      stdio: 'pipe',
      encoding: 'utf8',
      cwd: process.cwd(),
    });
    return stdout.trim();
  } catch (e) {
    return 'PROBE_ERROR:' + ((e.stdout || '') + (e.stderr || '')).slice(0, 300);
  }
}

console.log('=== 变异注入自检：lib/style-match.ts（跑在副本上，真实源码零风险）===\n');

// 建立副本：实现复制过去，测试文件复制过去并把 import 指向副本
writeFileSync(TMP_IMPL, original, 'utf8');
writeFileSync(
  TMP_TEST,
  readFileSync(TEST_TARGET, 'utf8').replace(
    /from '\.\/style-match'/g,
    "from './style-match.mutate-tmp'"
  ),
  'utf8'
);
// 独立 vitest 配置：只收副本测试文件（副本名不是 .test.ts，主配置不会误收）
writeFileSync(
  TMP_CONFIG,
  `import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: { globals: true, environment: 'node', include: ['${TMP_TEST}'] }
});
`,
  'utf8'
);

// 0. 基线：未变异时必须全绿
const baseline = runTests();
if (!baseline.passed) {
  console.error('✗ 基线就是红的 —— 变异实验无意义，先修测试');
  process.exit(1);
}
console.log('✓ 基线全绿');

const baselineProbe = probe();
if (baselineProbe.startsWith('PROBE_ERROR')) {
  console.error('✗ 探针跑不起来：' + baselineProbe);
  process.exit(1);
}
console.log('✓ 探针基线已建立\n');

let caught = 0;
let equivalent = 0;
const failed = [];

for (const m of MUTATIONS) {
  if (!original.includes(m.from)) {
    console.log(`⚠️  ${m.name} —— 锚点未命中，跳过（源码已变）`);
    failed.push(m.name + '（锚点未命中）');
    continue;
  }
  let mutated = original.replace(m.from, m.to);
  // 某些变异需要临时注入被移除的旧函数
  if (m.needsJaccard) {
    mutated = mutated.replace(
      'function coverage(',
      `function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

function coverage(`
    );
  }
  // 应用附加改动（部分变异需要多处同时改才构成真 bug）
  if (m.extra) {
    let src = mutated;
    for (const e of m.extra) src = src.replace(e.from, e.to);
    mutated = src;
  }
  writeFileSync(TMP_IMPL, mutated, 'utf8');

  // 探针：变异是否真的改变了行为？
  const mutatedProbe = probe();
  const isEquivalent = mutatedProbe === baselineProbe;

  const r = runTests();
  if (!r.passed) {
    caught++;
    console.log(`✓ 变异被抓住：${m.name}`);
  } else if (isEquivalent) {
    equivalent++;
    console.log(`≈ 等价变异（行为未变，测试不红是预期的）：${m.name}`);
  } else {
    console.log(`✗ 变异漏网：${m.name}  ← 行为确实变了但测试没抓住`);
    failed.push(m.name);
  }
  // 每轮结束立即恢复副本（真实源码从未被碰）
  writeFileSync(TMP_IMPL, original, 'utf8');
}

// 最终校验：副本恢复到原始内容，且**真实源码逐字节未变**
writeFileSync(TMP_IMPL, original, 'utf8');
const after = runTests();
const realNow = readFileSync(TARGET, 'utf8');
if (realNow !== original) {
  cleanup();
  console.error('\n✗ 真实源码被改动了 —— 副本机制失效');
  process.exit(1);
}

console.log('\n=== 结果 ===');
console.log(`变异总数：${MUTATIONS.length}`);
console.log(`被抓住：${caught}`);
console.log(`等价变异（行为未变）：${equivalent}`);
console.log(`真漏网：${failed.length}`);

if (!after.passed) {
  console.error('\n✗ 回退后测试不是绿的 —— 变异脚本破坏了源码');
  process.exit(1);
}
console.log('✓ 回退后全绿，源码完整');

cleanup();

if (failed.length > 0) {
  console.error('\n漏网变异：\n' + failed.map(f => '  - ' + f).join('\n'));
  process.exit(1);
}
console.log('✓ 全部有效变异被抓住 —— 断言有真实检测力');
console.log('✓ 真实源码全程未被修改（跑在副本上）');

#!/usr/bin/env node
/**
 * 发布打包（v0.7.0）
 *
 * 纪律：
 * - 只打包 **git 已跟踪** 的文件（`git ls-files`）—— 打包器走文件系统会漏掉 .gitignore 的东西
 * - 输出到 **仓库目录之外**（否则会把自己打进包里）
 * - 排除 .env.local / node_modules / .next / 测试产物
 * - 产出 sha256 清单，可核验
 *
 * 用法：node scripts/package-release.mjs [版本号]
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, rmSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const OUT_DIR = '/workspace';

const rawVersion = process.argv[2] || JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;

// ★ 版本号会拼进 shell 命令与文件名 ⇒ 必须白名单校验（2026-11-22 工程审计查出命令注入）
//   允许：数字、字母、点、横线、下划线（如 0.7.1 / 0.7.1-rc.1）
const VERSION_RE = /^[0-9A-Za-z._-]{1,32}$/;
if (!VERSION_RE.test(rawVersion)) {
  console.error(`✗ 版本号非法：「${rawVersion}」`);
  console.error('  只允许数字、字母、点、横线、下划线（如 0.7.1、0.7.1-rc.1）');
  process.exit(1);
}
const version = rawVersion;
const ZIP_NAME = `essay-copilot-v${version}.zip`;
const ZIP_PATH = join(OUT_DIR, ZIP_NAME);

// 排除规则
const EXCLUDE = [
  /^node_modules\//,
  /^\.next\//,
  /^\.git\//,
  /^coverage\//,
  /^test-results\//,
  /^playwright-report\//,
  /^\.env\.local$/,
  /^\.env$/,
  /\.log$/,
  /^启动.*\.zip$/,
];

/**
 * 执行命令 —— **不经 shell**
 *
 * 用 execFileSync 传参数数组，而不是拼 shell 字符串：
 *   参数里的任何字符都**不会被解释**（没有 shell 就没有注入面）。
 * ★ 2026-11-22 工程审计：早期版本用 execSync(`cmd ${arg}`)，
 *   version 参数未校验就拼进去 ⇒ 命令注入。
 */
function sh(cmd, args = []) {
  return execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}

console.log(`=== 打包 v${version} ===\n`);

// 1. 取 git 跟踪的文件
let files = sh('git', ['ls-files', '-z']).split('\0').filter(Boolean);
const before = files.length;

// 2. 过滤排除项
files = files.filter(f => !EXCLUDE.some(re => re.test(f)));

// 3. 安全扫描：绝不把凭据打进包
const SECRET_PATTERNS = [
  { re: /ghp_[A-Za-z0-9]{20,}/, name: 'GitHub PAT' },
  { re: /github_pat_[A-Za-z0-9_]{20,}/, name: 'GitHub fine-grained PAT' },
  { re: /sk-or-v1-[A-Za-z0-9]{20,}/, name: 'OpenRouter key' },
  { re: /AKIA[0-9A-Z]{16}/, name: 'AWS key' },
];
// 明显是假 key 的形态（逐个 key 判定，不看整个文件 ——
// 否则「文件里恰好提到 placeholder」就会把真 key 洗白）
const FAKE_KEY = [
  /^sk-or-v1-(test|updated|ci|placeholder|demo|example|fake|mock|your)/i,
  /^sk-or-v1-[a-z]{4,}$/i,          // 全小写单词
  /^ghp_xxx/i,
  /example|placeholder|your-key|dummy/i,
];
const isFakeKey = (k) => FAKE_KEY.some(re => re.test(k));

const hits = [];
for (const f of files) {
  const p = join(ROOT, f);
  if (!existsSync(p)) continue;
  const st = statSync(p);
  if (st.size > 2 * 1024 * 1024) continue; // 大文件跳过
  let content;
  try { content = readFileSync(p, 'utf8'); } catch { continue; }
  for (const { re, name } of SECRET_PATTERNS) {
    const m = content.match(new RegExp(re.source, 'g'));
    if (!m) continue;
    for (const key of m) {
      if (!isFakeKey(key)) hits.push(`${f} ← ${name}（${key.slice(0, 12)}…）`);
    }
  }
}
if (hits.length > 0) {
  console.error('✗ 检出疑似凭据，打包中止：\n' + hits.map(h => '  - ' + h).join('\n'));
  process.exit(1);
}
console.log(`✓ 凭据扫描通过（${files.length} 个文件）`);

// 4. 校验 .env.local 不在包内
if (files.some(f => f === '.env.local')) {
  console.error('✗ .env.local 在包内，中止');
  process.exit(1);
}

// 5. 生成包内 manifest
const manifest = files.map(f => {
  const p = join(ROOT, f);
  const hash = existsSync(p)
    ? createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 16)
    : 'MISSING';
  return `${hash}  ${f}`;
}).join('\n');

const manifestPath = join(OUT_DIR, `.manifest-v${version}.txt`);
writeFileSync(manifestPath, manifest + '\n', 'utf8');
console.log(`✓ manifest 已生成（${files.length} 条）`);

// 6. 打包
if (existsSync(ZIP_PATH)) rmSync(ZIP_PATH);
mkdirSync(OUT_DIR, { recursive: true });
const fileListPath = join(OUT_DIR, `.packlist-v${version}.txt`);
writeFileSync(fileListPath, files.join('\n') + '\n', 'utf8');

// 用 tar 从**文件列表**取 —— 打包的是工作区当前状态（含未提交改动），
// 而不是 HEAD（HEAD 会漏掉刚改但没提交的东西）
const tarPath = join(OUT_DIR, `.tar-v${version}.tar`);
rmSync(tarPath, { force: true });
// 7. 打包
//
// 用 git archive 而非 tar/zip 手搓：
//   - 天然只打包 git 跟踪的文件（与前面的 git ls-files 清单一致）
//   - --prefix 直接给出顶层目录，解压后不会满地散文件
//   - 避开 tar 的「前导 / 被剥离」这个坑
//
// 代价：打包的是 HEAD 快照，所以工作区必须干净 —— 不干净就直接报错，
// 避免「包里是旧代码、测试是新代码」这种最坑的交付事故。
const dirty = sh('git', ['status', '--porcelain']).trim();
if (dirty) {
  console.error('✗ 工作区不干净，拒绝打包（包里会是 HEAD 快照，与工作区不一致）：');
  console.error(dirty.split('\n').slice(0, 10).map(l => '    ' + l).join('\n'));
  console.error('\n  先提交改动，或用 git stash 后再打包。');
  process.exit(1);
}

rmSync(ZIP_PATH, { force: true });
// 用 Python 的 zipfile 而不是 shell 的 `zip`：
//   1. shell `zip` 在 POSIX locale 下会把中文文件名写成非 UTF-8 形式
//      （实测 zip 本身带 UTF-8 flag 没错，但 `unzip`/部分工具会解成 #U505c…）
//   2. zipfile 明确设置 UTF-8 flag（bit 11），Windows 资源管理器 / 7-Zip /
//      macOS 归档实用工具 都能正确显示中文名
// 文件清单来自 git ls-files（只打包跟踪文件），并已按 EXCLUDE 过滤
const pyScript = `
import zipfile, sys, os
out = sys.argv[1]
prefix = sys.argv[2]
listfile = sys.argv[3]
with open(listfile, 'r', encoding='utf-8') as f:
    files = [ln.strip() for ln in f if ln.strip()]
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for name in files:
        if os.path.isfile(name):
            z.write(name, arcname=prefix + '/' + name)
print(len(files))
`;
const pyPath = join(OUT_DIR, `.packzip-v${version}.py`);
writeFileSync(pyPath, pyScript, 'utf8');
const packedCount = sh('python3', [pyPath, ZIP_PATH, `essay-copilot-v${version}`, fileListPath]).trim();
rmSync(pyPath, { force: true });
rmSync(fileListPath, { force: true });

// 8. 核验
// 用 Python 读 zip（正确处理中文名），不用 `unzip -Z1`（POSIX locale 下会解成 #U…）
const listPy = `
import zipfile, sys
z = zipfile.ZipFile(sys.argv[1])
for n in z.namelist():
    if not n.endswith('/'):
        print(n)
`;
const listPyPath = join(OUT_DIR, `.ziplist-${version}.py`);
writeFileSync(listPyPath, listPy, 'utf8');
const zipList = sh('python3', [listPyPath, ZIP_PATH]).split('\n').filter(Boolean);
rmSync(listPyPath, { force: true });
const packed = zipList.length;

console.log(`\n=== 结果 ===`);
console.log(`包路径：${ZIP_PATH}`);
console.log(`git 跟踪文件：${before}`);
console.log(`实际打包文件：${packed}`);
console.log(`manifest：${manifestPath}`);

// 核验：zip 内容必须与 git ls-files 清单**完全一致**
// 数量对不上就硬失败 —— git archive 会打包所有跟踪文件，
// 而前面的 EXCLUDE 只作用于清单，两边不一致时不能放行
const zipped = zipList
  .filter(f => !f.endsWith('/'))
  .map(f => f.replace(/^essay-copilot-v[^/]+\//, ''));
const missing = files.filter(f => !zipped.includes(f));
const extra = zipped.filter(f => !files.includes(f));
if (missing.length || extra.length) {
  console.error('\n✗ 包内容与清单不一致，拒绝交付：');
  if (missing.length) console.error('  清单里有、包里没有：\n' + missing.slice(0, 10).map(f => '    - ' + f).join('\n'));
  if (extra.length) console.error('  包里有、清单里没有（EXCLUDE 对 git archive 无效）：\n' + extra.slice(0, 10).map(f => '    - ' + f).join('\n'));
  process.exit(1);
}
console.log(`✓ 包内容与清单逐条一致（${files.length} 个文件）`);

// 9. 抽检：包里不能有 .env.local / node_modules
const bad = zipList.filter(f => /\/(\.env\.local|node_modules|\.next)\//.test(f) || f.endsWith('.env.local'));
if (bad.length > 0) {
  console.error('✗ 包内含不该有的文件：\n' + bad.slice(0, 10).map(b => '  - ' + b).join('\n'));
  process.exit(1);
}
console.log('✓ 抽检：包内无 .env.local / node_modules / .next');
console.log('✓ 打包完成');

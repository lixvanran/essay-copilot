# AGENTS.md —— 作文副驾驶 · 项目接管说明

> 这份文件是**交接给下一个 AI agent（Codex）的工作契约**。
> 读它的人假设：你从没参与过这个项目，从零开始。
> 状态快照：**2026-12-03** · 本地 HEAD = 远端 main = CI 全绿（具体 SHA 以 `git log -1` 为准）。

---

## 0. 三分钟速览

| | |
|---|---|
| **是什么** | AI 作文工具：上传自己的范文 → 提取「文风 DNA」→ 用你的口吻写新作文。目标是**降低被 AI 检测判定的概率** |
| **用户** | 学生党。两个诉求按优先级：**① 别被判定成 AI** ② **像我本人写的** |
| **技术栈** | Next.js 15.5.29（App Router）/ React 19.3 / TypeScript strict / Tailwind / Vitest 4.1.12 / Playwright 1.63 |
| **仓库** | https://github.com/lixvanran/essay-copilot（MIT，公开） |
| **部署形态** | `output: 'standalone'` + Docker；Windows 用户用 `.vbs` 启动器 |

**当前版本 v0.8.0**，7 个 tag（v0.1.0 / v0.2.0 / v0.6.0 / v0.6.1 / v0.7.0 / v0.7.1 / v0.8.0）。

### 实测数字（不要凭记忆改这些数字，改前先跑一遍命令）

```
258 vitest（23 文件） + 5 工具链测试 + 21 Playwright E2E = 284
覆盖率 76.39% lines / 64.03% branch / 88.71% func
13 个 API 路由（health 之外全部带限流）
79 条内置素材 · 5 套内置示例风格档案
```

---

## 1. 架构地图

```
app/
  page.tsx                 ← 三步流程编排（上传 → 生成 → 结果）
  api/                     ← 13 个路由，见 §5.2
components/
  UploadStep.tsx           ← 上传/粘贴/示例风格入口（含 strictStyle 开关）
  GenerateStep.tsx         ← 题目输入、模式选择（单篇/多采样/多模型对比）
  OutlineStep.tsx          ← 大纲模式
  CompareStep.tsx          ← 结果页：AI 味分 + 风格相似度 + 逐段编辑
  StyleMatchPanel.tsx      ← 风格相似度面板（14 维逐项 + 能力边界说明）
  DNACard / MaterialsPanel / FavoritesPanel / ProfileSelector / ScorePredictor
lib/
  style-dna.ts             ← ★ 核心：14 维「文风 DNA」规则提取（jieba-wasm）
  style-match.ts           ← ★ 风格相似度评分器（14 维对比 + 解释）
  style-extractor.ts       ← LLM 质化风格画像（支持 baseUrl / disableThinking）
  llm.ts                   ← OpenRouter 调用 + fallback chain + 重试退避
  llm-json.ts              ← ★ 三层宽容 JSON 解析（剥 think / 括号配对 / 原始落盘）
  stats.ts                 ← ★ 统计函数（binomial / sign test）
  sanitize.ts              ← prompt injection 检测
  essay-scoring.ts         ← AI 味分 + 风格相似度的聚合入口
  essay-result.ts          ← 候选作文的统一形状（前后端契约同源）
  materials.ts             ← 79 条素材 + 关键词匹配
  sample-profiles.ts       ← 5 套示例风格（含预计算 DNA，勿手改）
  prompts.ts               ← ★ system prompt 构造（含 strictStyle 量化指令）
  profile-db.ts / storage.ts / rate-limit.ts / logger.ts / export*.ts
scripts/
  exp-style-discrimination.ts / exp-llm-judge.ts / exp-quant-directive.ts   ← 三个真实实验
  analyze-*.ts              ← 对应分析脚本
  mutate-style-match.mjs     ← ★ 变异注入自检（跑在副本上）
  package-release.mjs        ← ★ 可复现打包（凭据扫描 + 逐条核对 + 干净守卫）
  push-release.sh            ← 一键推送（含 token 预检 + 远端 SHA 核对）
  gen-sample-profiles.ts     ← 改了样例文本后必须重跑
exp/
  REPORT-2026-11-27.md              ← ★ 两轮效度检验的完整报告
  style-discrimination/REPORT.md     ← v0.7.1 报告（含 p 值修正说明）
```

---

## 2. ★ 硬约束（这些坑都踩过，别再踩一遍）

### 2.1 凭据纪律
- **token 绝不能**进 URL、命令行、进程列表、日志、提交历史。走环境变量 / `GIT_ASKPASS`。
- 每次 push 前扫：`git grep -E "ghp_|github_pat_|sk-or-v1-[A-Za-z0-9]{20,}"`（排除 `scripts/test-set-key.ts` 里两个**显式假 key** 和 `scripts/package-release.mjs` 里的检测正则定义）。
- `scripts/package-release.mjs` 内置凭据扫描，**打包前必过**。

### 2.2 GitHub 推送（最容易卡住的地方）
- **PAT 必须同时勾 `repo` + `workflow`**。只勾 `repo` 会推不动 —— 因为 v0.7.0 之后的历史里改过 `.github/workflows/ci.yml`，GitHub 强制要求 `workflow` scope，且**该限制对推 tag 也生效**（tag 会带祖先历史）。
- 沙箱到 GitHub 的 **TLS 1.3 不稳**：`git config http.sslVersion tlsv1.2` + `git config http.version HTTP/1.1`，否则随机 `gnutls_handshake() failed`。
- **绝不能用 `git push | tail`** —— 管道的退出码是 `tail` 的，会假绿。
- 推完**不信任 push 的输出**，直接查 API 核对远端 SHA（`scripts/push-release.sh` 已实现）。
- 用 `scripts/push-release.sh`（它会预检 token、识别确定性失败、推完核对 SHA）。

### 2.3 npm / 依赖
- `npm install` **必须**加 `--legacy-peer-deps`。
- `npm run verify` = typecheck + lint + test（**不含**变异自检，避免本地每次多等 1 分钟）。
- 全量验证用 `npm run verify:full`（含工具链测试 + 变异自检）。
- `scripts/` 下的测试**单独跑**（`npm run test:tooling`）—— 它们会启动子进程跑完整工具链，嵌在主测试里会嵌套。

### 2.4 CI 的两个陷阱
- CI 的 `OPENROUTER_API_KEY` 若是 `sk-or-v1-ci-placeholder-key`，`/api/health` 会判 fail → **503** → E2E 断言失败。
  **E2E step 必须用不含 `placeholder` 字样的假 key**（E2E 里调 LLM 的路径全是 mock）。
- 「没配 key ⇒ health 返回 503」是**有意设计**（核心功能不可用 ⇒ 监控要能报警），**不要改成 200**。

### 2.5 Windows 启动器
- 必须用 **`.vbs`**，不能用 `.bat`（Node v24 会劫持 `.bat`）。
- `.vbs`/`.sh` 都调 `start.js`。

### 2.6 变异自检
- `scripts/mutate-style-match.mjs` **在副本上工作**（`lib/style-match.mutate-tmp.*`），真实源码零风险。
  —— 早期版本直接改真实源码再回退，异常/Ctrl+C 会**留下坏源码**，且与并行 vitest 竞态。
- 副本文件名**不能**以 `.test.ts` 结尾（会被主 vitest 的 include 误收）。
- 变异脚本自身要能被变异测试保护（`scripts/tooling-safety.test.ts`）。

### 2.7 统计与判据（v0.8.0 血泪）
- **二项分布必须乘组合数 `C(n,i)`**。漏了它 ⇒ 所有 pmf 相等 ⇒ p 恒为 1.0000 ⇒ 连「10/10 全对」都报成不显著。
  这个 bug **连错两轮实验**。统计函数在 `lib/stats.ts`，**期望值必须来自独立参考实现**（Python `math.comb` 交叉验证），不能从被测代码反推。
- **位置一致率高 ≠ 无偏**。LLM 判官稳定偏爱「第二个」⇒ 两序换算后高度一致 ⇒ 一致率 85-95%，但判对率被基线污染。
  硬闸必须**双向**：① 一致率 < 0.5 ⇒ 随机 ② **两序原始分布不对称 ⇒ 位置偏好**。
- **看「是否改变判对判错的比率」，不看「数字是否更好看」**。加权能把绝对分放大 3.6×，但 p 值一动没动。

### 2.8 MiniMax 端点
- 用 `/v1/text/chatcompletion_v2`（思考链分离到 `reasoning_content`，正文干净）；
  `/v1/chat/completions` 会把 `<think>` **混进 content** ⇒ 直接 `JSON.parse` 100% 失败。
- `thinking: {type:'disabled'}` 在 **M3 上有效**（M2.5/M2.7 才是 400）。
- `max_tokens` 给小 ⇒ 推理吃光 ⇒ **正文 0 字而 HTTP 200、usage 正常**。改 max_tokens 前**先跑探针**。
- 解析层一律走 `lib/llm-json.ts`（三层宽容 + 原始落盘 + **只修结构不补造**）。

### 2.9 打包
- `scripts/package-release.mjs`：走 `git ls-files`（不是文件系统）· 输出目录在仓外 · **工作区不干净直接拒绝**（避免「包里旧代码、测试跑新代码」）。
- 改完文件**重新打包**（ZIP 是 HEAD 快照）。
- 用 Python zipfile 打包（中文文件名要 UTF-8 flag；shell `zip` 在 POSIX locale 下会写成 `#U505c...`）。

### 2.10 进程卫生
- 长跑用 `setsid` + 日志落 workspace（不落 `/tmp`，沙箱会清）。
- 找进程按 **argv 完整路径**过滤，别用 `pkill -f`（会自杀）。
- 僵尸（`Z` 状态）只占 PID 表项、不占资源，但会积累。**别为清僵尸花时间**，如实报告不影响交付即可。

---

## 3. 工作流

### 3.1 日常开发
```bash
npm install --legacy-peer-deps
npm run verify              # typecheck + lint + test（快）
npm run verify:full         # 上面 + 工具链测试 + 变异自检
npm run build               # 生产构建（standalone 输出）
npm run test:e2e            # Playwright（会先 build + prestart）
npm run test:coverage       # 覆盖率
```

### 3.2 改了示例风格档案后
```bash
npm run gen:samples         # ★ 必须重跑：重新从源文本提取预计算 DNA
git diff lib/sample-profiles.ts   # 应该只有 DNA 字段变化
```

### 3.3 打包
```bash
npm run typecheck && npm run lint && npm run test   # 先确保干净
node scripts/package-release.mjs 0.8.0
# 产物：/workspace/essay-copilot-v0.8.0.zip，并打印 manifest
```

### 3.4 发布（⚠️ 改 workflow 文件时 PAT 需要 workflow scope）
```bash
git add -A && git commit -m "..."
git tag -a v0.9.0 -m "..."
./scripts/push-release.sh     # 预检 token → 推 main → 推 tags → 查 API 核对 SHA
```

### 3.5 版本号要同步改 4 处
`package.json` · `components/Header.tsx` · `app/page.tsx`（footer）· `public/sw.js`（CACHE_VERSION）
—— 漏一处就会出现「UI 显示旧版本」或「SW 缓存不更新」。

---

## 4. ★ 已知限制（都是实测出来的，别当成 bug 去「修」）

| # | 限制 | 实测证据 |
|---|---|---|
| 1 | **风格相似度不能区分特征相近的风格** | narrative（句长 19.0）与 literary（19.1）对角线优势不显著（p=0.344）；档案间距是硬上限 |
| 2 | **模型学不会大部分风格** | 约束组 vs 基线组：plain **+13.4** ✅、terse +11.5 ✅、但 narrative +1.9、literary +1.4 ❌ |
| 3 | **「像用户」与「不像 AI」目标冲突** | 量化指令让 formal 组 AI 味 **+19.7**（26.3→38.9）⇒ `strictStyle` **默认关闭** |
| 4 | **LLM 二选一判据形态不可用** | 位置偏好 65-85 个点 ⇒ 三对对比全判不可用（详见 `exp/REPORT-2026-11-27.md`） |
| 5 | **绝对分好看 ≠ 定向能力强** | 量化指令让 plain 的绝对分 +7.5，但**对角线优势反而降**（6.20→4.50） |
| 6 | **CI 首次变绿是 2026-11-28** | 之前 3 次全 failure（占位 key ⇒ health 503） |

**产品层面的诚实表述**（已写进 UI 的「这个分数能测出什么、测不出什么？」）：
> 风格相似度测的是**可量化的 HOW**（句式/节奏/标点/虚词），不看题材内容。
> 短句、节奏鲜明的风格最容易被复现；长句书面型最难。
> 若你的几篇范文风格本来就接近，分数差异会不明显 —— 那不是打分出错，是**可测的特征本来就少**。

---

## 5. 给下一个 agent 的具体建议

### 5.1 最值得做的下一个实验：deauto 的效度检验
**「AI 味消除器」（产品杀手锏）的真实效果从来没被测量过。**
- 装置：复用 `exp/style-discrimination/results.jsonl` 里已落盘的作文全文（免去重跑生成）
- 读数：AI 味分从多少降到多少？**风格相似度损失了多少？**（会不会改着改着就不像你了）
- 判据：AI 味分显著下降 **且** 风格相似度无显著损失 ⇒ 核心卖点成立
- 注意：deauto 是递归的（改写→重评→再改写），跑批要设硬墙钟 deadline

### 5.2 已评估并**否决**的方向（别重复评估）
| 方向 | 否决理由 |
|---|---|
| 接 GPTZero / Originality.ai 真检测 | 要钱 + 要用户注册 + 黑盒不可解释 + 各平台口径不同。产品价值不在「接个 API」 |
| 判别力加权 | 只放大绝对值，不改变判断力；且语义退化成「句长匹配度」 |
| 给 LLM 二选一判据换模型 | 形态本身有位置偏好，换模型大概率同样 |

### 5.3 可能值得考虑
- **档案质量诊断**：用户上传多篇范文后，自动算它们两两 DNA 距离 ⇒ 太近就提示「再加一篇差异大的」。这是「档案间距边界」的产品化。
- **多档案分别打分**：项目已有 `ProfileSelector`（多风格档案），但现在只对当前档案打分。

---

## 6. ⛔ 不要做的事

1. **不要**把 `lib/stats.ts` 的组合数去掉（会回到 p 恒为 1.0 的坑）。
2. **不要**把 `/api/health` 的「没配 key ⇒ 503」改成 200 —— 那是有意设计，且原测试明确断言。
3. **不要**默认开启 `strictStyle` —— 会推高 AI 味分，与产品首要诉求冲突。
4. **不要**用 `git push | tail` 之类吞退出码的管道。
5. **不要**覆盖既有文件来"简化"（尤其测试文件）—— 要合并内容，不是替换。
6. **不要**手写统计期望值 —— 从独立实现拿。
7. **不要**在没读 `exp/REPORT-2026-11-27.md` 前就改风格相似度的权重/公式 —— 那里有为什么不能改的实测理由。
8. **不要**改 `lib/sample-profiles.ts` 里预计算的 DNA 字段（要用 `npm run gen:samples` 重生成）。
9. **不要**把实验产物（`exp/**/results*.jsonl`）当垃圾删掉 —— 它们是结论的证据。

---

## 7. 最后提醒（最容易忘的三条）

1. **本地能过 ≠ CI 能过**。本地有真 API key、CI 用假 key，环境差异模拟不出来。改完 CI 配置**要真的去看一次 Actions 结果**。
2. **改产品语义前先问「这是有意的吗」**。v0.8.0 那次差点因为一个 CI 差异去改 health 的语义 —— 原有测试里写着「故意 503」，是设计。
3. **宣称完成前要有独立证据**：包解压到 `/tmp` 独立跑一遍、远端 SHA 用 API 查、断言用独立实现交叉验证。

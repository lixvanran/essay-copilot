# 作文副驾驶 · v0.8.0

> Not "write the best", but "write the most like you".

AI essay writing that mimics **YOUR** style — not generic AI style.

通过提取你的文风，注入 Agent 的 prompt（后期升级为 RAG），让 AI 写出**完全像你本人**的作文，规避反 AI 检测。

[![MIT License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![GitHub](https://img.shields.io/badge/GitHub-lixvanran%2Fessay--copilot-black.svg)](https://github.com/lixvanran/essay-copilot)
[![Tests](https://img.shields.io/badge/tests-257_vitest+%2B21_e2e-brightgreen.svg)]()
[![Coverage](https://img.shields.io/badge/coverage-75%25-brightgreen.svg)]()

**国区 OpenRouter 优化**：默认走国产模型（Kimi K2 / DeepSeek V3 / Qwen），国区账户也能用。

---

## v0.8.0：指标效度的第二层 —— 查出统计 bug + 生成侧的真实突破

v0.7.1 证明风格相似度在跨风格区分上**不可分辨**。这一版问：那个天花板是**指标**的，还是**生成侧**的？

完整报告：[`exp/REPORT-2026-11-27.md`](exp/REPORT-2026-11-27.md)

### 🐛 先修一个贯穿两轮的统计 bug

v0.7.1 报告里所有 p 值都是 `1.0000` —— **包括「10/10 全对」这种本该极显著的结果**。
根因：二项分布的实现**漏了组合数 C(n,i)** ⇒ 所有 pmf 被算成同一个值 ⇒ p 恒为 1.0。

| | 旧（错） | 新（正确） |
|---|---|---|
| 10/10 | 1.0000 | **0.001953**（显著） |
| 32/50 | 1.0000 | **0.064909** |
| 40/60 | 1.0000 | **0.013489**（显著） |

- **v0.7.1 报告的 p 值已全部修正**（总体结论方向不变，但 **plain 组升级为统计显著 p=0.001953**）
- 新增 `lib/stats.ts`：统计函数**独立成模块** + 24 个测试，**期望值来自独立参考实现**（不是从被测代码反推）

### 🎯 生成侧的真实突破

把风格约束从「描述」变成**可执行的量化硬指标**（句长区间/段长/比喻上限/对话上限，数字全部从 DNA 算）：

| formal（长句书面型，v0.7.1 里最差的一组） | 对角线优势 | 对角线正向 | AI 味 |
|---|---|---|---|
| V0 当前生产 prompt | +0.30 | 7/10 | 26.3 |
| **V2 +量化指令+few-shot 强化** | **+5.00** | **10/10（p=0.001953 显著）** | **38.9** |

### ⚖️ 但代价是目标冲突 —— 所以默认关闭

| | Δ更像 | ΔAI 味 | 判定 |
|---|---|---|---|
| plain | +13.60 | +6.7 | ⚠️ 对立 |
| formal | +3.00 | **+19.7** | ⚠️ 对立 |

**「像用户」与「不像 AI」在长句书面型上是对立的** —— 用户的首要诉求是「别被判定成 AI」。
⇒ 量化指令做成**用户可选开关**（生成页「严格模仿我的句式」），**默认关闭**，开启时直接告知代价。

### 🔧 顺带修掉的 2 个生产 bug

| Bug | 影响 |
|---|---|
| **MiniMax 端点下风格画像提取 100% 失败** | `style-extractor.ts` 直接 `JSON.parse(content)`，而 MiniMax 会把 `<think>` 思考链混进 content ⇒ 5/5 全挂（根因：没带 `thinking:{type:'disabled'}`，推理吃光 `max_tokens` ⇒ 正文 0 字） |
| **同族问题在 3 个 API 路由里也存在** | `generate-topic` / `outline` / `predict-score` 都是「直接 parse + 贪婪正则 fallback」，同样不剥 think ⇒ 统一换成共享的宽容解析器 |

> **审计盲点**：v0.7.0 的工程审计查了 8 个路由的注入防护 / 限流 / 日志，
> 却**没查「LLM 返回格式不可靠」这一面** —— 而这恰恰是 provider 切换时最先炸的地方。
> ⇒ 新增 `lib/llm-json.ts`（三层宽容解析：剥 think → 括号配对扫描 → 直接 parse；原始返回落盘；**只修结构不补造**）

### 🧪 测试

- **257 vitest**（原 214）+ **5 工具链测试**（独立配置，避免嵌套 vitest）
- 新增：`lib/stats.test.ts`（24）、`lib/llm-json.test.ts`（15）、`lib/strict-style.test.ts`（9）

---

## v0.7.1：给核心指标做效度检验 —— 查出 2 个真 bug + 2 条能力边界

v0.7.0 交付了风格相似度评分器，单元测试全绿、8 个变异注入全被抓住。
但**从没在真实生成结果上检验过它** —— 这一版补上。

**实验**：MiniMax-M3 真实生成 **60 篇**作文（5 套档案 × 10 篇 + 基线 10 篇，0 失败），
复用**生产代码链路**（`buildSystemPrompt` / `extractStyleDNA` / `computeStyleMatch` / `scoreAITrace`）。
完整报告：[`exp/style-discrimination/REPORT.md`](exp/style-discrimination/REPORT.md)

### 🐛 查出并修掉 2 个真 bug

| Bug | 实测症状 | 修法 |
|---|---|---|
| **语气温度用相对差** | `toneScore` 实际值域只有 ±0.1，却按相对差算 → 符号一翻就 `1 − 0.2/0.1 = −1` → **40 篇里 29 篇该项是 0%**，白送一个零分维度 | 改按**固定量程**归一化（值域 [−1,1]）→ 修后均值 91.0%，0% 的样本 0/40 |
| **功能词用 Jaccard** | 档案 12 词 vs 作文 20 词，**全覆盖也只有 12/20 = 60%** → 实测只有 36-42% | 改用**覆盖率**（以档案为基准）→ 语义也更清楚 |

两个 bug 都有测试 + 变异注入锁定（变异脚本从 8 个扩到 **10 个**）。

### 📊 两条实测出来的能力边界

| 档案 | 平均句长 | 对角线正向 | 约束有效性 |
|---|---|---|---|
| plain | 10.9 | **10/10** | **+13.4** |
| **terse** | **7.1** | 7/10 | **+11.5** |
| formal | **41.2** | 7/10 | +8.4 |
| narrative | 19.0 | 5/10 | +1.9 |
| literary | 19.1 | 3/10 | **−1.10** |

1. **档案间距边界** —— 可测特征本来就少时，分数差异必然小
   （literary 19.1 与 narrative 19.0 句长只差 0.1，**任何以句长为主的指标都分不开它们**）
2. **生成能力边界** —— **长句书面型最难**：模型写不满 800 字，很难稳定维持 40 字以上平均句长

⇒ 落成产品动作：新增 **formal（长句书面型）/ terse（极短句型）** 两套档案，
把用户可选风格从句长 10.9–19.1 拉开到 **7.1–41.2**；UI 上如实说明边界
（「这个分数能测出什么、测不出什么？」）。

### ⚖️ 决定：**不**改用判别力加权

试过用「档案间标准差」当权重（不是拍脑袋）：平均对角线优势 1.87 → 6.77 分、分数分布从
69-91 窄带拉开到 31-94 —— **但符号检验 p 仍是 1.0000，没改变判对判错的比率**，
而权重 76% 压在句长两项上，指标语义会退化成「句长匹配度」。
⇒ 换来的只是绝对值变化，不是判断力；**保留等权**。

### 🔧 附带修掉的工程问题

- **`lib/llm.ts` 的 `max_tokens: 2000` 对「推理吃预算」的模型会静默作废** ——
  实测 MiniMax-M3 用生产 system prompt 时 **9/9 全部 `finish_reason=length` + 正文 0 字**
  但 HTTP 200、usage 正常。探针结论：`thinking:{type:'disabled'}` + `max_tokens ≥ 4500`
  正常，且快 5 倍。（v0.7.0 的 fallback chain 无 MiniMax，暂不受影响）
- 新增 4 个实验脚本 + npm scripts（`exp:style` / `exp:rescore` / `exp:weights` / `exp:probe-minimax`）
- 变异注入自检 8 → 10 个变异

---

## v0.7.0：让「像你写的」可测量

之前产品一直在说「**写得像你**」，但产品里**没有任何东西能证明它像** —— 只能靠人肉读。
这一版把主张变成闭环：**可测量 → 可选择 → 可对比**。

### 🎯 风格相似度评分器（核心）

新增 `lib/style-match.ts` —— 对比「你的范文 DNA」与「生成作文 DNA」，**逐维度**给出相似度：

| 维度 | 怎么比 |
|---|---|
| 句子长度 / 句长波动 | 相对差（`\|a-b\| / max`），不用绝对差 —— 20 字 vs 21 字比 200 字 vs 21 字更接近 |
| 第一人称 / 第三人称 / 对话密度 | 有界比例差 |
| 句式偏好 | 排比 / 对比 / 反问 / 感叹 / 渐进 五项综合 |
| 修辞密度 | 比喻 / 拟人 / 排比 三项综合 |
| 标点习惯 | 感叹 / 问号 / 省略号 / 破折号 四项综合 |
| 句子节奏 | 长短交替 + 句长变化 |
| 语气温度 / 正式度 | 相对差 |
| 高频功能词 / 常用连接词 | Jaccard 集合重合度 |

- 每项都给出**人话解释**（「你是 10.9 字，生成的是 19.1 字」），不做黑盒总分
- 总分 = **等权平均**。刻意不做加权 —— 权重是拍脑袋的，等权更诚实
- **缺数据的维度会被跳过并标注「未计入总分」**，不静默当 0 分（这是「没测到」和「测到很差」的区别）
- 附带免责声明：启发式自检，**不等于** AI 检测平台的判定结果

### 🎯 多采样改成双目标排序

以前多采样挑的是「AI 味最低」，现在改成**先按 AI 味档位分层、档内再按风格相似度**：

```
档位边界取自 ai-detector 已有的 level 分类（<25 / <45 / <65），不是另拍一套阈值
档位基数间隔 400 > 风格分上限 100 → 跨档位严格不倒挂
```

即「**既不被判定为 AI，又像我**」—— 两个目标冲突时，先保证前者。

### ⚡ 冷启动：3 套内置示例风格

学生第一次打开往往**没有自己的范文**。现在可以直接点「⚡ 试用示例风格」：

- 3 套：**叙事抒情型 / 朴素直白型 / 文艺感性型**
- DNA **预计算**（构建时由 `scripts/gen-sample-profiles.ts` 从源文本真实提取），**秒进、不需要 API Key**
- 源文本刻意避开 AI 高频词 —— 否则示例的 AI 味分比真实用户还高，反而误导
- UI 上如实标注：**这是「别人的文风」，只用于演示；想要真正「像你」还得上传自己的作文**

### 🐛 顺手修掉的 3 个真 bug

| Bug | 影响 |
|---|---|
| **多采样页面白屏** | API 返回 `{essay, score}`，前端读 `alt.model` / `alt.aiScore.level` → 一进多采样就 TypeError。v0.6.1 的 E2E 没覆盖这条路径 |
| **`result.candidates` 死代码** | API 根本不返回这个字段 |
| **`result.topic` 永远 undefined** | 评分预测拿不到题目 |

修法不是补字段，而是**消除契约漂移**：类型与转换函数都挪到 `lib/essay-result.ts`，前后端共用 —— 字段名改一处就编译不过。

### 🧪 测试

- 新增 **50 个 vitest**（含 style-match / essay-scoring / essay-result / sample-profiles 四个新文件）
- **8 个新 Playwright E2E**（风格相似度 API 契约 + 冷启动路径）
- **变异注入自检**（`npm run mutate:style-match`）：注入 7 个故意 bug，验证断言**真能抓住**；
  其中 2 个第一版漏网 → 补了精确用例后才抓住。脚本自带**探针**，区分「等价变异」与「真漏网」

---

## v0.6.1 工程强化

一次**深度工程审计**（9 个 finding）后的全面修复：

### 🔒 安全

| 修复 | 说明 |
|---|---|
| **server actions 限制 origin** | 之前是 `allowedOrigins: ['*']`（等于零 CSRF 防护），现在走 `ALLOWED_ORIGIN` 环境变量 |
| **prompt injection 防护落地** | `lib/sanitize.ts` 之前是 dead code（0 个调用方），现在 8 个 AI 路由全部接入 |
| **dna 结构校验** | 客户端可能传裁剪过的旧 schema → 现在返回明确 400，而不是 500 崩溃 |
| **PDF 字体 fallback 修复** | 中文字体下载失败时，Helvetica 不支持中文 → 之前会 500；现在明确报错引导改用 Word/Markdown |

### 🛡 稳定性

| 修复 | 说明 |
|---|---|
| **LLM 重试 + 指数退避** | 429 / 5xx / 网络超时自动重试 3 次（带 jitter），401 等不可恢复错误立即抛 |
| **模型 ID 有效性守卫** | 发现 5 个模型 ID 已下架（`qwen-2.5-32b` / `zhipu/glm-4-32b` 等），且 400 会中断整条 fallback chain → 已修正 + 加离线守卫测试 + `scripts/check-models.mjs` 实时校验脚本 |
| **storage SSR 守卫** | `localStorage` 加 `typeof window` 检查 + 隐私模式降级 |
| **400 视为"模型不可用"** | 不再因为一个失效模型让整个请求崩掉 |

### 📦 部署

| 修复 | 说明 |
|---|---|
| **Next.js standalone 输出** | Docker 镜像从 400MB+ 降到 ~140MB（standalone 产物 87MB） |
| **Docker 跑生产服务器** | 之前 `CMD ["node", "start.js"]` 跑的是 **dev server**，现在用 standalone `server.js` |
| **E2E 走生产路径** | 新增 `scripts/prepare-standalone.mjs`，本地 E2E 与生产完全一致 |

### 📊 可观测性

- 全部 AI 路由补 `logger.info` 成功路径日志（之前只有 error/warn）
- 日志级别可配（`LOG_LEVEL` / `LOG_JSON`）

### 🧪 测试

- **159 个 vitest**（原 74）+ **13 个 Playwright E2E**
- 覆盖率 **41.76% → 68.99%**
- 新增：sanitize 集成测试（8 路由 × 注入场景）、LLM 重试测试、模型 ID 守卫测试、storage/profile-db/export 覆盖测试

---

## v0.6.0 重大升级

### 🔥 核心功能

1. **素材库** — 30+ 内置高分素材（议论文 / 记叙文 / 散文），按题目关键词智能匹配
2. **多风格档案** — IndexedDB 持久化，议论文 / 散文 / 记叙文各自独立
3. **评分预测 UI** — 接上 v0.5.0 就绪的后端
4. **题目收藏 + 键盘快捷键**

### 📦 部署 + 工程化

- **Docker 镜像**（多阶段构建，最终 ~140MB，含 HEALTHCHECK）
- **docker-compose.yml**（一键启动）
- **GitHub Actions CI**（typecheck + lint + test + coverage + build + E2E）
- **PWA**（service worker + manifest，离线可用）
- **PDF / Word / Markdown 导出**
- **Playwright E2E 测试**

### 完整 API 路由（13 个）

```
POST /api/analyze           风格提取
POST /api/deauto-essay      AI 味自动消除（杀手锏）
POST /api/generate          生成
POST /api/generate-topic    AI 题目生成
GET  /api/health            健康检查
GET  /api/materials         素材库（智能匹配，新）
POST /api/outline           大纲生成
POST /api/outline-to-essay  大纲展开
POST /api/polish            润色
POST /api/predict-score     评分预测
POST /api/rewrite-segment   段落重写
POST /api/score             AI 评分
POST /api/set-key           Key 管理
```

**全部 13 个路由**：12 个带速率限制（health 除外）、12 个带输入长度校验、8 个 AI 路由带 prompt injection 防护、8 个带结构化日志。

> v0.7.0 起，`/api/score` `/api/generate` `/api/polish` `/api/deauto-essay` `/api/outline-to-essay` 额外返回 `styleMatch`（风格相似度）。

---

> **给 AI agent / 协作者**：项目的工作契约、硬约束、已知限制与踩坑记录在 [`AGENTS.md`](AGENTS.md) —— 接手前请先读它。

## 一键启动（Windows）

**双击 `启动.vbs`** —— 一个文件搞定。

如果双击后弹出一个黑色 cmd 窗口，窗口里跑 4 步检查 + 看到 `Ready in Xs`，就成功了。浏览器开 `http://localhost:3000`。

按 **Ctrl+C** 停服务。

### 为什么用 .vbs 而不是 .bat？

Node.js v24 在某些 Windows 上会接管 `.bat` 文件关联，导致双击 .bat 后内容被 Node REPL 切碎执行（看到 `'xxx' 不是外部或内部命令` + `Welcome to Node.js`），这是系统层问题脚本层面修不了。

`.vbs` 文件在 Windows 上**始终关联 `wscript.exe`**，与 Node 完全无关——绝对不会被接管。

---

## Mac / Linux

```bash
cd 作文副驾驶
./启动.sh
```

或者：

```bash
cd 作文副驾驶
node start.js
```

---

## 使用流程

### 模式 A：写新作文（默认）

1. **上传范文**（.txt / .md / .docx）— 自动用 jieba 提取分词 + LLM 提取风格画像
2. **生成作文**（输入题目，选生成模式）
   - **多采样**：1 个模型生成 3 篇，挑 AI 味最低的
   - **多模型对比**：DeepSeek / Qwen / Kimi 同时跑，挑最佳的（推荐）
   - **单篇**：最快
3. **查看 & 精调结果**
   - AI 痕迹评分（实时更新）
   - 可疑句标红
   - **⚡ 一键消除 AI 味**（杀手锏按钮，10 秒降到 ≤ 25 分）
   - **段落级重写**（鼠标悬停段落 → "重写这段" → AI 重写）
   - **可疑句一键重写**（FlaggedPanel 右侧 ✏️ 按钮）
   - **撤销上一步**（顶部 ↶ 按钮，10 步历史）
   - 一键复制 / 下载 .txt / 下载 .docx / 下载 .md

### 模式 B：润色现有作文

1. 顶部切到 "💎 润色现有"
2. 上传 1-3 篇范文（作为风格参考）
3. 粘贴你想润色的全文
4. AI 按你的风格打磨每一句（不重写）
5. 进入同样的结果页精调

### 🪄 AI 题目生成器

第二步点 "🪄 AI 出题" → 输入关键词（如"成长 父爱 失败"）+ 选学段 → 自动出 3-5 个题目候选 → 点选填入。

### 🌙 暗色主题

Header 右侧 🌙 / ☀️ 一键切换，自动 localStorage 持久化。

---

## 配置 OpenRouter API Key

**方式 A：写入 .env.local**（推荐）

编辑项目根目录的 `.env.local`：
```
OPENROUTER_API_KEY=sk-or-v1-你的key
```

**方式 B：UI 高级设置里临时填**（不持久化）

启动后点击首页"⚙️ Advanced Settings"展开，填进去。

去 https://openrouter.ai/keys 申请一个 key。

---

## 故障排查

| 症状 | 怎么办 |
|---|---|
| 双击 .bat 看到 "不是外部命令" / "Welcome to Node.js" | 改双击 `启动.vbs` |
| 双击 .vbs 没反应 | Windows 禁用了 WSH。试 PowerShell：`启动.ps1`（右键 → "用 PowerShell 运行"） |
| 浏览器开 http://localhost:3000 后看到 "OPENROUTER_API_KEY not configured" | 编辑 `.env.local` 或 UI 高级设置里填 |
| 装依赖卡住很久 | 网络问题；脚本默认走 npmmirror 国内镜像 |
| 端口 3000 被占用 | 跑 `停止.vbs`（或 `./停止.sh`）杀掉旧进程 |

跑 `诊断.vbs`（或 `./诊断.sh`）会生成 `diagnose.txt` 报告。

---

## 文件清单

```
作文副驾驶/
├── 启动.vbs           ← Windows 用户：双击这个
├── 启动.sh            ← Mac/Linux 用户：./启动.sh
├── 停止.vbs / 停止.sh ← 兜底清理
├── 诊断.vbs / 诊断.sh ← 出问题时生成报告
├── start.js           ← Node 启动器（vbs/sh 都调它）
├── .env.example       ← 环境变量模板
├── app/               ← Next.js 代码
├── components/        ← React 组件
├── lib/               ← 文风 DNA / AI 痕迹 / LLM 客户端 / 风格相似度
├── scripts/           ← 运维脚本（模型校验 / standalone 准备 / 变异自检 / 样例生成）
├── e2e/               ← Playwright 端到端测试
└── MVP_PLAN.md        ← 规划文档
```

---

## 开发与验证

```bash
npm install --legacy-peer-deps   # peerDeps 有冲突，必须加这个 flag
npm run verify                   # typecheck + lint + test + 变异自检 一键验证
npm run build                    # 生产构建（standalone 输出）
npm run test:e2e                 # Playwright E2E（会先 build + 准备 standalone）
npm run test:coverage            # 覆盖率报告

# 变异注入自检：注入 7 个故意 bug，验证断言真能抓住
npm run mutate:style-match

# 重新生成内置示例风格的预计算 DNA（改样例文本后必须重跑）
npm run gen:samples

# 校验 fallback chain 里的模型 ID 是否还在 OpenRouter 上
OPENROUTER_API_KEY=sk-or-v1-xxx node scripts/check-models.mjs

# 推送到 GitHub（凭据走 askpass，不进 URL / 命令行 / 日志）
# 先在 https://github.com/settings/tokens 建 PAT（scope: repo），
# 再 export GITHUB_TOKEN_LIXVANRAN=<token>，然后：
./scripts/push-release.sh
```

> **为什么要变异自检**：「测试全绿」可能只是因为断言写得刚好和实现一致。
> 变异脚本注入故意 bug，看测试会不会红 —— 会红，才说明断言有真实检测力。
> 脚本自带探针，能区分「等价变异」（行为没变，测试不红是预期的）和「真漏网」。

---

## 隐私

v0.6 阶段：
- **localStorage 持久化**：范文/DNA/历史（仅你本机，7 天自动过期）
- **IndexedDB 持久化**：多风格档案 + 题目收藏（仅你本机）
- **不上传服务器**：.docx 文件解析在浏览器端（mammoth.js）
- **LLM 调用**：直接到 OpenRouter，不经过中间存储
- **AI 题目生成**：关键词不上传，仅用于 OpenRouter
- **不做用户系统**：无账号，无登录

## 协议

[MIT](LICENSE) © 2026 [lixvanran](https://github.com/lixvanran)

## 链接

- GitHub: https://github.com/lixvanran/essay-copilot
- 报告问题: https://github.com/lixvanran/essay-copilot/issues

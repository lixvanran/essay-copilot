import { test, expect } from '@playwright/test';

/**
 * v0.7.0 新功能 E2E
 *
 * 覆盖两条 v0.6.1 遗漏的路径 ——
 * 1. 「试用示例风格」冷启动（不需要 API key）
 * 2. /api/score 返回风格相似度（契约回归：字段名不能漂）
 */

// 独立 IP —— 与 api-validation 的限流测试隔离，避免桶被填满后误报
const HEADERS = { 'x-real-ip': '203.0.113.20' };

const SAMPLE_ESSAY =
  '今天天气很好。我去学校上课。下午体育课打了篮球。玩得很开心。回家路上买了一瓶牛奶。这就是普通的一天，没有什么特别。';

test.describe('v0.7.0 风格相似度', () => {
  test('/api/score 返回 styleMatch 字段（契约回归）', async ({ request }) => {
    const res = await request.post('/api/score', {
      data: { essay: SAMPLE_ESSAY },
      headers: HEADERS
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    // v0.6.1 只返回 { score } —— 字段名漂移会白屏
    expect(body).toHaveProperty('score');
    expect(body).toHaveProperty('styleMatch');
    expect(body.score.total).toBeGreaterThanOrEqual(0);
    // 无 DNA → styleMatch 必须是 null（不是 0 分）
    expect(body.styleMatch).toBeNull();
  });

  test('/api/score 带 DNA 时 styleMatch 有完整结构', async ({ request }) => {
    // 先取一份 DNA：用示例档案的 DNA
    const dna = {
      avgSentenceLen: 10.9,
      sentenceLenStd: 4,
      paragraphLenAvg: 120,
      paragraphLenStd: 20,
      viewpoint: { firstPersonRatio: 0.05, secondPersonRatio: 0, thirdPersonRatio: 0.02, impliedSubjectRatio: 0.01 },
      dialogueRatio: 0,
      sentencePatterns: {
        parallelRatio: 0, contrastRatio: 0, rhetoricalQuestionRatio: 0,
        exclamatoryRatio: 0, progressiveRatio: 0
      },
      rhetoricalDevices: { metaphor: 1, personification: 0, parallelism: 0 },
      topSentenceTemplates: [],
      modalParticles: [],
      punctuation: { exclamation: 0, question: 0, ellipsis: 0, dash: 0, semicolon: 0 },
      rhythm: { longShortAlternation: 0.2, sentenceVariability: 0.4 },
      toneScore: 0.1,
      formalityScore: 0.3,
      vocabRichness: 0.4,
      vocabDiversity: 0.5,
      topFunctionalWords: [{ word: '的', pos: 'x', freq: 3 }],
      topConnectives: [{ word: '然后', freq: 1 }],
      fingerprintParagraphs: [],
      fingerprint: '',
      sampleCount: 1,
      totalChars: 100
    };

    const res = await request.post('/api/score', {
      data: { essay: SAMPLE_ESSAY, dna },
      headers: HEADERS
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.styleMatch).not.toBeNull();
    expect(typeof body.styleMatch.total).toBe('number');
    expect(body.styleMatch.dimensions.length).toBeGreaterThan(0);
    expect(body.styleMatch.disclaimer).toContain('不等于');
  });
});

test.describe('v0.7.0 冷启动', () => {
  test('首页显示「试用示例风格」入口', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('text=试用示例风格')).toBeVisible();
  });

  test('点击示例风格后无需 key 直接进入写作步骤', async ({ page }) => {
    await page.goto('/');
    await page.locator('button:has-text("朴素直白型")').first().click();
    // 应进入下一步（生成页），且不需要 API key
    await expect(page.locator('text=生成作文').first()).toBeVisible({ timeout: 10000 });
    // 不应出现 API key 报错
    await expect(page.locator('text=OPENROUTER_API_KEY')).toHaveCount(0);
  });

  test('示例风格入口必须如实标注是别人的文风', async ({ page }) => {
    await page.goto('/');
    const block = page.locator('text=试用示例风格').locator('xpath=ancestor::div[contains(@class,"rounded-2xl")]').first();
    await expect(block).toContainText('别人的文风');
  });
});

test.describe('v0.7.0 风格相似度 UI', () => {
  // 这一组用 mock 拦截 /api/generate —— 因为要拿到真实的 compare 页，
  // 而真实生成需要 LLM key。
  // 回归点：v0.7.0 首次实现时，API 返回了 styleMatch 但 page.tsx 没往下传，
  //          面板显示「未测得」—— API 层测试全绿，UI 层是坏的。
  const MOCK_ESSAY =
    '今天下午的自习课，我在窗边坐了很久。窗外那棵老槐树的叶子被风翻过来，露出背面浅白的颜色。' +
    '同桌把笔转了两圈，忽然问我：人是不是越长大越难开口。我说是吧。' +
    '他没再说什么，把头埋进书里去了。后来我想了很久这句话。' +
    '确实是这样。小时候想让谁陪就去找谁，想哭就哭，想说什么就说什么。现在不一样了。' +
    '明明有很多话想说，嘴边绕了一圈，就没了。下课铃响的时候，我把他落在桌上的笔记合上，放进他的书包里。' +
    '有些话说不出口，就先替别人把事做了吧。';

  const MOCK_STYLE_MATCH = {
    total: 78,
    dimensionCount: { valid: 14, total: 14 },
    verdict: 'moderate-match',
    verdictLabel: '部分像你',
    strengths: ['句子长度', '高频功能词'],
    weaknesses: ['正式度', '修辞密度'],
    disclaimer: '风格相似度是启发式自检，不等于 AI 检测平台的判定结果。',
    dimensions: [
      { key: 'sentenceLen', label: '句子长度', userValue: 18.5, genValue: 19.1, unit: '字', similarity: 0.97, explanation: '很接近', skipped: false }
    ]
  };

  test('compare 页应显示风格相似度分数（不是「未测得」）', async ({ page }) => {
    await page.route('**/api/generate', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          result: {
            essay: MOCK_ESSAY,
            model: 'moonshotai/kimi-k2',
            durationMs: 1200,
            aiScore: {
              total: 18, level: 'human-like',
              signals: { aiWordRatio: 0, aiWordHits: [], sentenceStartRepeat: 0.1, vocabRichness: 0.5, structurePredictability: 0.4, avgSentenceLen: 18, styleConsistency: 0.86 },
              flaggedSentences: []
            },
            styleMatch: MOCK_STYLE_MATCH
          },
          alternatives: []
        })
      });
    });

    await page.goto('/');
    // 冷启动：试用示例风格（不需要 key）
    await page.locator('button:has-text("朴素直白型")').first().click();
    await page.locator('input[type="text"]').first().fill('窗边');
    await page.locator('button:has-text("三模型对比")').first().click();

    // 等结果页 —— 用精确文案定位（text=风格相似度 会同时命中面板标题/
    // alternatives 标题/免责声明三处，strict mode 会报歧义）
    await expect(page.getByText('部分像你')).toBeVisible({ timeout: 15000 });

    // ★ 关键断言：不能是「未测得」
    await expect(page.locator('text=本次未测得风格相似度')).toHaveCount(0);
    // 分数要真的显示出来
    await expect(page.getByText('部分像你')).toBeVisible();
  });

  test('信号明细不再显示旧的 2 维「文风匹配」（避免与 14 维面板口径打架）', async ({ page }) => {
    await page.route('**/api/generate', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          result: {
            essay: MOCK_ESSAY,
            model: 'moonshotai/kimi-k2',
            durationMs: 1200,
            aiScore: {
              total: 18, level: 'human-like',
              signals: { aiWordRatio: 0, aiWordHits: [], sentenceStartRepeat: 0.1, vocabRichness: 0.5, structurePredictability: 0.4, avgSentenceLen: 18, styleConsistency: 0.86 },
              flaggedSentences: []
            },
            styleMatch: MOCK_STYLE_MATCH
          },
          alternatives: []
        })
      });
    });

    await page.goto('/');
    await page.locator('button:has-text("朴素直白型")').first().click();
    await page.locator('input[type="text"]').first().fill('窗边');
    await page.locator('button:has-text("三模型对比")').first().click();
    await expect(page.getByText('部分像你')).toBeVisible({ timeout: 15000 });

    await expect(page.locator('text=文风匹配')).toHaveCount(0);
  });
  test('面板如实说明指标的能测/不能测（能力边界）', async ({ page }) => {
    await page.route('**/api/generate', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          result: {
            essay: MOCK_ESSAY,
            model: 'moonshotai/kimi-k2',
            durationMs: 1200,
            aiScore: {
              total: 18, level: 'human-like',
              signals: { aiWordRatio: 0, aiWordHits: [], sentenceStartRepeat: 0.1, vocabRichness: 0.5, structurePredictability: 0.4, avgSentenceLen: 18, styleConsistency: 0.86 },
              flaggedSentences: []
            },
            styleMatch: MOCK_STYLE_MATCH
          },
          alternatives: []
        })
      });
    });

    await page.goto('/');
    await page.locator('button:has-text("朴素直白型")').first().click();
    await page.locator('input[type="text"]').first().fill('窗边');
    await page.locator('button:has-text("三模型对比")').first().click();
    await expect(page.getByText('部分像你')).toBeVisible({ timeout: 15000 });

    // v0.7.1：实测出的能力边界必须如实呈现，不能让用户误以为分数是万能的
    const details = page.locator('summary:has-text("这个分数能测出什么、测不出什么")');
    await expect(details).toBeVisible();
    await details.click();
    await expect(page.locator('text=长句书面型最难')).toBeVisible();
  });
});

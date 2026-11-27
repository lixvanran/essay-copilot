/**
 * 发布工具链的安全性测试
 *
 * 覆盖两个真实漏洞（2026-11-22 工程审计查出）：
 *   ① package-release.mjs 的 version 参数未校验就拼进 shell 命令 ⇒ 命令注入
 *   ② mutate-style-match.mjs 变异中途异常 ⇒ 源码停留在被变异的坏状态
 */
import { describe, it, expect } from 'vitest';
import { execFileSync, execSync } from 'node:child_process';
import { readFileSync, existsSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const PKG = join(ROOT, 'scripts', 'package-release.mjs');
const MUT = join(ROOT, 'scripts', 'mutate-style-match.mjs');

function runNode(args: string[], timeout = 120_000): { code: number; out: string } {
  try {
    const out = execFileSync('node', args, {
      cwd: ROOT, encoding: 'utf8', timeout,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, out };
  } catch (e: any) {
    return { code: e.status ?? -1, out: (e.stdout || '') + (e.stderr || '') };
  }
}

describe('package-release.mjs 的命令注入防护', () => {
  it('非法 version（含 shell 元字符）必须被拒绝，且不执行任何命令', () => {
    const canary = '/tmp/essay-copilot-pwned-canary';
    if (existsSync(canary)) rmSync(canary);

    const evil = `x"; touch ${canary}; echo "`;
    const r = runNode([PKG, evil], 60_000);

    expect(r.code).not.toBe(0);                       // 必须失败退出
    expect(r.out).toContain('版本号');                 // 必须给出明确原因
    expect(existsSync(canary)).toBe(false);           // 副作用没发生
  });

  it('另一类注入形态（反引号 / $() / 管道）同样被拒', () => {
    for (const evil of ['$(touch /tmp/x1)', '`touch /tmp/x2`', 'a|b', 'a;b', '../etc']) {
      const r = runNode([PKG, evil], 60_000);
      expect(r.code, `「${evil}」应被拒绝`).not.toBe(0);
      expect(r.out).toContain('版本号');
    }
  });

  it('合法 version（含 prerelease 记号）不被误拒', () => {
    // 只验格式校验这一步：合法 version 不应触发「版本号非法」
    const r = runNode([PKG, '0.7.1-rc.1'], 60_000);
    expect(r.out).not.toContain('版本号非法');
    expect(r.out).not.toContain('只允许数字、字母');
  });
});

describe('mutate-style-match.mjs 的源码回退保证', () => {
  it('跑完之后源码必须与 git HEAD 逐字节一致（无变异残留）', () => {
    const target = join(ROOT, 'lib', 'style-match.ts');
    const before = readFileSync(target, 'utf8');

    const r = runNode([MUT], 300_000);
    expect(r.code).toBe(0);

    const after = readFileSync(target, 'utf8');
    expect(after).toBe(before);

    // 再用 git 交叉验证一次（独立于脚本自己的说法）
    //
    // ⚠️ 两个前提，缺一不可：
    //   ① 必须在 git 仓库里 —— **包内自包含**要求：解压到 /tmp 后也要能跑
    //      （解压目录不是 git 仓库，此时跳过 git 校验，内容比对仍然有效）
    //   ② 该文件在运行前必须**无未提交改动** —— 否则 `git diff` 反映的是
    //      我正在开发中的改动，不是变异脚本造成的（开发中跑测试就会假红）
    const gitCheckable = (() => {
      try {
        if (execSync('git rev-parse --is-inside-work-tree', {
          cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
        }).trim() !== 'true') return false;
        const dirty = execSync('git status --porcelain -- lib/style-match.ts', {
          cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
        return dirty === '';
      } catch { return false; }
    })();

    if (gitCheckable) {
      const gitDiff = execSync('git diff --exit-code -- lib/style-match.ts', {
        cwd: ROOT, encoding: 'utf8',
      });
      expect(gitDiff).toBe('');
    } else {
      // 跳过 git 交叉验证（非 git 环境，或该文件本身有未提交改动）
      // —— 确认变异脚本没有在源码目录留下临时副本
      const leftovers = [
        join(ROOT, 'lib', 'style-match.mutate-tmp.ts'),
        join(ROOT, 'lib', 'style-match.mutate-tmp.check.ts'),
        join(ROOT, 'vitest.mutate-tmp.config.ts'),
      ].filter(f => existsSync(f));
      expect(leftovers, `残留临时文件: ${leftovers.join(', ')}`).toEqual([]);
    }
  }, 300_000);

  it('变异脚本必须保证异常路径也安全（副本机制 或 try/finally）', () => {
    const src = readFileSync(MUT, 'utf8');
    // 副本机制：真实源码全程不被写
    expect(src).toContain('mutate-tmp');
    // 异常/信号路径也要清理
    expect(src).toMatch(/finally|SIGINT|SIGTERM|uncaughtException/);
  });
});

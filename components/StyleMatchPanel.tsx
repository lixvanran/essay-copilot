'use client';

import { useState } from 'react';
import type { StyleMatchResult, DimensionScore } from '@/lib/style-match';

/**
 * 风格相似度面板（v0.7.0）
 *
 * 展示「这篇像不像你」的逐维度对比。
 * 设计原则：**不藏分数** —— 每维都给出用户值 / 生成值 / 解释，
 * 让用户自己判断，而不是只给一个黑盒总分。
 */

type Props = {
  match: StyleMatchResult | null;
  /** 内容被手工编辑后，评分可能过时 → 显示重算入口 */
  stale?: boolean;
  onRecalculate?: () => void;
  recalculating?: boolean;
};

const VERDICT_STYLE: Record<StyleMatchResult['verdict'], { color: string; bg: string }> = {
  'strong-match': { color: 'text-emerald-600', bg: 'bg-emerald-50 border-emerald-200 dark:bg-emerald-950/40 dark:border-emerald-800' },
  'moderate-match': { color: 'text-amber-600', bg: 'bg-amber-50 border-amber-200 dark:bg-amber-950/40 dark:border-amber-800' },
  'weak-match': { color: 'text-orange-600', bg: 'bg-orange-50 border-orange-200 dark:bg-orange-950/40 dark:border-orange-800' },
};

function dimColor(sim: number): string {
  if (sim >= 0.85) return '#10b981';
  if (sim >= 0.6) return '#f59e0b';
  return '#f97316';
}

function DimensionRow({ d }: { d: DimensionScore }) {
  const pct = Math.round(d.similarity * 100);
  const color = dimColor(d.similarity);
  return (
    <div className="py-2 border-b border-ink-100 dark:border-dark-border last:border-0">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-ink-700 dark:text-dark-text">{d.label}</span>
        <span className="text-xs font-mono" style={{ color }}>
          {d.skipped ? '—' : `${pct}%`}
        </span>
      </div>
      <div className="mt-1 h-1.5 rounded-full bg-ink-100 dark:bg-dark-border overflow-hidden">
        <div
          className="h-full rounded-full transition-all"
          style={{ width: `${pct}%`, backgroundColor: color }}
        />
      </div>
      <p className="mt-1 text-[11px] leading-relaxed text-ink-500 dark:text-dark-textMuted">
        {d.explanation}
      </p>
    </div>
  );
}

export default function StyleMatchPanel({ match, stale, onRecalculate, recalculating }: Props) {
  const [expanded, setExpanded] = useState(false);

  if (!match) {
    return (
      <div className="bg-white dark:bg-dark-surface rounded-2xl p-6 shadow-sm border border-ink-100 dark:border-dark-border">
        <h3 className="text-sm font-medium text-ink-700 dark:text-dark-text mb-2">风格相似度</h3>
        <p className="text-xs text-ink-500 dark:text-dark-textMuted leading-relaxed">
          本次未测得风格相似度（内容过短或风格档案缺失）。
          <br />
          <span className="text-ink-400 dark:text-dark-textSubtle">
            注意：这是「没测到」，不等于「不像」。
          </span>
        </p>
      </div>
    );
  }

  const v = VERDICT_STYLE[match.verdict];

  return (
    <div className="bg-white dark:bg-dark-surface rounded-2xl p-6 shadow-sm border border-ink-100 dark:border-dark-border">
      <div className="flex items-start justify-between gap-3 mb-4">
        <div>
          <h3 className="text-sm font-medium text-ink-700 dark:text-dark-text">
            风格相似度
            <span className="text-[10px] text-ink-400 dark:text-dark-textSubtle ml-2 font-normal">
              与你的范文比
            </span>
          </h3>
          <p className="text-[11px] text-ink-400 dark:text-dark-textSubtle mt-1">
            {match.dimensionCount.valid}/{match.dimensionCount.total} 个维度参与计算
          </p>
        </div>
        <div className="text-right">
          <div className={`text-3xl font-semibold ${v.color}`}>{match.total}</div>
          <div className="text-[10px] text-ink-400 dark:text-dark-textSubtle">/ 100</div>
        </div>
      </div>

      <div className={`inline-block px-2.5 py-1 rounded-full text-xs font-medium border ${v.color} ${v.bg}`}>
        {match.verdictLabel}
      </div>

      {match.strengths.length > 0 && (
        <p className="mt-3 text-xs text-ink-600 dark:text-dark-textMuted leading-relaxed">
          <span className="text-emerald-600 font-medium">最像的：</span>
          {match.strengths.join('、')}
          {match.weaknesses.length > 0 && (
            <>
              <br />
              <span className="text-orange-600 font-medium">最不像的：</span>
              {match.weaknesses.join('、')}
            </>
          )}
        </p>
      )}

      <button
        onClick={() => setExpanded(e => !e)}
        className="mt-3 text-xs text-ink-500 dark:text-dark-textMuted hover:text-ink-700 dark:hover:text-dark-text transition underline underline-offset-2"
      >
        {expanded ? '收起逐项对比' : `展开逐项对比（${match.dimensions.length} 项）`}
      </button>

      {expanded && (
        <div className="mt-2">
          {match.dimensions.map(d => (
            <DimensionRow key={d.key} d={d} />
          ))}
        </div>
      )}

      {stale && onRecalculate && (
        <div className="mt-3 pt-3 border-t border-ink-100 dark:border-dark-border">
          <p className="text-[11px] text-amber-600 mb-2">
            你手工改过内容，这个分数可能已经过时。
          </p>
          <button
            onClick={onRecalculate}
            disabled={recalculating}
            className="text-xs px-3 py-1.5 rounded-lg border border-ink-200 dark:border-dark-borderLight hover:border-ink-400 dark:hover:bg-dark-surfaceHover transition disabled:opacity-50"
          >
            {recalculating ? '正在重新评估…' : '重新评估风格相似度'}
          </button>
        </div>
      )}

      <p className="mt-3 pt-3 border-t border-ink-100 dark:border-dark-border text-[11px] leading-relaxed text-ink-400 dark:text-dark-textSubtle">
        {match.disclaimer}
      </p>

      {/* 能力边界说明 —— 不是免责声明，是实测结论
          （exp/style-discrimination/REPORT.md：5 套档案 × 60 篇真实生成） */}
      <details className="mt-2 group">
        <summary className="text-[11px] text-ink-400 dark:text-dark-textSubtle cursor-pointer hover:text-ink-600 dark:hover:text-dark-textMuted transition">
          这个分数能测出什么、测不出什么？
        </summary>
        <div className="mt-2 text-[11px] leading-relaxed text-ink-500 dark:text-dark-textMuted space-y-1">
          <p>
            它衡量的是<b>可量化的 HOW</b>：句式、节奏、标点、虚词习惯 —— 不看题材内容。
          </p>
          <p>
            实测边界（60 篇真实生成）：
            <b>短句、节奏鲜明的风格最容易被复现</b>（如「朴素直白型」「极短句型」）；
            <b>长句书面型最难</b> —— 模型写不满 800 字很难稳定维持 40 字以上的平均句长。
          </p>
          <p>
            如果你的几篇范文之间风格本来就接近（比如都是 18-20 字的抒情文），
            分数之间的差异会不明显 —— 这不是打分出错，是<b>可测的特征本来就少</b>。
            此时建议上传风格差异更明显的范文。
          </p>
        </div>
      </details>
    </div>
  );
}

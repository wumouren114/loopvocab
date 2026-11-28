import React, { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Repeat, FolderPlus } from 'lucide-react';
import { db } from '../db/database';
import {
  BUILTIN_ZONE_LIST,
  customZoneToMeta,
  loadVocabMeta,
} from '../data/vocabRegistry';
import type { BuiltInZoneId, VocabMetaIndex, ZoneId } from '../types/vocab';

interface ExamPrepHomeProps {
  sessionTarget: number;
  onChangeSessionTarget: (target: number) => void;
  onSelectZone: (zone: ZoneId) => void;
}

const TARGET_OPTIONS = [15, 20, 30, 45, 60];

/**
 * V4 紧凑移动端「背诵」首页：
 * 顶部单行极简标题 + 单次目标词数胶囊条，下方 2列×3行 紧凑网格一屏尽览全部 6 大考纲等级
 */
export const ExamPrepHome: React.FC<ExamPrepHomeProps> = ({
  sessionTarget,
  onChangeSessionTarget,
  onSelectZone,
}) => {
  const [meta, setMeta] = useState<VocabMetaIndex | null>(null);
  const [metaError, setMetaError] = useState<string | null>(null);

  const allProgress = useLiveQuery(() => db.wordProgress.toArray(), []) ?? [];
  const customZones =
    useLiveQuery(() => db.customZones.orderBy('createdAt').reverse().toArray(), []) ?? [];

  useEffect(() => {
    let active = true;
    loadVocabMeta()
      .then((data) => {
        if (active) setMeta(data);
      })
      .catch((err) => {
        if (active) {
          setMetaError(err instanceof Error ? err.message : '加载词库索引失败');
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const now = Date.now();

  const progressByZone = useMemo(() => {
    const map: Record<string, { mastered: number; dueToday: number }> = {};
    for (const p of allProgress) {
      if (!map[p.zone]) map[p.zone] = { mastered: 0, dueToday: 0 };
      if (p.status === 'mastered') map[p.zone].mastered += 1;
      if (p.status !== 'new' && p.nextReviewAt <= now) {
        map[p.zone].dueToday += 1;
      }
    }
    return map;
  }, [allProgress, now]);

  const allZoneCards = useMemo(() => {
    const builtIn = BUILTIN_ZONE_LIST.map((z) => ({
      meta: z,
      totalWords: meta?.zones?.[z.id as BuiltInZoneId]?.count ?? null,
    }));
    const custom = customZones.map((cz) => ({
      meta: customZoneToMeta(cz),
      totalWords: cz.wordCount,
    }));
    return [...builtIn, ...custom];
  }, [meta, customZones]);

  return (
    <div className="max-w-lg mx-auto space-y-3.5">
      {/* 极简一行标题 */}
      <div className="flex items-center justify-between pt-0.5">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-sage-600 text-white flex items-center justify-center shadow-sm">
            <Repeat className="w-4 h-4" />
          </div>
          <h1 className="text-base font-bold tracking-tight text-slate-900 dark:text-white">
            LoopVocab · 全量词库
          </h1>
        </div>
        {meta && (
          <span className="text-xs font-mono text-slate-400 dark:text-slate-500">
            {meta.totalWords.toLocaleString()} 词
          </span>
        )}
      </div>

      {/* 单行紧凑目标词数胶囊条 */}
      <div className="flex items-center justify-between gap-2 rounded-2xl bg-white dark:bg-slate-900 border border-paper-200/90 dark:border-slate-800 px-3 py-2 shadow-sm">
        <span className="text-xs font-medium text-slate-500 dark:text-slate-400 shrink-0">
          单次目标
        </span>
        <div className="flex items-center gap-1">
          {TARGET_OPTIONS.map((opt) => (
            <button
              key={opt}
              type="button"
              onClick={() => onChangeSessionTarget(opt)}
              className={`px-2.5 py-1 rounded-full text-xs font-semibold transition-all ${
                sessionTarget === opt
                  ? 'bg-sage-600 text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 bg-paper-100 dark:bg-slate-800 hover:bg-paper-200 dark:hover:bg-slate-700'
              }`}
            >
              {opt}词
            </button>
          ))}
        </div>
      </div>

      {metaError && (
        <div className="rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
          {metaError}
        </div>
      )}

      {/* 2列 × 3行 紧凑网格：390×844 一屏尽览全部 6 大等级 */}
      <section className="grid grid-cols-2 gap-3">
        {allZoneCards.map(({ meta: zone, totalWords }) => {
          const stats = progressByZone[zone.id] ?? { mastered: 0, dueToday: 0 };
          const progressPct =
            totalWords && totalWords > 0
              ? Math.round((stats.mastered / totalWords) * 100)
              : 0;

          return (
            <button
              key={zone.id}
              type="button"
              onClick={() => onSelectZone(zone.id)}
              className="group text-left rounded-2xl bg-white dark:bg-slate-900 border border-paper-200/90 dark:border-slate-800 p-3.5 shadow-sm active:scale-[0.98] hover:border-sage-500/70 transition-all flex flex-col justify-between gap-3"
            >
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-base font-bold text-slate-900 dark:text-slate-100 truncate flex items-center gap-1">
                  {zone.isCustom && (
                    <FolderPlus className="w-3.5 h-3.5 text-fuchsia-500 shrink-0" />
                  )}
                  {zone.shortName}
                </span>
                <span
                  className={`px-1.5 py-0.5 rounded-md text-[10px] font-mono font-semibold shrink-0 ${zone.badgeColor}`}
                >
                  {zone.isCustom
                    ? '自定义'
                    : `Lv.${zone.difficultyRange[0]}${
                        zone.difficultyRange[1] !== zone.difficultyRange[0]
                          ? `-${zone.difficultyRange[1]}`
                          : ''
                      }`}
                </span>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-baseline justify-between gap-1">
                  <div className="font-mono text-xs text-slate-500 dark:text-slate-400">
                    <span className="text-sm font-bold text-sage-600 dark:text-sage-400">
                      {stats.mastered}
                    </span>
                    <span className="mx-0.5 text-slate-300 dark:text-slate-600">/</span>
                    <span>
                      {totalWords === null ? '…' : totalWords.toLocaleString()}
                    </span>
                  </div>
                  {stats.dueToday > 0 && (
                    <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300">
                      待复习 {stats.dueToday}
                    </span>
                  )}
                </div>

                <div className="h-1.5 w-full rounded-full bg-paper-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-sage-500 transition-all duration-300"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              </div>
            </button>
          );
        })}
      </section>
    </div>
  );
};

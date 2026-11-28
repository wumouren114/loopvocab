import React, { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Repeat, FolderPlus, Flame, CheckCircle2, Sparkles } from 'lucide-react';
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

function isToday(ts: number): boolean {
  const d = new Date(ts);
  const now = new Date();
  return (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  );
}

/**
 * V4.1 背诵首页（优化手机屏上下留白与大拇指热区）：
 * 上部：极简标题 + 「今日学习概览」卡片 + 目标词数胶囊条
 * 下部（贴近大拇指热区）：6 大考纲 2×3 紧凑网格
 */
export const ExamPrepHome: React.FC<ExamPrepHomeProps> = ({
  sessionTarget,
  onChangeSessionTarget,
  onSelectZone,
}) => {
  const [meta, setMeta] = useState<VocabMetaIndex | null>(null);
  const [metaError, setMetaError] = useState<string | null>(null);

  const allProgress = useLiveQuery(() => db.wordProgress.toArray(), []) ?? [];
  const studyLogs = useLiveQuery(() => db.studyLogs.toArray(), []) ?? [];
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

  const { progressByZone, todayWords, totalMastered, pendingRequeueCount, streakDays } =
    useMemo(() => {
      const map: Record<string, { mastered: number; dueToday: number }> = {};
      let masteredSum = 0;
      let requeueSum = 0;
      let todayMastered = 0;

      for (const p of allProgress) {
        if (!map[p.zone]) map[p.zone] = { mastered: 0, dueToday: 0 };
        if (p.status === 'mastered') {
          map[p.zone].mastered += 1;
          masteredSum += 1;
          if (p.masteredAt && isToday(p.masteredAt)) {
            todayMastered += 1;
          }
        }
        if (p.requeueDelay === 0 || (p.status === 'learning' && p.nextReviewAt <= now)) {
          map[p.zone].dueToday += 1;
          requeueSum += 1;
        }
      }

      const todayFromLogs = studyLogs
        .filter((l) => isToday(l.completedAt))
        .reduce((sum, l) => sum + l.wordsStudied, 0);

      // 计算连续打卡天数
      const daySet = new Set(
        studyLogs.map((l) => {
          const d = new Date(l.completedAt);
          return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
        })
      );
      let streak = 0;
      const cursor = new Date();
      cursor.setHours(0, 0, 0, 0);
      while (daySet.has(`${cursor.getFullYear()}-${cursor.getMonth()}-${cursor.getDate()}`)) {
        streak += 1;
        cursor.setDate(cursor.getDate() - 1);
      }

      return {
        progressByZone: map,
        todayWords: Math.max(todayFromLogs, todayMastered),
        totalMastered: masteredSum,
        pendingRequeueCount: requeueSum,
        streakDays: streak,
      };
    }, [allProgress, studyLogs, now]);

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
    <div className="max-w-lg mx-auto min-h-[calc(100dvh-5.75rem)] flex flex-col justify-between gap-4">
      {/* 上半区：极简标题 + 今日学习概览卡片 */}
      <div className="space-y-3">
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

        {/* 新增：今日学习概览卡片（填补原顶部留白，强化每日打卡感） */}
        <section className="rounded-3xl bg-gradient-to-br from-sage-600 to-sage-700 dark:from-sage-700 dark:to-slate-900 text-white p-4 shadow-sm space-y-3">
          <div className="flex items-center justify-between">
            <div className="inline-flex items-center gap-1.5 text-xs font-medium text-sage-100">
              <Sparkles className="w-3.5 h-3.5" />
              今日记忆节奏
            </div>
            <span className="text-[11px] font-mono bg-white/15 px-2.5 py-0.5 rounded-full">
              连续打卡 {streakDays} 天
            </span>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-2xl bg-white/10 backdrop-blur-sm px-3 py-2.5">
              <div className="text-[11px] text-sage-100/90">今日已攻克</div>
              <div className="text-xl font-extrabold font-mono mt-0.5">
                {todayWords}
                <span className="text-[11px] font-normal ml-0.5 opacity-80">词</span>
              </div>
            </div>
            <div className="rounded-2xl bg-white/10 backdrop-blur-sm px-3 py-2.5">
              <div className="text-[11px] text-sage-100/90 flex items-center gap-1">
                <CheckCircle2 className="w-3 h-3" /> 累计掌握
              </div>
              <div className="text-xl font-extrabold font-mono mt-0.5">
                {totalMastered}
              </div>
            </div>
            <div className="rounded-2xl bg-white/10 backdrop-blur-sm px-3 py-2.5">
              <div className="text-[11px] text-sage-100/90 flex items-center gap-1">
                <Flame className="w-3 h-3 text-amber-300" /> 待巩固
              </div>
              <div className="text-xl font-extrabold font-mono mt-0.5">
                {pendingRequeueCount}
              </div>
            </div>
          </div>

          <p className="text-[11px] text-sage-100/85 leading-relaxed">
            词根聚类乱序已开启 · 先顺滑通刷，再统一抽查清零。选择下方考纲立即开始。
          </p>
        </section>

        {metaError && (
          <div className="rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
            {metaError}
          </div>
        )}
      </div>

      {/* 下半区（大拇指舒适热区）：目标词数选择 + 6 大等级 2×3 紧凑网格 */}
      <div className="space-y-3 pb-1">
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
                    : 'text-slate-600 dark:text-slate-300 bg-paper-100 dark:bg-slate-800'
                }`}
              >
                {opt}词
              </button>
            ))}
          </div>
        </div>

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
                className="group text-left rounded-2xl bg-white dark:bg-slate-900 border border-paper-200/90 dark:border-slate-800 p-3.5 shadow-sm active:scale-[0.98] hover:border-sage-500/70 transition-all flex flex-col justify-between gap-2.5"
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
                        待巩固 {stats.dueToday}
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
    </div>
  );
};

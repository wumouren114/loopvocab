import React, { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowRight, Clock, Layers, CheckCircle2, Flame, FolderPlus } from 'lucide-react';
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

export const ExamPrepHome: React.FC<ExamPrepHomeProps> = ({
  sessionTarget,
  onChangeSessionTarget,
  onSelectZone,
}) => {
  const [meta, setMeta] = useState<VocabMetaIndex | null>(null);
  const [metaError, setMetaError] = useState<string | null>(null);

  const allProgress = useLiveQuery(() => db.wordProgress.toArray(), []) ?? [];
  const customZones = useLiveQuery(() => db.customZones.orderBy('createdAt').reverse().toArray(), []) ?? [];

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
    const map: Record<string, { mastered: number; dueToday: number; learning: number }> = {};
    for (const p of allProgress) {
      if (!map[p.zone]) {
        map[p.zone] = { mastered: 0, dueToday: 0, learning: 0 };
      }
      const bucket = map[p.zone];
      if (p.status === 'mastered') bucket.mastered += 1;
      if (p.status === 'learning') bucket.learning += 1;
      if (p.status !== 'new' && p.nextReviewAt <= now) {
        bucket.dueToday += 1;
      }
    }
    return map;
  }, [allProgress, now]);

  const allZoneCards = useMemo(() => {
    const builtIn = BUILTIN_ZONE_LIST.map((z) => {
      const count = meta?.zones?.[z.id as BuiltInZoneId]?.count ?? null;
      return { meta: z, totalWords: count };
    });
    const custom = customZones.map((cz) => ({
      meta: customZoneToMeta(cz),
      totalWords: cz.wordCount,
    }));
    return [...builtIn, ...custom];
  }, [meta, customZones]);

  return (
    <div className="space-y-8">
      {/* 顶部大循环方法简介 + 单次目标词数调节 */}
      <section className="rounded-3xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-6 sm:p-8 shadow-sm">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-6">
          <div className="space-y-2 max-w-xl">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium bg-sage-50 text-sage-700 dark:bg-sage-700/30 dark:text-sage-100">
              <Clock className="w-3.5 h-3.5" />
              20 分钟大循环背词法
              {meta && (
                <span className="ml-1 font-mono opacity-80">
                  · 全量 {meta.totalWords.toLocaleString()} 词
                </span>
              )}
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
              选择备考学习区，开启高效循环
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              每 5 词初筛回扫、每 2 组前 10 词抽查、不熟词动态插队（+3/+10 或 +8 位），整轮结束后统一大循环连对 2 次清零。全量词库按需懒加载，秒开不卡顿。
            </p>
          </div>

          <div className="shrink-0 bg-paper-50 dark:bg-slate-950/70 border border-paper-200 dark:border-slate-800 rounded-2xl p-4">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-2">
              单次会话目标词数（含 30% 旧词复习）
            </div>
            <div className="flex items-center gap-1.5">
              {TARGET_OPTIONS.map((opt) => (
                <button
                  key={opt}
                  onClick={() => onChangeSessionTarget(opt)}
                  className={`px-3 py-1.5 rounded-xl text-sm font-semibold transition-all ${
                    sessionTarget === opt
                      ? 'bg-sage-600 text-white shadow-sm'
                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-paper-200 dark:border-slate-800 hover:border-sage-400'
                  }`}
                >
                  {opt}词
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {metaError && (
        <div className="rounded-2xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 px-4 py-3 text-sm text-rose-700 dark:text-rose-300">
          {metaError}（请确认已运行 <code className="font-mono">node scripts/build_full_vocab.mjs</code> 生成全量词库）
        </div>
      )}

      {/* 6 大考纲学习区 + 自定义词库卡片网格 */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
        {allZoneCards.map(({ meta: zone, totalWords }) => {
          const stats = progressByZone[zone.id] ?? {
            mastered: 0,
            dueToday: 0,
            learning: 0,
          };
          const progressPct =
            totalWords && totalWords > 0
              ? Math.round((stats.mastered / totalWords) * 100)
              : 0;

          return (
            <button
              key={zone.id}
              onClick={() => onSelectZone(zone.id)}
              className="group text-left rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-6 shadow-sm hover:shadow-md hover:border-sage-500/70 dark:hover:border-sage-500/70 transition-all flex flex-col justify-between gap-5"
            >
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold ${zone.badgeColor}`}
                  >
                    {zone.isCustom && <FolderPlus className="w-3 h-3" />}
                    {zone.shortName}
                  </span>
                  <span className="text-xs text-slate-400 dark:text-slate-500 font-mono">
                    {zone.isCustom
                      ? '自定义'
                      : `Lv.${zone.difficultyRange[0]}${
                          zone.difficultyRange[1] !== zone.difficultyRange[0]
                            ? `~${zone.difficultyRange[1]}`
                            : ''
                        }`}
                  </span>
                </div>

                <div>
                  <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 group-hover:text-sage-600 dark:group-hover:text-sage-400 transition-colors">
                    {zone.name}
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 line-clamp-2 leading-relaxed">
                    {zone.description}
                  </p>
                </div>
              </div>

              <div className="space-y-3">
                <div className="grid grid-cols-3 gap-2 pt-3 border-t border-paper-100 dark:border-slate-800/80">
                  <div>
                    <div className="flex items-center gap-1 text-[11px] text-slate-400">
                      <Layers className="w-3 h-3" /> 总词数
                    </div>
                    <div className="text-base font-bold text-slate-800 dark:text-slate-200 mt-0.5 font-mono">
                      {totalWords === null ? (
                        <span className="inline-block w-12 h-5 rounded bg-paper-200 dark:bg-slate-800 animate-pulse" />
                      ) : (
                        totalWords.toLocaleString()
                      )}
                    </div>
                  </div>
                  <div>
                    <div className="flex items-center gap-1 text-[11px] text-slate-400">
                      <CheckCircle2 className="w-3 h-3 text-sage-500" /> 已掌握
                    </div>
                    <div className="text-base font-bold text-sage-600 dark:text-sage-400 mt-0.5 font-mono">
                      {stats.mastered.toLocaleString()}
                    </div>
                  </div>
                  <div>
                    <div className="flex items-center gap-1 text-[11px] text-slate-400">
                      <Flame className="w-3 h-3 text-amber-500" /> 待复习
                    </div>
                    <div className="text-base font-bold text-amber-600 dark:text-amber-400 mt-0.5 font-mono">
                      {stats.dueToday.toLocaleString()}
                    </div>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="h-1.5 w-full rounded-full bg-paper-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-sage-500 transition-all duration-300"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                    <span>掌握率 {progressPct}%</span>
                    <span className="inline-flex items-center gap-1 font-medium text-sage-600 dark:text-sage-400 group-hover:translate-x-0.5 transition-transform">
                      开始 20 分钟学习 <ArrowRight className="w-3.5 h-3.5" />
                    </span>
                  </div>
                </div>
              </div>
            </button>
          );
        })}
      </section>
    </div>
  );
};

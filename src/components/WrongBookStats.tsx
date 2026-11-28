import React, { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Volume2,
  CheckCircle2,
  RotateCcw,
  BookMarked,
  Clock,
  Award,
  AlertTriangle,
  Search,
  ChevronLeft,
  ChevronRight,
  Flame,
} from 'lucide-react';
import { db, updateWordStatusQuick } from '../db/database';
import {
  BUILTIN_ZONE_LIST,
  findCachedWordById,
  getZoneMeta,
  loadZoneWords,
} from '../data/vocabRegistry';
import type { AppSettings, VocabWord, ZoneId } from '../types/vocab';
import { audioPlayer } from '../utils/audioPlayer';

interface WrongBookStatsProps {
  settings: AppSettings;
}

const PAGE_SIZE = 50;
const HEATMAP_DAYS = 28; // 最近 4 周（28 天）学习热力图

function toLocalDateKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

export const WrongBookStats: React.FC<WrongBookStatsProps> = ({ settings }) => {
  const [selectedZone, setSelectedZone] = useState<ZoneId | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [hydratedWords, setHydratedWords] = useState<Record<string, VocabWord>>({});

  const wordProgress = useLiveQuery(() => db.wordProgress.toArray(), []) ?? [];
  const studyLogs = useLiveQuery(() => db.studyLogs.toArray(), []) ?? [];
  const testLogs =
    useLiveQuery(() => db.testLogs.orderBy('testedAt').reverse().toArray(), []) ?? [];
  const customZones =
    useLiveQuery(() => db.customZones.orderBy('createdAt').reverse().toArray(), []) ?? [];

  useEffect(() => {
    const missingZones = new Set<ZoneId>();
    for (const p of wordProgress) {
      if (
        (p.errorCount > 0 || p.status === 'learning') &&
        !p.word &&
        !hydratedWords[p.wordId]
      ) {
        missingZones.add(p.zone);
      }
    }
    if (missingZones.size === 0) return;

    let cancelled = false;
    Promise.all(
      Array.from(missingZones).map((z) =>
        loadZoneWords(z).catch(() => [] as VocabWord[])
      )
    ).then((lists) => {
      if (cancelled) return;
      const patch: Record<string, VocabWord> = {};
      lists.flat().forEach((w) => {
        patch[w.wordId] = w;
      });
      if (Object.keys(patch).length > 0) {
        setHydratedWords((prev) => ({ ...prev, ...patch }));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [wordProgress, hydratedWords]);

  const summary = useMemo(() => {
    const mastered = wordProgress.filter((p) => p.status === 'mastered').length;
    const wrongCount = wordProgress.filter((p) => p.errorCount > 0).length;
    const totalMinutes = Math.round(
      studyLogs.reduce((sum, log) => sum + log.durationSec, 0) / 60
    );
    const latestVocab = testLogs[0]?.estimatedVocab ?? null;
    return { mastered, wrongCount, totalMinutes, latestVocab };
  }, [wordProgress, studyLogs, testLogs]);

  // 近 28 天学习热力图数据
  const heatmapCells = useMemo(() => {
    const countByDay = new Map<string, number>();
    for (const log of studyLogs) {
      const key = toLocalDateKey(log.completedAt);
      countByDay.set(key, (countByDay.get(key) ?? 0) + log.wordsStudied);
    }

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const cells: Array<{ key: string; count: number; label: string }> = [];

    for (let offset = HEATMAP_DAYS - 1; offset >= 0; offset--) {
      const d = new Date(today.getTime() - offset * 86400000);
      const key = toLocalDateKey(d.getTime());
      cells.push({
        key,
        count: countByDay.get(key) ?? 0,
        label: `${d.getMonth() + 1}/${d.getDate()}`,
      });
    }
    return cells;
  }, [studyLogs]);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return wordProgress
      .filter((p) => p.errorCount > 0 || p.status === 'learning')
      .filter((p) => (selectedZone === 'all' ? true : p.zone === selectedZone))
      .map((progress) => {
        const cached =
          hydratedWords[progress.wordId] ??
          findCachedWordById(progress.wordId, progress.zone);
        const wordText =
          progress.word ??
          cached?.word ??
          progress.wordId.replace(/^[^_]+_/, '');
        const meaningText = progress.meaning ?? cached?.meaning ?? '';
        const posText = progress.pos ?? cached?.pos ?? '';
        const phoneticUS = progress.phoneticUS ?? cached?.phoneticUS ?? '';
        const phoneticUK = progress.phoneticUK ?? cached?.phoneticUK ?? '';
        return {
          progress,
          wordText,
          meaningText,
          posText,
          phoneticUS,
          phoneticUK,
        };
      })
      .filter((item) => {
        if (!q) return true;
        return (
          item.wordText.toLowerCase().includes(q) ||
          item.meaningText.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (b.progress.errorCount !== a.progress.errorCount) {
          return b.progress.errorCount - a.progress.errorCount;
        }
        return b.progress.lastReviewedAt - a.progress.lastReviewedAt;
      });
  }, [wordProgress, selectedZone, searchQuery, hydratedWords]);

  const totalPages = Math.max(1, Math.ceil(filteredEntries.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedEntries = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredEntries.slice(start, start + PAGE_SIZE);
  }, [filteredEntries, safePage]);

  useEffect(() => {
    setPage(1);
  }, [selectedZone, searchQuery]);

  return (
    <div className="max-w-lg mx-auto space-y-4">
      <div className="flex items-center justify-between px-0.5">
        <h1 className="text-lg font-bold text-slate-900 dark:text-white">
          学习统计与错词本
        </h1>
        <span className="text-xs text-slate-400">本地实时记录</span>
      </div>

      {/* 4 格核心 KPI */}
      <section className="grid grid-cols-2 gap-3">
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-4 shadow-sm">
          <div className="flex items-center gap-1 text-[11px] text-slate-500">
            <CheckCircle2 className="w-3.5 h-3.5 text-sage-500" /> 已掌握
          </div>
          <div className="text-2xl font-extrabold font-mono text-sage-600 dark:text-sage-400 mt-1">
            {summary.mastered.toLocaleString()}
          </div>
        </div>

        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-4 shadow-sm">
          <div className="flex items-center gap-1 text-[11px] text-slate-500">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-500" /> 错词数
          </div>
          <div className="text-2xl font-extrabold font-mono text-slate-900 dark:text-white mt-1">
            {summary.wrongCount.toLocaleString()}
          </div>
        </div>

        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-4 shadow-sm">
          <div className="flex items-center gap-1 text-[11px] text-slate-500">
            <Clock className="w-3.5 h-3.5 text-sky-500" /> 累计专注
          </div>
          <div className="text-2xl font-extrabold font-mono text-slate-900 dark:text-white mt-1">
            {summary.totalMinutes}
            <span className="text-xs font-normal text-slate-400 ml-1">分钟</span>
          </div>
        </div>

        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-4 shadow-sm">
          <div className="flex items-center gap-1 text-[11px] text-slate-500">
            <Award className="w-3.5 h-3.5 text-indigo-500" /> 估算词汇量
          </div>
          <div className="text-2xl font-extrabold font-mono text-slate-900 dark:text-white mt-1">
            {summary.latestVocab ? summary.latestVocab.toLocaleString() : '--'}
          </div>
        </div>
      </section>

      {/* 近 28 天学习热力图 */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-4 shadow-sm space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
            <Flame className="w-4 h-4 text-sage-600 dark:text-sage-400" />
            近 28 天学习热力图
          </h2>
          <div className="flex items-center gap-1 text-[10px] text-slate-400">
            <span>少</span>
            <span className="w-2.5 h-2.5 rounded-sm bg-paper-100 dark:bg-slate-800" />
            <span className="w-2.5 h-2.5 rounded-sm bg-sage-100 dark:bg-sage-900" />
            <span className="w-2.5 h-2.5 rounded-sm bg-sage-500/70" />
            <span className="w-2.5 h-2.5 rounded-sm bg-sage-600" />
            <span>多</span>
          </div>
        </div>

        <div className="grid grid-cols-7 gap-1.5">
          {heatmapCells.map((cell) => {
            const color =
              cell.count === 0
                ? 'bg-paper-100 dark:bg-slate-800/80'
                : cell.count < 20
                ? 'bg-sage-100 dark:bg-sage-900/80'
                : cell.count < 50
                ? 'bg-sage-500/70 dark:bg-sage-600/80'
                : 'bg-sage-600 dark:bg-sage-500';
            return (
              <div
                key={cell.key}
                title={`${cell.label}：学习 ${cell.count} 词`}
                className={`h-7 rounded-lg ${color} flex items-center justify-center text-[10px] font-mono ${
                  cell.count >= 20
                    ? 'text-white font-semibold'
                    : 'text-slate-400 dark:text-slate-500'
                }`}
              >
                {cell.count > 0 ? cell.count : ''}
              </div>
            );
          })}
        </div>
      </section>

      {/* 错词本列表（搜索 + 分区筛选 + 50条分页） */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-4 shadow-sm space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
            <BookMarked className="w-4 h-4 text-sage-600 dark:text-sage-400" />
            错词本（{filteredEntries.length}）
          </h2>
        </div>

        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索英文或中文释义..."
            className="w-full pl-9 pr-3 py-2 rounded-xl text-xs border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-950 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-sage-500"
          />
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            onClick={() => setSelectedZone('all')}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-medium ${
              selectedZone === 'all'
                ? 'bg-sage-600 text-white'
                : 'bg-paper-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
            }`}
          >
            全部
          </button>
          {BUILTIN_ZONE_LIST.map((z) => (
            <button
              key={z.id}
              onClick={() => setSelectedZone(z.id)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-medium ${
                selectedZone === z.id
                  ? 'bg-sage-600 text-white'
                  : 'bg-paper-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              {z.shortName}
            </button>
          ))}
          {customZones.map((cz) => (
            <button
              key={cz.id}
              onClick={() => setSelectedZone(cz.id)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-medium ${
                selectedZone === cz.id
                  ? 'bg-fuchsia-600 text-white'
                  : 'bg-fuchsia-50 dark:bg-fuchsia-950/50 text-fuchsia-700 dark:text-fuchsia-300'
              }`}
            >
              {cz.shortName}
            </button>
          ))}
        </div>

        {pagedEntries.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-400">
            {searchQuery
              ? `未找到匹配「${searchQuery}」的错词。`
              : '暂无错词记录，去「背诵」或「测试」开始积累吧。'}
          </div>
        ) : (
          <>
            <div className="divide-y divide-paper-100 dark:divide-slate-800">
              {pagedEntries.map(
                ({
                  progress,
                  wordText,
                  meaningText,
                  posText,
                  phoneticUS,
                  phoneticUK,
                }) => {
                  const ph =
                    settings.accent === 'us'
                      ? phoneticUS || phoneticUK
                      : phoneticUK || phoneticUS;
                  return (
                    <div
                      key={progress.wordId}
                      className="py-3 flex items-center justify-between gap-2.5"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-sm font-bold text-slate-900 dark:text-white">
                            {wordText}
                          </span>
                          {ph && (
                            <span className="text-[11px] font-mono text-slate-400">
                              {ph}
                            </span>
                          )}
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-paper-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400">
                            {getZoneMeta(progress.zone, customZones).shortName}
                          </span>
                          {progress.errorCount > 0 && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-300 font-medium">
                              错{progress.errorCount}
                            </span>
                          )}
                        </div>
                        {meaningText && (
                          <div className="text-xs text-slate-600 dark:text-slate-300 truncate">
                            {posText && (
                              <span className="font-mono text-[11px] text-sage-600 dark:text-sage-400 mr-1">
                                {posText}
                              </span>
                            )}
                            {meaningText}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          onClick={() => audioPlayer.playWord(wordText, true)}
                          className="p-2 rounded-xl border border-paper-200 dark:border-slate-800 text-sage-600 dark:text-sage-400"
                          title="点读发音"
                        >
                          <Volume2 className="w-3.5 h-3.5" />
                        </button>
                        {progress.status === 'mastered' ? (
                          <button
                            onClick={() =>
                              updateWordStatusQuick(progress.wordId, progress.zone, false)
                            }
                            className="p-2 rounded-xl border border-paper-200 dark:border-slate-700 text-slate-500"
                            title="移回待复习"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                          </button>
                        ) : (
                          <button
                            onClick={() =>
                              updateWordStatusQuick(progress.wordId, progress.zone, true)
                            }
                            className="p-2 rounded-xl bg-sage-50 dark:bg-sage-900/40 text-sage-700 dark:text-sage-300"
                            title="标为已掌握"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                }
              )}
            </div>

            {totalPages > 1 && (
              <div className="pt-3 border-t border-paper-100 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500">
                <span>
                  {safePage} / {totalPages} 页
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    disabled={safePage <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="px-2.5 py-1 rounded-lg border border-paper-200 dark:border-slate-700 disabled:opacity-40 inline-flex items-center"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" /> 上一页
                  </button>
                  <button
                    disabled={safePage >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="px-2.5 py-1 rounded-lg border border-paper-200 dark:border-slate-700 disabled:opacity-40 inline-flex items-center"
                  >
                    下一页 <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
};

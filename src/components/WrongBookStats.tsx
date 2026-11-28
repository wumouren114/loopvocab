import React, { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Volume2,
  CheckCircle2,
  Check,
  Plus,
  BookMarked,
  Award,
  Search,
  ChevronLeft,
  ChevronRight,
  Flame,
  ArrowLeft,
  ArrowRight,
  Calendar,
} from 'lucide-react';
import {
  db,
  requeueMasteredWordForReview,
  resolveTestWrongWordToStudy,
} from '../db/database';
import {
  BUILTIN_ZONE_LIST,
  findCachedWordById,
  getZoneMeta,
  loadZoneWords,
} from '../data/vocabRegistry';
import type { AppSettings, MasteryMark, VocabWord, ZoneId } from '../types/vocab';
import { audioPlayer } from '../utils/audioPlayer';

interface WrongBookStatsProps {
  settings: AppSettings;
  onGoToTest: () => void;
}

type StatsSubView = 'overview' | 'mastered_detail' | 'vocab_report';

const PAGE_SIZE = 50;
const HEATMAP_DAYS = 28;

function toLocalDateKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

const MARK_DOT_STYLE: Record<MasteryMark, { dot: string; label: string }> = {
  green: { dot: 'bg-emerald-500', label: '直接掌握' },
  yellow: { dot: 'bg-amber-400', label: '模糊后掌握' },
  red: { dot: 'bg-rose-500', label: '不会后掌握' },
};

/**
 * V4.1 统计页（严格对齐草图布局）：
 * 顶部 2 个可点击卡片：「已掌握（点开看红/黄/绿点清单 + 筛选 + 手动加号回炉）」 & 「估算词汇量（点开看上次测评或引导去测）」
 * 中部：「近 28 天学习热力图」
 * 底部：「错词本」（仅记录测试模式不会的词，点击对号清除并提前加入对应背诵任务）
 */
export const WrongBookStats: React.FC<WrongBookStatsProps> = ({
  settings,
  onGoToTest,
}) => {
  const [subView, setSubView] = useState<StatsSubView>('overview');
  const [toast, setToast] = useState<string | null>(null);

  // 错词本筛选与分页
  const [wrongZone, setWrongZone] = useState<ZoneId | 'all'>('all');
  const [wrongSearch, setWrongSearch] = useState('');
  const [wrongPage, setWrongPage] = useState(1);

  // 已掌握详情筛选与分页
  const [markFilter, setMarkFilter] = useState<MasteryMark | 'all'>('all');
  const [dateFilter, setDateFilter] = useState<string>('all');
  const [masteredSearch, setMasteredSearch] = useState('');
  const [masteredPage, setMasteredPage] = useState(1);

  const [hydratedWords, setHydratedWords] = useState<Record<string, VocabWord>>({});

  const wordProgress = useLiveQuery(() => db.wordProgress.toArray(), []) ?? [];
  const studyLogs = useLiveQuery(() => db.studyLogs.toArray(), []) ?? [];
  const testLogs =
    useLiveQuery(() => db.testLogs.orderBy('testedAt').reverse().toArray(), []) ?? [];
  const customZones =
    useLiveQuery(() => db.customZones.orderBy('createdAt').reverse().toArray(), []) ?? [];

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2800);
  };

  // 按需补齐旧记录缺少的词条快照
  useEffect(() => {
    const missingZones = new Set<ZoneId>();
    for (const p of wordProgress) {
      if ((p.status === 'mastered' || p.inTestWrongBook) && !p.word && !hydratedWords[p.wordId]) {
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

  const latestTestLog = testLogs[0] ?? null;

  // 所有已掌握词条（按加入日期降序）
  const masteredList = useMemo(() => {
    return wordProgress
      .filter((p) => p.status === 'mastered')
      .map((p) => {
        const cached = hydratedWords[p.wordId] ?? findCachedWordById(p.wordId, p.zone);
        const ts = p.masteredAt || p.lastReviewedAt || Date.now();
        const mark: MasteryMark = p.masteryMark ?? 'green';
        return {
          progress: p,
          mark,
          dateKey: toLocalDateKey(ts),
          timestamp: ts,
          wordText: p.word ?? cached?.word ?? p.wordId.replace(/^[^_]+_/, ''),
          meaningText: p.meaning ?? cached?.meaning ?? '',
          posText: p.pos ?? cached?.pos ?? '',
          phoneticUS: p.phoneticUS ?? cached?.phoneticUS ?? '',
          phoneticUK: p.phoneticUK ?? cached?.phoneticUK ?? '',
        };
      })
      .sort((a, b) => b.timestamp - a.timestamp);
  }, [wordProgress, hydratedWords]);

  const markCounts = useMemo(() => {
    let green = 0;
    let yellow = 0;
    let red = 0;
    for (const m of masteredList) {
      if (m.mark === 'green') green += 1;
      else if (m.mark === 'yellow') yellow += 1;
      else red += 1;
    }
    return { green, yellow, red };
  }, [masteredList]);

  const availableDates = useMemo(() => {
    const set = new Set<string>();
    masteredList.forEach((m) => set.add(m.dateKey));
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [masteredList]);

  const filteredMastered = useMemo(() => {
    const q = masteredSearch.trim().toLowerCase();
    return masteredList.filter((item) => {
      if (markFilter !== 'all' && item.mark !== markFilter) return false;
      if (dateFilter !== 'all' && item.dateKey !== dateFilter) return false;
      if (
        q &&
        !item.wordText.toLowerCase().includes(q) &&
        !item.meaningText.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [masteredList, markFilter, dateFilter, masteredSearch]);

  const masteredTotalPages = Math.max(1, Math.ceil(filteredMastered.length / PAGE_SIZE));
  const safeMasteredPage = Math.min(masteredPage, masteredTotalPages);
  const pagedMastered = useMemo(() => {
    const start = (safeMasteredPage - 1) * PAGE_SIZE;
    return filteredMastered.slice(start, start + PAGE_SIZE);
  }, [filteredMastered, safeMasteredPage]);

  useEffect(() => {
    setMasteredPage(1);
  }, [markFilter, dateFilter, masteredSearch]);

  // 错词本：仅记录测试模式中不会/答错的词（inTestWrongBook === true）
  const filteredTestWrongWords = useMemo(() => {
    const q = wrongSearch.trim().toLowerCase();
    return wordProgress
      .filter((p) => p.inTestWrongBook === true)
      .filter((p) => (wrongZone === 'all' ? true : p.zone === wrongZone))
      .map((p) => {
        const cached = hydratedWords[p.wordId] ?? findCachedWordById(p.wordId, p.zone);
        return {
          progress: p,
          wordText: p.word ?? cached?.word ?? p.wordId.replace(/^[^_]+_/, ''),
          meaningText: p.meaning ?? cached?.meaning ?? '',
          posText: p.pos ?? cached?.pos ?? '',
          phoneticUS: p.phoneticUS ?? cached?.phoneticUS ?? '',
          phoneticUK: p.phoneticUK ?? cached?.phoneticUK ?? '',
        };
      })
      .filter((item) => {
        if (!q) return true;
        return (
          item.wordText.toLowerCase().includes(q) ||
          item.meaningText.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => b.progress.lastReviewedAt - a.progress.lastReviewedAt);
  }, [wordProgress, wrongZone, wrongSearch, hydratedWords]);

  const wrongTotalPages = Math.max(1, Math.ceil(filteredTestWrongWords.length / PAGE_SIZE));
  const safeWrongPage = Math.min(wrongPage, wrongTotalPages);
  const pagedTestWrongWords = useMemo(() => {
    const start = (safeWrongPage - 1) * PAGE_SIZE;
    return filteredTestWrongWords.slice(start, start + PAGE_SIZE);
  }, [filteredTestWrongWords, safeWrongPage]);

  useEffect(() => {
    setWrongPage(1);
  }, [wrongZone, wrongSearch]);

  // 近 28 天学习热力图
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

  const handleRequeueMastered = async (wordId: string, wordText: string) => {
    const delay = await requeueMasteredWordForReview(wordId);
    showToast(
      `「${wordText}」已乱序加入${delay === 0 ? '下一轮' : '下下轮'}背诵任务，答对即可转绿`
    );
  };

  const handleResolveWrongWord = async (wordId: string, wordText: string, zone: ZoneId) => {
    await resolveTestWrongWordToStudy(wordId);
    const zName = getZoneMeta(zone, customZones).shortName;
    showToast(`已清除「${wordText}」，并提前加入「${zName}」背诵任务`);
  };

  // ==========================================================================
  // 子视图 A：已掌握单词详情页（红/黄/绿点 + 日期排序 + 标记/日期筛选 + 手动「+」回炉）
  // ==========================================================================
  if (subView === 'mastered_detail') {
    return (
      <div className="max-w-lg mx-auto space-y-3.5">
        <div className="flex items-center justify-between">
          <button
            onClick={() => setSubView('overview')}
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-700 dark:text-slate-200"
          >
            <ArrowLeft className="w-4 h-4" /> 返回统计
          </button>
          <span className="text-xs font-mono text-sage-600 dark:text-sage-400 font-semibold">
            共 {masteredList.length} 词
          </span>
        </div>

        {toast && (
          <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 px-3.5 py-2 text-xs font-medium text-emerald-800 dark:text-emerald-200">
            {toast}
          </div>
        )}

        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-4 shadow-sm space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h1 className="text-base font-bold text-slate-900 dark:text-white">
              已掌握单词清单
            </h1>
            <span className="text-[11px] text-slate-400">点「+」可重新回炉转绿</span>
          </div>

          {/* 标记筛选胶囊 */}
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              onClick={() => setMarkFilter('all')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-medium ${
                markFilter === 'all'
                  ? 'bg-sage-600 text-white'
                  : 'bg-paper-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              全部 ({masteredList.length})
            </button>
            {(['green', 'yellow', 'red'] as const).map((m) => (
              <button
                key={m}
                onClick={() => setMarkFilter(m)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium inline-flex items-center gap-1.5 ${
                  markFilter === m
                    ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                    : 'bg-paper-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                <span className={`w-2 h-2 rounded-full ${MARK_DOT_STYLE[m].dot}`} />
                {MARK_DOT_STYLE[m].label} ({markCounts[m]})
              </button>
            ))}
          </div>

          {/* 日期筛选 + 关键词搜索 */}
          <div className="grid grid-cols-2 gap-2">
            <div className="relative">
              <Calendar className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <select
                value={dateFilter}
                onChange={(e) => setDateFilter(e.target.value)}
                className="w-full pl-8 pr-2 py-2 rounded-xl text-xs border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-950 text-slate-700 dark:text-slate-200 focus:outline-none focus:border-sage-500"
              >
                <option value="all">全部日期</option>
                {availableDates.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={masteredSearch}
                onChange={(e) => setMasteredSearch(e.target.value)}
                placeholder="搜单词/释义..."
                className="w-full pl-8 pr-2 py-2 rounded-xl text-xs border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-950 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-sage-500"
              />
            </div>
          </div>

          {pagedMastered.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-400">
              暂无符合条件的已掌握单词，去「背诵」模式攻克新词吧。
            </div>
          ) : (
            <>
              <div className="divide-y divide-paper-100 dark:divide-slate-800">
                {pagedMastered.map((item) => {
                  const ph =
                    settings.accent === 'us'
                      ? item.phoneticUS || item.phoneticUK
                      : item.phoneticUK || item.phoneticUS;
                  const isQueued = typeof item.progress.requeueDelay === 'number';

                  return (
                    <div
                      key={item.progress.wordId}
                      className="py-3 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span
                            title={MARK_DOT_STYLE[item.mark].label}
                            className={`w-2.5 h-2.5 rounded-full shrink-0 ${MARK_DOT_STYLE[item.mark].dot}`}
                          />
                          <span className="text-sm font-bold text-slate-900 dark:text-white">
                            {item.wordText}
                          </span>
                          {ph && (
                            <span className="text-[11px] font-mono text-slate-400">
                              {ph}
                            </span>
                          )}
                          <span className="text-[10px] font-mono text-slate-400">
                            {item.dateKey}
                          </span>
                          {isQueued && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-50 dark:bg-sky-950/60 text-sky-600 dark:text-sky-300">
                              已排入回炉
                            </span>
                          )}
                        </div>
                        {item.meaningText && (
                          <div className="text-xs text-slate-600 dark:text-slate-300 truncate pl-4">
                            {item.posText && (
                              <span className="font-mono text-[11px] text-sage-600 dark:text-sage-400 mr-1">
                                {item.posText}
                              </span>
                            )}
                            {item.meaningText}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          onClick={() => audioPlayer.playWord(item.wordText, true)}
                          className="p-2 rounded-xl border border-paper-200 dark:border-slate-800 text-sage-600 dark:text-sage-400"
                          title="点读发音"
                        >
                          <Volume2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() =>
                            handleRequeueMastered(item.progress.wordId, item.wordText)
                          }
                          className={`p-2 rounded-xl border transition-colors ${
                            isQueued
                              ? 'border-sky-300 bg-sky-50 text-sky-600 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-300'
                              : 'border-paper-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-sage-500 hover:text-sage-600'
                          }`}
                          title="乱序加入近期背诵任务（答对可转绿）"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {masteredTotalPages > 1 && (
                <div className="pt-3 border-t border-paper-100 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500">
                  <span>
                    {safeMasteredPage} / {masteredTotalPages} 页
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      disabled={safeMasteredPage <= 1}
                      onClick={() => setMasteredPage((p) => Math.max(1, p - 1))}
                      className="px-2.5 py-1 rounded-lg border border-paper-200 dark:border-slate-700 disabled:opacity-40 inline-flex items-center"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" /> 上一页
                    </button>
                    <button
                      disabled={safeMasteredPage >= masteredTotalPages}
                      onClick={() =>
                        setMasteredPage((p) => Math.min(masteredTotalPages, p + 1))
                      }
                      className="px-2.5 py-1 rounded-lg border border-paper-200 dark:border-slate-700 disabled:opacity-40 inline-flex items-center"
                    >
                      下一页 <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    );
  }

  // ==========================================================================
  // 子视图 B：估算词汇量详情页（展示上次测评完整结果 / 未测试则引导前往测试）
  // ==========================================================================
  if (subView === 'vocab_report') {
    return (
      <div className="max-w-lg mx-auto space-y-4">
        <button
          onClick={() => setSubView('overview')}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-700 dark:text-slate-200"
        >
          <ArrowLeft className="w-4 h-4" /> 返回统计
        </button>

        {!latestTestLog ? (
          <div className="rounded-3xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-8 shadow-sm text-center space-y-5">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
              <Award className="w-8 h-8" />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                你还没有做过词汇量测试
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                先去做一次三关自适应词汇量测评吧，测完后这里会自动保存你的词汇量、三关表现与各考纲覆盖率。
              </p>
            </div>
            <button
              onClick={onGoToTest}
              className="w-full py-3 rounded-2xl bg-sage-600 hover:bg-sage-500 text-white text-sm font-semibold inline-flex items-center justify-center gap-2"
            >
              前往词汇量测试 <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        ) : (
          <div className="rounded-3xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-5 shadow-sm space-y-5">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-sage-600 dark:text-sage-400">
                  最近一次测评结果
                </span>
                <span className="text-[11px] font-mono text-slate-400">
                  {toLocalDateKey(latestTestLog.testedAt)}
                </span>
              </div>
              <div className="flex items-baseline gap-2.5 flex-wrap">
                <span className="text-4xl font-extrabold font-mono text-slate-900 dark:text-white">
                  {latestTestLog.estimatedVocab.toLocaleString()}
                </span>
                <span className="text-xs text-slate-500">
                  词（答对 {latestTestLog.correctCount}/{latestTestLog.totalQuestions}）
                </span>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                {latestTestLog.levelLabel && (
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-sage-50 text-sage-700 dark:bg-sage-900/50 dark:text-sage-300">
                    {latestTestLog.levelLabel}
                  </span>
                )}
                {latestTestLog.confidenceLabel && (
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                    {latestTestLog.confidenceLabel}
                  </span>
                )}
              </div>
              {latestTestLog.guessingPenaltyNote && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400 pt-1">
                  {latestTestLog.guessingPenaltyNote}
                </p>
              )}
            </div>

            {latestTestLog.stageSummaries && latestTestLog.stageSummaries.length > 0 && (
              <div className="grid grid-cols-3 gap-2">
                {latestTestLog.stageSummaries.map((st) => (
                  <div
                    key={st.stage}
                    className="rounded-2xl bg-paper-50 dark:bg-slate-950/70 border border-paper-200/80 dark:border-slate-800 p-3 text-center"
                  >
                    <div className="text-[10px] text-slate-500">第 {st.stage} 关</div>
                    <div className="text-base font-bold font-mono text-slate-900 dark:text-white mt-0.5">
                      {st.accuracyPercent}%
                    </div>
                    <div className="text-[10px] text-slate-400 font-mono">
                      {st.correct}/{st.total} · {st.avgElapsedSec}s
                    </div>
                  </div>
                ))}
              </div>
            )}

            {latestTestLog.zoneCoverages && latestTestLog.zoneCoverages.length > 0 && (
              <div className="grid grid-cols-2 gap-2.5">
                {latestTestLog.zoneCoverages.map((cov) => (
                  <div
                    key={cov.zone}
                    className="rounded-2xl bg-paper-50 dark:bg-slate-950/70 border border-paper-200/80 dark:border-slate-800 p-3 space-y-1.5"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-800 dark:text-slate-200">
                        {cov.shortName}
                      </span>
                      <span className="font-mono font-bold text-sage-600 dark:text-sage-400">
                        {cov.coveragePercent}%
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-paper-200 dark:bg-slate-800 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-sage-500"
                        style={{ width: `${cov.coveragePercent}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}

            <button
              onClick={onGoToTest}
              className="w-full py-3 rounded-2xl bg-sage-600 hover:bg-sage-500 text-white text-sm font-semibold inline-flex items-center justify-center gap-2"
            >
              再测一次 <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>
    );
  }

  // ==========================================================================
  // 主视图：严格对齐图三草图（顶部 2 卡 → 近 28 天热力图 → 测试错词本）
  // ==========================================================================
  return (
    <div className="max-w-lg mx-auto space-y-3.5">
      {toast && (
        <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 px-3.5 py-2 text-xs font-medium text-emerald-800 dark:text-emerald-200">
          {toast}
        </div>
      )}

      {/* 顶部双卡片：已掌握（可点开） + 估算词汇量（可点开） */}
      <section className="grid grid-cols-2 gap-3">
        <button
          type="button"
          onClick={() => setSubView('mastered_detail')}
          className="text-left rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-4 shadow-sm active:scale-[0.98] hover:border-sage-500/70 transition-all space-y-2"
        >
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span className="inline-flex items-center gap-1 font-medium">
              <CheckCircle2 className="w-3.5 h-3.5 text-sage-500" /> 已掌握
            </span>
            <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
          </div>
          <div className="text-3xl font-extrabold font-mono text-sage-600 dark:text-sage-400">
            {masteredList.length.toLocaleString()}
          </div>
          <div className="flex items-center gap-2 text-[10px] font-mono text-slate-400">
            <span className="inline-flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
              {markCounts.green}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
              {markCounts.yellow}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
              {markCounts.red}
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setSubView('vocab_report')}
          className="text-left rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-4 shadow-sm active:scale-[0.98] hover:border-indigo-400/70 transition-all space-y-2"
        >
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span className="inline-flex items-center gap-1 font-medium">
              <Award className="w-3.5 h-3.5 text-indigo-500" /> 估算词汇量
            </span>
            <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
          </div>
          <div className="text-3xl font-extrabold font-mono text-slate-900 dark:text-white">
            {latestTestLog ? latestTestLog.estimatedVocab.toLocaleString() : '--'}
          </div>
          <div className="text-[10px] text-slate-400 truncate">
            {latestTestLog ? latestTestLog.levelLabel ?? '点击查看上次测评' : '未测试 · 点此去测'}
          </div>
        </button>
      </section>

      {/* 中部：近 28 天学习热力图 */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-4 shadow-sm space-y-2.5">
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

      {/* 下部：测试错词本（仅记录测试模式不会的词，点 ✓ 清除并提前加入背诵任务） */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-4 shadow-sm space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
            <BookMarked className="w-4 h-4 text-sage-600 dark:text-sage-400" />
            错词本（{filteredTestWrongWords.length}）
          </h2>
          <span className="text-[11px] text-slate-400">仅记测试错词 · 点 ✓ 提前入列</span>
        </div>

        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={wrongSearch}
            onChange={(e) => setWrongSearch(e.target.value)}
            placeholder="搜索测试错词或释义..."
            className="w-full pl-8 pr-3 py-2 rounded-xl text-xs border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-950 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-sage-500"
          />
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            onClick={() => setWrongZone('all')}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-medium ${
              wrongZone === 'all'
                ? 'bg-sage-600 text-white'
                : 'bg-paper-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
            }`}
          >
            全部
          </button>
          {BUILTIN_ZONE_LIST.map((z) => (
            <button
              key={z.id}
              onClick={() => setWrongZone(z.id)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-medium ${
                wrongZone === z.id
                  ? 'bg-sage-600 text-white'
                  : 'bg-paper-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              {z.shortName}
            </button>
          ))}
        </div>

        {pagedTestWrongWords.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400">
            {wrongSearch
              ? `未找到匹配「${wrongSearch}」的测试错词。`
              : '暂无测试错词，完成一次「测试」后答错的词会自动出现在这里。'}
          </div>
        ) : (
          <>
            <div className="divide-y divide-paper-100 dark:divide-slate-800">
              {pagedTestWrongWords.map(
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
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-paper-100 dark:bg-slate-800 text-slate-500">
                            {getZoneMeta(progress.zone, customZones).shortName}
                          </span>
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
                        <button
                          onClick={() =>
                            handleResolveWrongWord(
                              progress.wordId,
                              wordText,
                              progress.zone
                            )
                          }
                          className="p-2 rounded-xl bg-sage-50 hover:bg-sage-100 dark:bg-sage-900/40 text-sage-700 dark:text-sage-300"
                          title="清除错词并提前加入背诵任务"
                        >
                          <Check className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                }
              )}
            </div>

            {wrongTotalPages > 1 && (
              <div className="pt-3 border-t border-paper-100 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500">
                <span>
                  {safeWrongPage} / {wrongTotalPages} 页
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    disabled={safeWrongPage <= 1}
                    onClick={() => setWrongPage((p) => Math.max(1, p - 1))}
                    className="px-2.5 py-1 rounded-lg border border-paper-200 dark:border-slate-700 disabled:opacity-40 inline-flex items-center"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" /> 上一页
                  </button>
                  <button
                    disabled={safeWrongPage >= wrongTotalPages}
                    onClick={() =>
                      setWrongPage((p) => Math.min(wrongTotalPages, p + 1))
                    }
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

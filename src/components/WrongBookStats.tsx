import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Download,
  Upload,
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
  FolderPlus,
  Trash2,
} from 'lucide-react';
import {
  db,
  deleteCustomVocabZone,
  exportBackupJSON,
  importBackupJSON,
  importCustomVocabZone,
  updateWordStatusQuick,
} from '../db/database';
import {
  BUILTIN_ZONE_LIST,
  findCachedWordById,
  getZoneMeta,
  loadZoneWords,
} from '../data/vocabRegistry';
import type { AppSettings, CustomZoneId, VocabWord, ZoneId } from '../types/vocab';
import { audioPlayer } from '../utils/audioPlayer';

interface WrongBookStatsProps {
  settings: AppSettings;
}

const PAGE_SIZE = 50;

export const WrongBookStats: React.FC<WrongBookStatsProps> = ({ settings }) => {
  const backupInputRef = useRef<HTMLInputElement | null>(null);
  const customVocabInputRef = useRef<HTMLInputElement | null>(null);

  const [selectedZone, setSelectedZone] = useState<ZoneId | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [customZoneName, setCustomZoneName] = useState('');
  const [hydratedWords, setHydratedWords] = useState<Record<string, VocabWord>>({});
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null
  );

  const wordProgress = useLiveQuery(() => db.wordProgress.toArray(), []) ?? [];
  const studyLogs = useLiveQuery(() => db.studyLogs.toArray(), []) ?? [];
  const testLogs =
    useLiveQuery(() => db.testLogs.orderBy('testedAt').reverse().toArray(), []) ?? [];
  const customZones =
    useLiveQuery(() => db.customZones.orderBy('createdAt').reverse().toArray(), []) ?? [];

  // 若存在旧版缺少词条快照的进度记录，仅按需加载涉及到的分区补齐展示字段
  useEffect(() => {
    const missingZones = new Set<ZoneId>();
    for (const p of wordProgress) {
      if ((p.errorCount > 0 || p.status === 'learning') && !p.word && !hydratedWords[p.wordId]) {
        missingZones.add(p.zone);
      }
    }
    if (missingZones.size === 0) return;

    let cancelled = false;
    Promise.all(
      Array.from(missingZones).map((z) => loadZoneWords(z).catch(() => [] as VocabWord[]))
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

  // 过滤 + 搜索（支持英文单词与中文释义模糊检索）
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

  const showToast = (type: 'ok' | 'err', text: string) => {
    setToast({ type, text });
    window.setTimeout(() => setToast(null), 4000);
  };

  const handleExport = async () => {
    try {
      const payload = await exportBackupJSON();
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const dateStr = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `loopvocab-backup-${dateStr}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('ok', `已导出 ${payload.wordProgress.length} 条学习记录与自定义词库。`);
    } catch (err) {
      showToast('err', `导出失败：${err instanceof Error ? err.message : '未知错误'}`);
    }
  };

  const handleImportBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const res = await importBackupJSON(text);
      showToast(
        'ok',
        `备份导入成功：合并 ${res.progressCount} 条学习进度、${res.studyLogCount} 条学习日志、${res.customZoneCount} 个自定义词库。`
      );
    } catch (err) {
      showToast('err', `导入失败：${err instanceof Error ? err.message : 'JSON 格式错误'}`);
    } finally {
      e.target.value = '';
    }
  };

  const handleImportCustomVocab = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const created = await importCustomVocabZone(customZoneName, file.name, text);
      setCustomZoneName('');
      showToast(
        'ok',
        `自定义学习区「${created.name}」导入成功（共 ${created.wordCount} 词），现已在备考模式中可用！`
      );
    } catch (err) {
      showToast(
        'err',
        `词库导入失败：${err instanceof Error ? err.message : '请检查 JSON / CSV 格式'}`
      );
    } finally {
      e.target.value = '';
    }
  };

  const handleDeleteCustomZone = async (id: CustomZoneId, name: string) => {
    await deleteCustomVocabZone(id);
    if (selectedZone === id) setSelectedZone('all');
    showToast('ok', `已移除自定义学习区「${name}」。`);
  };

  return (
    <div className="space-y-6">
      {toast && (
        <div
          className={`rounded-2xl px-4 py-3 text-sm font-medium border ${
            toast.type === 'ok'
              ? 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-200 dark:border-emerald-800'
              : 'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/60 dark:text-rose-200 dark:border-rose-800'
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* 核心数据统计 KPI 栏 */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-5 shadow-sm">
          <div className="flex items-center gap-1.5 text-xs text-slate-500">
            <CheckCircle2 className="w-4 h-4 text-sage-500" /> 已掌握单词
          </div>
          <div className="text-3xl font-extrabold font-mono text-sage-600 dark:text-sage-400 mt-2">
            {summary.mastered.toLocaleString()}
          </div>
        </div>

        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-5 shadow-sm">
          <div className="flex items-center gap-1.5 text-xs text-slate-500">
            <AlertTriangle className="w-4 h-4 text-amber-500" /> 错词 / 巩固中
          </div>
          <div className="text-3xl font-extrabold font-mono text-slate-900 dark:text-white mt-2">
            {summary.wrongCount.toLocaleString()}
          </div>
        </div>

        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-5 shadow-sm">
          <div className="flex items-center gap-1.5 text-xs text-slate-500">
            <Clock className="w-4 h-4 text-sky-500" /> 累计专注时长
          </div>
          <div className="text-3xl font-extrabold font-mono text-slate-900 dark:text-white mt-2">
            {summary.totalMinutes}
            <span className="text-sm font-normal text-slate-400 ml-1">分钟</span>
          </div>
        </div>

        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-5 shadow-sm">
          <div className="flex items-center gap-1.5 text-xs text-slate-500">
            <Award className="w-4 h-4 text-indigo-500" /> 最近测试词汇量
          </div>
          <div className="text-3xl font-extrabold font-mono text-slate-900 dark:text-white mt-2">
            {summary.latestVocab ? summary.latestVocab.toLocaleString() : '--'}
          </div>
        </div>
      </section>

      {/* 自定义词库导入（JSON / CSV） */}
      <section className="rounded-3xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-6 shadow-sm space-y-4">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <FolderPlus className="w-4 h-4 text-fuchsia-600 dark:text-fuchsia-400" />
              导入自定义词库（JSON / CSV）
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              将外部词表导入 IndexedDB 作为独立自定义学习区。CSV 支持列头{' '}
              <code className="font-mono">word,meaning,pos,phoneticUS,example,difficulty</code>；JSON 支持数组对象。
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
            <input
              type="text"
              value={customZoneName}
              onChange={(e) => setCustomZoneName(e.target.value)}
              placeholder="自定义分区名（可选）"
              className="px-3 py-2 rounded-xl text-sm border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-950 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-sage-500"
            />
            <button
              onClick={() => customVocabInputRef.current?.click()}
              className="px-4 py-2 rounded-xl bg-fuchsia-600 hover:bg-fuchsia-500 text-white text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
            >
              <Upload className="w-4 h-4" /> 选择 JSON / CSV
            </button>
            <input
              ref={customVocabInputRef}
              type="file"
              accept=".json,.csv,application/json,text/csv"
              onChange={handleImportCustomVocab}
              className="hidden"
            />
          </div>
        </div>

        {customZones.length > 0 && (
          <div className="flex flex-wrap gap-2 pt-2 border-t border-paper-100 dark:border-slate-800">
            {customZones.map((cz) => (
              <div
                key={cz.id}
                className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-fuchsia-50 dark:bg-fuchsia-950/40 border border-fuchsia-200/80 dark:border-fuchsia-900 text-xs text-fuchsia-800 dark:text-fuchsia-200"
              >
                <span className="font-semibold">{cz.name}</span>
                <span className="font-mono opacity-75">{cz.wordCount} 词</span>
                <button
                  onClick={() => handleDeleteCustomZone(cz.id, cz.name)}
                  title="删除自定义词库"
                  className="text-fuchsia-500 hover:text-rose-600 transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* JSON 学习数据备份导入导出 */}
      <section className="rounded-3xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-6 shadow-sm flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-base font-bold text-slate-900 dark:text-white">
            本地 IndexedDB 数据备份与迁移
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            学习进度（确定性 wordId）、学习日志、测试报告与自定义词库均支持一键 JSON 导入导出。
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            onClick={handleExport}
            className="px-4 py-2 rounded-xl bg-sage-600 hover:bg-sage-500 text-white text-sm font-semibold inline-flex items-center gap-1.5 transition-colors"
          >
            <Download className="w-4 h-4" /> 导出 JSON
          </button>
          <button
            onClick={() => backupInputRef.current?.click()}
            className="px-4 py-2 rounded-xl border border-paper-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-sage-500 text-sm font-semibold inline-flex items-center gap-1.5 transition-colors"
          >
            <Upload className="w-4 h-4" /> 导入 JSON
          </button>
          <input
            ref={backupInputRef}
            type="file"
            accept="application/json,.json"
            onChange={handleImportBackup}
            className="hidden"
          />
        </div>
      </section>

      {/* 错词本列表（带实时搜索 + 分区筛选 + 每页 50 条分页防卡顿） */}
      <section className="rounded-3xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-6 sm:p-8 shadow-sm space-y-5">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <BookMarked className="w-5 h-5 text-sage-600 dark:text-sage-400" />
            错词本与待巩固词汇（{filteredEntries.length.toLocaleString()}）
          </h2>

          {/* 搜索框 */}
          <div className="relative w-full md:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索英文或中文释义..."
              className="w-full pl-9 pr-3 py-2 rounded-xl text-sm border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-950 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-sage-500"
            />
          </div>
        </div>

        {/* 按学习区筛选 */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            onClick={() => setSelectedZone('all')}
            className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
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
              className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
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
              className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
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
          <div className="py-12 text-center text-sm text-slate-400 dark:text-slate-500">
            {searchQuery
              ? `未找到匹配「${searchQuery}」的错词记录。`
              : '暂无错词记录。开始一轮「备考模式」或「测试模式」后，高频生词会自动汇总在此。'}
          </div>
        ) : (
          <>
            <div className="divide-y divide-paper-100 dark:divide-slate-800">
              {pagedEntries.map(
                ({ progress, wordText, meaningText, posText, phoneticUS, phoneticUK }) => {
                  const ph =
                    settings.accent === 'us'
                      ? phoneticUS || phoneticUK
                      : phoneticUK || phoneticUS;
                  return (
                    <div
                      key={progress.wordId}
                      className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-base font-bold text-slate-900 dark:text-white">
                            {wordText}
                          </span>
                          {ph && (
                            <span className="text-xs font-mono text-slate-400">
                              {ph}
                            </span>
                          )}
                          <span className="text-[11px] px-2 py-0.5 rounded bg-paper-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                            {getZoneMeta(progress.zone, customZones).shortName}
                          </span>
                          {progress.errorCount > 0 && (
                            <span className="text-[11px] px-2 py-0.5 rounded bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-300 font-medium">
                              错 {progress.errorCount} 次
                            </span>
                          )}
                          <span className="text-[11px] text-slate-400 font-mono">
                            掌握度 {progress.masteryLevel}/5
                          </span>
                        </div>
                        {meaningText && (
                          <div className="text-sm text-slate-700 dark:text-slate-300">
                            {posText && (
                              <span className="font-mono text-xs text-sage-600 dark:text-sage-400 mr-1.5">
                                {posText}
                              </span>
                            )}
                            {meaningText}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          onClick={() => audioPlayer.playWord(wordText, true)}
                          title="点读发音"
                          className="p-2 rounded-xl border border-paper-200 dark:border-slate-800 text-sage-600 dark:text-sage-400 hover:border-sage-500 transition-colors"
                        >
                          <Volume2 className="w-4 h-4" />
                        </button>

                        {progress.status === 'mastered' ? (
                          <button
                            onClick={() =>
                              updateWordStatusQuick(progress.wordId, progress.zone, false)
                            }
                            className="px-3 py-1.5 rounded-xl text-xs font-medium border border-paper-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-amber-500 inline-flex items-center gap-1"
                          >
                            <RotateCcw className="w-3.5 h-3.5" /> 移回待复习
                          </button>
                        ) : (
                          <button
                            onClick={() =>
                              updateWordStatusQuick(progress.wordId, progress.zone, true)
                            }
                            className="px-3 py-1.5 rounded-xl text-xs font-medium bg-sage-50 dark:bg-sage-900/40 text-sage-700 dark:text-sage-300 hover:bg-sage-100 dark:hover:bg-sage-900/70 inline-flex items-center gap-1"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" /> 标为已掌握
                          </button>
                        )}
                      </div>
                    </div>
                  );
                }
              )}
            </div>

            {/* 分页控制（每页 50 条） */}
            {totalPages > 1 && (
              <div className="pt-4 border-t border-paper-100 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span>
                  第 {(safePage - 1) * PAGE_SIZE + 1} -{' '}
                  {Math.min(safePage * PAGE_SIZE, filteredEntries.length)} 条，共{' '}
                  {filteredEntries.length.toLocaleString()} 条
                </span>
                <div className="flex items-center gap-2">
                  <button
                    disabled={safePage <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="px-3 py-1.5 rounded-lg border border-paper-200 dark:border-slate-700 disabled:opacity-40 inline-flex items-center gap-1 hover:border-sage-500"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" /> 上一页
                  </button>
                  <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                    {safePage} / {totalPages}
                  </span>
                  <button
                    disabled={safePage >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="px-3 py-1.5 rounded-lg border border-paper-200 dark:border-slate-700 disabled:opacity-40 inline-flex items-center gap-1 hover:border-sage-500"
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

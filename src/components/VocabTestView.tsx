import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  Volume2,
  Play,
  RotateCcw,
  PlusCircle,
  CheckCircle2,
  AlertCircle,
  Timer,
  Award,
  Loader2,
} from 'lucide-react';
import type { AppSettings } from '../types/vocab';
import { getZoneMeta, loadTestPool, loadVocabMeta } from '../data/vocabRegistry';
import { db, enqueueWordsToZone } from '../db/database';
import {
  VocabTestEngine,
  TEST_TOTAL_QUESTIONS,
  QUESTION_TIME_LIMIT_SEC,
  type TestQuestion,
  type VocabTestReport,
} from '../engine/vocabTestEngine';
import { audioPlayer } from '../utils/audioPlayer';

interface VocabTestViewProps {
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
}

type TestStage = 'intro' | 'running' | 'report';

const TICK_MS = 100;
const QUESTION_LIMIT_MS = QUESTION_TIME_LIMIT_SEC * 1000;

export const VocabTestView: React.FC<VocabTestViewProps> = ({
  settings,
  onUpdateSettings,
}) => {
  const engineRef = useRef<VocabTestEngine | null>(null);
  const questionStartRef = useRef<number>(Date.now());

  const [stage, setStage] = useState<TestStage>('intro');
  const [starting, setStarting] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [question, setQuestion] = useState<TestQuestion | null>(null);
  const [remainingMs, setRemainingMs] = useState<number>(QUESTION_LIMIT_MS);
  const [feedback, setFeedback] = useState<{
    selectedId: string | 'unknown' | 'timeout';
    isCorrect: boolean;
  } | null>(null);
  const [report, setReport] = useState<VocabTestReport | null>(null);
  const [enqueuedCount, setEnqueuedCount] = useState<number | null>(null);

  useEffect(() => {
    return () => {
      audioPlayer.stopAll();
    };
  }, []);

  /**
   * 极速启动：仅按需加载轻量抽样池 public/data/vocab/test-pool.json（1800 词，覆盖 1~6 全难度）
   */
  const startNewTest = useCallback(async () => {
    setStarting(true);
    setLoadError(null);
    try {
      const testPool = await loadTestPool();
      if (testPool.length < 40) {
        throw new Error('测试抽样池词量不足 40 词，请重新生成词库');
      }
      const engine = new VocabTestEngine(testPool);
      engineRef.current = engine;
      const firstQ = engine.getCurrentQuestion();
      setQuestion(firstQ);
      setFeedback(null);
      setReport(null);
      setEnqueuedCount(null);
      setRemainingMs(QUESTION_LIMIT_MS);
      questionStartRef.current = Date.now();
      setStage('running');
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '加载测试抽样池失败');
    } finally {
      setStarting(false);
    }
  }, []);

  useEffect(() => {
    if (stage !== 'running' || !question) return;
    if (settings.autoPlay && !settings.muted) {
      audioPlayer.playWord(question.word.word);
    }
  }, [stage, question?.index, settings.autoPlay, settings.muted]);

  const handleAnswer = useCallback(
    (selectedId: string | 'unknown' | 'timeout') => {
      const engine = engineRef.current;
      if (!engine || feedback || stage !== 'running') return;

      const elapsedMs = Date.now() - questionStartRef.current;
      const record = engine.submitAnswer(selectedId, elapsedMs);
      if (!record) return;

      setFeedback({ selectedId, isCorrect: record.isCorrect });

      window.setTimeout(async () => {
        if (engine.isFinished()) {
          const meta = await loadVocabMeta().catch(() => null);
          const finalReport = engine.buildReport(meta);
          setReport(finalReport);
          setStage('report');
          audioPlayer.stopAll();

          const levelAccuracies: Record<number, { correct: number; total: number }> = {};
          for (let d = 1; d <= 6; d++) {
            levelAccuracies[d] = {
              correct: finalReport.levelStats[d].correct,
              total: finalReport.levelStats[d].total,
            };
          }
          await db.testLogs.add({
            testedAt: Date.now(),
            estimatedVocab: finalReport.estimatedVocab,
            correctCount: finalReport.correctCount,
            totalQuestions: finalReport.totalQuestions,
            levelAccuracies,
            wrongWordIds: finalReport.wrongWords.map((w) => w.wordId),
          });
        } else {
          setQuestion(engine.getCurrentQuestion());
          setFeedback(null);
          setRemainingMs(QUESTION_LIMIT_MS);
          questionStartRef.current = Date.now();
        }
      }, 360);
    },
    [feedback, stage]
  );

  useEffect(() => {
    if (stage !== 'running' || !question || feedback) return;
    const id = window.setInterval(() => {
      const elapsed = Date.now() - questionStartRef.current;
      const left = Math.max(0, QUESTION_LIMIT_MS - elapsed);
      setRemainingMs(left);
      if (left <= 0) {
        window.clearInterval(id);
        handleAnswer('timeout');
      }
    }, TICK_MS);
    return () => window.clearInterval(id);
  }, [stage, question?.index, feedback, handleAnswer]);

  useEffect(() => {
    if (stage !== 'running' || !question) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'r') {
        e.preventDefault();
        audioPlayer.playWord(question.word.word, true);
      } else if (!feedback && ['1', '2', '3', '4'].includes(e.key)) {
        const opt = question.options[Number(e.key) - 1];
        if (opt) {
          e.preventDefault();
          handleAnswer(opt.id);
        }
      } else if (!feedback && e.key === '0') {
        e.preventDefault();
        handleAnswer('unknown');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [stage, question, feedback, handleAnswer]);

  const handleEnqueueWrongWords = async () => {
    if (!report || report.wrongWords.length === 0) return;
    const count = await enqueueWordsToZone(
      report.wrongWords.map((w) => ({
        wordId: w.wordId,
        zone: w.zone,
        word: w.word,
        pos: w.pos,
        meaning: w.meaning,
        phoneticUS: w.phoneticUS,
        phoneticUK: w.phoneticUK,
      }))
    );
    setEnqueuedCount(count);
  };

  if (stage === 'intro') {
    return (
      <div className="max-w-2xl mx-auto py-6">
        <div className="rounded-3xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-8 shadow-sm space-y-6">
          <div className="space-y-2">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
              <Award className="w-3.5 h-3.5" /> 自适应阶梯词汇量检测
            </span>
            <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white">
              40 题快速估算你的真实词汇量
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              仅按需加载轻量 1800 词抽样池（覆盖 Lv.1~Lv.6 全难度），秒级启动。前 10 题均匀定级，后 30 题连对 2 题难度 +1，答错或选不认识难度 -1。
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
            <div className="rounded-2xl bg-paper-50 dark:bg-slate-950/70 p-4 border border-paper-200/80 dark:border-slate-800">
              <div className="font-bold text-slate-800 dark:text-slate-200">
                40 题 · 每题 6 秒
              </div>
              <div className="text-xs text-slate-500 mt-1">
                英文选中文四选一 + 完全不认识
              </div>
            </div>
            <div className="rounded-2xl bg-paper-50 dark:bg-slate-950/70 p-4 border border-paper-200/80 dark:border-slate-800">
              <div className="font-bold text-slate-800 dark:text-slate-200">
                同词性精准干扰
              </div>
              <div className="text-xs text-slate-500 mt-1">
                动态抽取同词性释义，杜绝猜题
              </div>
            </div>
            <div className="rounded-2xl bg-paper-50 dark:bg-slate-950/70 p-4 border border-paper-200/80 dark:border-slate-800">
              <div className="font-bold text-slate-800 dark:text-slate-200">
                错词一键入列
              </div>
              <div className="text-xs text-slate-500 mt-1">
                测试结束后直接导入对应备考区
              </div>
            </div>
          </div>

          {loadError && (
            <div className="rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 px-4 py-2.5 text-xs text-rose-700 dark:text-rose-300">
              {loadError}
            </div>
          )}

          <div className="flex flex-col sm:flex-row items-center justify-between gap-4 pt-2 border-t border-paper-100 dark:border-slate-800">
            <label className="inline-flex items-center gap-2.5 text-sm text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.autoPlay}
                onChange={(e) =>
                  onUpdateSettings({ autoPlay: e.target.checked })
                }
                className="w-4 h-4 rounded accent-sage-600"
              />
              出题自动播报单词读音（快捷键 R 重听）
            </label>

            <button
              disabled={starting}
              onClick={startNewTest}
              className="w-full sm:w-auto px-7 py-3 rounded-xl bg-sage-600 hover:bg-sage-500 disabled:opacity-60 text-white font-semibold shadow-sm transition-colors inline-flex items-center justify-center gap-2"
            >
              {starting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" /> 加载抽样词池...
                </>
              ) : (
                <>
                  <Play className="w-4 h-4 fill-current" /> 开始词汇量测试
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (stage === 'running' && question) {
    const timePct = Math.max(0, (remainingMs / QUESTION_LIMIT_MS) * 100);
    const isUrgent = remainingMs <= 2000;
    const qPhonetic =
      settings.accent === 'us'
        ? question.word.phoneticUS || question.word.phoneticUK
        : question.word.phoneticUK || question.word.phoneticUS;

    return (
      <div className="max-w-2xl mx-auto space-y-5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="text-sm font-mono font-bold text-slate-800 dark:text-slate-100">
              {question.index} / {TEST_TOTAL_QUESTIONS}
            </span>
            <span className="px-2.5 py-0.5 rounded-full text-xs font-medium bg-paper-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
              {question.index <= 10 ? '基准定级' : '自适应阶梯'} · 难度 Lv.
              {question.difficulty}
            </span>
          </div>

          <div className="flex items-center gap-1.5 text-sm font-mono font-semibold">
            <Timer
              className={`w-4 h-4 ${
                isUrgent ? 'text-rose-500' : 'text-sage-600 dark:text-sage-400'
              }`}
            />
            <span className={isUrgent ? 'text-rose-600 dark:text-rose-400' : ''}>
              {(remainingMs / 1000).toFixed(1)}s
            </span>
          </div>
        </div>

        <div className="h-2 w-full rounded-full bg-paper-200 dark:bg-slate-800 overflow-hidden">
          <div
            className={`h-full transition-all duration-100 ease-linear ${
              isUrgent ? 'bg-rose-500' : 'bg-sage-500'
            }`}
            style={{ width: `${timePct}%` }}
          />
        </div>

        <div className="rounded-3xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-7 sm:p-9 shadow-sm space-y-7">
          <div className="text-center space-y-3">
            <div className="inline-flex items-center gap-2 flex-wrap justify-center">
              {question.word.pos && (
                <span className="px-2 py-0.5 rounded bg-paper-100 dark:bg-slate-800 text-xs font-mono text-slate-500 dark:text-slate-400">
                  {question.word.pos}
                </span>
              )}
              <h2 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-slate-900 dark:text-white">
                {question.word.word}
              </h2>
            </div>

            <div className="flex items-center justify-center gap-2">
              <button
                onClick={() => audioPlayer.playWord(question.word.word, true)}
                className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-paper-100 dark:bg-slate-800 hover:bg-sage-50 dark:hover:bg-sage-700/30 text-sm text-slate-700 dark:text-slate-200 transition-colors"
              >
                <Volume2 className="w-4 h-4 text-sage-600 dark:text-sage-400" />
                {qPhonetic ? (
                  <span className="font-mono text-xs">{qPhonetic}</span>
                ) : (
                  <span className="text-xs">重听读音</span>
                )}
                <span className="text-[11px] text-slate-400">(R)</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {question.options.map((opt, idx) => {
              let btnStyle =
                'bg-paper-50 dark:bg-slate-950/70 border-paper-200 dark:border-slate-800 hover:border-sage-500 text-slate-800 dark:text-slate-100';

              if (feedback) {
                if (opt.isCorrect) {
                  btnStyle =
                    'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-500 text-emerald-800 dark:text-emerald-200';
                } else if (feedback.selectedId === opt.id) {
                  btnStyle =
                    'bg-rose-50 dark:bg-rose-950/60 border-rose-500 text-rose-700 dark:text-rose-300';
                } else {
                  btnStyle =
                    'bg-paper-50/50 dark:bg-slate-950/30 border-paper-200/50 dark:border-slate-800/50 text-slate-400';
                }
              }

              return (
                <button
                  key={opt.id}
                  disabled={Boolean(feedback)}
                  onClick={() => handleAnswer(opt.id)}
                  className={`text-left px-4 py-4 rounded-2xl border font-medium transition-all flex items-center gap-3 ${btnStyle}`}
                >
                  <span className="w-6 h-6 rounded-lg bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-700 text-xs font-mono flex items-center justify-center shrink-0">
                    {idx + 1}
                  </span>
                  <span className="text-sm sm:text-base">{opt.meaning}</span>
                </button>
              );
            })}
          </div>

          <button
            disabled={Boolean(feedback)}
            onClick={() => handleAnswer('unknown')}
            className="w-full py-3 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 text-sm font-medium text-slate-500 dark:text-slate-400 hover:border-rose-400 hover:text-rose-600 dark:hover:text-rose-400 transition-colors"
          >
            完全不认识（快捷键 0）
          </button>
        </div>
      </div>
    );
  }

  if (stage === 'report' && report) {
    return (
      <div className="space-y-6">
        <section className="rounded-3xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-6 sm:p-8 shadow-sm">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-6">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-sage-600 dark:text-sage-400 uppercase tracking-wider">
                  估算词汇量报告
                </span>
                <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-sage-50 text-sage-700 dark:bg-sage-900/50 dark:text-sage-300">
                  {report.levelLabel}
                </span>
              </div>
              <div className="flex items-baseline gap-3 flex-wrap">
                <span className="text-5xl font-extrabold font-mono text-slate-900 dark:text-white">
                  {report.estimatedVocab.toLocaleString()}
                </span>
                <span className="text-sm text-slate-500 dark:text-slate-400">
                  词（正确 {report.correctCount}/{report.totalQuestions}，正确率{' '}
                  {report.accuracyPercent}%）
                </span>
              </div>
            </div>

            <button
              onClick={startNewTest}
              className="px-5 py-2.5 rounded-xl border border-paper-200 dark:border-slate-700 text-sm font-semibold text-slate-700 dark:text-slate-200 hover:border-sage-500 transition-colors inline-flex items-center gap-2 self-start md:self-center"
            >
              <RotateCcw className="w-4 h-4" /> 重新测试
            </button>
          </div>

          <div className="mt-8 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {report.zoneCoverages.map((cov) => (
              <div
                key={cov.zone}
                className="rounded-2xl bg-paper-50 dark:bg-slate-950/70 border border-paper-200/80 dark:border-slate-800 p-4 space-y-2"
              >
                <div className="flex items-center justify-between text-sm">
                  <span className="font-semibold text-slate-800 dark:text-slate-200">
                    {cov.zoneName}
                  </span>
                  <span className="font-mono font-bold text-sage-600 dark:text-sage-400">
                    {cov.coveragePercent}%
                  </span>
                </div>
                <div className="h-2 rounded-full bg-paper-200 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-sage-500 transition-all duration-500"
                    style={{ width: `${cov.coveragePercent}%` }}
                  />
                </div>
                <div className="text-[11px] text-slate-400">
                  本区词库实录 {cov.targetVocab.toLocaleString()} 词
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-3xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-6 sm:p-8 shadow-sm space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <AlertCircle className="w-5 h-5 text-rose-500" />
                本次答错 / 不认识单词（{report.wrongWords.length} 个）
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                点击小喇叭随时点读，支持一键导入各自对应的备考区待复习生词队列。
              </p>
            </div>

            {report.wrongWords.length > 0 && (
              <button
                onClick={handleEnqueueWrongWords}
                disabled={enqueuedCount !== null}
                className={`px-4 py-2.5 rounded-xl text-sm font-semibold inline-flex items-center gap-2 transition-colors shrink-0 ${
                  enqueuedCount !== null
                    ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                    : 'bg-sage-600 hover:bg-sage-500 text-white shadow-sm'
                }`}
              >
                {enqueuedCount !== null ? (
                  <>
                    <CheckCircle2 className="w-4 h-4" /> 已加入 {enqueuedCount} 词至对应备考区
                  </>
                ) : (
                  <>
                    <PlusCircle className="w-4 h-4" /> 一键加入对应备考区生词队列
                  </>
                )}
              </button>
            )}
          </div>

          {report.wrongWords.length === 0 ? (
            <div className="py-10 text-center text-sm text-sage-600 dark:text-sage-400">
              太棒了！本次测试 40 题全部答对，没有遗漏单词。
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {report.wrongWords.map((w) => {
                const ph =
                  settings.accent === 'us'
                    ? w.phoneticUS || w.phoneticUK
                    : w.phoneticUK || w.phoneticUS;
                return (
                  <div
                    key={w.wordId}
                    className="rounded-2xl bg-paper-50 dark:bg-slate-950/70 border border-paper-200/80 dark:border-slate-800 p-4 flex items-start justify-between gap-3"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-slate-900 dark:text-white">
                          {w.word}
                        </span>
                        {ph && (
                          <span className="text-xs font-mono text-slate-400">
                            {ph}
                          </span>
                        )}
                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-paper-200/70 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                          {getZoneMeta(w.zone).shortName}
                        </span>
                      </div>
                      <div className="text-sm text-slate-700 dark:text-slate-300">
                        {w.pos && (
                          <span className="font-mono text-xs text-sage-600 dark:text-sage-400 mr-1.5">
                            {w.pos}
                          </span>
                        )}
                        {w.meaning}
                      </div>
                    </div>

                    <button
                      onClick={() => audioPlayer.playWord(w.word, true)}
                      title="点读发音"
                      className="p-2 rounded-xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 text-sage-600 dark:text-sage-400 hover:border-sage-500 transition-colors shrink-0"
                    >
                      <Volume2 className="w-4 h-4" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    );
  }

  return null;
};

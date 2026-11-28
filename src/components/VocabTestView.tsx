import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  Volume2,
  Play,
  RotateCcw,
  PlusCircle,
  CheckCircle2,
  AlertCircle,
  Timer,
  Loader2,
  ShieldCheck,
  ArrowRight,
  ArrowLeft,
} from 'lucide-react';
import type { AppSettings } from '../types/vocab';
import { getZoneMeta, loadTestPool, loadVocabMeta } from '../data/vocabRegistry';
import { db, enqueueWordsToZone, recordTestWrongWords } from '../db/database';
import {
  VocabTestEngine,
  STAGE_CONFIGS,
  QUESTIONS_PER_STAGE,
  TEST_TOTAL_QUESTIONS,
  type StageSummary,
  type TestQuestion,
  type TestStageNumber,
  type VocabTestReport,
} from '../engine/vocabTestEngine';
import { audioPlayer } from '../utils/audioPlayer';

interface VocabTestViewProps {
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onImmersiveChange?: (immersive: boolean) => void;
}

type TestStage = 'intro' | 'running' | 'stage_break' | 'report';

const TICK_MS = 100;

export const VocabTestView: React.FC<VocabTestViewProps> = ({
  settings,
  onUpdateSettings,
  onImmersiveChange,
}) => {
  const engineRef = useRef<VocabTestEngine | null>(null);
  const questionStartRef = useRef<number>(Date.now());

  const [stage, setStage] = useState<TestStage>('intro');
  const [starting, setStarting] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [question, setQuestion] = useState<TestQuestion | null>(null);
  const [remainingMs, setRemainingMs] = useState<number>(6000);
  const [completedStageSummary, setCompletedStageSummary] = useState<StageSummary | null>(
    null
  );
  const [feedback, setFeedback] = useState<{
    selectedId: string | 'unknown' | 'timeout';
    isCorrect: boolean;
  } | null>(null);
  const [report, setReport] = useState<VocabTestReport | null>(null);
  const [enqueuedCount, setEnqueuedCount] = useState<number | null>(null);

  useEffect(() => {
    onImmersiveChange?.(stage === 'running' || stage === 'stage_break');
  }, [stage, onImmersiveChange]);

  useEffect(() => {
    return () => {
      audioPlayer.stopAll();
      onImmersiveChange?.(false);
    };
  }, [onImmersiveChange]);

  const startNewTest = useCallback(async () => {
    setStarting(true);
    setLoadError(null);
    try {
      const testPool = await loadTestPool();
      if (testPool.length < TEST_TOTAL_QUESTIONS) {
        throw new Error(`测试抽样池词量不足 ${TEST_TOTAL_QUESTIONS} 词，请重新生成词库`);
      }
      const engine = new VocabTestEngine(testPool);
      engineRef.current = engine;
      const firstQ = engine.getCurrentQuestion();
      setQuestion(firstQ);
      setCompletedStageSummary(null);
      setFeedback(null);
      setReport(null);
      setEnqueuedCount(null);
      setRemainingMs((firstQ?.timeLimitSec ?? 6) * 1000);
      questionStartRef.current = Date.now();
      setStage('running');
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '加载测试抽样池失败');
    } finally {
      setStarting(false);
    }
  }, []);

  const proceedToNextStage = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const nextQ = engine.getCurrentQuestion();
    setQuestion(nextQ);
    setCompletedStageSummary(null);
    setFeedback(null);
    setRemainingMs((nextQ?.timeLimitSec ?? 6) * 1000);
    questionStartRef.current = Date.now();
    setStage('running');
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
      const result = engine.submitAnswer(selectedId, elapsedMs);
      if (!result) return;

      setFeedback({ selectedId, isCorrect: result.record.isCorrect });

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

          // 自动保存完整测评报告（供统计页点击「估算词汇量」回看）+ 将本次测试错词自动收录进测试错词本
          await Promise.all([
            db.testLogs.add({
              testedAt: Date.now(),
              estimatedVocab: finalReport.estimatedVocab,
              levelLabel: finalReport.levelLabel,
              confidenceLabel: finalReport.confidenceLabel,
              guessingPenaltyNote: finalReport.guessingPenaltyNote,
              correctCount: finalReport.correctCount,
              totalQuestions: finalReport.totalQuestions,
              levelAccuracies,
              stageSummaries: finalReport.stageSummaries.map((s) => ({
                stage: s.stage,
                name: s.name,
                total: s.total,
                correct: s.correct,
                accuracyPercent: s.accuracyPercent,
                avgElapsedSec: s.avgElapsedSec,
              })),
              zoneCoverages: finalReport.zoneCoverages,
              wrongWordIds: finalReport.wrongWords.map((w) => w.wordId),
              wrongWords: finalReport.wrongWords.map((w) => ({
                wordId: w.wordId,
                zone: w.zone,
                word: w.word,
                pos: w.pos,
                meaning: w.meaning,
                phoneticUS: w.phoneticUS,
                phoneticUK: w.phoneticUK,
              })),
            }),
            recordTestWrongWords(
              finalReport.wrongWords.map((w) => ({
                wordId: w.wordId,
                zone: w.zone,
                word: w.word,
                pos: w.pos,
                meaning: w.meaning,
                phoneticUS: w.phoneticUS,
                phoneticUK: w.phoneticUK,
              })),
              false
            ),
          ]);
        } else if (result.stageJustCompleted) {
          audioPlayer.stopAll();
          setCompletedStageSummary(engine.getStageSummary(result.stageJustCompleted));
          setFeedback(null);
          setStage('stage_break');
        } else {
          const nextQ = engine.getCurrentQuestion();
          setQuestion(nextQ);
          setFeedback(null);
          setRemainingMs((nextQ?.timeLimitSec ?? 6) * 1000);
          questionStartRef.current = Date.now();
        }
      }, 340);
    },
    [feedback, stage]
  );

  useEffect(() => {
    if (stage !== 'running' || !question || feedback) return;
    const limitMs = question.timeLimitSec * 1000;
    const id = window.setInterval(() => {
      const elapsed = Date.now() - questionStartRef.current;
      const left = Math.max(0, limitMs - elapsed);
      setRemainingMs(left);
      if (left <= 0) {
        window.clearInterval(id);
        handleAnswer('timeout');
      }
    }, TICK_MS);
    return () => window.clearInterval(id);
  }, [stage, question?.index, feedback, handleAnswer]);

  useEffect(() => {
    if (stage === 'stage_break') {
      const onEnter = (e: KeyboardEvent) => {
        if (e.code === 'Enter' || e.code === 'Space') {
          e.preventDefault();
          proceedToNextStage();
        }
      };
      window.addEventListener('keydown', onEnter);
      return () => window.removeEventListener('keydown', onEnter);
    }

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
  }, [stage, question, feedback, handleAnswer, proceedToNextStage]);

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

  // -------------------- 阶段 1：全屏自适应测评首页（占满屏幕，无底部空洞） --------------------
  if (stage === 'intro') {
    return (
      <div className="max-w-lg mx-auto min-h-[calc(100dvh-5.75rem)] flex flex-col justify-between gap-3.5">
        {/* 顶部主视觉横幅 */}
        <section className="rounded-3xl bg-gradient-to-br from-sage-600 to-sage-700 dark:from-sage-700 dark:to-slate-900 text-white p-5 shadow-sm space-y-3">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-white/15 text-sage-50">
            <ShieldCheck className="w-3.5 h-3.5" /> 三关防虚高自适应测评
          </span>
          <h1 className="text-2xl font-extrabold tracking-tight">
            三关 × 20 词 · 测出真实词汇量
          </h1>
          <p className="text-xs text-sage-100/90 leading-relaxed">
            共 {TEST_TOTAL_QUESTIONS} 题，内置四选一盲猜折减与第三关复核校准；不认识请直接点「完全不认识」，测试错词会自动收录至统计页错词本。
          </p>
        </section>

        {/* 中部三关递进卡片 */}
        <section className="flex-1 flex flex-col justify-center gap-3">
          {STAGE_CONFIGS.map((cfg) => (
            <div
              key={cfg.stage}
              className="rounded-2xl bg-white dark:bg-slate-900 px-4 py-3.5 border border-paper-200/90 dark:border-slate-800 shadow-sm flex items-start justify-between gap-3"
            >
              <div className="min-w-0 space-y-1">
                <div className="text-sm font-bold text-slate-900 dark:text-white">
                  {cfg.name}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  {cfg.description}
                </div>
              </div>
              <span className="px-2 py-1 rounded-lg bg-sage-50 dark:bg-sage-900/50 text-[11px] font-mono text-sage-700 dark:text-sage-300 font-semibold shrink-0">
                {cfg.questionCount}题·{cfg.timeLimitSec}s
              </span>
            </div>
          ))}
        </section>

        {/* 底部操作区：贴合大拇指热区 */}
        <section className="space-y-3 pb-1">
          {loadError && (
            <div className="rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              {loadError}
            </div>
          )}

          <label className="flex items-center justify-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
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
            className="w-full py-3.5 rounded-2xl bg-sage-600 hover:bg-sage-500 active:scale-[0.99] disabled:opacity-60 text-white text-base font-semibold shadow-sm transition-all inline-flex items-center justify-center gap-2"
          >
            {starting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" /> 加载抽样词池...
              </>
            ) : (
              <>
                <Play className="w-4 h-4 fill-current" /> 开始第一关测试
              </>
            )}
          </button>
        </section>
      </div>
    );
  }

  // -------------------- 阶段 2：关间小结过渡页 --------------------
  if (stage === 'stage_break' && completedStageSummary) {
    const nextStageNum = (completedStageSummary.stage + 1) as TestStageNumber;
    const nextCfg = STAGE_CONFIGS[nextStageNum - 1];

    return (
      <div className="max-w-lg mx-auto py-8">
        <div className="rounded-3xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-7 shadow-sm text-center space-y-5">
          <div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full text-xs font-semibold bg-sage-50 text-sage-700 dark:bg-sage-900/50 dark:text-sage-300">
            <CheckCircle2 className="w-4 h-4" /> {completedStageSummary.name}已完成
          </div>

          <div className="space-y-1.5">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white">
              准备进入 {nextCfg.name}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {nextCfg.description}（{nextCfg.questionCount} 题 · 每题 {nextCfg.timeLimitSec} 秒）
            </p>
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <div className="rounded-2xl bg-paper-50 dark:bg-slate-950/70 p-3.5 border border-paper-200/80 dark:border-slate-800">
              <div className="text-[11px] text-slate-500">本关答对</div>
              <div className="text-xl font-bold font-mono text-sage-600 dark:text-sage-400 mt-0.5">
                {completedStageSummary.correct}/{completedStageSummary.total}
              </div>
            </div>
            <div className="rounded-2xl bg-paper-50 dark:bg-slate-950/70 p-3.5 border border-paper-200/80 dark:border-slate-800">
              <div className="text-[11px] text-slate-500">锁定难度</div>
              <div className="text-xl font-bold font-mono text-slate-900 dark:text-white mt-0.5">
                Lv.{completedStageSummary.focusDifficulty}
              </div>
            </div>
            <div className="rounded-2xl bg-paper-50 dark:bg-slate-950/70 p-3.5 border border-paper-200/80 dark:border-slate-800">
              <div className="text-[11px] text-slate-500">平均用时</div>
              <div className="text-xl font-bold font-mono text-slate-900 dark:text-white mt-0.5">
                {completedStageSummary.avgElapsedSec}s
              </div>
            </div>
          </div>

          <button
            onClick={proceedToNextStage}
            className="w-full py-3.5 px-5 rounded-2xl bg-sage-600 hover:bg-sage-500 text-white font-semibold shadow-sm transition-colors inline-flex items-center justify-center gap-2"
          >
            进入 {nextCfg.shortName}
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  }

  // -------------------- 阶段 3：答题进行中 --------------------
  if (stage === 'running' && question) {
    const limitMs = question.timeLimitSec * 1000;
    const timePct = Math.max(0, (remainingMs / limitMs) * 100);
    const isUrgent = remainingMs <= 1800;
    const stageCfg = STAGE_CONFIGS[question.stage - 1];
    const qPhonetic =
      settings.accent === 'us'
        ? question.word.phoneticUS || question.word.phoneticUK
        : question.word.phoneticUK || question.word.phoneticUS;

    return (
      <div className="max-w-lg mx-auto space-y-4">
        <div className="grid grid-cols-3 gap-2">
          {STAGE_CONFIGS.map((cfg) => {
            const done = question.stage > cfg.stage;
            const active = question.stage === cfg.stage;
            return (
              <div
                key={cfg.stage}
                className={`rounded-xl px-2.5 py-1.5 border text-xs flex items-center justify-between transition-colors ${
                  active
                    ? 'border-sage-500 bg-sage-50/70 dark:bg-sage-900/30 text-sage-800 dark:text-sage-200 font-semibold'
                    : done
                    ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50/50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300'
                    : 'border-paper-200 dark:border-slate-800 bg-white/60 dark:bg-slate-900/60 text-slate-400'
                }`}
              >
                <span className="truncate">{cfg.shortName}</span>
                <span className="font-mono text-[11px] shrink-0">
                  {done
                    ? '✓'
                    : active
                    ? `${question.stageIndex}/${QUESTIONS_PER_STAGE}`
                    : `${cfg.timeLimitSec}s`}
                </span>
              </div>
            );
          })}
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => {
                audioPlayer.stopAll();
                setStage('intro');
              }}
              className="p-1.5 -ml-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white"
              title="退出测试"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <span className="text-sm font-mono font-bold text-slate-800 dark:text-slate-100">
              {question.index}/{TEST_TOTAL_QUESTIONS}
            </span>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-paper-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
              {stageCfg.shortName} · Lv.{question.difficulty}
            </span>
          </div>

          <div className="flex items-center gap-1 text-sm font-mono font-semibold">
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

        <div className="h-1.5 w-full rounded-full bg-paper-200 dark:bg-slate-800 overflow-hidden">
          <div
            className={`h-full transition-all duration-100 ease-linear ${
              isUrgent ? 'bg-rose-500' : 'bg-sage-500'
            }`}
            style={{ width: `${timePct}%` }}
          />
        </div>

        <div className="rounded-3xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-5 sm:p-7 shadow-sm space-y-5">
          <div className="text-center space-y-2.5">
            <div className="inline-flex items-center gap-2 flex-wrap justify-center">
              {question.word.pos && (
                <span className="px-2 py-0.5 rounded bg-paper-100 dark:bg-slate-800 text-xs font-mono text-slate-500 dark:text-slate-400">
                  {question.word.pos}
                </span>
              )}
              <h2 className="text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white">
                {question.word.word}
              </h2>
            </div>

            <div className="flex items-center justify-center">
              <button
                onClick={() => audioPlayer.playWord(question.word.word, true)}
                className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-paper-100 dark:bg-slate-800 text-xs text-slate-700 dark:text-slate-200"
              >
                <Volume2 className="w-3.5 h-3.5 text-sage-600 dark:text-sage-400" />
                {qPhonetic ? (
                  <span className="font-mono">{qPhonetic}</span>
                ) : (
                  <span>重听读音</span>
                )}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2.5">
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
                  className={`text-left px-4 py-3.5 rounded-2xl border font-medium transition-all flex items-center gap-3 ${btnStyle}`}
                >
                  <span className="w-6 h-6 rounded-lg bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-700 text-xs font-mono flex items-center justify-center shrink-0">
                    {idx + 1}
                  </span>
                  <span className="text-sm">{opt.meaning}</span>
                </button>
              );
            })}
          </div>

          <button
            disabled={Boolean(feedback)}
            onClick={() => handleAnswer('unknown')}
            className="w-full py-2.5 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-500 dark:text-slate-400 hover:border-rose-400 hover:text-rose-600"
          >
            完全不认识（不扣盲猜分）
          </button>
        </div>
      </div>
    );
  }

  // -------------------- 阶段 4：三关防虚高词汇量报告页 --------------------
  if (stage === 'report' && report) {
    const confidenceStyle =
      report.confidenceLabel === '高可信'
        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
        : report.confidenceLabel === '较可信'
        ? 'bg-sky-50 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300'
        : 'bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300';

    return (
      <div className="max-w-lg mx-auto space-y-4">
        <section className="rounded-3xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-5 shadow-sm space-y-5">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[11px] font-semibold text-sage-600 dark:text-sage-400">
                  三关严谨词汇量报告
                </span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-sage-50 text-sage-700 dark:bg-sage-900/50 dark:text-sage-300">
                  {report.levelLabel}
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${confidenceStyle}`}
                >
                  {report.confidenceLabel}
                </span>
              </div>
              <div className="flex items-baseline gap-2">
                <span className="text-4xl font-extrabold font-mono text-slate-900 dark:text-white">
                  {report.estimatedVocab.toLocaleString()}
                </span>
                <span className="text-xs text-slate-500">
                  词（答对 {report.correctCount}/{report.totalQuestions}）
                </span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {report.guessingPenaltyNote}
              </p>
            </div>

            <button
              onClick={startNewTest}
              className="p-2.5 rounded-xl border border-paper-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 shrink-0"
              title="重新测试"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-3 gap-2">
            {report.stageSummaries.map((st) => (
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

          <div className="grid grid-cols-2 gap-2.5">
            {report.zoneCoverages.map((cov) => (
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
        </section>

        <section className="rounded-3xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-5 shadow-sm space-y-4">
          <div className="space-y-2">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
              <AlertCircle className="w-4 h-4 text-rose-500" />
              本次测试错词（{report.wrongWords.length} 个 · 已自动同步至统计错词本）
            </h2>
            {report.wrongWords.length > 0 && (
              <button
                onClick={handleEnqueueWrongWords}
                disabled={enqueuedCount !== null}
                className={`w-full py-2.5 px-4 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 ${
                  enqueuedCount !== null
                    ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                    : 'bg-sage-600 hover:bg-sage-500 text-white'
                }`}
              >
                {enqueuedCount !== null ? (
                  <>
                    <CheckCircle2 className="w-4 h-4" /> 已全部提前加入对应备考区队列
                  </>
                ) : (
                  <>
                    <PlusCircle className="w-4 h-4" /> 一键提前加入对应备考区背诵队列
                  </>
                )}
              </button>
            )}
          </div>

          {report.wrongWords.length > 0 && (
            <div className="divide-y divide-paper-100 dark:divide-slate-800">
              {report.wrongWords.map((w) => (
                <div key={w.wordId} className="py-2.5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-bold text-sm text-slate-900 dark:text-white">
                        {w.word}
                      </span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-paper-100 dark:bg-slate-800 text-slate-500">
                        {getZoneMeta(w.zone).shortName}
                      </span>
                    </div>
                    <div className="text-xs text-slate-600 dark:text-slate-300 truncate">
                      {w.pos && <span className="font-mono text-sage-600 mr-1">{w.pos}</span>}
                      {w.meaning}
                    </div>
                  </div>
                  <button
                    onClick={() => audioPlayer.playWord(w.word, true)}
                    className="p-2 rounded-xl border border-paper-200 dark:border-slate-800 text-sage-600 dark:text-sage-400 shrink-0"
                  >
                    <Volume2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    );
  }

  return null;
};

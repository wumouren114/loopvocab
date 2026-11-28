import React, { useEffect, useRef, useState, useCallback } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowLeft,
  Clock,
  Volume2,
  Pause,
  Play,
  RotateCcw,
  CheckCircle2,
  Sparkles,
  Keyboard,
  Loader2,
  AlertCircle,
} from 'lucide-react';
import type { AppSettings, RatingType, ZoneId } from '../types/vocab';
import { getZoneMeta, loadZoneWords } from '../data/vocabRegistry';
import { db } from '../db/database';
import {
  LoopScheduler,
  PHASE_META_MAP,
  computeNextWordProgress,
  type LoopSessionSnapshot,
} from '../engine/loopScheduler';
import { audioPlayer, type AudioPlaybackState } from '../utils/audioPlayer';

interface StudySessionProps {
  zone: ZoneId;
  settings: AppSettings;
  onExit: () => void;
}

const SESSION_DURATION_SEC = 20 * 60;

function formatTimer(sec: number): string {
  const safe = Math.max(0, sec);
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

const TIER_LABEL: Record<string, string> = {
  local: '本地AI',
  youdao: '在线高清',
  tts: '浏览器TTS',
};

export const StudySession: React.FC<StudySessionProps> = ({
  zone,
  settings,
  onExit,
}) => {
  const schedulerRef = useRef<LoopScheduler | null>(null);
  const sessionStartedAtRef = useRef<number>(Date.now());
  const loggedCompletionRef = useRef<boolean>(false);

  const customZones = useLiveQuery(() => db.customZones.toArray(), []) ?? [];

  const [snapshot, setSnapshot] = useState<LoopSessionSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [sessionRun, setSessionRun] = useState(0);
  const [remainingSec, setRemainingSec] = useState(SESSION_DURATION_SEC);
  const [timerPaused, setTimerPaused] = useState(false);
  const [audioState, setAudioState] = useState<AudioPlaybackState>(
    audioPlayer.getState()
  );

  useEffect(() => {
    const unsub = audioPlayer.subscribe(setAudioState);
    return () => {
      unsub();
      audioPlayer.stopAll();
    };
  }, []);

  // 按需懒加载该学习区全量词库（自动走内存缓存）并初始化大循环调度器
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setSnapshot(null);

    (async () => {
      try {
        const [zoneWords, progressList] = await Promise.all([
          loadZoneWords(zone),
          db.wordProgress.where('zone').equals(zone).toArray(),
        ]);
        if (cancelled) return;
        if (zoneWords.length === 0) {
          setLoadError('该学习区暂无可用词条');
          setLoading(false);
          return;
        }
        const progressMap = new Map(progressList.map((p) => [p.wordId, p]));
        const scheduler = new LoopScheduler(
          zone,
          zoneWords,
          progressMap,
          settings.sessionTarget
        );
        schedulerRef.current = scheduler;
        sessionStartedAtRef.current = Date.now();
        loggedCompletionRef.current = false;
        setSnapshot(scheduler.getSnapshot());
        setRevealed(false);
        setRemainingSec(SESSION_DURATION_SEC);
        setTimerPaused(false);
        setLoading(false);
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : '词库加载失败');
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [zone, settings.sessionTarget, sessionRun]);

  useEffect(() => {
    if (timerPaused || !snapshot || snapshot.phase === 'completed') return;
    const id = window.setInterval(() => {
      setRemainingSec((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(id);
  }, [timerPaused, snapshot?.phase]);

  const currentWord = snapshot?.currentWord ?? null;

  useEffect(() => {
    if (!currentWord) return;
    const upcoming = schedulerRef.current?.peekUpcomingWords(2) ?? [];
    if (upcoming.length > 0) {
      audioPlayer.preloadWords(upcoming.map((w) => w.word));
    }
    if (settings.autoPlay && !settings.muted) {
      audioPlayer.playWord(currentWord.word);
    }
  }, [
    currentWord?.wordId,
    snapshot?.stats.known,
    snapshot?.stats.fuzzy,
    snapshot?.stats.unknown,
    settings.autoPlay,
    settings.muted,
  ]);

  useEffect(() => {
    if (!snapshot || snapshot.phase !== 'completed' || loggedCompletionRef.current) {
      return;
    }
    loggedCompletionRef.current = true;
    const now = Date.now();
    const durationSec = Math.max(
      1,
      Math.round((now - sessionStartedAtRef.current) / 1000)
    );
    db.studyLogs.add({
      zone,
      startedAt: sessionStartedAtRef.current,
      completedAt: now,
      durationSec,
      wordsStudied: snapshot.coveredUniqueCount,
      unknownCount: snapshot.stats.unknown,
      fuzzyCount: snapshot.stats.fuzzy,
      knownCount: snapshot.stats.known,
    });
  }, [snapshot, zone]);

  const handleRate = useCallback(
    async (rating: RatingType) => {
      const scheduler = schedulerRef.current;
      if (!scheduler) return;
      const ratedWord = scheduler.submitRating(rating);
      if (!ratedWord) return;

      const prev = await db.wordProgress.get(ratedWord.wordId);
      const nextProgress = computeNextWordProgress(prev, ratedWord, zone, rating);
      await db.wordProgress.put(nextProgress);

      setRevealed(false);
      setSnapshot(scheduler.getSnapshot());
    },
    [zone]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      if (!snapshot || snapshot.phase === 'completed' || !currentWord) return;

      if (e.code === 'Space') {
        e.preventDefault();
        setRevealed((v) => !v);
      } else if (e.key === '1') {
        e.preventDefault();
        handleRate('unknown');
      } else if (e.key === '2') {
        e.preventDefault();
        handleRate('fuzzy');
      } else if (e.key === '3') {
        e.preventDefault();
        handleRate('known');
      } else if (e.key.toLowerCase() === 'r') {
        e.preventDefault();
        audioPlayer.playWord(currentWord.word, true);
      } else if (e.key.toLowerCase() === 's' && currentWord.example.trim()) {
        e.preventDefault();
        setRevealed(true);
        audioPlayer.playSentence(currentWord.example, true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [snapshot, currentWord, handleRate]);

  const zoneMeta = getZoneMeta(zone, customZones);

  // 按需懒加载骨架屏
  if (loading) {
    return (
      <div className="max-w-2xl mx-auto space-y-5">
        <div className="flex items-center justify-between">
          <button
            onClick={onExit}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 dark:text-slate-400"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{zoneMeta.shortName}</span>
          </button>
          <span className="inline-flex items-center gap-2 text-xs text-sage-600 dark:text-sage-400 font-medium">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            正在按需加载 {zoneMeta.name} 词库...
          </span>
        </div>

        <div className="rounded-3xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-10 min-h-[340px] flex flex-col items-center justify-center gap-5 animate-pulse">
          <div className="h-10 w-52 rounded-xl bg-paper-200 dark:bg-slate-800" />
          <div className="h-8 w-36 rounded-full bg-paper-100 dark:bg-slate-800/80" />
          <div className="h-4 w-64 rounded bg-paper-100 dark:bg-slate-800/60 mt-4" />
        </div>
      </div>
    );
  }

  if (loadError || !snapshot) {
    return (
      <div className="max-w-xl mx-auto py-12">
        <div className="rounded-3xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-8 text-center space-y-4">
          <AlertCircle className="w-10 h-10 text-rose-500 mx-auto" />
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">
            无法启动学习会话
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {loadError ?? '未知错误'}
          </p>
          <div className="flex justify-center gap-3 pt-2">
            <button
              onClick={onExit}
              className="px-4 py-2 rounded-xl border border-paper-200 dark:border-slate-700 text-sm font-medium"
            >
              返回学习区
            </button>
            <button
              onClick={() => setSessionRun((n) => n + 1)}
              className="px-4 py-2 rounded-xl bg-sage-600 text-white text-sm font-semibold"
            >
              重试加载
            </button>
          </div>
        </div>
      </div>
    );
  }

  const phaseMeta = PHASE_META_MAP[snapshot.phase];

  if (snapshot.phase === 'completed') {
    const usedSec = SESSION_DURATION_SEC - remainingSec;
    return (
      <div className="max-w-xl mx-auto py-8">
        <div className="rounded-3xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-8 shadow-sm text-center space-y-6">
          <div className="w-16 h-16 mx-auto rounded-2xl bg-sage-100 dark:bg-sage-700/30 text-sage-600 dark:text-sage-300 flex items-center justify-center">
            <CheckCircle2 className="w-9 h-9" />
          </div>
          <div className="space-y-2">
            <h2 className="text-2xl font-bold text-slate-900 dark:text-white">
              {zoneMeta.name} · 大循环已清零！
            </h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              所有模糊与不认识单词均已连续答对 2 次，学习状态已自动同步至 IndexedDB。
            </p>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-2xl bg-paper-50 dark:bg-slate-950 p-4 border border-paper-200/70 dark:border-slate-800">
              <div className="text-xs text-slate-500">本轮覆盖</div>
              <div className="text-2xl font-bold text-slate-900 dark:text-white font-mono mt-1">
                {snapshot.coveredUniqueCount}
              </div>
            </div>
            <div className="rounded-2xl bg-paper-50 dark:bg-slate-950 p-4 border border-paper-200/70 dark:border-slate-800">
              <div className="text-xs text-slate-500">清零不熟词</div>
              <div className="text-2xl font-bold text-sage-600 dark:text-sage-400 font-mono mt-1">
                {snapshot.weakTotalCount}
              </div>
            </div>
            <div className="rounded-2xl bg-paper-50 dark:bg-slate-950 p-4 border border-paper-200/70 dark:border-slate-800">
              <div className="text-xs text-slate-500">实际用时</div>
              <div className="text-2xl font-bold text-slate-900 dark:text-white font-mono mt-1">
                {formatTimer(usedSec)}
              </div>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-3 pt-2">
            <button
              onClick={onExit}
              className="flex-1 py-3 px-4 rounded-xl border border-paper-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium hover:bg-paper-100 dark:hover:bg-slate-800 transition-colors"
            >
              返回学习区
            </button>
            <button
              onClick={() => setSessionRun((n) => n + 1)}
              className="flex-1 py-3 px-4 rounded-xl bg-sage-600 hover:bg-sage-500 text-white font-semibold transition-colors inline-flex items-center justify-center gap-2"
            >
              <RotateCcw className="w-4 h-4" /> 再来一轮
            </button>
          </div>
        </div>
      </div>
    );
  }

  const isPlayingCurrentWord =
    audioState.isPlaying &&
    currentWord &&
    audioState.playingText === currentWord.word;
  const isPlayingCurrentSentence =
    audioState.isPlaying &&
    currentWord &&
    Boolean(currentWord.example) &&
    audioState.playingText === currentWord.example;

  const activePhonetic = currentWord
    ? settings.accent === 'us'
      ? currentWord.phoneticUS || currentWord.phoneticUK
      : currentWord.phoneticUK || currentWord.phoneticUS
    : '';

  const hasExample = Boolean(currentWord?.example && currentWord.example.trim());

  const progressPercent =
    snapshot.sessionTotalWords > 0
      ? Math.min(
          100,
          Math.round((snapshot.coveredUniqueCount / snapshot.sessionTotalWords) * 100)
        )
      : 0;

  return (
    <div className="max-w-2xl mx-auto space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          onClick={onExit}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>{zoneMeta.shortName}</span>
        </button>

        <div
          className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-xs font-semibold ${phaseMeta.badgeClass}`}
          title={phaseMeta.description}
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span>{phaseMeta.label}</span>
          {snapshot.phase !== 'final_clearance' ? (
            <span className="opacity-75 font-mono">
              第 {snapshot.batchIndex}/{snapshot.totalBatches} 组
            </span>
          ) : (
            <span className="opacity-75 font-mono">
              已清零 {snapshot.clearedWeakCount}/{snapshot.weakTotalCount}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 rounded-full px-3 py-1">
          <Clock
            className={`w-3.5 h-3.5 ${
              remainingSec <= 120
                ? 'text-rose-500 animate-pulse'
                : 'text-sage-600 dark:text-sage-400'
            }`}
          />
          <span className="text-sm font-mono font-semibold text-slate-800 dark:text-slate-200">
            {formatTimer(remainingSec)}
          </span>
          <button
            onClick={() => setTimerPaused((p) => !p)}
            title={timerPaused ? '继续计时' : '暂停计时'}
            className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          >
            {timerPaused ? (
              <Play className="w-3.5 h-3.5" />
            ) : (
              <Pause className="w-3.5 h-3.5" />
            )}
          </button>
        </div>
      </div>

      <div className="space-y-1">
        <div className="h-1.5 w-full rounded-full bg-paper-200 dark:bg-slate-800 overflow-hidden">
          <div
            className="h-full rounded-full bg-sage-500 transition-all duration-300"
            style={{ width: `${progressPercent}%` }}
          />
        </div>
        <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
          <span>
            已初筛 {snapshot.coveredUniqueCount}/{snapshot.sessionTotalWords} 词
          </span>
          <span>当前子队列剩余 {snapshot.activeQueueLength} 项</span>
        </div>
      </div>

      {currentWord && (
        <div
          onClick={() => setRevealed((v) => !v)}
          className="cursor-pointer select-none rounded-3xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 shadow-sm hover:border-sage-400/70 transition-all p-7 sm:p-10 min-h-[340px] flex flex-col justify-between"
        >
          <div className="flex items-center justify-between text-xs text-slate-400 dark:text-slate-500">
            <span className="font-mono">难度 Lv.{currentWord.difficulty}</span>
            {snapshot.phase === 'final_clearance' && (
              <span className="px-2.5 py-0.5 rounded-full bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-300 font-medium">
                清零连对：{snapshot.currentStreakInClearance} / 2
              </span>
            )}
            <span>{revealed ? '点击隐藏释义' : '按 Space 或点击展开释义'}</span>
          </div>

          <div className="py-6 text-center space-y-4">
            <h2 className="text-4xl sm:text-5xl font-extrabold tracking-tight text-slate-900 dark:text-white break-words">
              {currentWord.word}
            </h2>

            <div className="flex items-center justify-center gap-3 flex-wrap">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  audioPlayer.playWord(currentWord.word, true);
                }}
                className="inline-flex items-center gap-2.5 px-4 py-2 rounded-full bg-paper-100 dark:bg-slate-800 hover:bg-sage-50 dark:hover:bg-sage-700/30 text-slate-700 dark:text-slate-200 transition-colors"
              >
                <span className="text-xs font-semibold text-sage-600 dark:text-sage-400 uppercase">
                  {settings.accent}
                </span>
                {activePhonetic ? (
                  <span className="font-mono text-sm">{activePhonetic}</span>
                ) : (
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    点击朗读
                  </span>
                )}

                {isPlayingCurrentWord ? (
                  <span className="flex items-end gap-0.5 h-3.5 w-3.5">
                    <span className="w-0.5 h-full bg-sage-500 rounded-full animate-wave-1" />
                    <span className="w-0.5 h-full bg-sage-500 rounded-full animate-wave-2" />
                    <span className="w-0.5 h-full bg-sage-500 rounded-full animate-wave-3" />
                  </span>
                ) : (
                  <Volume2 className="w-4 h-4 text-sage-600 dark:text-sage-400" />
                )}

                {isPlayingCurrentWord && audioState.activeTier && (
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-sage-100 dark:bg-sage-900 text-sage-700 dark:text-sage-300">
                    {TIER_LABEL[audioState.activeTier]}
                  </span>
                )}
              </button>
            </div>
          </div>

          {revealed ? (
            <div className="pt-5 border-t border-paper-100 dark:border-slate-800 space-y-4">
              <div className="text-center">
                {currentWord.pos && (
                  <span className="inline-block px-2 py-0.5 mr-2 rounded bg-sage-50 dark:bg-sage-900/50 text-sage-700 dark:text-sage-300 text-xs font-mono font-semibold">
                    {currentWord.pos}
                  </span>
                )}
                <span className="text-xl font-bold text-slate-800 dark:text-slate-100">
                  {currentWord.meaning}
                </span>
              </div>

              {/* 仅当词条包含真实非空例句/短语时展示，缺例句优雅隐藏 */}
              {hasExample && (
                <div
                  onClick={(e) => {
                    e.stopPropagation();
                    audioPlayer.playSentence(currentWord.example, true);
                  }}
                  title="点击朗读整句（快捷键 S）"
                  className="rounded-2xl bg-paper-50 dark:bg-slate-950/70 border border-paper-200/80 dark:border-slate-800 p-4 hover:border-sage-400 transition-colors flex items-start gap-3"
                >
                  <div className="mt-0.5 shrink-0 text-sage-600 dark:text-sage-400">
                    {isPlayingCurrentSentence ? (
                      <span className="flex items-end gap-0.5 h-4 w-4">
                        <span className="w-1 h-full bg-sage-500 rounded-full animate-wave-1" />
                        <span className="w-1 h-full bg-sage-500 rounded-full animate-wave-2" />
                        <span className="w-1 h-full bg-sage-500 rounded-full animate-wave-3" />
                      </span>
                    ) : (
                      <Volume2 className="w-4 h-4" />
                    )}
                  </div>
                  <div className="space-y-1 text-left">
                    <p className="text-sm font-medium text-slate-800 dark:text-slate-200 leading-relaxed">
                      {currentWord.example}
                    </p>
                    {currentWord.exampleCn && (
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {currentWord.exampleCn}
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="pt-4 text-center text-xs text-slate-400 dark:text-slate-500">
              先在脑中回想词义，再翻面核对
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-3 gap-3">
        <button
          onClick={() => handleRate('unknown')}
          className="group rounded-2xl py-3.5 px-3 bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/40 dark:hover:bg-rose-950/70 border border-rose-200 dark:border-rose-900/70 text-rose-700 dark:text-rose-300 transition-all text-center"
        >
          <div className="font-bold text-base">不认识</div>
          <div className="text-[11px] opacity-75 mt-0.5">
            插队 +3/+10 · 快捷键 1
          </div>
        </button>

        <button
          onClick={() => handleRate('fuzzy')}
          className="group rounded-2xl py-3.5 px-3 bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/40 dark:hover:bg-amber-950/70 border border-amber-200 dark:border-amber-900/70 text-amber-800 dark:text-amber-300 transition-all text-center"
        >
          <div className="font-bold text-base">模糊</div>
          <div className="text-[11px] opacity-75 mt-0.5">
            插队 +8 · 快捷键 2
          </div>
        </button>

        <button
          onClick={() => handleRate('known')}
          className="group rounded-2xl py-3.5 px-3 bg-sage-600 hover:bg-sage-500 text-white shadow-sm transition-all text-center"
        >
          <div className="font-bold text-base">认识</div>
          <div className="text-[11px] opacity-85 mt-0.5">
            阶梯复习 · 快捷键 3
          </div>
        </button>
      </div>

      <div className="hidden sm:flex items-center justify-center gap-4 text-[11px] text-slate-400 dark:text-slate-500 pt-1">
        <span className="inline-flex items-center gap-1">
          <Keyboard className="w-3.5 h-3.5" /> 快捷键：
        </span>
        <span>Space 翻面</span>
        <span>1 不认识</span>
        <span>2 模糊</span>
        <span>3 认识</span>
        <span>R 重读单词</span>
        {hasExample && <span>S 朗读例句</span>}
      </div>
    </div>
  );
};

import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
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
  ArrowRight,
  GitBranch,
  Lightbulb,
} from 'lucide-react';
import type { AppSettings, RatingType, VocabWord, ZoneId } from '../types/vocab';
import { getZoneMeta, loadZoneWords } from '../data/vocabRegistry';
import { db, tickZoneRequeueDelays } from '../db/database';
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

  const [zoneWordPool, setZoneWordPool] = useState<VocabWord[]>([]);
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
        setZoneWordPool(zoneWords);
        const progressMap = new Map(progressList.map((p) => [p.wordId, p]));
        const scheduler = new LoopScheduler(
          zone,
          zoneWords,
          progressMap,
          settings.sessionTarget
        );
        // 推进尚未到本轮的手动回炉词倒计时（如 delay=1 -> 0，下轮自然浮现）
        await tickZoneRequeueDelays(zone);
        if (cancelled) return;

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
    if (
      timerPaused ||
      !snapshot ||
      snapshot.phase === 'completed' ||
      snapshot.phase === 'review_transition'
    ) {
      return;
    }
    const id = window.setInterval(() => {
      setRemainingSec((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(id);
  }, [timerPaused, snapshot?.phase]);

  const currentWord = snapshot?.currentWord ?? null;

  const rootGroupIndex = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const w of zoneWordPool) {
      if (!w.rootGroup) continue;
      const list = map.get(w.rootGroup) ?? [];
      if (!list.includes(w.word)) {
        list.push(w.word);
      }
      map.set(w.rootGroup, list);
    }
    return map;
  }, [zoneWordPool]);

  const rootSiblings = useMemo(() => {
    if (!currentWord?.rootGroup) return [];
    const members = rootGroupIndex.get(currentWord.rootGroup) ?? [];
    if (members.length < 2) return [];
    if (members.length <= 6) return members;
    const idx = members.indexOf(currentWord.word);
    if (idx === -1) return members.slice(0, 6);
    const start = Math.max(0, Math.min(idx - 2, members.length - 6));
    return members.slice(start, start + 6);
  }, [currentWord?.rootGroup, currentWord?.word, rootGroupIndex]);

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
      wordsStudied: snapshot.sessionTotalWords,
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

      const sessionMark = scheduler.getSessionMarkForWord(ratedWord.wordId);
      const prev = await db.wordProgress.get(ratedWord.wordId);
      const nextProgress = computeNextWordProgress(
        prev,
        ratedWord,
        zone,
        rating,
        Date.now(),
        sessionMark
      );
      await db.wordProgress.put(nextProgress);

      setRevealed(false);
      setSnapshot(scheduler.getSnapshot());
    },
    [zone]
  );

  const handleStartUnifiedReview = useCallback(() => {
    const scheduler = schedulerRef.current;
    if (!scheduler) return;
    scheduler.startUnifiedReview();
    setRevealed(false);
    setSnapshot(scheduler.getSnapshot());
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      if (!snapshot) return;

      if (snapshot.phase === 'review_transition') {
        if (e.code === 'Space' || e.code === 'Enter') {
          e.preventDefault();
          handleStartUnifiedReview();
        }
        return;
      }

      if (snapshot.phase === 'completed' || !currentWord) return;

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
  }, [snapshot, currentWord, handleRate, handleStartUnifiedReview]);

  const zoneMeta = getZoneMeta(zone, customZones);

  if (loading) {
    return (
      <div className="max-w-lg mx-auto space-y-5 pt-2">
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
            正在加载 {zoneMeta.shortName} 词库...
          </span>
        </div>

        <div className="rounded-3xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-10 min-h-[340px] flex flex-col items-center justify-center gap-5 animate-pulse">
          <div className="h-10 w-48 rounded-xl bg-paper-200 dark:bg-slate-800" />
          <div className="h-8 w-32 rounded-full bg-paper-100 dark:bg-slate-800/80" />
        </div>
      </div>
    );
  }

  if (loadError || !snapshot) {
    return (
      <div className="max-w-lg mx-auto py-12">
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
              返回
            </button>
            <button
              onClick={() => setSessionRun((n) => n + 1)}
              className="px-4 py-2 rounded-xl bg-sage-600 text-white text-sm font-semibold"
            >
              重试
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (snapshot.phase === 'review_transition') {
    return (
      <div className="max-w-lg mx-auto py-8 space-y-5">
        <button
          onClick={onExit}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-500 hover:text-slate-900 dark:hover:text-white"
        >
          <ArrowLeft className="w-4 h-4" /> 返回
        </button>

        <div className="rounded-3xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-7 shadow-sm text-center space-y-5">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
            <Sparkles className="w-3.5 h-3.5" /> 首轮通刷完成
          </div>

          <div className="space-y-2">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white">
              开始统一抽查本轮 {snapshot.pendingReviewCount} 个生词
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              首轮已直接攻克 {snapshot.conqueredCount}/{snapshot.sessionTotalWords} 词（绿点记入已掌握）。接下来集中抽查剩余生词，答对后将按黄/红点记入统计页「已掌握」。
            </p>
          </div>

          <button
            onClick={handleStartUnifiedReview}
            className="w-full py-3.5 px-5 rounded-2xl bg-sage-600 hover:bg-sage-500 text-white font-semibold shadow-sm transition-colors inline-flex items-center justify-center gap-2"
          >
            开始统一抽查（{snapshot.pendingReviewCount} 词）
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  }

  if (snapshot.phase === 'completed') {
    const usedSec = SESSION_DURATION_SEC - remainingSec;
    return (
      <div className="max-w-lg mx-auto py-8">
        <div className="rounded-3xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-7 shadow-sm text-center space-y-6">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-sage-100 dark:bg-sage-700/30 text-sage-600 dark:text-sage-300 flex items-center justify-center">
            <CheckCircle2 className="w-8 h-8" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white">
              {zoneMeta.shortName} · 本轮已全部攻克！
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              本轮全部单词已按绿 / 黄 / 红点自动收录进「统计 → 已掌握」。
            </p>
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <div className="rounded-2xl bg-paper-50 dark:bg-slate-950 p-3.5 border border-paper-200/70 dark:border-slate-800">
              <div className="text-[11px] text-slate-500">攻克词数</div>
              <div className="text-xl font-bold text-slate-900 dark:text-white font-mono mt-0.5">
                {snapshot.conqueredCount}
              </div>
            </div>
            <div className="rounded-2xl bg-paper-50 dark:bg-slate-950 p-3.5 border border-paper-200/70 dark:border-slate-800">
              <div className="text-[11px] text-slate-500">抽查清零</div>
              <div className="text-xl font-bold text-sage-600 dark:text-sage-400 font-mono mt-0.5">
                {snapshot.initialWeakCount}
              </div>
            </div>
            <div className="rounded-2xl bg-paper-50 dark:bg-slate-950 p-3.5 border border-paper-200/70 dark:border-slate-800">
              <div className="text-[11px] text-slate-500">本次用时</div>
              <div className="text-xl font-bold text-slate-900 dark:text-white font-mono mt-0.5">
                {formatTimer(usedSec)}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <button
              onClick={onExit}
              className="py-3 px-4 rounded-xl border border-paper-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-sm font-medium"
            >
              返回首页
            </button>
            <button
              onClick={() => setSessionRun((n) => n + 1)}
              className="py-3 px-4 rounded-xl bg-sage-600 hover:bg-sage-500 text-white text-sm font-semibold inline-flex items-center justify-center gap-1.5"
            >
              <RotateCcw className="w-4 h-4" /> 再来一轮
            </button>
          </div>
        </div>
      </div>
    );
  }

  const phaseMeta = PHASE_META_MAP[snapshot.phase];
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
          Math.round((snapshot.conqueredCount / snapshot.sessionTotalWords) * 100)
        )
      : 0;

  return (
    <div className="max-w-lg mx-auto min-h-[calc(100dvh-2rem)] flex flex-col justify-between gap-3.5">
      {/* 极简沉浸态顶部：返回 + 阶段胶囊 + 倒计时 */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <button
            onClick={onExit}
            className="inline-flex items-center gap-1 text-sm font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{zoneMeta.shortName}</span>
          </button>

          <div
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold ${phaseMeta.badgeClass}`}
          >
            <Sparkles className="w-3 h-3" />
            <span>{phaseMeta.label}</span>
          </div>

          <div className="flex items-center gap-1.5 bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 rounded-full px-2.5 py-1">
            <Clock
              className={`w-3.5 h-3.5 ${
                remainingSec <= 120
                  ? 'text-rose-500 animate-pulse'
                  : 'text-sage-600 dark:text-sage-400'
              }`}
            />
            <span className="text-xs font-mono font-semibold text-slate-800 dark:text-slate-200">
              {formatTimer(remainingSec)}
            </span>
            <button
              onClick={() => setTimerPaused((p) => !p)}
              className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            >
              {timerPaused ? (
                <Play className="w-3 h-3" />
              ) : (
                <Pause className="w-3 h-3" />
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
          <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
            <span>
              已攻克{' '}
              <strong className="font-mono text-sage-600 dark:text-sage-400">
                {snapshot.conqueredCount}
              </strong>{' '}
              / {snapshot.sessionTotalWords} 词
            </span>
            {snapshot.phase === 'first_pass' ? (
              <span>
                首轮 {snapshot.firstPassSeenCount + 1}/{snapshot.sessionTotalWords} · 待抽查{' '}
                {snapshot.pendingReviewCount}
              </span>
            ) : (
              <span>抽查池剩余 {snapshot.pendingReviewCount} 词</span>
            )}
          </div>
        </div>
      </div>

      {/* 主词卡：提示信息移至上方空白区，单词与释义紧凑居中，彻底消除上下大面积空洞 */}
      {currentWord && (
        <div
          onClick={() => setRevealed((v) => !v)}
          className="flex-1 cursor-pointer rounded-3xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 shadow-sm p-5 sm:p-7 flex flex-col justify-between"
        >
          {/* 顶部提示区（填补原上方大片空白） */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between text-[11px] text-slate-400 dark:text-slate-500">
              <span className="font-mono">Lv.{currentWord.difficulty}</span>
              <span>{revealed ? '轻点卡片隐藏释义' : '轻点卡片查看释义'}</span>
            </div>

            <div className="rounded-2xl bg-paper-50 dark:bg-slate-950/70 border border-paper-200/70 dark:border-slate-800 px-3.5 py-2.5 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <Lightbulb className="w-3.5 h-3.5 text-amber-500 shrink-0" />
              <span>
                {revealed
                  ? '核对释义后点击下方按钮：认识直接记入「已掌握」'
                  : snapshot.phase === 'first_pass'
                  ? '先在脑中回想词义再翻面；不会或模糊将在首轮后统一抽查'
                  : '统一抽查中：答对即移出抽查池并记入「已掌握」'}
              </span>
            </div>
          </div>

          {/* 中央核心区：英文单词 + 音标 + 释义紧凑排布 */}
          <div className="my-auto py-6 text-center space-y-5">
            <div className="space-y-3.5">
              <h2 className="text-4xl sm:text-5xl font-extrabold tracking-tight text-slate-900 dark:text-white break-words">
                {currentWord.word}
              </h2>

              <div className="flex items-center justify-center">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    audioPlayer.playWord(currentWord.word, true);
                  }}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-paper-100 dark:bg-slate-800 hover:bg-sage-50 dark:hover:bg-sage-700/30 text-slate-700 dark:text-slate-200 transition-colors"
                >
                  <span className="text-[11px] font-semibold text-sage-600 dark:text-sage-400 uppercase">
                    {settings.accent}
                  </span>
                  {activePhonetic ? (
                    <span className="font-mono text-sm">{activePhonetic}</span>
                  ) : (
                    <span className="text-xs text-slate-500">点击朗读</span>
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

            {/* 释义紧贴在单词与音标下方，避免孤零零沉在卡片底部 */}
            {revealed && (
              <div className="pt-5 border-t border-paper-100 dark:border-slate-800 space-y-3">
                <div className="text-center">
                  {currentWord.pos && (
                    <span className="inline-block px-2 py-0.5 mr-1.5 rounded bg-sage-50 dark:bg-sage-900/50 text-sage-700 dark:text-sage-300 text-xs font-mono font-semibold">
                      {currentWord.pos}
                    </span>
                  )}
                  <span className="text-lg sm:text-xl font-bold text-slate-800 dark:text-slate-100">
                    {currentWord.meaning}
                  </span>
                </div>

                {rootSiblings.length >= 2 && (
                  <div className="rounded-xl bg-sage-50/70 dark:bg-sage-950/40 px-3 py-2 text-[11px] text-sage-800 dark:text-sage-300 flex items-center justify-center gap-1.5 flex-wrap">
                    <GitBranch className="w-3.5 h-3.5 shrink-0" />
                    <span className="font-semibold">同根词簇：</span>
                    <span className="font-mono">{rootSiblings.join(' · ')}</span>
                  </div>
                )}

                {hasExample && (
                  <div
                    onClick={(e) => {
                      e.stopPropagation();
                      audioPlayer.playSentence(currentWord.example, true);
                    }}
                    className="rounded-2xl bg-paper-50 dark:bg-slate-950/70 border border-paper-200/80 dark:border-slate-800 p-3.5 flex items-start gap-2.5 text-left"
                  >
                    <div className="mt-0.5 shrink-0 text-sage-600 dark:text-sage-400">
                      {isPlayingCurrentSentence ? (
                        <span className="flex items-end gap-0.5 h-3.5 w-3.5">
                          <span className="w-0.5 h-full bg-sage-500 rounded-full animate-wave-1" />
                          <span className="w-0.5 h-full bg-sage-500 rounded-full animate-wave-2" />
                          <span className="w-0.5 h-full bg-sage-500 rounded-full animate-wave-3" />
                        </span>
                      ) : (
                        <Volume2 className="w-4 h-4" />
                      )}
                    </div>
                    <div className="space-y-0.5">
                      <p className="text-xs sm:text-sm font-medium text-slate-800 dark:text-slate-200 leading-relaxed">
                        {currentWord.example}
                      </p>
                      {currentWord.exampleCn && (
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {currentWord.exampleCn}
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="h-1" />
        </div>
      )}

      {/* 底部三档大拇指按钮 */}
      <div className="space-y-2 pb-1 safe-bottom">
        <div className="grid grid-cols-3 gap-2.5">
          <button
            onClick={() => handleRate('unknown')}
            className="rounded-2xl py-3.5 px-2 bg-rose-50 active:scale-[0.98] hover:bg-rose-100 dark:bg-rose-950/40 dark:hover:bg-rose-950/70 border border-rose-200 dark:border-rose-900/70 text-rose-700 dark:text-rose-300 transition-all text-center"
          >
            <div className="font-bold text-base">不认识</div>
            <div className="text-[10px] opacity-75 mt-0.5">
              {snapshot.phase === 'first_pass' ? '稍后统一抽查' : '放回池尾'}
            </div>
          </button>

          <button
            onClick={() => handleRate('fuzzy')}
            className="rounded-2xl py-3.5 px-2 bg-amber-50 active:scale-[0.98] hover:bg-amber-100 dark:bg-amber-950/40 dark:hover:bg-amber-950/70 border border-amber-200 dark:border-amber-900/70 text-amber-800 dark:text-amber-300 transition-all text-center"
          >
            <div className="font-bold text-base">模糊</div>
            <div className="text-[10px] opacity-75 mt-0.5">
              {snapshot.phase === 'first_pass' ? '稍后统一抽查' : '放回池尾'}
            </div>
          </button>

          <button
            onClick={() => handleRate('known')}
            className="rounded-2xl py-3.5 px-2 bg-sage-600 active:scale-[0.98] hover:bg-sage-500 text-white shadow-sm transition-all text-center"
          >
            <div className="font-bold text-base">认识</div>
            <div className="text-[10px] opacity-85 mt-0.5">攻克 +1</div>
          </button>
        </div>

        <div className="hidden sm:flex items-center justify-center gap-3 text-[11px] text-slate-400">
          <Keyboard className="w-3.5 h-3.5" />
          <span>Space 翻面</span>
          <span>1 不认识</span>
          <span>2 模糊</span>
          <span>3 认识</span>
          <span>R 读词</span>
          {hasExample && <span>S 读句</span>}
        </div>
      </div>
    </div>
  );
};

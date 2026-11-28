import type { RatingType, VocabWord, WordProgress, ZoneId } from '../types/vocab';
import { createDefaultProgress } from '../db/database';

/**
 * ============================================================================
 * 20 分钟大循环背词调度引擎（LoopVocab Core Scheduler）
 * ============================================================================
 * 可配置核心常量：
 * - BATCH_SIZE     : 每小组词数（默认 5 词）
 * - SESSION_TARGET : 单次 20 分钟会话默认目标词数（默认 30 词，支持界面调节）
 * - REVIEW_RATIO   : 跨天旧词混入比例（默认 30% 旧词 + 70% 新词）
 * - REVIEW_STEP_DAYS: 连续“认识”时的艾宾浩斯阶梯复习间隔（天）
 */
export const BATCH_SIZE = 5;
export const SESSION_TARGET = 30;
export const REVIEW_RATIO = 0.3;
export const REVIEW_STEP_DAYS = [1, 2, 4, 7, 15, 30] as const;

const DAY_MS = 24 * 60 * 60 * 1000;

export type LoopPhase =
  | 'batch_initial'
  | 'batch_rescan'
  | 'ten_word_check'
  | 'final_clearance'
  | 'completed';

export interface PhaseMeta {
  phase: LoopPhase;
  label: string;
  description: string;
  badgeClass: string;
}

export const PHASE_META_MAP: Record<LoopPhase, PhaseMeta> = {
  batch_initial: {
    phase: 'batch_initial',
    label: '小组初筛',
    description: '每 5 词为一组快速初筛，激活瞬时记忆',
    badgeClass: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300',
  },
  batch_rescan: {
    phase: 'batch_rescan',
    label: '组内小循环回扫',
    description: '立即回扫本组模糊/不认识的单词',
    badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300',
  },
  ten_word_check: {
    phase: 'ten_word_check',
    label: '前10词混合抽查',
    description: '每 2 个小组进行一次跨组混合抽查巩固',
    badgeClass: 'bg-sky-100 text-sky-800 dark:bg-sky-950/70 dark:text-sky-300',
  },
  final_clearance: {
    phase: 'final_clearance',
    label: '大循环清零',
    description: '本轮全部不熟词汇总，连续答对 2 次方可清零',
    badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-950/70 dark:text-rose-300',
  },
  completed: {
    phase: 'completed',
    label: '本轮已清零',
    description: '恭喜完成本轮 20 分钟大循环！',
    badgeClass: 'bg-sage-100 text-sage-700 dark:bg-sage-700/40 dark:text-sage-100',
  },
};

export interface LoopSessionSnapshot {
  zone: ZoneId;
  phase: LoopPhase;
  currentWord: VocabWord | null;
  batchIndex: number;
  totalBatches: number;
  sessionTotalWords: number;
  coveredUniqueCount: number;
  activeQueueLength: number;
  weakTotalCount: number;
  clearedWeakCount: number;
  currentStreakInClearance: number;
  stats: {
    unknown: number;
    fuzzy: number;
    known: number;
  };
}

function shuffle<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function insertAtOffset<T>(queue: T[], item: T, offsetOneBased: number): void {
  const targetIndex = Math.min(Math.max(0, offsetOneBased - 1), queue.length);
  queue.splice(targetIndex, 0, item);
}

/**
 * 根据用户评分计算更新后的 IndexedDB WordProgress 状态
 * 同时写入轻量单词快照，供错词本免加载大 JSON 直接渲染
 */
export function computeNextWordProgress(
  prev: WordProgress | undefined,
  wordObj: VocabWord,
  zone: ZoneId,
  rating: RatingType,
  now = Date.now()
): WordProgress {
  const base = prev ?? createDefaultProgress(wordObj.wordId, zone);
  const snapshot = {
    word: wordObj.word,
    pos: wordObj.pos,
    meaning: wordObj.meaning,
    phoneticUS: wordObj.phoneticUS,
    phoneticUK: wordObj.phoneticUK,
  };

  if (rating === 'unknown') {
    return {
      ...base,
      ...snapshot,
      zone,
      masteryLevel: 0,
      errorCount: base.errorCount + 1,
      lastReviewedAt: now,
      nextReviewAt: now + 1 * DAY_MS,
      status: 'learning',
    };
  }

  if (rating === 'fuzzy') {
    return {
      ...base,
      ...snapshot,
      zone,
      masteryLevel: Math.min(base.masteryLevel, 1),
      lastReviewedAt: now,
      nextReviewAt: now + 1 * DAY_MS,
      status: 'learning',
    };
  }

  // 修复 LVP-02：首次“认识”（masteryLevel=0）取第 0 档 +1 天，后续依次 2/4/7/15/30 天
  const stepDays = REVIEW_STEP_DAYS[base.masteryLevel] ?? 30;
  const nextLevel = Math.min(5, base.masteryLevel + 1);
  return {
    ...base,
    ...snapshot,
    zone,
    masteryLevel: nextLevel,
    lastReviewedAt: now,
    nextReviewAt: now + stepDays * DAY_MS,
    status: nextLevel >= 5 ? 'mastered' : 'learning',
  };
}

export class LoopScheduler {
  private readonly zone: ZoneId;
  private readonly wordMap: Map<string, VocabWord>;
  private readonly batches: VocabWord[][] = [];

  private phase: LoopPhase = 'batch_initial';
  private currentBatchIdx = 0;
  private activeQueue: VocabWord[] = [];

  private currentBatchWeakIds = new Set<string>();
  private coveredUniqueIds = new Set<string>();
  private sessionWeakIds = new Set<string>();
  private clearanceStreak = new Map<string, number>();
  private clearedWeakIds = new Set<string>();

  private stats = { unknown: 0, fuzzy: 0, known: 0 };

  constructor(
    zone: ZoneId,
    zoneWords: VocabWord[],
    progressMap: Map<string, WordProgress>,
    sessionTarget: number = SESSION_TARGET
  ) {
    this.zone = zone;
    this.wordMap = new Map(zoneWords.map((w) => [w.wordId, w]));

    const selected = this.selectSessionWords(zoneWords, progressMap, sessionTarget);

    for (let i = 0; i < selected.length; i += BATCH_SIZE) {
      this.batches.push(selected.slice(i, i + BATCH_SIZE));
    }

    if (this.batches.length === 0) {
      this.phase = 'completed';
    } else {
      this.startBatch(0);
    }
  }

  private selectSessionWords(
    zoneWords: VocabWord[],
    progressMap: Map<string, WordProgress>,
    target: number
  ): VocabWord[] {
    const now = Date.now();
    const effectiveTarget = Math.min(Math.max(1, target), zoneWords.length);

    const dueReviewWords = zoneWords
      .filter((w) => {
        const p = progressMap.get(w.wordId);
        return p && p.status !== 'new' && p.nextReviewAt <= now;
      })
      .sort((a, b) => {
        const pa = progressMap.get(a.wordId)!;
        const pb = progressMap.get(b.wordId)!;
        if (pb.errorCount !== pa.errorCount) return pb.errorCount - pa.errorCount;
        return pa.nextReviewAt - pb.nextReviewAt;
      });

    const newWords = zoneWords.filter((w) => {
      const p = progressMap.get(w.wordId);
      return !p || p.status === 'new';
    });

    const learningRest = zoneWords.filter((w) => {
      const p = progressMap.get(w.wordId);
      return p && p.status === 'learning' && p.nextReviewAt > now;
    });
    const masteredRest = zoneWords.filter((w) => {
      const p = progressMap.get(w.wordId);
      return p && p.status === 'mastered' && p.nextReviewAt > now;
    });

    const desiredReviewCount = Math.round(effectiveTarget * REVIEW_RATIO);
    const chosenReviews = dueReviewWords.slice(0, desiredReviewCount);
    const chosenIds = new Set(chosenReviews.map((w) => w.wordId));

    const pool = [...newWords, ...dueReviewWords.slice(desiredReviewCount), ...learningRest, ...masteredRest];
    const chosenOthers: VocabWord[] = [];
    for (const w of pool) {
      if (chosenReviews.length + chosenOthers.length >= effectiveTarget) break;
      if (!chosenIds.has(w.wordId)) {
        chosenIds.add(w.wordId);
        chosenOthers.push(w);
      }
    }

    const result: VocabWord[] = [];
    let rIdx = 0;
    let oIdx = 0;
    while (result.length < effectiveTarget && (rIdx < chosenReviews.length || oIdx < chosenOthers.length)) {
      if (rIdx < chosenReviews.length && (result.length % 3 === 0 || oIdx >= chosenOthers.length)) {
        result.push(chosenReviews[rIdx++]);
      } else if (oIdx < chosenOthers.length) {
        result.push(chosenOthers[oIdx++]);
      }
    }
    return result;
  }

  private startBatch(batchIdx: number): void {
    this.currentBatchIdx = batchIdx;
    this.phase = 'batch_initial';
    this.currentBatchWeakIds.clear();
    this.activeQueue = [...this.batches[batchIdx]];
  }

  public getCurrentWord(): VocabWord | null {
    if (this.phase === 'completed' || this.activeQueue.length === 0) return null;
    return this.activeQueue[0];
  }

  public peekUpcomingWords(count = 2): VocabWord[] {
    if (this.activeQueue.length <= 1) return [];
    return this.activeQueue.slice(1, 1 + count);
  }

  public getSnapshot(): LoopSessionSnapshot {
    const current = this.getCurrentWord();
    const totalWords = this.batches.reduce((sum, b) => sum + b.length, 0);
    return {
      zone: this.zone,
      phase: this.phase,
      currentWord: current,
      batchIndex: Math.min(this.currentBatchIdx + 1, Math.max(1, this.batches.length)),
      totalBatches: this.batches.length,
      sessionTotalWords: totalWords,
      coveredUniqueCount: this.coveredUniqueIds.size,
      activeQueueLength: this.activeQueue.length,
      weakTotalCount: this.sessionWeakIds.size,
      clearedWeakCount: this.clearedWeakIds.size,
      currentStreakInClearance:
        this.phase === 'final_clearance' && current
          ? this.clearanceStreak.get(current.wordId) ?? 0
          : 0,
      stats: { ...this.stats },
    };
  }

  public submitRating(rating: RatingType): VocabWord | null {
    const current = this.activeQueue.shift();
    if (!current) return null;

    this.coveredUniqueIds.add(current.wordId);
    this.stats[rating] += 1;

    if (this.phase === 'final_clearance') {
      if (rating === 'known') {
        const nextStreak = (this.clearanceStreak.get(current.wordId) ?? 0) + 1;
        this.clearanceStreak.set(current.wordId, nextStreak);
        if (nextStreak >= 2) {
          this.clearedWeakIds.add(current.wordId);
        } else {
          insertAtOffset(this.activeQueue, current, Math.min(5, this.activeQueue.length + 1));
        }
      } else if (rating === 'fuzzy') {
        this.clearanceStreak.set(current.wordId, 0);
        insertAtOffset(this.activeQueue, current, 8);
      } else {
        this.clearanceStreak.set(current.wordId, 0);
        insertAtOffset(this.activeQueue, current, 3);
        insertAtOffset(this.activeQueue, current, 10);
      }

      if (this.activeQueue.length === 0) {
        this.phase = 'completed';
      }
      return current;
    }

    if (rating === 'unknown') {
      this.sessionWeakIds.add(current.wordId);
      if (this.phase === 'batch_initial') {
        this.currentBatchWeakIds.add(current.wordId);
      }
      insertAtOffset(this.activeQueue, current, 3);
      insertAtOffset(this.activeQueue, current, 10);
    } else if (rating === 'fuzzy') {
      this.sessionWeakIds.add(current.wordId);
      if (this.phase === 'batch_initial') {
        this.currentBatchWeakIds.add(current.wordId);
      }
      insertAtOffset(this.activeQueue, current, 8);
    }

    if (this.activeQueue.length === 0) {
      this.advancePhase();
    }

    return current;
  }

  private advancePhase(): void {
    if (this.phase === 'batch_initial') {
      if (this.currentBatchWeakIds.size > 0) {
        const rescanWords = Array.from(this.currentBatchWeakIds)
          .map((id) => this.wordMap.get(id))
          .filter((w): w is VocabWord => Boolean(w));
        this.currentBatchWeakIds.clear();
        this.phase = 'batch_rescan';
        this.activeQueue = shuffle(rescanWords);
        return;
      }
      this.proceedAfterBatchCleared();
      return;
    }

    if (this.phase === 'batch_rescan') {
      this.proceedAfterBatchCleared();
      return;
    }

    if (this.phase === 'ten_word_check') {
      this.moveToNextBatchOrFinalClearance();
    }
  }

  private proceedAfterBatchCleared(): void {
    const completedBatchNumber = this.currentBatchIdx + 1;
    if (completedBatchNumber % 2 === 0 && this.currentBatchIdx >= 1) {
      const prevBatch = this.batches[this.currentBatchIdx - 1] ?? [];
      const currBatch = this.batches[this.currentBatchIdx] ?? [];
      const tenWords = shuffle([...prevBatch, ...currBatch]);
      this.phase = 'ten_word_check';
      this.activeQueue = tenWords;
      return;
    }
    this.moveToNextBatchOrFinalClearance();
  }

  private moveToNextBatchOrFinalClearance(): void {
    if (this.currentBatchIdx + 1 < this.batches.length) {
      this.startBatch(this.currentBatchIdx + 1);
      return;
    }

    if (this.sessionWeakIds.size > 0) {
      const weakWords = Array.from(this.sessionWeakIds)
        .map((id) => this.wordMap.get(id))
        .filter((w): w is VocabWord => Boolean(w));

      this.clearanceStreak.clear();
      this.clearedWeakIds.clear();
      weakWords.forEach((w) => this.clearanceStreak.set(w.wordId, 0));

      this.phase = 'final_clearance';
      this.activeQueue = shuffle(weakWords);
      return;
    }

    this.phase = 'completed';
  }
}

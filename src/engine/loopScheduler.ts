import type {
  MasteryMark,
  RatingType,
  VocabWord,
  WordProgress,
  ZoneId,
} from '../types/vocab';
import { createDefaultProgress } from '../db/database';

export const SESSION_TARGET = 30;
export const REVIEW_RATIO = 0.3;
export const REVIEW_STEP_DAYS = [1, 2, 4, 7, 15, 30] as const;

const DAY_MS = 24 * 60 * 60 * 1000;

export type LoopPhase =
  | 'first_pass'
  | 'review_transition'
  | 'unified_review'
  | 'completed';

export interface PhaseMeta {
  phase: LoopPhase;
  label: string;
  description: string;
  badgeClass: string;
}

export const PHASE_META_MAP: Record<LoopPhase, PhaseMeta> = {
  first_pass: {
    phase: 'first_pass',
    label: '首轮通刷',
    description: '顺滑过完本轮目标词，不会的词稍后统一抽查',
    badgeClass: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300',
  },
  review_transition: {
    phase: 'review_transition',
    label: '首轮完成',
    description: '准备统一抽查本轮标记的生词',
    badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300',
  },
  unified_review: {
    phase: 'unified_review',
    label: '生词统一抽查',
    description: '集中攻克本轮不会/模糊词，答对即移出抽查池',
    badgeClass: 'bg-sky-100 text-sky-800 dark:bg-sky-950/70 dark:text-sky-300',
  },
  completed: {
    phase: 'completed',
    label: '本轮已清零',
    description: '恭喜完成本轮学习与生词抽查！',
    badgeClass: 'bg-sage-100 text-sage-700 dark:bg-sage-700/40 dark:text-sage-100',
  },
};

export interface LoopSessionSnapshot {
  zone: ZoneId;
  phase: LoopPhase;
  currentWord: VocabWord | null;
  sessionTotalWords: number;
  conqueredCount: number;
  firstPassSeenCount: number;
  pendingReviewCount: number;
  initialWeakCount: number;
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

/**
 * 计算更新后的 IndexedDB WordProgress 状态：
 * - 选「认识」直接加入「已掌握」（status = 'mastered'），并根据本轮历史打上红/黄/绿点：
 *   - sessionMark === 'green' ：首轮直接认识（或回炉复习直接答对转正消掉红黄点！）
 *   - sessionMark === 'yellow'：本轮先标过「模糊」，抽查后掌握
 *   - sessionMark === 'red'   ：本轮先标过「不认识」，抽查后掌握
 * - 仍严格保留艾宾浩斯 1 / 2 / 4 / 7 / 15 / 30 天跨天复习间隔
 */
export function computeNextWordProgress(
  prev: WordProgress | undefined,
  wordObj: VocabWord,
  zone: ZoneId,
  rating: RatingType,
  now = Date.now(),
  sessionMark: MasteryMark = 'green'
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
      requeueDelay: undefined,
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
      requeueDelay: undefined,
    };
  }

  // 选「认识」：直接计入统计页「已掌握」，并记录红/黄/绿点及加入日期
  const stepDays = REVIEW_STEP_DAYS[base.masteryLevel] ?? 30;
  const nextLevel = Math.min(5, base.masteryLevel + 1);
  return {
    ...base,
    ...snapshot,
    zone,
    masteryLevel: nextLevel,
    lastReviewedAt: now,
    nextReviewAt: now + stepDays * DAY_MS,
    status: 'mastered',
    masteryMark: sessionMark,
    masteredAt: now,
    requeueDelay: undefined,
  };
}

export class LoopScheduler {
  private readonly zone: ZoneId;
  private readonly sessionTotalWords: number;

  private phase: LoopPhase = 'first_pass';
  private firstPassQueue: VocabWord[] = [];
  private pendingReviewPool: VocabWord[] = [];

  /** 记录本轮每个词最严重的不熟记录（不认识=red > 模糊=yellow > 未出错=green） */
  private sessionWorstMark = new Map<string, MasteryMark>();
  private conqueredIds = new Set<string>();
  private firstPassSeenCount = 0;
  private initialWeakCount = 0;
  private stats = { unknown: 0, fuzzy: 0, known: 0 };

  constructor(
    zone: ZoneId,
    zoneWords: VocabWord[],
    progressMap: Map<string, WordProgress>,
    sessionTarget: number = SESSION_TARGET
  ) {
    this.zone = zone;
    const selected = this.selectSessionWords(zoneWords, progressMap, sessionTarget);
    this.sessionTotalWords = selected.length;
    this.firstPassQueue = [...selected];

    if (this.firstPassQueue.length === 0) {
      this.phase = 'completed';
    }
  }

  /**
   * 选词策略：
   * 1. 优先纳入本轮到期的手动回炉词 / 测试错词入列词（requeueDelay === 0），随机穿插进本轮
   * 2. 按 REVIEW_RATIO (0.3) 混入跨天到期旧词
   * 3. 其余按词根聚类乱序顺序补充新词
   */
  private selectSessionWords(
    zoneWords: VocabWord[],
    progressMap: Map<string, WordProgress>,
    target: number
  ): VocabWord[] {
    const now = Date.now();
    const effectiveTarget = Math.min(Math.max(1, target), zoneWords.length);

    // 1. 本轮立即到期的手动回炉词 / 错词本打勾入列词
    const readyRequeued = shuffle(
      zoneWords.filter((w) => {
        const p = progressMap.get(w.wordId);
        return p && p.requeueDelay === 0;
      })
    );

    // 2. 跨天到期旧词（排除已在 readyRequeued 中的）
    const requeuedSet = new Set(readyRequeued.map((w) => w.wordId));
    const dueReviewWords = zoneWords
      .filter((w) => {
        if (requeuedSet.has(w.wordId)) return false;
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
      if (requeuedSet.has(w.wordId)) return false;
      const p = progressMap.get(w.wordId);
      return !p || p.status === 'new';
    });

    const learningRest = zoneWords.filter((w) => {
      if (requeuedSet.has(w.wordId)) return false;
      const p = progressMap.get(w.wordId);
      return p && p.status === 'learning' && p.nextReviewAt > now;
    });

    const masteredRest = zoneWords.filter((w) => {
      if (requeuedSet.has(w.wordId)) return false;
      const p = progressMap.get(w.wordId);
      return p && p.status === 'mastered' && p.nextReviewAt > now;
    });

    const desiredReviewCount = Math.round(effectiveTarget * REVIEW_RATIO);
    const chosenRequeued = readyRequeued.slice(0, effectiveTarget);
    const chosenReviews = dueReviewWords.slice(
      0,
      Math.max(0, desiredReviewCount - chosenRequeued.length)
    );
    const chosenIds = new Set([
      ...chosenRequeued.map((w) => w.wordId),
      ...chosenReviews.map((w) => w.wordId),
    ]);

    const pool = [
      ...newWords,
      ...dueReviewWords.slice(chosenReviews.length),
      ...learningRest,
      ...masteredRest,
    ];
    const chosenNew: VocabWord[] = [];
    for (const w of pool) {
      if (chosenRequeued.length + chosenReviews.length + chosenNew.length >= effectiveTarget) {
        break;
      }
      if (!chosenIds.has(w.wordId)) {
        chosenIds.add(w.wordId);
        chosenNew.push(w);
      }
    }

    // 将手动回炉词随机穿插到新词流中，避免扎堆在最开头
    const merged = [...chosenReviews, ...chosenNew];
    for (const rw of chosenRequeued) {
      const idx = Math.floor(Math.random() * (merged.length + 1));
      merged.splice(idx, 0, rw);
    }

    return merged.slice(0, effectiveTarget);
  }

  private getActiveQueue(): VocabWord[] {
    if (this.phase === 'first_pass') return this.firstPassQueue;
    if (this.phase === 'unified_review') return this.pendingReviewPool;
    return [];
  }

  public getCurrentWord(): VocabWord | null {
    const q = this.getActiveQueue();
    return q.length > 0 ? q[0] : null;
  }

  public peekUpcomingWords(count = 2): VocabWord[] {
    const q = this.getActiveQueue();
    if (q.length <= 1) return [];
    return q.slice(1, 1 + count);
  }

  /** 获取该词在本轮中的掌握来源标记（用于落盘红/黄/绿点） */
  public getSessionMarkForWord(wordId: string): MasteryMark {
    return this.sessionWorstMark.get(wordId) ?? 'green';
  }

  public startUnifiedReview(): void {
    if (this.phase !== 'review_transition') return;
    if (this.pendingReviewPool.length === 0) {
      this.phase = 'completed';
      return;
    }
    this.pendingReviewPool = shuffle(this.pendingReviewPool);
    this.phase = 'unified_review';
  }

  public getSnapshot(): LoopSessionSnapshot {
    return {
      zone: this.zone,
      phase: this.phase,
      currentWord: this.getCurrentWord(),
      sessionTotalWords: this.sessionTotalWords,
      conqueredCount: this.conqueredIds.size,
      firstPassSeenCount: this.firstPassSeenCount,
      pendingReviewCount: this.pendingReviewPool.length,
      initialWeakCount: this.initialWeakCount,
      stats: { ...this.stats },
    };
  }

  private recordWorstMark(wordId: string, rating: RatingType): void {
    if (rating === 'unknown') {
      this.sessionWorstMark.set(wordId, 'red');
    } else if (rating === 'fuzzy' && this.sessionWorstMark.get(wordId) !== 'red') {
      this.sessionWorstMark.set(wordId, 'yellow');
    }
  }

  public submitRating(rating: RatingType): VocabWord | null {
    if (this.phase === 'first_pass') {
      const current = this.firstPassQueue.shift();
      if (!current) return null;

      this.firstPassSeenCount += 1;
      this.stats[rating] += 1;
      this.recordWorstMark(current.wordId, rating);

      if (rating === 'known') {
        this.conqueredIds.add(current.wordId);
      } else {
        this.pendingReviewPool.push(current);
      }

      if (this.firstPassQueue.length === 0) {
        this.initialWeakCount = this.pendingReviewPool.length;
        this.phase =
          this.pendingReviewPool.length > 0 ? 'review_transition' : 'completed';
      }
      return current;
    }

    if (this.phase === 'unified_review') {
      const current = this.pendingReviewPool.shift();
      if (!current) return null;

      this.stats[rating] += 1;
      this.recordWorstMark(current.wordId, rating);

      if (rating === 'known') {
        this.conqueredIds.add(current.wordId);
      } else {
        this.pendingReviewPool.push(current);
      }

      if (this.pendingReviewPool.length === 0) {
        this.phase = 'completed';
      }
      return current;
    }

    return null;
  }
}

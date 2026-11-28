import type { RatingType, VocabWord, WordProgress, ZoneId } from '../types/vocab';
import { createDefaultProgress } from '../db/database';

/**
 * ============================================================================
 * LoopVocab V4 无压迫感两阶段背词调度引擎（LoopScheduler）
 * ============================================================================
 * 核心理念：取消“即时插队”的压迫感，改为“先顺滑通刷，后统一抽查”两阶段流：
 *
 * 1. 阶段一 `first_pass`（首轮通刷）：
 *    - 选词按 REVIEW_RATIO (0.3) 混入跨天到期旧词 + 70% 新词（沿用词根聚类乱序）。
 *    - 选「认识」：计入本轮已攻克进度（conqueredCount + 1），本轮不再出现。
 *    - 选「模糊 / 不认识」：不计入进度，悄悄收入 `pendingReviewPool`，立刻切下一个新词，不打断节奏。
 * 2. 过渡态 `review_transition`（首轮完成轻量提示）：
 *    - 首轮所有词过完后，若 `pendingReviewPool` 非空，展示「首轮完成！开始统一抽查本轮 X 个生词」。
 * 3. 阶段二 `unified_review`（生词统一抽查清零）：
 *    - 打乱 `pendingReviewPool` 集中抽查。
 *    - 答对（认识）：移出抽查池，计入已攻克进度（conqueredCount + 1）。
 *    - 仍不会/模糊：放回当前抽查池末尾，等本轮其他生词过完后再出现，直到抽查池全部清零。
 * 4. 跨天遗忘曲线（IndexedDB）：
 *    - 认识：按 1 / 2 / 4 / 7 / 15 / 30 天阶梯递增（首次认识精准 +1 天）。
 *    - 模糊 / 不认识：下次复习 +1 天（不认识 masteryLevel 归 0 且 errorCount + 1）。
 */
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
  sessionTotalWords: number; // 本轮规划的总词数
  conqueredCount: number; // 本轮已攻克词数（进度条分子：仅答对才 +1）
  firstPassSeenCount: number; // 首轮已过词数
  pendingReviewCount: number; // 待抽查池剩余生词数
  initialWeakCount: number; // 首轮进入待抽查池的生词总数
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
 * 计算更新后的 IndexedDB WordProgress 状态（含轻快照字段）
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

  // 首次“认识”（masteryLevel=0）取第 0 档 +1 天，后续依次 2/4/7/15/30 天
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
  private readonly sessionTotalWords: number;

  private phase: LoopPhase = 'first_pass';
  private firstPassQueue: VocabWord[] = [];
  private pendingReviewPool: VocabWord[] = [];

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
   * 选词策略：按 REVIEW_RATIO (0.3) 混入跨天到期旧词 + 70% 新词（保留词根聚类相邻顺序）
   */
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

    // 新词保持原始 JSON 中的词根聚类相邻顺序，便于联想记忆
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

    const pool = [
      ...newWords,
      ...dueReviewWords.slice(desiredReviewCount),
      ...learningRest,
      ...masteredRest,
    ];
    const chosenOthers: VocabWord[] = [];
    for (const w of pool) {
      if (chosenReviews.length + chosenOthers.length >= effectiveTarget) break;
      if (!chosenIds.has(w.wordId)) {
        chosenIds.add(w.wordId);
        chosenOthers.push(w);
      }
    }

    // 先过跨天到期旧词，再顺滑进入同词根聚类新词（不打散同根词簇）
    return [...chosenReviews, ...chosenOthers].slice(0, effectiveTarget);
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

  /**
   * 从 `review_transition` 过渡态正式进入阶段二：打乱待抽查池并开始统一抽查
   */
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

  /**
   * 提交当前单词评分：
   * - 阶段一（first_pass）：
   *   - 认识：计入 conqueredIds（进度 +1），不再出现
   *   - 模糊/不认识：不计入进度，悄悄收入 pendingReviewPool，直接下一个词
   * - 阶段二（unified_review）：
   *   - 认识：移出抽查池并计入 conqueredIds（进度 +1）
   *   - 模糊/不认识：放回抽查池末尾，等其他生词过完后再出现
   */
  public submitRating(rating: RatingType): VocabWord | null {
    if (this.phase === 'first_pass') {
      const current = this.firstPassQueue.shift();
      if (!current) return null;

      this.firstPassSeenCount += 1;
      this.stats[rating] += 1;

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

      if (rating === 'known') {
        this.conqueredIds.add(current.wordId);
      } else {
        // 仍不会或模糊：放回当前抽查池末尾，避免连续压迫复现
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

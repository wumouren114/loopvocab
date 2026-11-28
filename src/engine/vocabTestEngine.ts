import type { BuiltInZoneId, VocabMetaIndex, VocabWord, ZoneId } from '../types/vocab';
import { ZONE_LIST } from '../data/vocabRegistry';

/**
 * ============================================================================
 * 自适应阶梯词汇量检测引擎（VocabTestEngine）
 * ============================================================================
 * 规则：
 * - 共 40 题，每题限时 6 秒
 * - 前 10 题：从难度 1~6 均匀抽样，快速定位基准难度
 * - 后 30 题：自适应调整难度（连续答对 2 题难度 +1；答错、超时或选“完全不认识”难度 -1）
 * - 干扰项：从归一化后的同词性（12 种标准枚举）词库动态抽取 3 个不重复释义
 */
export const TEST_TOTAL_QUESTIONS = 40;
export const CALIBRATION_QUESTIONS = 10;
export const QUESTION_TIME_LIMIT_SEC = 6;

export const MIN_ESTIMATED_VOCAB = 100;
export const MAX_ESTIMATED_VOCAB = 8500;

/**
 * 6 个难度档位对应的词频带宽权重（总理论上限 8500 词）：
 * - 难度 1（小升初核心）：800 词
 * - 难度 2（中考核心）  ：1000 词
 * - 难度 3（高考核心）  ：1500 词
 * - 难度 4（四级核心）  ：1500 词
 * - 难度 5（六级核心）  ：1700 词
 * - 难度 6（考研高阶）  ：2000 词
 */
export const DIFFICULTY_BAND_WEIGHTS: Record<number, number> = {
  1: 800,
  2: 1000,
  3: 1500,
  4: 1500,
  5: 1700,
  6: 2000,
};

const CALIBRATION_SCHEDULE: Array<1 | 2 | 3 | 4 | 5 | 6> = [
  1, 2, 3, 4, 5, 6, 2, 3, 4, 5,
];

export interface TestOption {
  id: string;
  meaning: string;
  isCorrect: boolean;
}

export interface TestQuestion {
  index: number;
  word: VocabWord;
  difficulty: number;
  options: TestOption[];
}

export interface TestAnswerRecord {
  questionIndex: number;
  word: VocabWord;
  difficulty: number;
  selectedOptionId: string | 'unknown' | 'timeout';
  isCorrect: boolean;
  elapsedMs: number;
}

export interface ZoneCoverageReport {
  zone: ZoneId;
  zoneName: string;
  shortName: string;
  targetVocab: number; // 本区词库实录词数（与 meta.json 口径一致）
  coveragePercent: number; // 0 ~ 100
}

export interface VocabTestReport {
  estimatedVocab: number;
  levelLabel: string;
  totalQuestions: number;
  correctCount: number;
  accuracyPercent: number;
  levelStats: Record<number, { correct: number; total: number; rate: number }>;
  zoneCoverages: ZoneCoverageReport[];
  wrongWords: VocabWord[];
  records: TestAnswerRecord[];
}

function getVocabLevelLabel(estimatedVocab: number): string {
  if (estimatedVocab <= 400) return '基础巩固阶段';
  if (estimatedVocab <= 1200) return '小升初核心水平';
  if (estimatedVocab <= 2500) return '中考进阶水平';
  if (estimatedVocab <= 4000) return '高考~四级水平';
  if (estimatedVocab <= 6000) return '六级~考研水平';
  return '高阶学术水平';
}

function shuffle<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export class VocabTestEngine {
  private readonly allWords: VocabWord[];
  private readonly wordsByDifficulty = new Map<number, VocabWord[]>();
  private readonly wordsByPos = new Map<string, VocabWord[]>();
  private readonly usedWordIds = new Set<string>();

  private currentIndex = 0;
  private currentDifficulty = 3;
  private consecutiveCorrect = 0;
  private currentQuestion: TestQuestion | null = null;
  private records: TestAnswerRecord[] = [];

  constructor(allWords: VocabWord[]) {
    this.allWords = allWords;
    for (let d = 1; d <= 6; d++) {
      this.wordsByDifficulty.set(d, []);
    }
    for (const w of allWords) {
      const list = this.wordsByDifficulty.get(w.difficulty) ?? [];
      list.push(w);
      this.wordsByDifficulty.set(w.difficulty, list);

      const posList = this.wordsByPos.get(w.pos) ?? [];
      posList.push(w);
      this.wordsByPos.set(w.pos, posList);
    }

    this.generateNextQuestion();
  }

  public getCurrentQuestion(): TestQuestion | null {
    return this.currentQuestion;
  }

  public getCurrentDifficulty(): number {
    return this.currentDifficulty;
  }

  public isFinished(): boolean {
    return this.records.length >= TEST_TOTAL_QUESTIONS;
  }

  public getRecords(): TestAnswerRecord[] {
    return [...this.records];
  }

  private pickWordByDifficulty(targetDiff: number): VocabWord {
    const offsets = [0, -1, 1, -2, 2, -3, 3, -4, 4, -5, 5];
    for (const offset of offsets) {
      const d = targetDiff + offset;
      if (d < 1 || d > 6) continue;
      const candidates = (this.wordsByDifficulty.get(d) ?? []).filter(
        (w) => !this.usedWordIds.has(w.wordId)
      );
      if (candidates.length > 0) {
        const chosen = candidates[Math.floor(Math.random() * candidates.length)];
        this.usedWordIds.add(chosen.wordId);
        return chosen;
      }
    }
    return this.allWords[Math.floor(Math.random() * this.allWords.length)];
  }

  private buildOptions(target: VocabWord): TestOption[] {
    const samePosPool = (this.wordsByPos.get(target.pos) ?? []).filter(
      (w) => w.wordId !== target.wordId && w.meaning !== target.meaning
    );
    const fallbackPool = this.allWords.filter(
      (w) => w.wordId !== target.wordId && w.meaning !== target.meaning
    );

    const distractors: VocabWord[] = [];
    const usedMeanings = new Set<string>([target.meaning]);

    for (const candidate of shuffle(samePosPool)) {
      if (distractors.length >= 3) break;
      if (!usedMeanings.has(candidate.meaning)) {
        usedMeanings.add(candidate.meaning);
        distractors.push(candidate);
      }
    }

    if (distractors.length < 3) {
      for (const candidate of shuffle(fallbackPool)) {
        if (distractors.length >= 3) break;
        if (!usedMeanings.has(candidate.meaning)) {
          usedMeanings.add(candidate.meaning);
          distractors.push(candidate);
        }
      }
    }

    const rawOptions: TestOption[] = [
      { id: target.wordId, meaning: target.meaning, isCorrect: true },
      ...distractors.map((d) => ({
        id: d.wordId,
        meaning: d.meaning,
        isCorrect: false,
      })),
    ];

    return shuffle(rawOptions);
  }

  private generateNextQuestion(): void {
    if (this.currentIndex >= TEST_TOTAL_QUESTIONS) {
      this.currentQuestion = null;
      return;
    }

    const questionNumber = this.currentIndex + 1;
    const targetDiff =
      questionNumber <= CALIBRATION_QUESTIONS
        ? CALIBRATION_SCHEDULE[questionNumber - 1]
        : this.currentDifficulty;

    const word = this.pickWordByDifficulty(targetDiff);
    this.currentQuestion = {
      index: questionNumber,
      word,
      difficulty: word.difficulty,
      options: this.buildOptions(word),
    };
  }

  public submitAnswer(
    selectedOptionId: string | 'unknown' | 'timeout',
    elapsedMs: number
  ): TestAnswerRecord | null {
    if (!this.currentQuestion) return null;

    const q = this.currentQuestion;
    const isCorrect =
      selectedOptionId !== 'unknown' &&
      selectedOptionId !== 'timeout' &&
      q.options.some((opt) => opt.id === selectedOptionId && opt.isCorrect);

    const record: TestAnswerRecord = {
      questionIndex: q.index,
      word: q.word,
      difficulty: q.difficulty,
      selectedOptionId,
      isCorrect,
      elapsedMs,
    };
    this.records.push(record);
    this.currentIndex += 1;

    if (this.currentIndex === CALIBRATION_QUESTIONS) {
      const calibrationScore = this.records.reduce(
        (sum, r) => sum + (r.isCorrect ? r.difficulty : 0),
        0
      );
      const maxScore = this.records.reduce((sum, r) => sum + r.difficulty, 0);
      const ratio = maxScore > 0 ? calibrationScore / maxScore : 0.5;
      this.currentDifficulty = Math.min(6, Math.max(1, Math.round(1 + ratio * 5)));
      this.consecutiveCorrect = 0;
    } else if (this.currentIndex > CALIBRATION_QUESTIONS) {
      if (isCorrect) {
        this.consecutiveCorrect += 1;
        if (this.consecutiveCorrect >= 2) {
          this.currentDifficulty = Math.min(6, this.currentDifficulty + 1);
          this.consecutiveCorrect = 0;
        }
      } else {
        this.consecutiveCorrect = 0;
        this.currentDifficulty = Math.max(1, this.currentDifficulty - 1);
      }
    }

    this.generateNextQuestion();
    return record;
  }

  /**
   * 生成词汇量测试报告：
   * - 修复 LVP-05：接受可选 `meta` 参数，覆盖率分母与本区实录词数 100% 对齐
   * - 修复 LVP-06：估算词汇量收敛于 [100, 8500]，全错时不展示生硬的 0，并附带水平阶段标签
   */
  public buildReport(meta?: VocabMetaIndex | null): VocabTestReport {
    const rawStats: Record<number, { correct: number; total: number }> = {
      1: { correct: 0, total: 0 },
      2: { correct: 0, total: 0 },
      3: { correct: 0, total: 0 },
      4: { correct: 0, total: 0 },
      5: { correct: 0, total: 0 },
      6: { correct: 0, total: 0 },
    };

    let correctCount = 0;
    const wrongWords: VocabWord[] = [];
    const seenWrong = new Set<string>();

    for (const r of this.records) {
      rawStats[r.difficulty].total += 1;
      if (r.isCorrect) {
        rawStats[r.difficulty].correct += 1;
        correctCount += 1;
      } else if (!seenWrong.has(r.word.wordId)) {
        seenWrong.add(r.word.wordId);
        wrongWords.push(r.word);
      }
    }

    const totalQuestions = this.records.length || 1;
    const overallRate = correctCount / totalQuestions;

    const testedLevels = [1, 2, 3, 4, 5, 6].filter((d) => rawStats[d].total > 0);
    const minTested = testedLevels[0] ?? 1;
    const maxTested = testedLevels[testedLevels.length - 1] ?? 6;

    const levelStats: Record<number, { correct: number; total: number; rate: number }> = {};
    let estimatedTotal = 0;

    for (let d = 1; d <= 6; d++) {
      const { correct, total } = rawStats[d];
      let estimatedRate: number;

      if (total > 0) {
        estimatedRate = (correct + 0.5 * overallRate) / (total + 0.5);
      } else if (d < minTested) {
        const anchor = rawStats[minTested];
        const anchorRate = anchor.total > 0 ? anchor.correct / anchor.total : overallRate;
        estimatedRate = Math.min(0.95, anchorRate + 0.1 * (minTested - d));
      } else if (d > maxTested) {
        const anchor = rawStats[maxTested];
        const anchorRate = anchor.total > 0 ? anchor.correct / anchor.total : overallRate;
        estimatedRate = Math.max(0.02, anchorRate * Math.pow(0.45, d - maxTested));
      } else {
        estimatedRate = overallRate;
      }

      levelStats[d] = {
        correct,
        total,
        rate: Number(estimatedRate.toFixed(3)),
      };
      estimatedTotal += DIFFICULTY_BAND_WEIGHTS[d] * estimatedRate;
    }

    const rounded = Math.round(estimatedTotal / 10) * 10;
    const estimatedVocab = Math.min(
      MAX_ESTIMATED_VOCAB,
      Math.max(MIN_ESTIMATED_VOCAB, rounded)
    );

    const zoneCoverages: ZoneCoverageReport[] = ZONE_LIST.map((z) => {
      const [minD, maxD] = z.difficultyRange;
      let bandRateSum = 0;
      let bandCount = 0;
      for (let d = minD; d <= maxD; d++) {
        bandRateSum += levelStats[d].rate;
        bandCount += 1;
      }
      const bandAvgRate = bandCount > 0 ? bandRateSum / bandCount : overallRate;
      const actualZoneVocab =
        meta?.zones?.[z.id as BuiltInZoneId]?.count ?? z.targetVocab;
      const volumeRatio = actualZoneVocab > 0 ? Math.min(1, estimatedVocab / actualZoneVocab) : 0;
      const coverage = Math.round(
        Math.min(100, Math.max(0, (bandAvgRate * 0.6 + volumeRatio * 0.4) * 100))
      );

      return {
        zone: z.id,
        zoneName: z.name,
        shortName: z.shortName,
        targetVocab: actualZoneVocab,
        coveragePercent: coverage,
      };
    });

    return {
      estimatedVocab,
      levelLabel: getVocabLevelLabel(estimatedVocab),
      totalQuestions: this.records.length,
      correctCount,
      accuracyPercent: Math.round((correctCount / totalQuestions) * 100),
      levelStats,
      zoneCoverages,
      wrongWords,
      records: [...this.records],
    };
  }
}

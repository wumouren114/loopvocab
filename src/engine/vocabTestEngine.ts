import type { BuiltInZoneId, VocabMetaIndex, VocabWord, ZoneId } from '../types/vocab';
import { ZONE_LIST } from '../data/vocabRegistry';

/**
 * ============================================================================
 * 严谨三关自适应词汇量测评引擎（VocabTestEngine v2.2 · 3关 × 20词 = 60题）
 * ============================================================================
 * 设计目标：彻底解决单轮 40 题“草率、易蒙对、结果虚高”的问题
 *
 * 三关结构（每关 20 题，共 60 题，全程不重复抽词）：
 * - 第一关（1~20 题，每题 6 秒）：【全档粗筛定位】
 *   在 Lv.1~Lv.6 均匀抽样（每档 3~4 题），快速摸清基准能力区间。
 * - 第二关（21~40 题，每题 6 秒）：【边界阶梯精测】
 *   从第一关定位的基准难度起步，连对 2 题难度 +1，答错/超时/选不认识立即 -1，
 *   密集探测用户真实能力边界。
 * - 第三关（41~60 题，每题 5 秒）：【高压防猜复核】
 *   锁定前两关表现最高的边界 1~2 个难度档位，抽取 20 个全新词进行限时 5 秒复核验证，
 *   检验前两关高分究竟是真掌握还是运气蒙对。
 *
 * 三重防虚高测算公式：
 * 1. 四选一盲猜折减（Guessing Correction）：
 *    区分“选错选项（试图猜测）”与“诚实点完全不认识”。某档位猜测答错比例越高，
 *    按经典测量学修正公式 p_adj = max(0, (p_raw - g) / (1 - g)) 剔除 25% 随机蒙对水分
 *    （诚实选“完全不认识”不触发额外猜测惩罚，鼓励如实作答）。
 * 2. 第三关复核校准（Verification Damping）：
 *    若第三关在边界高档位的正确率低于前两关对应档位，自动对高档位掌握率施加下调权重，
 *    挤出前两关的虚高成分。
 * 3. 加权词频带宽积分：
 *    6 档带宽权重 {1:800, 2:1000, 3:1500, 4:1500, 5:1700, 6:2000}，收敛于 [100, 8500]。
 */
export const STAGE_COUNT = 3;
export const QUESTIONS_PER_STAGE = 20;
export const TEST_TOTAL_QUESTIONS = STAGE_COUNT * QUESTIONS_PER_STAGE; // 60 题

export const STAGE_CONFIGS = [
  {
    stage: 1 as const,
    name: '第一关 · 全档粗筛',
    shortName: '第 1 关',
    description: '均匀覆盖 Lv.1~Lv.6 全难度档位，快速锁定你的基准能力区间',
    questionCount: QUESTIONS_PER_STAGE,
    timeLimitSec: 6,
  },
  {
    stage: 2 as const,
    name: '第二关 · 边界阶梯精测',
    shortName: '第 2 关',
    description: '基于第一关基准实时升降难度，精准收敛你的词汇能力边界',
    questionCount: QUESTIONS_PER_STAGE,
    timeLimitSec: 6,
  },
  {
    stage: 3 as const,
    name: '第三关 · 高压防猜复核',
    shortName: '第 3 关',
    description: '围绕前两关高档位边界抽取 20 个新词，每题限时 5 秒复核防虚高',
    questionCount: QUESTIONS_PER_STAGE,
    timeLimitSec: 5,
  },
] as const;

export type TestStageNumber = 1 | 2 | 3;

export const MIN_ESTIMATED_VOCAB = 100;
export const MAX_ESTIMATED_VOCAB = 8500;

export const DIFFICULTY_BAND_WEIGHTS: Record<number, number> = {
  1: 800,
  2: 1000,
  3: 1500,
  4: 1500,
  5: 1700,
  6: 2000,
};

/** 第一关 20 题：均匀覆盖 Lv.1~Lv.6（Lv.1/6 各 3 题，Lv.2~5 各 3~4 题） */
const STAGE1_SCHEDULE: Array<1 | 2 | 3 | 4 | 5 | 6> = [
  1, 2, 3, 4, 5, 6,
  1, 2, 3, 4, 5, 6,
  2, 3, 4, 5,
  1, 3, 4, 6,
];

export interface TestOption {
  id: string;
  meaning: string;
  isCorrect: boolean;
}

export interface TestQuestion {
  index: number; // 全局题号 1 ~ 60
  stage: TestStageNumber; // 当前关卡 1 | 2 | 3
  stageIndex: number; // 本关题号 1 ~ 20
  timeLimitSec: number; // 本题限时（第 1/2 关 6s，第 3 关 5s）
  word: VocabWord;
  difficulty: number;
  options: TestOption[];
}

export interface TestAnswerRecord {
  questionIndex: number;
  stage: TestStageNumber;
  word: VocabWord;
  difficulty: number;
  selectedOptionId: string | 'unknown' | 'timeout';
  isCorrect: boolean;
  isGuessedWrong: boolean; // 选了错误释义（而非诚实点“完全不认识”或超时）
  elapsedMs: number;
}

export interface StageSummary {
  stage: TestStageNumber;
  name: string;
  total: number;
  correct: number;
  accuracyPercent: number;
  guessedWrongCount: number;
  avgElapsedSec: number;
  focusDifficulty: number;
}

export interface ZoneCoverageReport {
  zone: ZoneId;
  zoneName: string;
  shortName: string;
  targetVocab: number;
  coveragePercent: number;
}

export interface VocabTestReport {
  estimatedVocab: number;
  levelLabel: string;
  confidenceLabel: '高可信' | '较可信' | '存在盲猜修正';
  guessingPenaltyNote: string;
  totalQuestions: number;
  correctCount: number;
  accuracyPercent: number;
  stageSummaries: StageSummary[];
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

  private currentIndex = 0; // 已完成题数 0 ~ 60
  private currentDifficulty = 3;
  private consecutiveCorrect = 0;
  private stage3TargetLevels: number[] = [3, 4];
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

  /**
   * 获取指定关卡（1 / 2 / 3）的阶段小结，用于关间休息过渡页与最终报告
   */
  public getStageSummary(stage: TestStageNumber): StageSummary {
    const cfg = STAGE_CONFIGS[stage - 1];
    const stageRecords = this.records.filter((r) => r.stage === stage);
    const total = stageRecords.length;
    const correct = stageRecords.filter((r) => r.isCorrect).length;
    const guessedWrongCount = stageRecords.filter((r) => r.isGuessedWrong).length;
    const avgElapsedSec =
      total > 0
        ? Number(
            (
              stageRecords.reduce((sum, r) => sum + r.elapsedMs, 0) /
              total /
              1000
            ).toFixed(1)
          )
        : 0;

    return {
      stage,
      name: cfg.name,
      total,
      correct,
      accuracyPercent: total > 0 ? Math.round((correct / total) * 100) : 0,
      guessedWrongCount,
      avgElapsedSec,
      focusDifficulty:
        stage === 3 ? this.stage3TargetLevels[0] ?? this.currentDifficulty : this.currentDifficulty,
    };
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

  /**
   * 第二关结束时，计算第三关复核重点档位：
   * 锁定当前边界难度及其相邻档位，专门用于检验高档位是否虚高
   */
  private computeStage3VerificationLevels(): number[] {
    const boundary = this.currentDifficulty;
    const secondary = boundary < 6 ? boundary + 1 : Math.max(1, boundary - 1);
    const lower = Math.max(1, boundary - 1);
    return [boundary, boundary, secondary, lower];
  }

  private generateNextQuestion(): void {
    if (this.currentIndex >= TEST_TOTAL_QUESTIONS) {
      this.currentQuestion = null;
      return;
    }

    const questionNumber = this.currentIndex + 1;
    const stage = (Math.floor(this.currentIndex / QUESTIONS_PER_STAGE) + 1) as TestStageNumber;
    const stageIndex = (this.currentIndex % QUESTIONS_PER_STAGE) + 1;
    const timeLimitSec = STAGE_CONFIGS[stage - 1].timeLimitSec;

    let targetDiff: number;
    if (stage === 1) {
      // 第一关：均匀全档粗筛
      targetDiff = STAGE1_SCHEDULE[stageIndex - 1] ?? 3;
    } else if (stage === 2) {
      // 第二关：自适应阶梯精测
      targetDiff = this.currentDifficulty;
    } else {
      // 第三关：围绕边界档位进行高压复核（同时对明显答错也会下调）
      const patternDiff =
        this.stage3TargetLevels[(stageIndex - 1) % this.stage3TargetLevels.length] ??
        this.currentDifficulty;
      targetDiff = Math.min(6, Math.max(1, Math.round((patternDiff + this.currentDifficulty) / 2)));
    }

    const word = this.pickWordByDifficulty(targetDiff);
    this.currentQuestion = {
      index: questionNumber,
      stage,
      stageIndex,
      timeLimitSec,
      word,
      difficulty: word.difficulty,
      options: this.buildOptions(word),
    };
  }

  /**
   * 提交单题作答，返回本次作答记录与是否刚刚完成当前关卡（用于触发关间小结页）
   */
  public submitAnswer(
    selectedOptionId: string | 'unknown' | 'timeout',
    elapsedMs: number
  ): { record: TestAnswerRecord; stageJustCompleted: TestStageNumber | null } | null {
    if (!this.currentQuestion) return null;

    const q = this.currentQuestion;
    const isCorrect =
      selectedOptionId !== 'unknown' &&
      selectedOptionId !== 'timeout' &&
      q.options.some((opt) => opt.id === selectedOptionId && opt.isCorrect);

    const isGuessedWrong =
      !isCorrect && selectedOptionId !== 'unknown' && selectedOptionId !== 'timeout';

    const record: TestAnswerRecord = {
      questionIndex: q.index,
      stage: q.stage,
      word: q.word,
      difficulty: q.difficulty,
      selectedOptionId,
      isCorrect,
      isGuessedWrong,
      elapsedMs,
    };
    this.records.push(record);
    this.currentIndex += 1;

    // 关卡边界状态流转
    if (this.currentIndex === QUESTIONS_PER_STAGE) {
      // 完成第一关（20 题）：按加权得分率定位第二关起步难度
      const s1 = this.records.slice(0, QUESTIONS_PER_STAGE);
      const weightedHit = s1.reduce((sum, r) => sum + (r.isCorrect ? r.difficulty : 0), 0);
      const weightedMax = s1.reduce((sum, r) => sum + r.difficulty, 0);
      const ratio = weightedMax > 0 ? weightedHit / weightedMax : 0.5;
      this.currentDifficulty = Math.min(6, Math.max(1, Math.round(1 + ratio * 5)));
      this.consecutiveCorrect = 0;
    } else if (this.currentIndex > QUESTIONS_PER_STAGE) {
      // 第二关 & 第三关：自适应难度微调（连对 2 题 +1，答错/超时/不认识 -1）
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

      if (this.currentIndex === QUESTIONS_PER_STAGE * 2) {
        // 第二关结束，锁定第三关复核重点档位
        this.stage3TargetLevels = this.computeStage3VerificationLevels();
      }
    }

    const stageJustCompleted =
      this.currentIndex % QUESTIONS_PER_STAGE === 0 && this.currentIndex < TEST_TOTAL_QUESTIONS
        ? (Math.floor(this.currentIndex / QUESTIONS_PER_STAGE) as TestStageNumber)
        : null;

    this.generateNextQuestion();
    return { record, stageJustCompleted };
  }

  /**
   * 生成三关防虚高词汇量报告
   */
  public buildReport(meta?: VocabMetaIndex | null): VocabTestReport {
    const rawStats: Record<
      number,
      {
        correct: number;
        total: number;
        guessedWrong: number;
        s12Correct: number;
        s12Total: number;
        s3Correct: number;
        s3Total: number;
      }
    > = {};
    for (let d = 1; d <= 6; d++) {
      rawStats[d] = {
        correct: 0,
        total: 0,
        guessedWrong: 0,
        s12Correct: 0,
        s12Total: 0,
        s3Correct: 0,
        s3Total: 0,
      };
    }

    let correctCount = 0;
    let totalGuessedWrong = 0;
    const wrongWords: VocabWord[] = [];
    const seenWrong = new Set<string>();

    for (const r of this.records) {
      const st = rawStats[r.difficulty];
      st.total += 1;
      if (r.stage <= 2) st.s12Total += 1;
      else st.s3Total += 1;

      if (r.isCorrect) {
        st.correct += 1;
        if (r.stage <= 2) st.s12Correct += 1;
        else st.s3Correct += 1;
        correctCount += 1;
      } else {
        if (r.isGuessedWrong) {
          st.guessedWrong += 1;
          totalGuessedWrong += 1;
        }
        if (!seenWrong.has(r.word.wordId)) {
          seenWrong.add(r.word.wordId);
          wrongWords.push(r.word);
        }
      }
    }

    const totalQuestions = this.records.length || 1;
    const overallRawRate = correctCount / totalQuestions;

    // 1. 先计算每个有样本档位的“去盲猜 + 第三关复核校准”真实掌握率
    const levelRates: Record<number, number | null> = {};
    let verificationDropCount = 0;

    for (let d = 1; d <= 6; d++) {
      const st = rawStats[d];
      if (st.total === 0) {
        levelRates[d] = null;
        continue;
      }

      // 原始平滑正确率
      const rawRate = (st.correct + 0.5 * overallRawRate) / (st.total + 0.5);

      // 防虚高机制 A：四选一盲猜折减（仅针对“猜错”行为，诚实选“完全不认识”不罚）
      // 若该档位答错多为盲猜，扣除约 25% 盲猜侥幸得分：p_adj = (p_raw - g) / (1 - g)
      const wrongInLevel = st.total - st.correct;
      const guessRatio = wrongInLevel > 0 ? st.guessedWrong / wrongInLevel : 0;
      const g = 0.25 * guessRatio * (1 - rawRate);
      let adjustedRate = Math.max(0, (rawRate - g) / Math.max(0.5, 1 - g));

      // 防虚高机制 B：第三关复核一致性校准
      // 若第三关在该档位表现明显低于前两关（差值 > 0.12），说明前两关偏虚高，向第三关真实结果靠拢
      if (st.s3Total >= 2 && st.s12Total >= 1) {
        const s12Rate = st.s12Correct / st.s12Total;
        const s3Rate = st.s3Correct / st.s3Total;
        if (s12Rate - s3Rate > 0.12) {
          verificationDropCount += 1;
          adjustedRate = adjustedRate * 0.4 + s3Rate * 0.6;
        }
      }

      levelRates[d] = Math.min(1, Math.max(0, adjustedRate));
    }

    // 2. 填补未落入档位并强制合理单调性防极端跳变
    const testedLevels = [1, 2, 3, 4, 5, 6].filter((d) => levelRates[d] !== null);
    const minTested = testedLevels[0] ?? 1;
    const maxTested = testedLevels[testedLevels.length - 1] ?? 6;

    const levelStats: Record<number, { correct: number; total: number; rate: number }> = {};
    let estimatedTotal = 0;

    for (let d = 1; d <= 6; d++) {
      let rate = levelRates[d];
      if (rate === null) {
        if (d < minTested) {
          const anchor = levelRates[minTested] ?? overallRawRate;
          rate = Math.min(0.95, anchor + 0.08 * (minTested - d));
        } else if (d > maxTested) {
          const anchor = levelRates[maxTested] ?? overallRawRate;
          rate = Math.max(0.01, anchor * Math.pow(0.4, d - maxTested));
        } else {
          rate = overallRawRate;
        }
      }

      levelStats[d] = {
        correct: rawStats[d].correct,
        total: rawStats[d].total,
        rate: Number(rate.toFixed(3)),
      };
      estimatedTotal += DIFFICULTY_BAND_WEIGHTS[d] * rate;
    }

    const rounded = Math.round(estimatedTotal / 10) * 10;
    const estimatedVocab = Math.min(
      MAX_ESTIMATED_VOCAB,
      Math.max(MIN_ESTIMATED_VOCAB, rounded)
    );

    // 可信度与防虚高说明
    const guessWrongRatio = totalGuessedWrong / totalQuestions;
    let confidenceLabel: '高可信' | '较可信' | '存在盲猜修正' = '高可信';
    let guessingPenaltyNote = '三关表现稳定，结果具备较高参考可信度。';

    if (guessWrongRatio >= 0.25 || verificationDropCount >= 2) {
      confidenceLabel = '存在盲猜修正';
      guessingPenaltyNote = `检测到 ${totalGuessedWrong} 次选错猜测或第三关复核回落，已自动执行四选一防虚高折减。`;
    } else if (guessWrongRatio >= 0.12 || verificationDropCount === 1) {
      confidenceLabel = '较可信';
      guessingPenaltyNote = `已结合第三关复核与 ${totalGuessedWrong} 次错选记录完成平滑去水分校准。`;
    }

    const stageSummaries: StageSummary[] = [
      this.getStageSummary(1),
      this.getStageSummary(2),
      this.getStageSummary(3),
    ];

    const zoneCoverages: ZoneCoverageReport[] = ZONE_LIST.map((z) => {
      const [minD, maxD] = z.difficultyRange;
      let bandRateSum = 0;
      let bandCount = 0;
      for (let d = minD; d <= maxD; d++) {
        bandRateSum += levelStats[d].rate;
        bandCount += 1;
      }
      const bandAvgRate = bandCount > 0 ? bandRateSum / bandCount : overallRawRate;
      const actualZoneVocab =
        meta?.zones?.[z.id as BuiltInZoneId]?.count ?? z.targetVocab;
      const volumeRatio =
        actualZoneVocab > 0 ? Math.min(1, estimatedVocab / actualZoneVocab) : 0;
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
      confidenceLabel,
      guessingPenaltyNote,
      totalQuestions: this.records.length,
      correctCount,
      accuracyPercent: Math.round((correctCount / totalQuestions) * 100),
      stageSummaries,
      levelStats,
      zoneCoverages,
      wrongWords,
      records: [...this.records],
    };
  }
}

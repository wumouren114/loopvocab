export type BuiltInZoneId =
  | 'xiaoshengchu'
  | 'zhongkao'
  | 'gaokao'
  | 'cet4'
  | 'cet6'
  | 'kaoyan';

export type CustomZoneId = `custom_${string}`;

export type ZoneId = BuiltInZoneId | CustomZoneId;

export type WordStatus = 'new' | 'learning' | 'mastered';

/**
 * 已掌握单词的掌握来源标记：
 * - green  : 首轮直接认识（或回炉复习直接答对转正）
 * - yellow : 先模糊、后在统一抽查中掌握
 * - red    : 先不认识、后在统一抽查中掌握
 */
export type MasteryMark = 'green' | 'yellow' | 'red';

export type AccentType = 'us' | 'uk';

export type SpeechRate = 0.8 | 1.0 | 1.2;

export type RatingType = 'unknown' | 'fuzzy' | 'known';

export function makeWordId(zone: ZoneId, word: string): string {
  return `${zone}_${word.toLowerCase().trim()}`;
}

export interface VocabWord {
  wordId: string;
  word: string;
  zone: ZoneId;
  phoneticUS: string;
  phoneticUK: string;
  pos: string;
  meaning: string;
  example: string;
  exampleCn: string;
  difficulty: 1 | 2 | 3 | 4 | 5 | 6;
  rootGroup?: string;
}

export interface VocabMetaIndex {
  generatedAt: string;
  totalWords: number;
  zones: Record<
    BuiltInZoneId,
    {
      count: number;
      difficulty: 1 | 2 | 3 | 4 | 5 | 6;
      source: string;
    }
  >;
}

export interface CustomVocabZone {
  id: CustomZoneId;
  name: string;
  shortName: string;
  description: string;
  createdAt: number;
  wordCount: number;
  words: VocabWord[];
}

export interface WordProgress {
  wordId: string;
  zone: ZoneId;
  masteryLevel: number; // 0-5
  errorCount: number;
  nextReviewAt: number; // Unix timestamp (ms)
  lastReviewedAt: number; // Unix timestamp (ms)
  status: WordStatus;
  // V4.1 掌握标记与错词本来源字段
  masteryMark?: MasteryMark; // 'green' | 'yellow' | 'red'
  masteredAt?: number; // 加入已掌握的时间戳（用于按日期排序与筛选）
  inTestWrongBook?: boolean; // 是否处于“测试模式错词本”中
  requeueDelay?: number; // 手动回炉或错词入列后的延迟轮次（0=立刻下一轮, 1=下下轮）
  // 轻快照字段
  word?: string;
  pos?: string;
  meaning?: string;
  phoneticUS?: string;
  phoneticUK?: string;
}

export interface StudySessionLog {
  id?: number;
  zone: ZoneId;
  startedAt: number;
  completedAt: number;
  durationSec: number;
  wordsStudied: number;
  unknownCount: number;
  fuzzyCount: number;
  knownCount: number;
}

export interface VocabTestLog {
  id?: number;
  testedAt: number;
  estimatedVocab: number;
  levelLabel?: string;
  confidenceLabel?: string;
  guessingPenaltyNote?: string;
  correctCount: number;
  totalQuestions: number;
  levelAccuracies: Record<number, { correct: number; total: number }>;
  stageSummaries?: Array<{
    stage: 1 | 2 | 3;
    name: string;
    total: number;
    correct: number;
    accuracyPercent: number;
    avgElapsedSec: number;
  }>;
  zoneCoverages?: Array<{
    zone: ZoneId;
    zoneName: string;
    shortName: string;
    targetVocab: number;
    coveragePercent: number;
  }>;
  wrongWordIds: string[];
  wrongWords?: Array<{
    wordId: string;
    zone: ZoneId;
    word: string;
    pos: string;
    meaning: string;
    phoneticUS: string;
    phoneticUK: string;
  }>;
}

export interface AppSettings {
  accent: AccentType;
  autoPlay: boolean;
  muted: boolean;
  rate: SpeechRate;
  darkMode: boolean;
  sessionTarget: number;
}

export interface ZoneMeta {
  id: ZoneId;
  name: string;
  shortName: string;
  description: string;
  targetVocab: number;
  difficultyRange: [number, number];
  badgeColor: string;
  isCustom?: boolean;
}

export interface BackupPayload {
  version: string;
  exportedAt: string;
  wordProgress: WordProgress[];
  studyLogs: StudySessionLog[];
  testLogs: VocabTestLog[];
  customZones?: CustomVocabZone[];
}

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

export type AccentType = 'us' | 'uk';

export type SpeechRate = 0.8 | 1.0 | 1.2;

export type RatingType = 'unknown' | 'fuzzy' | 'known';

/**
 * 确定性 wordId 生成规则：`${zone}_${word.toLowerCase().trim()}`
 * 确保全量词库迭代更新后，IndexedDB 中的学习进度不会错位
 */
export function makeWordId(zone: ZoneId, word: string): string {
  return `${zone}_${word.toLowerCase().trim()}`;
}

/**
 * 单词词条结构（兼容 360 词 MVP 与全量开源考纲词库）
 * 注：若源词库缺音标或例句则置空字符串，前端优雅隐藏，绝不伪造数据
 */
export interface VocabWord {
  wordId: string;
  word: string;
  zone: ZoneId;
  phoneticUS: string;
  phoneticUK: string;
  pos: string; // e.g. 'n.', 'v.', 'adj.', 'adv.'
  meaning: string; // 核心考义
  example: string; // 简短英文例句（缺省为空字符串）
  exampleCn: string; // 例句中文翻译（缺省为空字符串）
  difficulty: 1 | 2 | 3 | 4 | 5 | 6;
  rootGroup?: string; // 词根聚类标识（多词词簇用于同根联想提示）
}

/**
 * 轻量元数据索引结构（public/data/vocab/meta.json）
 */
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

/**
 * 用户导入的自定义学习区（持久化于 IndexedDB）
 */
export interface CustomVocabZone {
  id: CustomZoneId;
  name: string;
  shortName: string;
  description: string;
  createdAt: number;
  wordCount: number;
  words: VocabWord[];
}

/**
 * IndexedDB 持久化的单词学习状态
 * 附带可选的轻量词条快照字段，使错词本无需拉取全部 6 个全量词库即可秒开渲染
 */
export interface WordProgress {
  wordId: string;
  zone: ZoneId;
  masteryLevel: number; // 0-5
  errorCount: number;
  nextReviewAt: number; // Unix timestamp (ms)
  lastReviewedAt: number; // Unix timestamp (ms)
  status: WordStatus;
  // 可选快照字段（向后兼容旧记录）
  word?: string;
  pos?: string;
  meaning?: string;
  phoneticUS?: string;
  phoneticUK?: string;
}

/**
 * 学习会话记录（用于数据统计）
 */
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

/**
 * 词汇量测试历史记录
 */
export interface VocabTestLog {
  id?: number;
  testedAt: number;
  estimatedVocab: number;
  correctCount: number;
  totalQuestions: number;
  levelAccuracies: Record<number, { correct: number; total: number }>;
  wrongWordIds: string[];
}

/**
 * 全局用户偏好设置（发音 + 主题 + 单次学习目标）
 */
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

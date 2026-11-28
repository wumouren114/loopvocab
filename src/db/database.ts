import Dexie, { type Table } from 'dexie';
import {
  makeWordId,
  type BackupPayload,
  type CustomVocabZone,
  type CustomZoneId,
  type StudySessionLog,
  type VocabTestLog,
  type VocabWord,
  type WordProgress,
  type ZoneId,
} from '../types/vocab';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * LoopVocab IndexedDB 数据库（基于 Dexie.js）
 * - wordProgress : 每个单词的学习状态（以确定性 wordId 为主键）
 * - studyLogs    : 20 分钟学习会话日志
 * - testLogs     : 词汇量测试报告历史
 * - customZones  : 用户通过 JSON/CSV 导入的自定义学习区词库
 */
export class LoopVocabDB extends Dexie {
  wordProgress!: Table<WordProgress, string>;
  studyLogs!: Table<StudySessionLog, number>;
  testLogs!: Table<VocabTestLog, number>;
  customZones!: Table<CustomVocabZone, string>;

  constructor() {
    super('LoopVocabDB');
    this.version(1).stores({
      wordProgress: 'wordId, zone, status, nextReviewAt, errorCount, masteryLevel',
      studyLogs: '++id, zone, completedAt',
      testLogs: '++id, testedAt',
    });
    this.version(2).stores({
      wordProgress: 'wordId, zone, status, nextReviewAt, errorCount, masteryLevel',
      studyLogs: '++id, zone, completedAt',
      testLogs: '++id, testedAt',
      customZones: 'id, createdAt',
    });
  }
}

export const db = new LoopVocabDB();

/**
 * 创建默认的新词学习状态
 */
export function createDefaultProgress(wordId: string, zone: ZoneId): WordProgress {
  return {
    wordId,
    zone,
    masteryLevel: 0,
    errorCount: 0,
    nextReviewAt: 0,
    lastReviewedAt: 0,
    status: 'new',
  };
}

/**
 * 将测试模式答错或不认识的单词一键加入对应备考区生词队列
 */
export async function enqueueWordsToZone(
  words: Array<
    Pick<VocabWord, 'wordId' | 'zone'> &
      Partial<Pick<VocabWord, 'word' | 'pos' | 'meaning' | 'phoneticUS' | 'phoneticUK'>>
  >
): Promise<number> {
  if (words.length === 0) return 0;
  const now = Date.now();
  const existingList = await db.wordProgress.bulkGet(words.map((w) => w.wordId));

  const updates: WordProgress[] = words.map((item, idx) => {
    const prev = existingList[idx];
    return {
      wordId: item.wordId,
      zone: item.zone,
      masteryLevel: 0,
      errorCount: (prev?.errorCount ?? 0) + 1,
      nextReviewAt: now,
      lastReviewedAt: now,
      status: 'learning',
      word: item.word ?? prev?.word,
      pos: item.pos ?? prev?.pos,
      meaning: item.meaning ?? prev?.meaning,
      phoneticUS: item.phoneticUS ?? prev?.phoneticUS,
      phoneticUK: item.phoneticUK ?? prev?.phoneticUK,
    };
  });

  await db.wordProgress.bulkPut(updates);
  return updates.length;
}

/**
 * 标记错词本中的单词为“已掌握”或重置回学习中
 */
export async function updateWordStatusQuick(
  wordId: string,
  zone: ZoneId,
  markMastered: boolean
): Promise<void> {
  const now = Date.now();
  const prev = await db.wordProgress.get(wordId);
  if (markMastered) {
    await db.wordProgress.put({
      ...prev,
      wordId,
      zone,
      masteryLevel: 5,
      errorCount: prev?.errorCount ?? 0,
      nextReviewAt: now + 30 * DAY_MS,
      lastReviewedAt: now,
      status: 'mastered',
    });
  } else {
    await db.wordProgress.put({
      ...prev,
      wordId,
      zone,
      masteryLevel: 0,
      errorCount: Math.max(1, prev?.errorCount ?? 1),
      nextReviewAt: now,
      lastReviewedAt: now,
      status: 'learning',
    });
  }
}

/**
 * 解析 CSV 单行（支持双引号包裹逗号）
 */
function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function clampDifficulty(val: unknown): 1 | 2 | 3 | 4 | 5 | 6 {
  const n = Number(val);
  if (Number.isFinite(n) && n >= 1 && n <= 6) {
    return Math.round(n) as 1 | 2 | 3 | 4 | 5 | 6;
  }
  return 3;
}

/**
 * 解析用户上传的自定义词库（支持 JSON 数组或 CSV 表格）并存入 IndexedDB
 * - JSON 支持标准 VocabWord 字段，也兼容 { word/name, meaning/trans, pos, phoneticUS/usphone, phoneticUK/ukphone, example, exampleCn, difficulty }
 * - CSV 支持表头：word,meaning,pos,phoneticUS,phoneticUK,example,exampleCn,difficulty（至少包含 word 和 meaning）
 */
export async function importCustomVocabZone(
  zoneName: string,
  fileName: string,
  rawContent: string
): Promise<CustomVocabZone> {
  const cleanName = zoneName.trim() || fileName.replace(/\.(json|csv)$/i, '').trim() || '自定义词库';
  const zoneId: CustomZoneId = `custom_${Date.now().toString(36)}`;
  const isCsv = fileName.toLowerCase().endsWith('.csv') || !rawContent.trim().startsWith('[');

  const rawRows: Array<Record<string, unknown>> = [];

  if (isCsv) {
    const lines = rawContent
      .replace(/^\uFEFF/, '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      throw new Error('CSV 文件为空');
    }
    const firstCols = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
    const hasHeader = firstCols.includes('word') || firstCols.includes('meaning');
    const headers = hasHeader
      ? firstCols
      : ['word', 'meaning', 'pos', 'phoneticus', 'phoneticuk', 'example', 'examplecn', 'difficulty'];
    const startIdx = hasHeader ? 1 : 0;

    for (let i = startIdx; i < lines.length; i++) {
      const cols = parseCsvLine(lines[i]);
      const obj: Record<string, unknown> = {};
      headers.forEach((h, idx) => {
        obj[h] = cols[idx] ?? '';
      });
      rawRows.push(obj);
    }
  } else {
    const parsed = JSON.parse(rawContent);
    if (!Array.isArray(parsed)) {
      throw new Error('JSON 词库必须为数组格式 [...]');
    }
    for (const item of parsed) {
      if (item && typeof item === 'object') {
        rawRows.push(item as Record<string, unknown>);
      }
    }
  }

  const seen = new Set<string>();
  const words: VocabWord[] = [];

  for (const row of rawRows) {
    const rawWord = String(row.word ?? row.name ?? '').trim();
    if (!rawWord || !/[a-zA-Z]/.test(rawWord)) continue;
    const key = rawWord.toLowerCase();
    if (seen.has(key)) continue;

    let meaning = String(row.meaning ?? '').trim();
    if (!meaning && Array.isArray(row.trans)) {
      meaning = row.trans.map((t) => String(t)).join('；').trim();
    }
    if (!meaning) continue;

    seen.add(key);
    const phoneticUS = String(row.phoneticUS ?? row.phoneticus ?? row.usphone ?? '').trim();
    const phoneticUK = String(row.phoneticUK ?? row.phoneticuk ?? row.ukphone ?? '').trim();

    words.push({
      wordId: makeWordId(zoneId, rawWord),
      word: rawWord,
      zone: zoneId,
      phoneticUS,
      phoneticUK: phoneticUK || phoneticUS,
      pos: String(row.pos ?? '').trim() || 'n.',
      meaning,
      example: String(row.example ?? '').trim(),
      exampleCn: String(row.exampleCn ?? row.examplecn ?? '').trim(),
      difficulty: clampDifficulty(row.difficulty),
    });
  }

  if (words.length === 0) {
    throw new Error('未解析出有效词条，请确认包含 word 与 meaning 字段');
  }

  const customZone: CustomVocabZone = {
    id: zoneId,
    name: cleanName,
    shortName: cleanName.slice(0, 6),
    description: `用户自定义导入词库（共 ${words.length} 词）`,
    createdAt: Date.now(),
    wordCount: words.length,
    words,
  };

  await db.customZones.put(customZone);
  return customZone;
}

/**
 * 删除自定义学习区及其对应学习进度
 */
export async function deleteCustomVocabZone(zoneId: CustomZoneId): Promise<void> {
  await db.transaction('rw', db.customZones, db.wordProgress, async () => {
    await db.customZones.delete(zoneId);
    await db.wordProgress.where('zone').equals(zoneId).delete();
  });
}

/**
 * 导出全部学习数据为 JSON 备份对象
 */
export async function exportBackupJSON(): Promise<BackupPayload> {
  const [wordProgress, studyLogs, testLogs, customZones] = await Promise.all([
    db.wordProgress.toArray(),
    db.studyLogs.toArray(),
    db.testLogs.toArray(),
    db.customZones.toArray(),
  ]);
  return {
    version: '2.0.0',
    exportedAt: new Date().toISOString(),
    wordProgress,
    studyLogs,
    testLogs,
    customZones,
  };
}

/**
 * 从 JSON 备份导入并合并学习数据
 */
export async function importBackupJSON(raw: string): Promise<{
  progressCount: number;
  studyLogCount: number;
  testLogCount: number;
  customZoneCount: number;
}> {
  const parsed = JSON.parse(raw) as Partial<BackupPayload>;
  if (!parsed || !Array.isArray(parsed.wordProgress)) {
    throw new Error('备份文件格式无效：缺少 wordProgress 数组');
  }

  const validProgress = parsed.wordProgress.filter(
    (p): p is WordProgress =>
      typeof p?.wordId === 'string' &&
      typeof p?.zone === 'string' &&
      typeof p?.masteryLevel === 'number'
  );

  const validCustomZones = Array.isArray(parsed.customZones)
    ? parsed.customZones.filter(
        (z): z is CustomVocabZone =>
          typeof z?.id === 'string' && Array.isArray(z?.words)
      )
    : [];

  await db.transaction(
    'rw',
    db.wordProgress,
    db.studyLogs,
    db.testLogs,
    db.customZones,
    async () => {
      if (validProgress.length > 0) {
        await db.wordProgress.bulkPut(validProgress);
      }
      if (Array.isArray(parsed.studyLogs) && parsed.studyLogs.length > 0) {
        const cleanedLogs = parsed.studyLogs.map(({ id: _ignored, ...rest }) => rest);
        await db.studyLogs.bulkAdd(cleanedLogs);
      }
      if (Array.isArray(parsed.testLogs) && parsed.testLogs.length > 0) {
        const cleanedTests = parsed.testLogs.map(({ id: _ignored, ...rest }) => rest);
        await db.testLogs.bulkAdd(cleanedTests);
      }
      if (validCustomZones.length > 0) {
        await db.customZones.bulkPut(validCustomZones);
      }
    }
  );

  return {
    progressCount: validProgress.length,
    studyLogCount: Array.isArray(parsed.studyLogs) ? parsed.studyLogs.length : 0,
    testLogCount: Array.isArray(parsed.testLogs) ? parsed.testLogs.length : 0,
    customZoneCount: validCustomZones.length,
  };
}

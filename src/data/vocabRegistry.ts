import type {
  BuiltInZoneId,
  CustomVocabZone,
  VocabMetaIndex,
  VocabWord,
  ZoneId,
  ZoneMeta,
} from '../types/vocab';
import { db } from '../db/database';

/**
 * 6 大内置考纲学习区元信息配置
 * 已移除 src/ 下的静态全量 import，所有全量词库均通过 public/data/vocab/*.json 按需懒加载
 */
export const BUILTIN_ZONE_LIST: ZoneMeta[] = [
  {
    id: 'xiaoshengchu',
    name: '小升初核心词',
    shortName: '小升初',
    description: '人教版小学 3~6 年级全量核心考纲词，夯实基础拼读',
    targetVocab: 819,
    difficultyRange: [1, 1],
    badgeColor: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300',
  },
  {
    id: 'zhongkao',
    name: '中考必考词',
    shortName: '中考',
    description: '初中课标全量考纲词，全面覆盖阅读与完形高频考点',
    targetVocab: 1987,
    difficultyRange: [1, 2],
    badgeColor: 'bg-teal-100 text-teal-700 dark:bg-teal-950/60 dark:text-teal-300',
  },
  {
    id: 'gaokao',
    name: '高考冲刺词',
    shortName: '高考',
    description: '高中 3500 全量考纲词，兼顾熟词僻义与书面表达',
    targetVocab: 3743,
    difficultyRange: [2, 3],
    badgeColor: 'bg-sky-100 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300',
  },
  {
    id: 'cet4',
    name: '大学英语四级',
    shortName: '四级',
    description: 'CET-4 全量真题高频词，突破听力与阅读核心词汇关',
    targetVocab: 4544,
    difficultyRange: [3, 4],
    badgeColor: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300',
  },
  {
    id: 'cet6',
    name: '大学英语六级',
    shortName: '六级',
    description: 'CET-6 全量进阶学术与新闻高频词，攻克长难句瓶颈',
    targetVocab: 3991,
    difficultyRange: [4, 5],
    badgeColor: 'bg-violet-100 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300',
  },
  {
    id: 'kaoyan',
    name: '考研英语核心词',
    shortName: '考研',
    description: '考研大纲全量学术与逻辑词，直击外刊阅读核心',
    targetVocab: 5046,
    difficultyRange: [5, 6],
    badgeColor: 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
  },
];

// 兼容旧引用别名
export const ZONE_LIST = BUILTIN_ZONE_LIST;

export const BUILTIN_ZONE_MAP: Record<BuiltInZoneId, ZoneMeta> = BUILTIN_ZONE_LIST.reduce(
  (acc, item) => {
    acc[item.id as BuiltInZoneId] = item;
    return acc;
  },
  {} as Record<BuiltInZoneId, ZoneMeta>
);

export function isCustomZoneId(zone: ZoneId): zone is `custom_${string}` {
  return zone.startsWith('custom_');
}

export function customZoneToMeta(cz: CustomVocabZone): ZoneMeta {
  return {
    id: cz.id,
    name: cz.name,
    shortName: cz.shortName,
    description: cz.description,
    targetVocab: cz.wordCount,
    difficultyRange: [1, 6],
    badgeColor: 'bg-fuchsia-100 text-fuchsia-700 dark:bg-fuchsia-950/60 dark:text-fuchsia-300',
    isCustom: true,
  };
}

export function getZoneMeta(
  zone: ZoneId,
  customZones: CustomVocabZone[] = []
): ZoneMeta {
  if (!isCustomZoneId(zone)) {
    return BUILTIN_ZONE_MAP[zone as BuiltInZoneId];
  }
  const found = customZones.find((c) => c.id === zone);
  if (found) return customZoneToMeta(found);
  return {
    id: zone,
    name: '自定义词库',
    shortName: '自定义',
    description: '用户导入的自定义词库',
    targetVocab: 0,
    difficultyRange: [1, 6],
    badgeColor: 'bg-fuchsia-100 text-fuchsia-700 dark:bg-fuchsia-950/60 dark:text-fuchsia-300',
    isCustom: true,
  };
}

// ============================================================================
// 内存缓存 + 并发请求去重（避免重复 fetch 同一大词库 JSON）
// ============================================================================
let metaCache: VocabMetaIndex | null = null;
let metaPromise: Promise<VocabMetaIndex> | null = null;

let testPoolCache: VocabWord[] | null = null;
let testPoolPromise: Promise<VocabWord[]> | null = null;

const zoneWordsCache = new Map<ZoneId, VocabWord[]>();
const zoneInflight = new Map<ZoneId, Promise<VocabWord[]>>();

/**
 * 1. 首页秒开：仅加载轻量元数据索引 public/data/vocab/meta.json（< 1KB）
 */
export async function loadVocabMeta(): Promise<VocabMetaIndex> {
  if (metaCache) return metaCache;
  if (!metaPromise) {
    metaPromise = fetch('/data/vocab/meta.json')
      .then((res) => {
        if (!res.ok) throw new Error(`无法加载词库索引 meta.json (HTTP ${res.status})`);
        return res.json() as Promise<VocabMetaIndex>;
      })
      .then((data) => {
        metaCache = data;
        return data;
      })
      .finally(() => {
        metaPromise = null;
      });
  }
  return metaPromise;
}

/**
 * 2. 按需懒加载指定学习区的全量词库（并写入内存缓存）
 *    - 内置区：fetch('/data/vocab/${zone}.json')
 *    - 自定义区：直接从 IndexedDB customZones 读取
 */
export async function loadZoneWords(zone: ZoneId): Promise<VocabWord[]> {
  if (isCustomZoneId(zone)) {
    const custom = await db.customZones.get(zone);
    return custom?.words ?? [];
  }

  const cached = zoneWordsCache.get(zone);
  if (cached) return cached;

  let inflight = zoneInflight.get(zone);
  if (!inflight) {
    inflight = fetch(`/data/vocab/${zone}.json`)
      .then((res) => {
        if (!res.ok) throw new Error(`无法加载 ${zone} 词库 (HTTP ${res.status})`);
        return res.json() as Promise<VocabWord[]>;
      })
      .then((words) => {
        zoneWordsCache.set(zone, words);
        return words;
      })
      .finally(() => {
        zoneInflight.delete(zone);
      });
    zoneInflight.set(zone, inflight);
  }
  return inflight;
}

/**
 * 3. 测试模式极速启动：仅加载 1800 词轻量抽样池 public/data/vocab/test-pool.json
 */
export async function loadTestPool(): Promise<VocabWord[]> {
  if (testPoolCache) return testPoolCache;
  if (!testPoolPromise) {
    testPoolPromise = fetch('/data/vocab/test-pool.json')
      .then((res) => {
        if (!res.ok) throw new Error(`无法加载测试抽样池 test-pool.json (HTTP ${res.status})`);
        return res.json() as Promise<VocabWord[]>;
      })
      .then((words) => {
        testPoolCache = words;
        return words;
      })
      .finally(() => {
        testPoolPromise = null;
      });
  }
  return testPoolPromise;
}

/**
 * 仅从当前已缓存的内存词库中同步查找单词（零额外网络开销）
 */
export function findCachedWordById(wordId: string, zone?: ZoneId): VocabWord | undefined {
  if (zone && zoneWordsCache.has(zone)) {
    return zoneWordsCache.get(zone)?.find((w) => w.wordId === wordId);
  }
  for (const list of zoneWordsCache.values()) {
    const found = list.find((w) => w.wordId === wordId);
    if (found) return found;
  }
  return undefined;
}

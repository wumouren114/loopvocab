#!/usr/bin/env node
/**
 * LoopVocab 全量开源考纲词库自动拉取与清洗脚本（v2.1 · 全量音标补全 + 12 词性归一化）
 * ============================================================================
 * 数据源（优先走 fastly.jsdelivr.net CDN 加速，失败自动回退 GitHub Raw，离线支持 raw_vocab/ 本地兜底）：
 * - xiaoshengchu (难度 1): RealKai42/qwerty-learner 人教版小学 3~6 年级 8 册合并去重
 * - zhongkao     (难度 2): KyleBing/english-vocabulary json/1-初中-顺序.json
 * - gaokao       (难度 3): KyleBing/english-vocabulary json/2-高中-顺序.json
 * - cet4         (难度 4): KyleBing/english-vocabulary json/3-CET4-顺序.json
 * - cet6         (难度 5): KyleBing/english-vocabulary json/4-CET6-顺序.json
 * - kaoyan       (难度 6): KyleBing/english-vocabulary json/5-考研-顺序.json
 *
 * 音标与词性补全源（修复 LVP-01 / LVP-03 / LVP-04 / LVP-08）：
 * - RealKai42/qwerty-learner 公开词典（含独立 usphone / ukphone）
 * - skywind3000/ECDICT ecdict.mini.csv（补充缺失音标与主词性）
 *
 * 输出目录：public/data/vocab/
 * - {zone}.json     : 6 个分区全量清洗后的标准 VocabWord[] JSON
 * - meta.json       : 首页秒开专用轻量元数据索引
 * - test-pool.json  : 测试模式极速启动抽样池（每难度档位均匀抽取 300 词，共 1800 词）
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const OUTPUT_DIR = path.join(PROJECT_ROOT, 'public', 'data', 'vocab');
const RAW_FALLBACK_DIR = path.join(PROJECT_ROOT, 'raw_vocab');

const USER_AGENT =
  'Mozilla/5.0 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)';

const TEST_POOL_PER_LEVEL = 300;

/** 严格 12 种标准词性枚举（避免测试模式同词性干扰项池碎片化） */
const VALID_POS_SET = new Set([
  'n.',
  'v.',
  'adj.',
  'adv.',
  'prep.',
  'pron.',
  'conj.',
  'num.',
  'art.',
  'int.',
  'aux.',
  'phr.',
]);

const PEP_PRIMARY_FILES = [
  'PEPXiaoXue3_1_T.json',
  'PEPXiaoXue3_2_T.json',
  'PEPXiaoXue4_1_T.json',
  'PEPXiaoXue4_2_T.json',
  'PEPXiaoXue5_1_T.json',
  'PEPXiaoXue5_2_T.json',
  'PEPXiaoXue6_1_T.json',
  'PEPXiaoXue6_2_T.json',
];

/** 仅用于音标补全的 qwerty-learner 词典列表（含美/英双音标） */
const QWERTY_PHONETIC_DICTS = [
  'ChuZhongluan_2_T.json',
  'GaoZhongluan_2_T.json',
  'CET4_T.json',
  'CET6_T.json',
  'KaoYan_3_T.json',
  'TOEFL_3_T.json',
  'IELTS_3_T.json',
  'GRE_3_T.json',
  'Level4luan_2_T.json',
  'Level8luan_2_T.json',
];

const ECDICT_MINI_SPEC = {
  localName: 'ecdict.mini.csv',
  cdnUrl: 'https://fastly.jsdelivr.net/gh/skywind3000/ECDICT@master/ecdict.mini.csv',
  rawUrl: 'https://raw.githubusercontent.com/skywind3000/ECDICT/master/ecdict.mini.csv',
};

const ZONE_SOURCES = [
  {
    zone: 'xiaoshengchu',
    difficulty: 1,
    sourceLabel: 'RealKai42/qwerty-learner (PEPXiaoXue 3~6)',
    files: PEP_PRIMARY_FILES.map((file) => ({
      localName: file,
      cdnUrl: `https://fastly.jsdelivr.net/gh/RealKai42/qwerty-learner@master/public/dicts/${file}`,
      rawUrl: `https://raw.githubusercontent.com/RealKai42/qwerty-learner/master/public/dicts/${file}`,
      format: 'qwerty',
    })),
  },
  {
    zone: 'zhongkao',
    difficulty: 2,
    sourceLabel: 'KyleBing/english-vocabulary (1-初中-顺序.json)',
    files: [
      {
        localName: '1-初中-顺序.json',
        cdnUrl: `https://fastly.jsdelivr.net/gh/KyleBing/english-vocabulary@master/json/${encodeURIComponent('1-初中-顺序.json')}`,
        rawUrl: `https://raw.githubusercontent.com/KyleBing/english-vocabulary/master/json/${encodeURIComponent('1-初中-顺序.json')}`,
        format: 'kylebing',
      },
    ],
  },
  {
    zone: 'gaokao',
    difficulty: 3,
    sourceLabel: 'KyleBing/english-vocabulary (2-高中-顺序.json)',
    files: [
      {
        localName: '2-高中-顺序.json',
        cdnUrl: `https://fastly.jsdelivr.net/gh/KyleBing/english-vocabulary@master/json/${encodeURIComponent('2-高中-顺序.json')}`,
        rawUrl: `https://raw.githubusercontent.com/KyleBing/english-vocabulary/master/json/${encodeURIComponent('2-高中-顺序.json')}`,
        format: 'kylebing',
      },
    ],
  },
  {
    zone: 'cet4',
    difficulty: 4,
    sourceLabel: 'KyleBing/english-vocabulary (3-CET4-顺序.json)',
    files: [
      {
        localName: '3-CET4-顺序.json',
        cdnUrl: `https://fastly.jsdelivr.net/gh/KyleBing/english-vocabulary@master/json/${encodeURIComponent('3-CET4-顺序.json')}`,
        rawUrl: `https://raw.githubusercontent.com/KyleBing/english-vocabulary/master/json/${encodeURIComponent('3-CET4-顺序.json')}`,
        format: 'kylebing',
      },
    ],
  },
  {
    zone: 'cet6',
    difficulty: 5,
    sourceLabel: 'KyleBing/english-vocabulary (4-CET6-顺序.json)',
    files: [
      {
        localName: '4-CET6-顺序.json',
        cdnUrl: `https://fastly.jsdelivr.net/gh/KyleBing/english-vocabulary@master/json/${encodeURIComponent('4-CET6-顺序.json')}`,
        rawUrl: `https://raw.githubusercontent.com/KyleBing/english-vocabulary/master/json/${encodeURIComponent('4-CET6-顺序.json')}`,
        format: 'kylebing',
      },
    ],
  },
  {
    zone: 'kaoyan',
    difficulty: 6,
    sourceLabel: 'KyleBing/english-vocabulary (5-考研-顺序.json)',
    files: [
      {
        localName: '5-考研-顺序.json',
        cdnUrl: `https://fastly.jsdelivr.net/gh/KyleBing/english-vocabulary@master/json/${encodeURIComponent('5-考研-顺序.json')}`,
        rawUrl: `https://raw.githubusercontent.com/KyleBing/english-vocabulary/master/json/${encodeURIComponent('5-考研-顺序.json')}`,
        format: 'kylebing',
      },
    ],
  },
];

async function fetchTextWithTimeout(url, timeoutMs = 25000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': USER_AGENT },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

async function loadSourceText(fileSpec, optional = false) {
  try {
    return await fetchTextWithTimeout(fileSpec.cdnUrl);
  } catch (cdnErr) {
    if (!optional) {
      console.warn(`  [CDN回退] ${fileSpec.localName}: ${cdnErr.message}，尝试 GitHub Raw...`);
    }
  }

  try {
    return await fetchTextWithTimeout(fileSpec.rawUrl);
  } catch (rawErr) {
    if (!optional) {
      console.warn(`  [Raw回退] ${fileSpec.localName}: ${rawErr.message}，尝试本地 raw_vocab/...`);
    }
  }

  const localPath = path.join(RAW_FALLBACK_DIR, fileSpec.localName);
  try {
    const rawText = await fs.readFile(localPath, 'utf-8');
    console.log(`  [本地命中] 已从 ${localPath} 读取`);
    return rawText;
  } catch {
    if (optional) return null;
    throw new Error(
      `无法获取 ${fileSpec.localName}。\n` +
        `请手动下载该文件并放置到 raw_vocab/${fileSpec.localName} 后重试：\n` +
        `  CDN : ${fileSpec.cdnUrl}\n` +
        `  Raw : ${fileSpec.rawUrl}`
    );
  }
}

async function loadSourceJson(fileSpec, optional = false) {
  const text = await loadSourceText(fileSpec, optional);
  if (text === null) return null;
  return JSON.parse(text);
}

/**
 * 清理非 ASCII 变音符（如 resumé -> resume），保证全库纯 ASCII 与音频文件名一致（修复 LVP-08）
 */
function sanitizeWord(raw) {
  return String(raw ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function isValidWord(word) {
  if (!word) return false;
  if (!/[a-zA-Z]/.test(word)) return false;
  if (word.length > 48) return false;
  if (/^[^a-zA-Z0-9]+$/.test(word)) return false;
  return true;
}

/**
 * 将任意脏词性写法严格归一化为 12 种标准枚举（修复 LVP-03 / LVP-04）
 */
function normalizePos(rawPos, word = '') {
  if (word && /\s/.test(word.trim())) {
    return 'phr.';
  }
  if (!rawPos) return '';

  // 去除括号注释（如 "(缩作ok)a&ad."）
  const stripped = String(rawPos)
    .replace(/\([^)]*\)/g, ' ')
    .replace(/（[^）]*）/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .trim()
    .toLowerCase();

  if (!stripped) return '';
  if (stripped.includes('article')) return 'art.';
  if (stripped.includes('phrase')) return 'phr.';
  if (stripped.includes('interj')) return 'int.';

  const tokens = stripped.split(/[&/,;.\s]+/).filter(Boolean);
  for (const tok of tokens) {
    if (tok === 'n' || tok === 'noun' || tok === 'pl' || tok === 'u' || tok === 'c') return 'n.';
    if (tok === 'v' || tok === 'vt' || tok === 'vi' || tok === 'verb') return 'v.';
    if (tok === 'adj' || tok === 'a' || tok === 'adjective') return 'adj.';
    if (tok === 'adv' || tok === 'ad' || tok === 'adverb') return 'adv.';
    if (tok === 'prep' || tok === 'preposition') return 'prep.';
    if (tok === 'pron' || tok === 'pronoun') return 'pron.';
    if (tok === 'conj' || tok === 'conjunction') return 'conj.';
    if (tok === 'num' || tok === 'numeral') return 'num.';
    if (tok === 'art') return 'art.';
    if (tok === 'int') return 'int.';
    if (tok === 'aux' || tok === 'modal') return 'aux.';
    if (tok === 'phr') return 'phr.';
  }
  return '';
}

function formatPhonetic(raw) {
  if (!raw) return '';
  const s = String(raw)
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .replace(/^\[+|\]+$/g, '')
    .trim();
  if (!s) return '';
  return `/${s}/`;
}

function condenseMeaning(rawMeaning) {
  if (!rawMeaning) return '';
  const cleaned = String(rawMeaning)
    .replace(/\s+/g, ' ')
    .replace(/\[[^\]]*\]/g, '')
    .trim();

  const parts = cleaned
    .split(/[；;，,]+/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length === 0) return '';

  const picked = [];
  let charBudget = 0;
  for (const part of parts) {
    if (picked.length >= 3) break;
    if (picked.length >= 2 && charBudget + part.length > 26) break;
    if (!picked.includes(part)) {
      picked.push(part);
      charBudget += part.length;
    }
  }
  return picked.join('；');
}

/**
 * 解析 CSV 单行（支持双引号内逗号）
 */
function parseCsvRow(line) {
  const cols = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cols.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cols.push(cur);
  return cols;
}

/**
 * 从 ECDICT pos 列（如 "n:60/v:40"）提取权重最高的主词性
 */
function parseEcdictPos(rawPosCol) {
  if (!rawPosCol) return '';
  const entries = String(rawPosCol)
    .split('/')
    .map((seg) => {
      const [tag, weight] = seg.split(':');
      return { tag: tag?.trim() ?? '', weight: Number(weight) || 0 };
    })
    .filter((e) => e.tag);
  if (entries.length === 0) return '';
  entries.sort((a, b) => b.weight - a.weight);
  const tagMap = {
    n: 'n.',
    v: 'v.',
    a: 'adj.',
    j: 'adj.',
    r: 'adv.',
    p: 'prep.',
    c: 'conj.',
    u: 'pron.',
    m: 'num.',
    d: 'art.',
    i: 'int.',
    t: 'aux.',
  };
  return tagMap[entries[0].tag.toLowerCase()] ?? normalizePos(entries[0].tag);
}

/**
 * 构建全局开源音标 & 词性补全索引（qwerty-learner 双音标 + ECDICT mini）
 */
async function buildEnrichmentMaps() {
  console.log('▶ 加载开源音标与词性补全索引（qwerty-learner + ECDICT）...');
  const phoneticMap = new Map(); // lowerWord -> { us, uk }
  const ecdictPosMap = new Map(); // lowerWord -> canonical pos

  // 1. 拉取 qwerty-learner 双音标词典
  for (const file of QWERTY_PHONETIC_DICTS) {
    const list = await loadSourceJson(
      {
        localName: file,
        cdnUrl: `https://fastly.jsdelivr.net/gh/RealKai42/qwerty-learner@master/public/dicts/${file}`,
        rawUrl: `https://raw.githubusercontent.com/RealKai42/qwerty-learner/master/public/dicts/${file}`,
      },
      true
    );
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const w = sanitizeWord(item?.name).toLowerCase();
      if (!w) continue;
      const us = formatPhonetic(item?.usphone);
      const uk = formatPhonetic(item?.ukphone);
      if (us || uk) {
        const prev = phoneticMap.get(w);
        if (!prev || (!prev.us && us) || (!prev.uk && uk)) {
          phoneticMap.set(w, {
            us: prev?.us || us || uk,
            uk: prev?.uk || uk || us,
          });
        }
      }
    }
  }

  // 2. 拉取 ECDICT mini CSV（补全剩余单词音标 + 为小升初单字补充真实词性）
  const ecdictCsv = await loadSourceText(ECDICT_MINI_SPEC, true);
  if (ecdictCsv) {
    const lines = ecdictCsv.split(/\r?\n/);
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      const cols = parseCsvRow(line);
      // ECDICT 列序：0:word, 1:phonetic, 2:definition, 3:translation, 4:pos
      const w = sanitizeWord(cols[0]).toLowerCase();
      if (!w) continue;

      const ph = formatPhonetic(cols[1]);
      if (ph && !phoneticMap.has(w)) {
        phoneticMap.set(w, { us: ph, uk: ph });
      }

      const pos = parseEcdictPos(cols[4]);
      if (pos && !ecdictPosMap.has(w)) {
        ecdictPosMap.set(w, pos);
      } else if (!ecdictPosMap.has(w) && cols[3]) {
        // 若 pos 列为空，从中文释义前缀（如 "n. 苹果"）提取
        const m = String(cols[3]).trim().match(/^([a-zA-Z]{1,6})\./);
        if (m) {
          const inferred = normalizePos(m[1]);
          if (inferred) ecdictPosMap.set(w, inferred);
        }
      }
    }
  }

  console.log(
    `  ✓ 补全索引就绪：音标库 ${phoneticMap.size.toLocaleString()} 词，词性库 ${ecdictPosMap.size.toLocaleString()} 词\n`
  );
  return { phoneticMap, ecdictPosMap };
}

function mapQwertyEntry(entry, zone, difficulty) {
  const word = sanitizeWord(entry?.name);
  if (!isValidWord(word)) return null;

  const transArr = Array.isArray(entry?.trans) ? entry.trans : [];
  const rawMeaning = transArr.map((t) => String(t).trim()).filter(Boolean).join('；');

  let rawPos = '';
  let meaningBody = rawMeaning;
  const posMatch = rawMeaning.match(/^([a-zA-Z]{1,6})\.\s*(.+)$/);
  if (posMatch) {
    rawPos = posMatch[1];
    meaningBody = posMatch[2];
  }

  const meaning = condenseMeaning(meaningBody);
  if (!meaning) return null;

  const phoneticUS = formatPhonetic(entry?.usphone);
  const phoneticUK = formatPhonetic(entry?.ukphone) || phoneticUS;
  const pos = normalizePos(rawPos, word);

  return {
    wordId: `${zone}_${word.toLowerCase()}`,
    word,
    zone,
    phoneticUS,
    phoneticUK,
    pos,
    meaning,
    example: '',
    exampleCn: '',
    difficulty,
  };
}

function mapKyleBingEntry(entry, zone, difficulty) {
  const word = sanitizeWord(entry?.word);
  if (!isValidWord(word)) return null;

  const translations = Array.isArray(entry?.translations) ? entry.translations : [];
  if (translations.length === 0) return null;

  const primary = translations[0];
  const pos = normalizePos(primary?.type, word);

  const combinedRaw = translations
    .slice(0, 2)
    .map((t) => String(t?.translation ?? '').trim())
    .filter(Boolean)
    .join('；');

  const meaning = condenseMeaning(combinedRaw);
  if (!meaning) return null;

  let example = '';
  let exampleCn = '';
  if (Array.isArray(entry?.sentences) && entry.sentences.length > 0) {
    const s0 = entry.sentences[0];
    example = String(s0?.sentence ?? s0?.sContent ?? '').trim();
    exampleCn = String(s0?.translation ?? s0?.sCn ?? '').trim();
  }

  return {
    wordId: `${zone}_${word.toLowerCase()}`,
    word,
    zone,
    phoneticUS: formatPhonetic(entry?.usphone ?? entry?.phoneticUS),
    phoneticUK: formatPhonetic(entry?.ukphone ?? entry?.phoneticUK),
    pos,
    meaning,
    example,
    exampleCn,
    difficulty,
  };
}

function sampleEvenly(words, count) {
  if (words.length <= count) return [...words];
  const sampled = [];
  const step = words.length / count;
  for (let i = 0; i < count; i++) {
    sampled.push(words[Math.floor(i * step)]);
  }
  return sampled;
}

async function main() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
  console.log('开始拉取并清洗全量开源考纲词库（v2.1）...\n');

  const { phoneticMap, ecdictPosMap } = await buildEnrichmentMaps();
  const kyleBingPosMap = new Map();
  const rawZoneBuckets = [];

  // 第一阶段：拉取并清洗 6 大分区原始数据
  for (const spec of ZONE_SOURCES) {
    console.log(`▶ 拉取学习区 [${spec.zone}] (难度 Lv.${spec.difficulty}) - ${spec.sourceLabel}`);
    const seen = new Set();
    const cleanedWords = [];

    for (const fileSpec of spec.files) {
      const rawList = await loadSourceJson(fileSpec);
      if (!Array.isArray(rawList)) {
        throw new Error(`${fileSpec.localName} 格式异常：期望 JSON 数组`);
      }

      for (const entry of rawList) {
        const mapped =
          fileSpec.format === 'qwerty'
            ? mapQwertyEntry(entry, spec.zone, spec.difficulty)
            : mapKyleBingEntry(entry, spec.zone, spec.difficulty);

        if (!mapped) continue;
        const lowerKey = mapped.word.toLowerCase();
        if (seen.has(lowerKey)) continue;
        seen.add(lowerKey);

        // 记录已有音标与可靠词性供跨库补全
        if (mapped.phoneticUS || mapped.phoneticUK) {
          if (!phoneticMap.has(lowerKey)) {
            phoneticMap.set(lowerKey, {
              us: mapped.phoneticUS || mapped.phoneticUK,
              uk: mapped.phoneticUK || mapped.phoneticUS,
            });
          }
        }
        if (fileSpec.format === 'kylebing' && mapped.pos && !kyleBingPosMap.has(lowerKey)) {
          kyleBingPosMap.set(lowerKey, mapped.pos);
        }

        cleanedWords.push(mapped);
      }
    }

    rawZoneBuckets.push({ spec, words: cleanedWords });
  }

  // 第二阶段：音标补全 + 词性归一化兜底 + 落盘
  const metaZones = {};
  const testPool = [];
  let grandTotal = 0;
  let totalWithPhonetic = 0;
  const globalPosSet = new Set();

  console.log('\n▶ 执行全量音标补全与词性归一化...');
  for (const { spec, words } of rawZoneBuckets) {
    let zonePhoneticHits = 0;

    for (const w of words) {
      const key = w.word.toLowerCase();

      // 1. 补全音标（优先自身 -> phoneticMap -> 词干去复数/过去式温和匹配）
      if (!w.phoneticUS && !w.phoneticUK) {
        const hit =
          phoneticMap.get(key) ??
          (key.endsWith('s') ? phoneticMap.get(key.slice(0, -1)) : undefined);
        if (hit) {
          w.phoneticUS = hit.us;
          w.phoneticUK = hit.uk;
        }
      }
      if (w.phoneticUS || w.phoneticUK) {
        zonePhoneticHits += 1;
        totalWithPhonetic += 1;
      }

      // 2. 补全并严格约束词性在 12 种标准枚举内
      if (!w.pos || !VALID_POS_SET.has(w.pos)) {
        if (/\s/.test(w.word)) {
          w.pos = 'phr.';
        } else {
          w.pos = kyleBingPosMap.get(key) || ecdictPosMap.get(key) || 'n.';
        }
      }
      globalPosSet.add(w.pos);
    }

    const zoneOutPath = path.join(OUTPUT_DIR, `${spec.zone}.json`);
    await fs.writeFile(zoneOutPath, JSON.stringify(words), 'utf-8');

    metaZones[spec.zone] = {
      count: words.length,
      difficulty: spec.difficulty,
      source: spec.sourceLabel,
    };
    grandTotal += words.length;

    const sampled = sampleEvenly(words, TEST_POOL_PER_LEVEL).map((w) => ({
      wordId: w.wordId,
      word: w.word,
      zone: w.zone,
      phoneticUS: w.phoneticUS,
      phoneticUK: w.phoneticUK,
      pos: w.pos,
      meaning: w.meaning,
      example: '',
      exampleCn: '',
      difficulty: w.difficulty,
    }));
    testPool.push(...sampled);

    const phRate = ((zonePhoneticHits / words.length) * 100).toFixed(1);
    const fileStat = await fs.stat(zoneOutPath);
    console.log(
      `  ✓ ${spec.zone.padEnd(13)} | ${String(words.length).padStart(5)} 词 | 音标覆盖 ${phRate.padStart(5)}% | ${(
        fileStat.size / 1024
      ).toFixed(1)} KB`
    );
  }

  const metaPayload = {
    generatedAt: new Date().toISOString(),
    totalWords: grandTotal,
    zones: metaZones,
  };
  await fs.writeFile(
    path.join(OUTPUT_DIR, 'meta.json'),
    JSON.stringify(metaPayload, null, 2),
    'utf-8'
  );

  const testPoolPath = path.join(OUTPUT_DIR, 'test-pool.json');
  await fs.writeFile(testPoolPath, JSON.stringify(testPool), 'utf-8');
  const poolStat = await fs.stat(testPoolPath);

  console.log('\n======================================================');
  console.log(
    `✅ 全量词库构建完成！总计 ${grandTotal.toLocaleString()} 词，总音标覆盖率 ${(
      (totalWithPhonetic / grandTotal) *
      100
    ).toFixed(1)}%`
  );
  console.log(
    `   - 词性枚举种类 (${globalPosSet.size}): ${Array.from(globalPosSet).sort().join(', ')}`
  );
  console.log(
    `   - 测试抽样池：test-pool.json (${testPool.length} 词, ${(poolStat.size / 1024).toFixed(1)} KB)`
  );
  console.log('======================================================');
}

main().catch((err) => {
  console.error('\n❌ 词库构建失败：', err.message);
  process.exit(1);
});

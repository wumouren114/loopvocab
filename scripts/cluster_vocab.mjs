#!/usr/bin/env node
/**
 * LoopVocab V4 词根聚类 + 词簇固定种子乱序预处理脚本
 * ============================================================================
 * 功能：
 * 1. 对 public/data/vocab/{xiaoshengchu,zhongkao,gaokao,cet4,cet6,kaoyan}.json 进行离线重排（前端零计算开销）。
 * 2. 提取核心词根 / 词干（高频拉丁/希腊词根表 + 常见前后缀剥离），将同源词聚在同一词簇。
 * 3. 单簇内部按词长由短到长排序（先基础词后派生词），超过 6 词的大簇自动切分为 ≤ 6 词的子簇。
 * 4. 使用确定性固定种子（Mulberry32 PRNG）打乱词簇顺序，彻底告别枯燥的 A-Z 排序，同时保证每次构建稳定。
 * 5. 为属于多词词簇（≥2 词）的词条写入可选字段 `rootGroup`，供背词页展示「同根词簇」联想提示。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const VOCAB_DIR = path.resolve(__dirname, '..', 'public', 'data', 'vocab');

const ZONES = ['xiaoshengchu', 'zhongkao', 'gaokao', 'cet4', 'cet6', 'kaoyan'];
const MAX_CLUSTER_SIZE = 6;

/** 高频核心词根映射表（匹配长度 ≥ 4 的核心词根片段，优先匹配长词根） */
const HIGH_FREQ_ROOTS = [
  ['script', 'scrib'],
  ['scrib', 'scrib'],
  ['struct', 'struct'],
  ['spect', 'spect'],
  ['spic', 'spect'],
  ['press', 'press'],
  ['tract', 'tract'],
  ['gress', 'grad'],
  ['grade', 'grad'],
  ['ceive', 'cept'],
  ['cept', 'cept'],
  ['dict', 'dict'],
  ['port', 'port'],
  ['ject', 'ject'],
  ['duct', 'duct'],
  ['duce', 'duct'],
  ['vert', 'vert'],
  ['vers', 'vert'],
  ['miss', 'mit'],
  ['mit', 'mit'],
  ['puls', 'pel'],
  ['pel', 'pel'],
  ['pend', 'pend'],
  ['pens', 'pend'],
  ['pose', 'pos'],
  ['posit', 'pos'],
  ['form', 'form'],
  ['tend', 'tend'],
  ['tens', 'tend'],
  ['tent', 'tend'],
  ['tain', 'tain'],
  ['vent', 'vent'],
  ['vene', 'vent'],
  ['vis', 'vis'],
  ['vid', 'vis'],
  ['fer', 'fer'],
  ['fect', 'fact'],
  ['fact', 'fact'],
  ['sist', 'sist'],
  ['stit', 'sist'],
  ['stat', 'stat'],
  ['cred', 'cred'],
  ['rupt', 'rupt'],
  ['sign', 'sign'],
  ['sens', 'sens'],
  ['sent', 'sens'],
  ['serv', 'serv'],
  ['solv', 'solv'],
  ['solut', 'solv'],
  ['spir', 'spir'],
  ['clud', 'clud'],
  ['clus', 'clud'],
  ['close', 'clud'],
  ['curs', 'cur'],
  ['curr', 'cur'],
  ['graph', 'graph'],
  ['gram', 'graph'],
  ['logy', 'log'],
  ['log', 'log'],
  ['mot', 'mov'],
  ['mov', 'mov'],
  ['mob', 'mov'],
  ['plic', 'plic'],
  ['plex', 'plic'],
  ['strict', 'strict'],
  ['strain', 'strict'],
  ['tact', 'tact'],
  ['tang', 'tact'],
  ['termin', 'term'],
  ['volv', 'volv'],
  ['volut', 'volv'],
  ['flu', 'flu'],
  ['voc', 'voc'],
  ['vok', 'voc'],
  ['act', 'act'],
  ['bio', 'bio'],
  ['geo', 'geo'],
  ['tele', 'tele'],
  ['auto', 'auto'],
  ['micro', 'micro'],
];

const PREFIXES = [
  'counter',
  'under',
  'super',
  'inter',
  'trans',
  'over',
  'anti',
  'auto',
  'semi',
  'post',
  'fore',
  'dis',
  'mis',
  'pre',
  'pro',
  'sub',
  'non',
  'out',
  'com',
  'con',
  'un',
  'in',
  'im',
  'il',
  'ir',
  're',
  'de',
  'co',
  'ex',
  'en',
  'em',
];

const SUFFIXES = [
  'ability',
  'ibility',
  'ational',
  'ization',
  'isation',
  'atively',
  'iveness',
  'fulness',
  'lessly',
  'ation',
  'ition',
  'ative',
  'itive',
  'ment',
  'ness',
  'able',
  'ible',
  'ious',
  'eous',
  'ical',
  'ally',
  'tion',
  'sion',
  'ance',
  'ence',
  'ship',
  'hood',
  'ward',
  'wise',
  'less',
  'ous',
  'ful',
  'ive',
  'ity',
  'ize',
  'ise',
  'ify',
  'ate',
  'ist',
  'ism',
  'ing',
  'ial',
  'ary',
  'ory',
  'ent',
  'ant',
  'al',
  'ic',
  'ly',
  'er',
  'or',
  'ed',
  'es',
  'en',
];

/**
 * 提取核心词干 / 词根键：
 * 1. 先做常见前后缀剥离得到核心词干（如 independent -> depend, dependence -> depend）
 * 2. 若剥离后命中高频词根映射表，则统一归入标准词根（如 inspect / respect / perspective -> spect）
 * 3. 多词短语按首实词提取，避免拆散
 */
function extractRootKey(rawWord) {
  const clean = String(rawWord).toLowerCase().trim();
  if (!clean) return 'misc';

  // 多词短语取第一个长度>=3的实词作为聚类锚点
  if (clean.includes(' ')) {
    const tokens = clean.split(/\s+/).filter((t) => /^[a-z]+$/.test(t));
    const anchor = tokens.find((t) => t.length >= 3) ?? tokens[0] ?? clean;
    return `phr:${anchor}`;
  }

  let stem = clean.replace(/[^a-z]/g, '');
  if (stem.length <= 3) return stem;

  // 1. 迭代剥离最多 2 层前缀（保留至少 4 个字符的词干）
  for (let round = 0; round < 2; round++) {
    let stripped = false;
    for (const pre of PREFIXES) {
      if (stem.startsWith(pre) && stem.length - pre.length >= 4) {
        stem = stem.slice(pre.length);
        stripped = true;
        break;
      }
    }
    if (!stripped) break;
  }

  // 2. 迭代剥离最多 2 层后缀（保留至少 4 个字符的词干）
  for (let round = 0; round < 2; round++) {
    let stripped = false;
    for (const suf of SUFFIXES) {
      if (stem.endsWith(suf) && stem.length - suf.length >= 4) {
        stem = stem.slice(0, -suf.length);
        // 处理双写辅音（如 running -> runn -> run）或去 y 变 i（happi -> happy）
        if (stem.length >= 4 && stem[stem.length - 1] === stem[stem.length - 2]) {
          stem = stem.slice(0, -1);
        }
        if (stem.endsWith('i') && stem.length >= 4) {
          stem = stem.slice(0, -1) + 'y';
        }
        stripped = true;
        break;
      }
    }
    if (!stripped) break;
  }

  // 3. 高频拉丁/希腊词根归并（仅对长度 >= 5 的派生/复合词启用，防止短词误归并）
  if (clean.length >= 5) {
    for (const [pattern, canonical] of HIGH_FREQ_ROOTS) {
      if (stem.includes(pattern) || (pattern.length >= 4 && clean.includes(pattern))) {
        return canonical;
      }
    }
  }

  return stem;
}

/** 确定性字符串哈希 -> 32 位种子 */
function hashSeed(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Mulberry32 确定性伪随机数生成器 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededShuffle(arr, seedStr) {
  const rand = mulberry32(hashSeed(seedStr));
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function clusterAndShuffleZone(zone, words) {
  const groups = new Map(); // rootKey -> VocabWord[]

  for (const w of words) {
    const key = extractRootKey(w.word);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(w);
  }

  const clusters = [];
  let multiWordClusterCount = 0;
  let wordsInMultiClusters = 0;

  for (const [rootKey, list] of groups.entries()) {
    // 簇内按词长由短到长排列（同长度按字母序，保证基础词在前、派生词在后）
    list.sort((a, b) => {
      if (a.word.length !== b.word.length) return a.word.length - b.word.length;
      return a.word.localeCompare(b.word);
    });

    const isMulti = list.length >= 2 && !rootKey.startsWith('phr:');
    if (isMulti) {
      multiWordClusterCount += 1;
      wordsInMultiClusters += list.length;
    }

    // 超大词簇（> 6 词）拆分为多个 ≤ 6 词的子簇，防止单调
    for (let i = 0; i < list.length; i += MAX_CLUSTER_SIZE) {
      const slice = list.slice(i, i + MAX_CLUSTER_SIZE).map((item) => {
        const next = { ...item };
        if (isMulti) {
          next.rootGroup = rootKey;
        } else {
          delete next.rootGroup;
        }
        return next;
      });
      clusters.push(slice);
    }
  }

  // 对词簇整体执行固定种子乱序（Seeded Shuffle），再展平
  const shuffledClusters = seededShuffle(clusters, `loopvocab_v4_${zone}_2026`);
  const flattened = shuffledClusters.flat();

  return {
    words: flattened,
    totalClusters: shuffledClusters.length,
    multiWordClusterCount,
    wordsInMultiClusters,
    sampleMultiClusters: shuffledClusters
      .filter((c) => c.length >= 3 && c[0].rootGroup)
      .slice(0, 3),
  };
}

async function main() {
  console.log('开始执行 LoopVocab V4 词根聚类 + 词簇乱序重排...\n');

  for (const zone of ZONES) {
    const filePath = path.join(VOCAB_DIR, `${zone}.json`);
    const raw = await fs.readFile(filePath, 'utf-8');
    const words = JSON.parse(raw);

    const result = clusterAndShuffleZone(zone, words);
    await fs.writeFile(filePath, JSON.stringify(result.words), 'utf-8');

    const ratio = ((result.wordsInMultiClusters / result.words.length) * 100).toFixed(1);
    console.log(
      `✓ ${zone.padEnd(13)} | ${String(result.words.length).padStart(5)} 词 | 多词词簇 ${String(
        result.multiWordClusterCount
      ).padStart(4)} 个（覆盖 ${ratio.padStart(4)}%）`
    );

    // 打印抽样连续片段，验证同词根聚集且非 A-Z 排序
    if (zone === 'gaokao' || zone === 'cet4' || zone === 'kaoyan') {
      const samples = result.sampleMultiClusters
        .map((c) => `[${c[0].rootGroup}] ${c.map((x) => x.word).join(' → ')}`)
        .join('  |  ');
      console.log(`    抽样词簇: ${samples}`);
      console.log(
        `    首部10词: ${result.words
          .slice(0, 10)
          .map((x) => x.word)
          .join(', ')}`
      );
    }
  }

  console.log('\n✅ 全部 6 个考纲词库已完成词根聚类与固定种子乱序！');
}

main().catch((err) => {
  console.error('❌ 词根聚类失败:', err);
  process.exit(1);
});

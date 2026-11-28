#!/usr/bin/env node
/**
 * LoopVocab V4.4 词根聚类 + 词簇固定种子乱序预处理脚本（高精度词素语法 + 词典校验版）
 * ============================================================================
 * 彻底杜绝跨音节子串误伤与前缀过度剥离：
 * 1. 先加载全量 6 档词库构建 GLOBAL_WORDS 英语词典集合。
 * 2. 阶段 A（粘着词根语法匹配）：仅当单词严格分解为 [合法拉丁前缀*] + [精确粘着词根] + [合法后缀*]
 *    时才归入对应词根簇，绝不做 `.includes()` 子串匹配。
 * 3. 阶段 B（词典校验派生词干）：剥离真实前后缀时，优先验证剩余词干是否为真实英语词或 ≥5 字母明确词干，
 *    禁止剥离成裸前缀碎片（如 conv / prev / inst / prec / prov），并保护不透明基础词（如 ready / story / flower / apple / garden）。
 * 4. 单簇内按词长由短到长排序（先基础词后派生词），超过 6 词拆分子簇，固定种子乱序输出。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const VOCAB_DIR = path.resolve(__dirname, '..', 'public', 'data', 'vocab');

const ZONES = ['xiaoshengchu', 'zhongkao', 'gaokao', 'cet4', 'cet6', 'kaoyan'];
const MAX_CLUSTER_SIZE = 6;

/**
 * 粘着拉丁/希腊词根规则表（仅在严格 [前缀* + 精确词根 + 后缀*] 语法命中时归并）
 */
const BOUND_ROOT_RULES = [
  { canonical: 'vert', forms: ['vert', 'vers', 'verse'] },
  { canonical: 'spect', forms: ['spect'] },
  { canonical: 'spect', forms: ['spic'], requirePrefix: true },
  { canonical: 'struct', forms: ['struct'] },
  { canonical: 'tract', forms: ['tract'] },
  { canonical: 'scrib', forms: ['scrib', 'scribe', 'script'] },
  { canonical: 'press', forms: ['press'] },
  { canonical: 'dict', forms: ['dict'] },
  {
    canonical: 'port',
    forms: ['port'],
    blockWords: ['sport', 'sports', 'sporting', 'sporty', 'portion', 'portrait', 'portray', 'portrayal'],
  },
  { canonical: 'ject', forms: ['ject'] },
  { canonical: 'duct', forms: ['duct', 'duc', 'duce'] },
  { canonical: 'mit', forms: ['mit', 'mitt', 'miss'], requirePrefix: true },
  { canonical: 'pel', forms: ['pel', 'pell'], requirePrefix: true },
  { canonical: 'pel', forms: ['puls', 'pulse'] },
  { canonical: 'cept', forms: ['cept', 'ceiv', 'ceive'], requirePrefix: true },
  { canonical: 'grad', forms: ['grad', 'grade', 'gress'] },
  { canonical: 'pend', forms: ['pend', 'pens', 'pense'] },
  {
    canonical: 'pose',
    forms: ['pose', 'pos', 'posit'],
    blockWords: [
      'possible', 'impossible', 'possibly', 'impossibly', 'possibility', 'impossibility',
      'possess', 'possession', 'possessive', 'post', 'poster', 'postage', 'postal', 'postpone', 'posture',
    ],
  },
  { canonical: 'form', forms: ['form'], blockWords: ['former', 'formerly'] },
  { canonical: 'tend', forms: ['tend', 'tens', 'tense', 'tent'], blockWords: ['tenth', 'tennis', 'tenant'] },
  { canonical: 'tain', forms: ['tain'], requirePrefix: true },
  { canonical: 'vent', forms: ['vent', 'ven', 'vene'], requirePrefix: true, blockWords: ['even', 'evening', 'evenly'] },
  {
    canonical: 'vis',
    forms: ['vis', 'vid', 'vide'],
    blockWords: ['divide', 'divided', 'dividend', 'division', 'individual', 'individually', 'vivid', 'vividly'],
  },
  { canonical: 'fer', forms: ['fer', 'ferr'], requirePrefix: true },
  {
    canonical: 'fact',
    forms: ['fact', 'fect'],
    blockWords: ['surface'],
  },
  { canonical: 'sist', forms: ['sist', 'stitut', 'stitute'], requirePrefix: true },
  { canonical: 'cred', forms: ['cred'] },
  { canonical: 'rupt', forms: ['rupt'] },
  { canonical: 'sign', forms: ['sign'] },
  {
    canonical: 'sens',
    forms: ['sens', 'sense', 'sent'],
    blockWords: [
      'absent', 'absence', 'present', 'presence', 'presently', 'presentation',
      'represent', 'representative', 'representation', 'essential', 'essentially',
    ],
  },
  { canonical: 'serv', forms: ['serv', 'serve'] },
  { canonical: 'solv', forms: ['solv', 'solve', 'solut'] },
  { canonical: 'spir', forms: ['spir', 'spire'], blockWords: ['spiral'] },
  { canonical: 'clud', forms: ['clud', 'clude', 'clus', 'close'], blockWords: ['closet', 'clothes', 'clothing'] },
  { canonical: 'cur', forms: ['curr', 'curs'], blockWords: ['curse', 'cursed', 'cursing'] },
  { canonical: 'graph', forms: ['graph', 'gram'] },
  { canonical: 'mov', forms: ['mov', 'move', 'mot', 'mote', 'mob'], blockWords: ['mother', 'moth'] },
  { canonical: 'plic', forms: ['plic', 'plex'] },
  { canonical: 'strict', forms: ['strict', 'strain'] },
  { canonical: 'tact', forms: ['tact', 'tang'], blockWords: ['tactic', 'tactics', 'tactical'] },
  { canonical: 'volv', forms: ['volv', 'volve', 'volut'] },
  { canonical: 'voc', forms: ['voc', 'vok', 'voke'] },
  { canonical: 'flu', forms: ['flu'], blockWords: ['flute', 'flush', 'flutter', 'fluffy', 'flunk'] },
  { canonical: 'term', forms: ['term', 'termin'], blockWords: ['intermediate'] },
  { canonical: 'rect', forms: ['rect'], requirePrefix: true },
  { canonical: 'lect', forms: ['lect'], requirePrefix: true },
  { canonical: 'tect', forms: ['tect'], requirePrefix: true },
  { canonical: 'spond', forms: ['spond', 'spons'] },
  { canonical: 'quir', forms: ['quir', 'quire', 'quisit'], requirePrefix: true },
  { canonical: 'cede', forms: ['cede', 'ceed', 'cess'], requirePrefix: true },
  { canonical: 'cise', forms: ['cise', 'cis'], requirePrefix: true },
  { canonical: 'vict', forms: ['vict', 'vinc', 'vince'], requirePrefix: true },
];

/** 粘着词根专用前缀表（允许同化前缀如 af-/ef-/of-/dif-/suf-/sus-/ac-/ap-/as-/at-/e-） */
const BOUND_PREFIXES = [
  'counter', 'contra', 'contro', 'circum', 'under', 'super', 'inter', 'trans', 'intro', 'extra',
  'multi', 'micro', 'macro', 'over', 'anti', 'auto', 'semi', 'post', 'fore', 'tele', 'mono', 'poly',
  'sub', 'dis', 'mis', 'pre', 'pro', 'non', 'out', 'com', 'con', 'col', 'cor', 'per', 'abs', 'uni',
  'dif', 'suf', 'sus', 'sup', 'suc', 'sur', 'tra', 'dia', 'sym', 'syn', 'ana', 'cat', 'epi', 'par',
  'un', 'in', 'im', 'il', 'ir', 're', 'de', 'co', 'ex', 'en', 'em', 'ad', 'ab', 'ob', 'di', 'se',
  'af', 'ef', 'of', 'ac', 'ap', 'as', 'at', 'op', 'oc', 'bi', 'tri', 'e', 'a',
];

/** 粘着词根专用后缀表 */
const BOUND_SUFFIXES = [
  'ability', 'ibility', 'ational', 'ization', 'isation', 'atively', 'iveness', 'fulness',
  'lessly', 'iously', 'ically', 'ation', 'ition', 'ative', 'itive', 'atory', 'ement', 'iment',
  'ment', 'ness', 'able', 'ible', 'ious', 'eous', 'ical', 'ally', 'tion', 'sion', 'ance', 'ence',
  'ship', 'hood', 'ward', 'wise', 'less', 'ous', 'ful', 'ive', 'ity', 'ize', 'ise', 'ify', 'ate',
  'ist', 'ism', 'ing', 'ial', 'ary', 'ory', 'ent', 'ant', 'ion', 'ure', 'age', 'al', 'ic', 'ly',
  'er', 'or', 'ed', 'es', 'en', 'ty', 'y', 's', 'e',
];

/** 自由词干剥离用前缀表（严格排除过短/易误切的 co/ad/ab/ob/di/se/e/a，仅保留高频清晰构词前缀） */
const FREE_PREFIXES = [
  'counter', 'under', 'super', 'inter', 'trans', 'extra', 'multi', 'micro', 'macro',
  'over', 'anti', 'auto', 'semi', 'post', 'fore', 'tele', 'mono', 'poly',
  'sub', 'dis', 'mis', 'pre', 'non', 'out',
  'un', 'in', 'im', 'il', 'ir', 're', 'de', 'en', 'em', 'co',
];

/** 自由词干明确派生后缀表（长度 >= 3，语义清晰） */
const STRONG_SUFFIXES = [
  'ability', 'ibility', 'ational', 'ization', 'isation', 'atively', 'iveness', 'fulness',
  'lessly', 'iously', 'ically', 'ation', 'ition', 'ative', 'itive', 'atory',
  'ment', 'ness', 'able', 'ible', 'ious', 'eous', 'ical', 'ally', 'tion', 'sion',
  'ance', 'ence', 'ship', 'hood', 'ward', 'wise', 'less', 'ous', 'ful', 'ive',
  'ity', 'ize', 'ise', 'ify', 'ate', 'ist', 'ism', 'ing', 'ial', 'ary', 'ory',
  'ent', 'ant',
];

/** 自由词干轻度屈折/派生后缀（仅在剥离后命中 GLOBAL_WORDS 真实词典词时才允许使用） */
const WEAK_SUFFIXES = ['al', 'ic', 'ly', 'er', 'or', 'ed', 'es', 'en', 'y', 's'];

/** 禁止作为独立 rootGroup 的裸前缀碎片 */
const FORBIDDEN_STEMS = new Set([
  'conv', 'prev', 'inst', 'prec', 'prov', 'impl', 'comp', 'cons', 'cont', 'pres',
  'disp', 'prod', 'prop', 'subj', 'perf', 'pers', 'adva', 'adve', 'inve', 'invi',
  'exte', 'inte', 'dist', 'reco', 'repr', 'subt', 'tran', 'unde', 'over', 'supe',
  'disa', 'unco', 'inco', 'revo', 'devo', 'evol', 'nsid', 'mmun', 'urag', 'appl',
  'inter', 'trans', 'under', 'super', 'anti', 'auto', 'multi', 'semi', 'post',
  'fore', 'tele', 'mono', 'poly', 'sub', 'dis', 'mis', 'pre', 'pro', 'non', 'out',
  'com', 'con', 'col', 'cor', 'per', 'abs', 'uni', 'cent', 'stat',
]);

/** 不透明英语原生词（后缀/前缀外观仅为巧合，不应被剥离合并到无关短词） */
const OPAQUE_WORDS = new Set([
  'ready', 'readily', 'readiness',
  'story', 'storey', 'stories',
  'pretty', 'prettily',
  'apple', 'apples',
  'garden', 'gardener', 'gardening',
  'county', 'counties',
  'entire', 'entirely',
  'decent', 'decently', 'recent', 'recently', 'incentive',
  'flower', 'flowers', 'shower', 'showers', 'tower', 'towers', 'power', 'powerful',
  'corner', 'corners', 'number', 'numbers', 'member', 'members', 'timber',
  'butter', 'bitter', 'letter', 'matter', 'better', 'litter', 'hammer', 'manner', 'banner', 'dinner',
  'copper', 'pepper', 'proper', 'properly', 'property',
  'summer', 'winter', 'silver', 'finger', 'sister', 'mister', 'master', 'foster', 'oyster',
  'carpet', 'target', 'market', 'planet', 'wallet', 'bullet', 'basket', 'jacket', 'ticket', 'pocket', 'rocket', 'socket',
  'lesson', 'season', 'reason', 'person', 'prison', 'poison',
  'cotton', 'button', 'bottom', 'nation', 'station', 'ration', 'notion', 'potion', 'lotion', 'option', 'caution', 'mention',
  'passion', 'session', 'fashion', 'cushion',
  'nevertheless', 'nonetheless', 'furthermore', 'moreover', 'however', 'whatever', 'whenever', 'wherever',
  'drawer', 'prayer', 'layer', 'mayor', 'major', 'minor', 'labor', 'labour', 'favor', 'favour', 'flavor', 'flavour',
  'color', 'colour', 'honor', 'honour', 'humor', 'humour', 'rumor', 'rumour', 'vigor', 'vigour',
  'present', 'presence', 'presently', 'absent', 'absence', 'essential', 'essentially',
  'tailor', 'sailor', 'parlor', 'bachelor', 'chancellor',
  'party', 'parties', 'army', 'navy', 'envy', 'levy', 'duty', 'fury', 'jury', 'bury',
  'very', 'every', 'ferry', 'berry', 'merry', 'sorry', 'worry', 'hurry', 'curry', 'carry', 'marry', 'tarry',
  'spicy', 'spice', 'slice', 'price', 'twice', 'thrice', 'voice', 'choice', 'juice', 'police', 'office', 'notice', 'service', 'practice', 'justice',
  'former', 'formerly', 'border', 'order', 'murder', 'wonder', 'wander', 'ponder', 'render', 'gender', 'slender', 'thunder', 'blunder',
  'precious', 'previous', 'previously', 'obvious', 'obviously', 'various', 'curious', 'serious', 'furious', 'envious', 'anxious',
  'convey', 'survey', 'obey', 'prey', 'grey', 'gray', 'tray', 'pray', 'clay', 'play', 'stay', 'sway',
  'apply', 'reply', 'supply', 'imply', 'comply', 'multiply',
  'heaven', 'heavenly', 'career', 'careers', 'listen', 'listener', 'listening', 'fairy', 'spit',
]);

/** 特殊高价值真同源词家族（形态变化不规则但教学价值极高） */
const EXPLICIT_FAMILIES = new Map([
  // apply 家族（避免和 apple 混淆）
  ['apply', 'apply'],
  ['applied', 'apply'],
  ['applying', 'apply'],
  ['appliance', 'apply'],
  ['applicant', 'apply'],
  ['applicable', 'apply'],
  ['application', 'apply'],
  // imply 家族
  ['imply', 'imply'],
  ['implied', 'imply'],
  ['implication', 'imply'],
  ['implicit', 'imply'],
  ['implicitly', 'imply'],
  // implement 家族（独立于 imply）
  ['implement', 'implement'],
  ['implementation', 'implement'],
  // communicate 家族
  ['communicate', 'communic'],
  ['communication', 'communic'],
  ['communicative', 'communic'],
  // community / commune 家族
  ['community', 'commune'],
  ['communism', 'commune'],
  ['communist', 'commune'],
  ['communal', 'commune'],
  // consider 家族
  ['consider', 'consider'],
  ['considerable', 'consider'],
  ['considerably', 'consider'],
  ['considerate', 'consider'],
  ['consideration', 'consider'],
  ['considering', 'consider'],
  // courage 家族
  ['courage', 'courage'],
  ['courageous', 'courage'],
  ['encourage', 'courage'],
  ['encouragement', 'courage'],
  ['encouraging', 'courage'],
  ['discourage', 'courage'],
  ['discouragement', 'courage'],
  // regard 家族（独立于 garden）
  ['regard', 'regard'],
  ['regarding', 'regard'],
  ['regardless', 'regard'],
  ['disregard', 'regard'],
  // interpret 家族（独立于 pretty）
  ['interpret', 'interpret'],
  ['interpreter', 'interpret'],
  ['interpretation', 'interpret'],
  // possible 家族（独立于 pose）
  ['possible', 'possible'],
  ['possibly', 'possible'],
  ['possibility', 'possible'],
  ['impossible', 'possible'],
  ['impossibly', 'possible'],
  ['impossibility', 'possible'],
  // possess 家族（独立于 pose）
  ['possess', 'possess'],
  ['possession', 'possess'],
  ['possessive', 'possess'],
  // present / represent 家族（独立于 sens）
  ['present', 'present'],
  ['presence', 'present'],
  ['presently', 'present'],
  ['presentation', 'present'],
  ['represent', 'present'],
  ['representative', 'present'],
  ['representation', 'present'],
  // absent 家族
  ['absent', 'absent'],
  ['absence', 'absent'],
  // instant / instance 家族（独立于 install / instable）
  ['instant', 'instant'],
  ['instantly', 'instant'],
  ['instantaneous', 'instant'],
  ['instance', 'instant'],
  // install 家族
  ['install', 'install'],
  ['installation', 'install'],
  ['installment', 'install'],
  ['instalment', 'install'],
  // stable / instability 家族
  ['stable', 'stable'],
  ['stability', 'stable'],
  ['stabilize', 'stable'],
  ['stabilise', 'stable'],
  ['unstable', 'stable'],
  ['instability', 'stable'],
  // ready 家族（独立于 read）
  ['ready', 'ready'],
  ['readily', 'ready'],
  ['readiness', 'ready'],
  // garden 家族（独立于 regard）
  ['garden', 'garden'],
  ['gardener', 'garden'],
  ['gardening', 'garden'],
  // previous 家族（独立于 prevent）
  ['previous', 'previous'],
  ['previously', 'previous'],
  // retire 家族（独立于 tire / entire）
  ['retire', 'retire'],
  ['retired', 'retire'],
  ['retirement', 'retire'],
  // special / species / specify 家族
  ['special', 'speci'],
  ['specially', 'speci'],
  ['specialist', 'speci'],
  ['specialize', 'speci'],
  ['specialise', 'speci'],
  ['speciality', 'speci'],
  ['specialty', 'speci'],
  ['specific', 'speci'],
  ['specifically', 'speci'],
  ['specify', 'speci'],
  ['specification', 'speci'],
  ['species', 'speci'],
  // cogn 认知家族
  ['cognitive', 'cogn'],
  ['cognition', 'cogn'],
  ['recognize', 'cogn'],
  ['recognise', 'cogn'],
  ['recognition', 'cogn'],
  ['recognizable', 'cogn'],
  // sequ 跟随家族
  ['sequence', 'sequ'],
  ['subsequent', 'sequ'],
  ['subsequently', 'sequ'],
  ['consequence', 'sequ'],
  ['consequent', 'sequ'],
  ['consequently', 'sequ'],
  // sult 跳/商议家族
  ['insult', 'sult'],
  ['result', 'sult'],
  ['resultant', 'sult'],
  ['consult', 'sult'],
  ['consultant', 'sult'],
  ['consultation', 'sult'],
  // sid 坐/驻留家族（独立于 side）
  ['reside', 'reside'],
  ['resident', 'reside'],
  ['residence', 'reside'],
  ['residential', 'reside'],
  ['preside', 'reside'],
  ['president', 'reside'],
  ['presidential', 'reside'],
  // relate 关联家族（独立于 late）
  ['relate', 'relate'],
  ['related', 'relate'],
  ['relation', 'relate'],
  ['relations', 'relate'],
  ['relationship', 'relate'],
  ['relative', 'relate'],
  ['relatively', 'relate'],
  ['relativity', 'relate'],
  // spite 家族（独立于 spit）
  ['spite', 'spite'],
  ['despite', 'spite'],
]);

/**
 * 阶段 A：尝试用严格 [前缀* + 精确粘着词根 + 后缀*] 语法解析单词
 */
function matchBoundRoot(word) {
  // 生成所有合法的 (prefixCount, remainder) 切片（0, 1, 2 层前缀）
  const afterPrefixes = [{ rest: word, prefixCount: 0 }];
  for (const p1 of BOUND_PREFIXES) {
    if (word.startsWith(p1) && word.length - p1.length >= 3) {
      const r1 = word.slice(p1.length);
      afterPrefixes.push({ rest: r1, prefixCount: 1 });
      for (const p2 of BOUND_PREFIXES) {
        if (r1.startsWith(p2) && r1.length - p2.length >= 3) {
          afterPrefixes.push({ rest: r1.slice(p2.length), prefixCount: 2 });
        }
      }
    }
  }

  for (const rule of BOUND_ROOT_RULES) {
    if (rule.blockWords && rule.blockWords.includes(word)) continue;

    for (const { rest, prefixCount } of afterPrefixes) {
      if (rule.requirePrefix && prefixCount === 0) continue;

      for (const form of rule.forms) {
        if (!rest.startsWith(form)) continue;
        const tail = rest.slice(form.length);
        if (tail === '') {
          return rule.canonical;
        }
        // tail 必须能被 1~3 个合法后缀完全消费
        if (canConsumeAsSuffixes(tail, 3)) {
          return rule.canonical;
        }
      }
    }
  }

  return null;
}

function canConsumeAsSuffixes(tail, maxDepth) {
  if (tail === '') return true;
  if (maxDepth <= 0) return false;
  for (const suf of BOUND_SUFFIXES) {
    if (tail.startsWith(suf)) {
      if (canConsumeAsSuffixes(tail.slice(suf.length), maxDepth - 1)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * 检查候选词干是否对应词典中的真实词，并返回规范基础词
 */
function lookupDictBase(stem, globalWords) {
  if (FORBIDDEN_STEMS.has(stem)) return null;
  if (stem.length >= 3 && globalWords.has(stem)) return stem;
  if (stem.length >= 3 && globalWords.has(stem + 'e')) return stem + 'e';
  if (stem.length >= 4 && stem.endsWith('i') && globalWords.has(stem.slice(0, -1) + 'y')) {
    return stem.slice(0, -1) + 'y';
  }
  // 双写辅音还原（running -> runn -> run, submitted -> submitt -> submit）
  if (stem.length >= 4 && stem[stem.length - 1] === stem[stem.length - 2]) {
    const dedup = stem.slice(0, -1);
    if (!FORBIDDEN_STEMS.has(dedup) && globalWords.has(dedup)) return dedup;
  }
  return null;
}

/**
 * 阶段 B：自由词干 + 词典校验提取
 */
function extractRootKey(rawWord, globalWords) {
  const clean = String(rawWord).toLowerCase().trim();
  if (!clean) return 'misc';

  if (clean.includes(' ')) {
    const tokens = clean.split(/\s+/).filter((t) => /^[a-z]+$/.test(t));
    const anchor = tokens.find((t) => t.length >= 3) ?? tokens[0] ?? clean;
    return `phr:${anchor}`;
  }

  const word = clean.replace(/[^a-z]/g, '');
  if (word.length <= 3) return word;

  // 0. 显式高价值真同源家族优先
  if (EXPLICIT_FAMILIES.has(word)) {
    return EXPLICIT_FAMILIES.get(word);
  }

  // 1. 阶段 A：严格粘着词根语法匹配
  const bound = matchBoundRoot(word);
  if (bound) return bound;

  // 2. 不透明原生词直接保留自身，避免被错误剥离
  if (OPAQUE_WORDS.has(word)) {
    return word;
  }

  // 3. 阶段 B0：优先剥离透明否定前缀（如 inadequate -> adequate, unhappy -> happy）
  let stem = word;
  for (const negPre of ['un', 'in', 'im', 'il', 'ir', 'dis', 'non']) {
    if (stem.startsWith(negPre) && stem.length - negPre.length >= 5) {
      const rest = stem.slice(negPre.length);
      if (globalWords.has(rest) && !OPAQUE_WORDS.has(rest)) {
        stem = rest;
        break;
      }
    }
  }

  // 先尝试剥离 1~2 层强后缀
  for (let i = 0; i < 2; i++) {
    let stripped = false;
    for (const suf of STRONG_SUFFIXES) {
      if (stem.endsWith(suf) && stem.length - suf.length >= 4) {
        const cand = stem.slice(0, -suf.length);
        if (FORBIDDEN_STEMS.has(cand)) continue;
        const dictHit = lookupDictBase(cand, globalWords);
        if (dictHit) {
          stem = dictHit;
          stripped = true;
          break;
        }
        // 未直接命中词典但剩余 >= 5 字母，允许继续剥离（如 communication -> communicat）
        if (cand.length >= 5) {
          stem = cand;
          stripped = true;
          break;
        }
      }
    }
    if (!stripped) break;
  }

  // 再尝试剥离 1 层弱后缀（必须命中真实词典词才接受！）
  for (const suf of WEAK_SUFFIXES) {
    if (stem.endsWith(suf) && stem.length - suf.length >= 4) {
      const cand = stem.slice(0, -suf.length);
      const dictHit = lookupDictBase(cand, globalWords);
      if (dictHit && !OPAQUE_WORDS.has(word)) {
        stem = dictHit;
        break;
      }
    }
  }

  // 再尝试剥离 1 层清晰前缀（必须命中真实词典词或长度 >= 5 的非禁忌词干！）
  for (const pre of FREE_PREFIXES) {
    if (stem.startsWith(pre) && stem.length - pre.length >= 4) {
      const cand = stem.slice(pre.length);
      if (FORBIDDEN_STEMS.has(cand)) continue;
      const dictHit = lookupDictBase(cand, globalWords);
      if (dictHit) {
        // 避免 co- 误切普通词（如 color/cover/count）：co- 仅当 cand 长度 >= 5 且在词典中时剥离
        if (pre === 'co' && cand.length < 5) continue;
        // 避免 in-/re-/de- 误切短词导致无关合并：cand 长度 >= 4 且在词典中
        stem = dictHit;
        break;
      }
    }
  }

  // 若剥离前缀后又能剥一次后缀命中词典（如 un+predict+able）
  for (const suf of [...STRONG_SUFFIXES, ...WEAK_SUFFIXES]) {
    if (stem.endsWith(suf) && stem.length - suf.length >= 4) {
      const cand = stem.slice(0, -suf.length);
      const dictHit = lookupDictBase(cand, globalWords);
      if (dictHit) {
        stem = dictHit;
        break;
      }
    }
  }

  // 最终安全网：若结果落入裸前缀禁忌表，退回原词
  if (FORBIDDEN_STEMS.has(stem)) {
    return word;
  }

  // 哑音 e 归一化（仅当长度 >= 5，如 create / creation -> creat，adequate / inadequate -> adequat）
  if (stem.length >= 5 && stem.endsWith('e') && !stem.endsWith('ee')) {
    const noE = stem.slice(0, -1);
    if (!FORBIDDEN_STEMS.has(noE)) {
      stem = noE;
    }
  }

  return stem;
}

function hashSeed(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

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

function clusterAndShuffleZone(zone, words, globalWords) {
  const groups = new Map();

  for (const w of words) {
    const key = extractRootKey(w.word, globalWords);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(w);
  }

  const clusters = [];
  let multiWordClusterCount = 0;
  let wordsInMultiClusters = 0;

  for (const [rootKey, list] of groups.entries()) {
    list.sort((a, b) => {
      if (a.word.length !== b.word.length) return a.word.length - b.word.length;
      return a.word.localeCompare(b.word);
    });

    const isMulti = list.length >= 2 && !rootKey.startsWith('phr:');
    if (isMulti) {
      multiWordClusterCount += 1;
      wordsInMultiClusters += list.length;
    }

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

  const shuffledClusters = seededShuffle(clusters, `loopvocab_v44_${zone}_2026`);
  const flattened = shuffledClusters.flat();

  return {
    words: flattened,
    totalClusters: shuffledClusters.length,
    multiWordClusterCount,
    wordsInMultiClusters,
    sampleMultiClusters: shuffledClusters
      .filter((c) => c.length >= 3 && c[0].rootGroup)
      .slice(0, 4),
  };
}

async function main() {
  console.log('开始执行 LoopVocab V4.4 高精度词素语法 + 词典校验词根聚类...\n');

  // 先加载全量 6 档词库，构建全局英语词典集合
  const zoneDataMap = new Map();
  const globalWords = new Set();

  for (const zone of ZONES) {
    const filePath = path.join(VOCAB_DIR, `${zone}.json`);
    const raw = await fs.readFile(filePath, 'utf-8');
    const words = JSON.parse(raw);
    zoneDataMap.set(zone, words);
    for (const w of words) {
      const clean = String(w.word).toLowerCase().trim();
      if (/^[a-z]{3,}$/.test(clean)) {
        globalWords.add(clean);
      }
    }
  }
  console.log(`已构建全局词典校验集：${globalWords.size} 个独立英文单词\n`);

  for (const zone of ZONES) {
    const filePath = path.join(VOCAB_DIR, `${zone}.json`);
    const words = zoneDataMap.get(zone);
    const result = clusterAndShuffleZone(zone, words, globalWords);
    await fs.writeFile(filePath, JSON.stringify(result.words), 'utf-8');

    const ratio = ((result.wordsInMultiClusters / result.words.length) * 100).toFixed(1);
    console.log(
      `✓ ${zone.padEnd(13)} | ${String(result.words.length).padStart(5)} 词 | 多词词簇 ${String(
        result.multiWordClusterCount
      ).padStart(4)} 个（覆盖 ${ratio.padStart(4)}%）`
    );

    if (zone === 'cet4' || zone === 'kaoyan') {
      const samples = result.sampleMultiClusters
        .map((c) => `[${c[0].rootGroup}] ${c.map((x) => x.word).join(' → ')}`)
        .join('\n      ');
      console.log(`      ${samples}`);
    }
  }

  // 重点回归审查
  console.log('\n=== 重点易误判词回归审查（CET-4 + 考研）===');
  const cet4 = JSON.parse(await fs.readFile(path.join(VOCAB_DIR, 'cet4.json'), 'utf-8'));
  const byGroup = new Map();
  for (const w of cet4) {
    if (!w.rootGroup) continue;
    if (!byGroup.has(w.rootGroup)) byGroup.set(w.rootGroup, []);
    byGroup.get(w.rootGroup).push(w.word);
  }
  for (const probe of [
    'nevertheless',
    'overtake',
    'controversy',
    'conversation',
    'advertisement',
    'prevent',
    'previous',
    'convention',
    'conversion',
    'conviction',
    'provision',
    'possible',
    'absent',
    'apple',
    'apply',
    'garden',
    'regard',
    'ready',
    'read',
    'inadequate',
    'depend',
    'independent',
    'inspect',
    'construct',
    'predict',
  ]) {
    const found = cet4.find((w) => w.word.toLowerCase() === probe);
    if (!found) continue;
    const members = found.rootGroup ? byGroup.get(found.rootGroup) ?? [] : [];
    console.log(
      `  ${probe.padEnd(15)} -> rootGroup=${String(found.rootGroup ?? '(独立词)').padEnd(10)} | 同簇: ${members.slice(0, 6).join(' · ') || '无'}`
    );
  }
}

main().catch((err) => {
  console.error('❌ 词根聚类失败:', err);
  process.exit(1);
});

#!/usr/bin/env node
/**
 * LoopVocab V4 loopScheduler 单元测试脚本
 * 验证：
 * 1. 首轮通刷不发生即时插队，按序顺滑推进
 * 2. 标“不认识/模糊”不增加已攻克进度（conqueredCount），而是收入待抽查池
 * 3. 首轮结束后自动进入 review_transition，调用 startUnifiedReview() 进入 unified_review
 * 4. 抽查阶段答错放回队尾（非立刻重复），答对移出池并进度 +1，直至清零 completed
 * 5. 跨天复习间隔严格遵循 1 / 2 / 4 / 7 / 15 / 30 天
 */

import assert from 'node:assert/strict';
import esbuild from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

// 用项目内置 esbuild 将 loopScheduler.ts 编译为临时 ESM 模块进行零依赖单测
const outFile = path.join(ROOT, 'node_modules', '.loopScheduler.test.mjs');
await esbuild.build({
  entryPoints: [path.join(ROOT, 'src', 'engine', 'loopScheduler.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: outFile,
  external: ['dexie'],
  plugins: [
    {
      name: 'mock-db',
      setup(build) {
        build.onResolve({ filter: /\.\.\/db\/database$/ }, () => ({
          path: 'mock-db',
          namespace: 'mock',
        }));
        build.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
          contents: `export function createDefaultProgress(wordId, zone) {
            return { wordId, zone, masteryLevel: 0, errorCount: 0, nextReviewAt: 0, lastReviewedAt: 0, status: 'new' };
          }`,
        }));
      },
    },
  ],
});

const { LoopScheduler, computeNextWordProgress } = await import(
  pathToFileURL(outFile).href
);

function makeWords(n) {
  return Array.from({ length: n }, (_, i) => ({
    wordId: `cet4_word${i + 1}`,
    word: `word${i + 1}`,
    zone: 'cet4',
    phoneticUS: '',
    phoneticUK: '',
    pos: 'n.',
    meaning: `释义${i + 1}`,
    example: '',
    exampleCn: '',
    difficulty: 4,
  }));
}

// 用例 1：首轮 6 词顺滑通刷，不即时插队，模糊/不认识不计入进度
{
  const words = makeWords(6);
  const scheduler = new LoopScheduler('cet4', words, new Map(), 6);

  assert.equal(scheduler.getSnapshot().phase, 'first_pass');
  assert.equal(scheduler.getSnapshot().sessionTotalWords, 6);

  // word1: unknown -> 进度仍为 0，下一个词必须是 word2（不能插队！）
  assert.equal(scheduler.getCurrentWord().word, 'word1');
  scheduler.submitRating('unknown');
  assert.equal(scheduler.getSnapshot().conqueredCount, 0);
  assert.equal(scheduler.getSnapshot().pendingReviewCount, 1);
  assert.equal(scheduler.getCurrentWord().word, 'word2');

  // word2: known -> 进度 +1 = 1
  scheduler.submitRating('known');
  assert.equal(scheduler.getSnapshot().conqueredCount, 1);
  assert.equal(scheduler.getCurrentWord().word, 'word3');

  // word3: fuzzy -> 进度仍为 1，进入待抽查池
  scheduler.submitRating('fuzzy');
  assert.equal(scheduler.getSnapshot().conqueredCount, 1);
  assert.equal(scheduler.getSnapshot().pendingReviewCount, 2);
  assert.equal(scheduler.getCurrentWord().word, 'word4');

  // word4, word5, word6: 全部 known -> 首轮结束，应进入 review_transition（而非 completed）
  scheduler.submitRating('known');
  scheduler.submitRating('known');
  scheduler.submitRating('known');

  const snapAfterFirstPass = scheduler.getSnapshot();
  assert.equal(snapAfterFirstPass.phase, 'review_transition');
  assert.equal(snapAfterFirstPass.conqueredCount, 4);
  assert.equal(snapAfterFirstPass.pendingReviewCount, 2);
  assert.equal(snapAfterFirstPass.initialWeakCount, 2);

  // 进入阶段二统一抽查
  scheduler.startUnifiedReview();
  assert.equal(scheduler.getSnapshot().phase, 'unified_review');

  // 第一个生词仍选 unknown -> 放回队尾，下一个词必须是另一个生词（非立刻重复）
  const firstReviewWord = scheduler.getCurrentWord().word;
  scheduler.submitRating('unknown');
  assert.equal(scheduler.getSnapshot().conqueredCount, 4);
  assert.equal(scheduler.getSnapshot().pendingReviewCount, 2);
  assert.notEqual(scheduler.getCurrentWord().word, firstReviewWord);

  // 连续答对剩下 2 个生词 -> 全部清零，进度 6/6，状态 completed
  scheduler.submitRating('known');
  assert.equal(scheduler.getSnapshot().conqueredCount, 5);
  assert.equal(scheduler.getSnapshot().pendingReviewCount, 1);

  scheduler.submitRating('known');
  const finalSnap = scheduler.getSnapshot();
  assert.equal(finalSnap.phase, 'completed');
  assert.equal(finalSnap.conqueredCount, 6);
  assert.equal(finalSnap.pendingReviewCount, 0);
  console.log('✓ 用例 1 通过：首轮无插队顺滑通刷 + 生词不计进度 + 统一抽查队尾循环清零');
}

// 用例 2：首轮全认识时直接 completed，不进入抽查过渡态
{
  const words = makeWords(3);
  const scheduler = new LoopScheduler('cet4', words, new Map(), 3);
  scheduler.submitRating('known');
  scheduler.submitRating('known');
  scheduler.submitRating('known');
  assert.equal(scheduler.getSnapshot().phase, 'completed');
  assert.equal(scheduler.getSnapshot().conqueredCount, 3);
  console.log('✓ 用例 2 通过：首轮全认识直接完成会话');
}

// 用例 3：验证艾宾浩斯复习间隔 1 / 2 / 4 / 7 / 15 / 30 天
{
  const DAY = 24 * 60 * 60 * 1000;
  const w = makeWords(1)[0];
  let prog = undefined;
  const now = 1_700_000_000_000;
  const expectedDays = [1, 2, 4, 7, 15, 30];
  for (const d of expectedDays) {
    prog = computeNextWordProgress(prog, w, 'cet4', 'known', now);
    assert.equal((prog.nextReviewAt - now) / DAY, d);
  }
  assert.equal(prog.status, 'mastered');
  console.log('✓ 用例 3 通过：阶梯复习间隔严格匹配 1 / 2 / 4 / 7 / 15 / 30 天');
}

await fs.unlink(outFile).catch(() => {});
console.log('\n✅ LoopScheduler V4 全部单元测试通过！');

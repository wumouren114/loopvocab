#!/usr/bin/env python3
"""
LoopVocab 离线 AI 批量录音生成脚本（基于微软免费神经语音库 edge-tts）
========================================================================
功能：
1. 自动遍历 `public/data/vocab/` 下的 6 大分区全量词库 JSON（自动排除 meta.json 与 test-pool.json）并去重。
2. 使用微软高品质神经语音并发批量生成美音（en-US-AriaNeural）与英音（en-GB-SoniaNeural）MP3。
3. 自动输出至 `public/audio/{us|uk}/{word}.mp3`，供前端三层发音引擎优先级 1 直接离线播放。
4. 支持断点续传：目标 MP3 已存在且文件大小 > 0 时自动跳过；支持 `--force` 强制重录。

安装依赖：
    pip install edge-tts

运行示例：
    python scripts/generate_audio.py
    python scripts/generate_audio.py --accent us --concurrency 8
    python scripts/generate_audio.py --accent both --force
"""

from __future__ import annotations

import argparse
import asyncio
import json
import re
import sys
from pathlib import Path

try:
    import edge_tts
except ImportError:
    print(
        "[错误] 未检测到 edge-tts，请先执行: pip install edge-tts",
        file=sys.stderr,
    )
    sys.exit(1)

PROJECT_ROOT = Path(__file__).resolve().parent.parent
VOCAB_DIR = PROJECT_ROOT / "public" / "data" / "vocab"
AUDIO_ROOT = PROJECT_ROOT / "public" / "audio"
EXCLUDED_JSONS = {"meta.json", "test-pool.json"}

VOICE_MAP = {
    "us": "en-US-AriaNeural",
    "uk": "en-GB-SoniaNeural",
}


def normalize_filename(word: str) -> str:
    """与前端 audioPlayer.ts 保持完全一致的文件名规范化规则。"""
    return re.sub(r"[^a-z0-9'\-]", "_", word.strip().lower())


def collect_unique_words() -> list[str]:
    """扫描 public/data/vocab/*.json，收集全部去重后的英文单词。"""
    if not VOCAB_DIR.exists():
        raise FileNotFoundError(
            f"未找到词库目录: {VOCAB_DIR}，请先执行 node scripts/build_full_vocab.mjs"
        )

    unique_words: dict[str, str] = {}
    for json_file in sorted(VOCAB_DIR.glob("*.json")):
        if json_file.name in EXCLUDED_JSONS:
            continue
        with json_file.open("r", encoding="utf-8") as fh:
            entries = json.load(fh)
        if not isinstance(entries, list):
            continue
        for item in entries:
            raw_word = str(item.get("word", "")).strip()
            if not raw_word:
                continue
            key = raw_word.lower()
            if key not in unique_words:
                unique_words[key] = raw_word

    return sorted(unique_words.values(), key=str.lower)


async def synthesize_one(
    semaphore: asyncio.Semaphore,
    word: str,
    accent: str,
    voice: str,
    output_path: Path,
    force: bool,
    retries: int = 3,
) -> str:
    """并发合成单个单词的 MP3 音频，支持断点续传与失败重试。"""
    if not force and output_path.exists() and output_path.stat().st_size > 0:
        return "skipped"

    async with semaphore:
        for attempt in range(1, retries + 1):
            tmp_path = output_path.with_suffix(".tmp.mp3")
            try:
                communicate = edge_tts.Communicate(text=word, voice=voice)
                await communicate.save(str(tmp_path))
                if tmp_path.exists() and tmp_path.stat().st_size > 0:
                    tmp_path.replace(output_path)
                    return "generated"
                raise RuntimeError("生成的音频文件为空")
            except Exception as exc:
                if tmp_path.exists():
                    tmp_path.unlink(missing_ok=True)
                if attempt == retries:
                    print(f"[失败] ({accent}) {word}: {exc}", file=sys.stderr)
                    return "failed"
                await asyncio.sleep(0.8 * attempt)
    return "failed"


async def run_batch(accents: list[str], concurrency: int, force: bool) -> None:
    words = collect_unique_words()
    print(f"已扫描全量词库目录 {VOCAB_DIR}，共发现 {len(words)} 个唯一单词。")

    semaphore = asyncio.Semaphore(max(1, concurrency))
    tasks: list[asyncio.Task[str]] = []

    for accent in accents:
        voice = VOICE_MAP[accent]
        out_dir = AUDIO_ROOT / accent
        out_dir.mkdir(parents=True, exist_ok=True)
        for word in words:
            filename = f"{normalize_filename(word)}.mp3"
            out_path = out_dir / filename
            tasks.append(
                asyncio.create_task(
                    synthesize_one(
                        semaphore=semaphore,
                        word=word,
                        accent=accent,
                        voice=voice,
                        output_path=out_path,
                        force=force,
                    )
                )
            )

    total = len(tasks)
    generated = 0
    skipped = 0
    failed = 0

    for idx, coro in enumerate(asyncio.as_completed(tasks), 1):
        status = await coro
        if status == "generated":
            generated += 1
        elif status == "skipped":
            skipped += 1
        else:
            failed += 1

        if idx % 50 == 0 or idx == total:
            print(
                f"进度: {idx}/{total} | 新生成: {generated} | 已跳过: {skipped} | 失败: {failed}"
            )

    print(
        f"\n全部任务结束：新生成 {generated} 个，断点续传跳过 {skipped} 个，失败 {failed} 个。"
    )
    if failed > 0:
        print("提示：重新运行相同命令即可仅针对失败词自动补录。")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="使用 edge-tts 为 LoopVocab 全量词库批量生成离线 AI 读音 MP3"
    )
    parser.add_argument(
        "--accent",
        choices=["us", "uk", "both"],
        default="both",
        help="生成口音：us（美音）、uk（英音）或 both（双口音，默认）",
    )
    parser.add_argument(
        "--concurrency",
        type=int,
        default=6,
        help="并发协程数（默认 6，建议 4~10 避免触发接口限流）",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="强制覆盖已存在的 MP3 文件（默认跳过以支持断点续传）",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    accents = ["us", "uk"] if args.accent == "both" else [args.accent]
    asyncio.run(run_batch(accents=accents, concurrency=args.concurrency, force=args.force))


if __name__ == "__main__":
    main()

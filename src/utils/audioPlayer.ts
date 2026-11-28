import type { AccentType, SpeechRate } from '../types/vocab';

/**
 * ============================================================================
 * 三层降级发音引擎（AudioPlayer）
 * ============================================================================
 * 播放优先级与降级策略：
 * - 优先级 1（本地 AI 预录音）：
 *   尝试加载 `public/audio/{us|uk}/{word}.mp3`（由 scripts/generate_audio.py 生成）。
 *   若本地存在有效音频文件，零网络依赖直接播放。
 * - 优先级 2（现成在线高清词典音源 + 队列预加载）：
 *   本地文件不存在（404 / onerror）时，自动无缝切换至有道在线高清词典语音接口：
 *   `https://dict.youdao.com/dictvoice?audio={word}&type={uk ? 1 : 2}`。
 *   同时维护 LRU 音频预加载缓存，提前缓存队列后 2 个单词的 Audio 对象，实现极速切词零延迟。
 * - 优先级 3（浏览器原生 TTS 兜底）：
 *   当离线且无本地录音，或在线接口触发 `onerror` / 被浏览器策略拦截时，
 *   自动降级至 `window.speechSynthesis`（自动匹配 `en-US` / `en-GB` 语音包），确保永不静音。
 *
 * 并发打断保护：
 *   每次触发新单词或例句朗读时，先调用 `stopAll()` 终止上一段 Audio 与 speechSynthesis，
 *   彻底杜绝大循环极速切词时的声音重叠。
 */

export type AudioSourceTier = 'local' | 'youdao' | 'tts' | null;

export interface AudioPlayerConfig {
  accent: AccentType;
  rate: SpeechRate;
  muted: boolean;
}

export interface AudioPlaybackState {
  isPlaying: boolean;
  playingText: string | null;
  activeTier: AudioSourceTier;
}

type StateListener = (state: AudioPlaybackState) => void;

const MAX_PRELOAD_CACHE = 16;

function normalizeWordForFile(word: string): string {
  return word.trim().toLowerCase().replace(/[^a-z0-9'-]/g, '_');
}

function buildLocalAudioUrl(word: string, accent: AccentType): string {
  return `/audio/${accent}/${encodeURIComponent(normalizeWordForFile(word))}.mp3`;
}

function buildYoudaoAudioUrl(text: string, accent: AccentType): string {
  // type=1 英音, type=2 美音
  const type = accent === 'uk' ? 1 : 2;
  return `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(text)}&type=${type}`;
}

class ThreeTierAudioPlayer {
  private config: AudioPlayerConfig = {
    accent: 'us',
    rate: 1.0,
    muted: false,
  };

  private state: AudioPlaybackState = {
    isPlaying: false,
    playingText: null,
    activeTier: null,
  };

  private listeners = new Set<StateListener>();
  private currentAudio: HTMLAudioElement | null = null;
  private playToken = 0;

  /** 预加载缓存：key = `${accent}:${word.toLowerCase()}` -> 已预加载的 Audio 对象 */
  private preloadCache = new Map<string, { audio: HTMLAudioElement; tier: 'local' | 'youdao' }>();
  /** 已知本地缺失的音频 key，避免反复请求 404 拖慢切词速度 */
  private knownMissingLocal = new Set<string>();

  public updateConfig(partial: Partial<AudioPlayerConfig>): void {
    const prevAccent = this.config.accent;
    this.config = { ...this.config, ...partial };
    if (this.config.muted) {
      this.stopAll();
    }
    if (partial.accent && partial.accent !== prevAccent) {
      // 切换口音时清空旧口音预加载缓存，减少内存占用
      this.preloadCache.clear();
    }
  }

  public getState(): AudioPlaybackState {
    return { ...this.state };
  }

  public subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitState(next: Partial<AudioPlaybackState>): void {
    this.state = { ...this.state, ...next };
    const snapshot = this.getState();
    this.listeners.forEach((fn) => fn(snapshot));
  }

  /**
   * 立即打断一切正在播放的音频与浏览器语音合成
   */
  public stopAll(): void {
    this.playToken += 1;
    if (this.currentAudio) {
      try {
        this.currentAudio.pause();
        this.currentAudio.currentTime = 0;
        this.currentAudio.onended = null;
        this.currentAudio.onerror = null;
      } catch {
        // 忽略已卸载的媒体异常
      }
      this.currentAudio = null;
    }

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // 忽略部分浏览器 cancel 异常
      }
    }

    if (this.state.isPlaying) {
      this.emitState({ isPlaying: false, playingText: null, activeTier: null });
    }
  }

  /**
   * 队列预加载机制：提前缓存队列中后 2 个单词的 Audio 对象
   * 优先尝试本地 MP3；若本地 404，则自动预加载有道在线高清音源
   */
  public preloadWords(words: string[]): void {
    if (typeof window === 'undefined' || this.config.muted) return;

    const accent = this.config.accent;
    words.slice(0, 2).forEach((rawWord) => {
      const word = rawWord.trim();
      if (!word) return;
      const cacheKey = `${accent}:${word.toLowerCase()}`;
      if (this.preloadCache.has(cacheKey)) return;

      this.trimCacheIfNeeded();

      const preloadYoudao = () => {
        const audio = new Audio();
        audio.preload = 'auto';
        audio.src = buildYoudaoAudioUrl(word, accent);
        audio.load();
        this.preloadCache.set(cacheKey, { audio, tier: 'youdao' });
      };

      if (this.knownMissingLocal.has(cacheKey)) {
        preloadYoudao();
        return;
      }

      const localAudio = new Audio();
      localAudio.preload = 'auto';
      localAudio.src = buildLocalAudioUrl(word, accent);
      localAudio.oncanplaythrough = () => {
        this.preloadCache.set(cacheKey, { audio: localAudio, tier: 'local' });
      };
      localAudio.onerror = () => {
        this.knownMissingLocal.add(cacheKey);
        preloadYoudao();
      };
      localAudio.load();
    });
  }

  private trimCacheIfNeeded(): void {
    while (this.preloadCache.size >= MAX_PRELOAD_CACHE) {
      const oldestKey = this.preloadCache.keys().next().value;
      if (!oldestKey) break;
      this.preloadCache.delete(oldestKey);
    }
  }

  /**
   * 播放单词读音（完整三层降级：本地 MP3 -> 有道在线音源 -> 浏览器 speechSynthesis）
   */
  public async playWord(word: string, forceIgnoreMute = false): Promise<void> {
    const clean = word.trim();
    if (!clean) return;
    if (this.config.muted && !forceIgnoreMute) return;

    this.stopAll();
    const token = this.playToken;
    const accent = this.config.accent;
    const cacheKey = `${accent}:${clean.toLowerCase()}`;

    // 若命中预加载缓存，直接零延迟播放
    const cached = this.preloadCache.get(cacheKey);
    if (cached) {
      const ok = await this.playHtmlAudio(cached.audio, clean, cached.tier, token);
      if (ok || token !== this.playToken) return;
      // 缓存音轨失败则移除并进入标准降级链
      this.preloadCache.delete(cacheKey);
    }

    // 优先级 1：本地 AI 预录音
    if (!this.knownMissingLocal.has(cacheKey)) {
      const localAudio = new Audio(buildLocalAudioUrl(clean, accent));
      const localOk = await this.playHtmlAudio(localAudio, clean, 'local', token);
      if (localOk || token !== this.playToken) return;
      this.knownMissingLocal.add(cacheKey);
    }

    // 优先级 2：有道在线高清词典音源
    const youdaoAudio = new Audio(buildYoudaoAudioUrl(clean, accent));
    const youdaoOk = await this.playHtmlAudio(youdaoAudio, clean, 'youdao', token);
    if (youdaoOk || token !== this.playToken) return;

    // 优先级 3：浏览器原生 speechSynthesis 兜底
    this.playWithSpeechSynthesis(clean, accent, token);
  }

  /**
   * 朗读完整英文例句：
   * 优先尝试在线词典整句音源，失败时自动无缝回退至浏览器原生 speechSynthesis
   */
  public async playSentence(sentence: string, forceIgnoreMute = false): Promise<void> {
    const clean = sentence.trim();
    if (!clean) return;
    if (this.config.muted && !forceIgnoreMute) return;

    this.stopAll();
    const token = this.playToken;
    const accent = this.config.accent;

    // 短例句优先使用在线清晰神经/词典语音，超长句或网络失败自动回退原生 TTS
    if (clean.length <= 140) {
      const audio = new Audio(buildYoudaoAudioUrl(clean, accent));
      const ok = await this.playHtmlAudio(audio, clean, 'youdao', token);
      if (ok || token !== this.playToken) return;
    }

    this.playWithSpeechSynthesis(clean, accent, token);
  }

  /**
   * 尝试播放单个 HTMLAudioElement，返回 Promise<boolean> 表示是否成功启动播放
   */
  private playHtmlAudio(
    audio: HTMLAudioElement,
    labelText: string,
    tier: 'local' | 'youdao',
    token: number
  ): Promise<boolean> {
    return new Promise((resolve) => {
      if (token !== this.playToken) {
        resolve(false);
        return;
      }

      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };

      audio.playbackRate = this.config.rate;
      audio.currentTime = 0;
      this.currentAudio = audio;

      audio.onended = () => {
        if (token === this.playToken) {
          this.currentAudio = null;
          this.emitState({ isPlaying: false, playingText: null, activeTier: null });
        }
      };

      audio.onerror = () => {
        if (token === this.playToken) {
          this.currentAudio = null;
        }
        finish(false);
      };

      const playPromise = audio.play();
      if (playPromise !== undefined) {
        playPromise
          .then(() => {
            if (token !== this.playToken) {
              audio.pause();
              finish(false);
              return;
            }
            this.emitState({
              isPlaying: true,
              playingText: labelText,
              activeTier: tier,
            });
            finish(true);
          })
          .catch(() => {
            if (token === this.playToken) {
              this.currentAudio = null;
            }
            finish(false);
          });
      } else {
        this.emitState({
          isPlaying: true,
          playingText: labelText,
          activeTier: tier,
        });
        finish(true);
      }
    });
  }

  /**
   * 优先级 3：浏览器原生 window.speechSynthesis 兜底发音
   */
  private playWithSpeechSynthesis(
    text: string,
    accent: AccentType,
    token: number
  ): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      this.emitState({ isPlaying: false, playingText: null, activeTier: null });
      return;
    }

    const targetLang = accent === 'uk' ? 'en-GB' : 'en-US';
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = targetLang;
    utterance.rate = this.config.rate;

    // 匹配最贴近目标口音的英语语音包
    const voices = window.speechSynthesis.getVoices();
    const matchedVoice =
      voices.find((v) => v.lang.toLowerCase() === targetLang.toLowerCase()) ??
      voices.find((v) => v.lang.toLowerCase().startsWith('en'));
    if (matchedVoice) {
      utterance.voice = matchedVoice;
    }

    utterance.onstart = () => {
      if (token === this.playToken) {
        this.emitState({ isPlaying: true, playingText: text, activeTier: 'tts' });
      }
    };

    utterance.onend = () => {
      if (token === this.playToken) {
        this.emitState({ isPlaying: false, playingText: null, activeTier: null });
      }
    };

    utterance.onerror = () => {
      if (token === this.playToken) {
        this.emitState({ isPlaying: false, playingText: null, activeTier: null });
      }
    };

    try {
      window.speechSynthesis.speak(utterance);
    } catch {
      this.emitState({ isPlaying: false, playingText: null, activeTier: null });
    }
  }
}

export const audioPlayer = new ThreeTierAudioPlayer();

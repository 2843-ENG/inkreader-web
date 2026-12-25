import { synthesizeSpeech } from './providers';
import {
  ReadAloudPreferences,
  SYSTEM_ENGINE_ID,
  TtsEngine,
} from './types';

export interface ReadingUnit {
  text: string;
  anchor: string;
}

export type ChapterLoadResult =
  | { kind: 'ok'; chapterIndex: number; title: string; units: ReadingUnit[] }
  | { kind: 'end' }
  | { kind: 'fail'; reason: string };

export interface ViewStart {
  chapterIndex: number;
  unitIndex: number;
  title: string;
}

/** 阅读器宿主桥接：由 ReaderPage 用同源 iframe 里的 window.InkReader 实现 */
export interface ReaderTtsBridge {
  requestViewStart(): Promise<ViewStart | null>;
  loadChapter(chapterIndex: number): Promise<ChapterLoadResult>;
  ensureAnchorVisible(anchor: string): Promise<boolean>;
  isAnchorVisible(anchor: string): Promise<boolean>;
  setHighlight(anchor: string | null, text?: string): void;
}

export interface ReadAloudState {
  /** 是否存在进行中的朗读会话（控制底部常驻朗读条显隐） */
  active: boolean;
  playing: boolean;
  paused: boolean;
  synthesizing: boolean;
  buffered: number;
  currentSegment: number;
  totalSegments: number;
  currentText: string;
  title: string;
  error: string | null;
  /** 用户手动翻页离开了朗读位置：屏幕归用户，自动翻页暂停 */
  detached: boolean;
}

interface SpeechSeg {
  anchor: string;
  text: string;
}

const IDLE_STATE: ReadAloudState = {
  active: false,
  playing: false,
  paused: false,
  synthesizing: false,
  buffered: 0,
  currentSegment: 0,
  totalSegments: 0,
  currentText: '',
  title: '',
  error: null,
  detached: false,
};

const SENTENCE_BREAKS = new Set(['。', '！', '？', '；', '.', '!', '?', ';']);

/** 超长自然段按标点二次切分（自然段内共享同一锚点，与原安卓版一致） */
function splitLongParagraph(paragraph: string, maxLen: number): string[] {
  const out: string[] = [];
  let start = 0;
  const len = paragraph.length;
  while (start < len) {
    const hardEnd = Math.min(start + maxLen, len);
    let cut = hardEnd;
    const searchFrom = Math.max(start, Math.min(start + Math.floor(maxLen / 2), len - 1));
    for (let i = hardEnd - 1; i >= searchFrom; i--) {
      if (SENTENCE_BREAKS.has(paragraph[i])) {
        cut = i + 1;
        break;
      }
    }
    const piece = paragraph.slice(start, cut).trim();
    if (piece) out.push(piece);
    start = cut;
  }
  return out;
}

function unitToSegments(text: string, maxLen: number): string[] {
  const t = text.replace(/\r/g, '').trim();
  if (!t) return [];
  return t.length <= maxLen ? [t] : splitLongParagraph(t, maxLen);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

const MAX_BLOB_CACHE = 80;

export class ReadAloudPlayer {
  private host: ReaderTtsBridge;
  private engines: TtsEngine[] = [];
  private prefs: ReadAloudPreferences;
  private listeners = new Set<(s: ReadAloudState) => void>();
  private state: ReadAloudState = { ...IDLE_STATE };

  private segments: SpeechSeg[] = [];
  private lastLoadedChapter = -1;
  private endOfBook = false;
  private loadError: string | null = null;
  private cursor = 0;
  private currentAnchor = '';
  private detached = false;
  private autoNavigating = false;

  private session = 0;
  private chapterMutex: Promise<void> = Promise.resolve();
  private audio: HTMLAudioElement | null = null;
  private audioDone: ((reason: 'ended' | 'stopped') => void) | null = null;
  private audioPausedInPlace = false;
  private utteranceDone: (() => void) | null = null;
  private pool = new Map<number, Blob>();
  private failedSegments = new Map<number, string>();

  private blobCache = new Map<string, Blob>();
  private pendingSynth = new Map<string, Promise<Blob>>();
  private viewChangeTimer: ReturnType<typeof setTimeout> | null = null;
  private configRestartTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(host: ReaderTtsBridge, engines: TtsEngine[], prefs: ReadAloudPreferences, private onToast?: (msg: string) => void) {
    this.host = host;
    this.engines = engines;
    this.prefs = prefs;
  }

  /* ---------- 配置与订阅 ---------- */

  updateConfig(engines: TtsEngine[], prefs: ReadAloudPreferences) {
    const prevEngineId = this.prefs.engineId;
    const prevVoice = this.prefs.voiceId;
    const prevSpeed = this.prefs.speed;
    const prevPitch = this.prefs.pitch;
    this.engines = engines;
    this.prefs = prefs;

    if (
      this.state.active &&
      (prevEngineId !== prefs.engineId ||
        prevVoice !== prefs.voiceId ||
        prevSpeed !== prefs.speed ||
        prevPitch !== prefs.pitch)
    ) {
      if (this.configRestartTimer) clearTimeout(this.configRestartTimer);
      this.configRestartTimer = setTimeout(() => {
        this.configRestartTimer = null;
        if (!this.state.active) return;
        if (this.state.playing || this.state.paused) {
          if (!this.isSystemEngine() || this.state.playing) {
            this.playFromCursor(this.state.title);
          }
        }
      }, 450);
    }
  }

  subscribe(fn: (s: ReadAloudState) => void): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }

  getState(): ReadAloudState {
    return this.state;
  }

  private patch(partial: Partial<ReadAloudState>) {
    this.state = { ...this.state, ...partial };
    this.listeners.forEach((fn) => fn(this.state));
  }

  private isSystemEngine(): boolean {
    if (this.prefs.engineId === SYSTEM_ENGINE_ID) return true;
    return !this.engines.some((e) => e.id === this.prefs.engineId && e.enabled);
  }

  private activeEngine(): TtsEngine | undefined {
    return this.engines.find((e) => e.id === this.prefs.engineId && e.enabled);
  }

  /* ---------- 分段与章节加载 ---------- */

  private appendUnits(units: ReadingUnit[], from: number) {
    const maxLen = Math.min(300, Math.max(40, this.prefs.readChunkSize || 150));
    for (let ui = from; ui < units.length; ui++) {
      const u = units[ui];
      const parts = unitToSegments(u.text, maxLen);
      for (const p of parts) this.segments.push({ anchor: u.anchor, text: p });
    }
  }

  private async loadChapterWithRetry(chapterIndex: number): Promise<ChapterLoadResult> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await this.host.loadChapter(chapterIndex);
        if (r.kind !== 'fail') return r;
        if (attempt < 1) await sleep(600);
      } catch (e: any) {
        if (attempt < 1) await sleep(600);
        else return { kind: 'fail', reason: e?.message || '加载失败' };
      }
    }
    return { kind: 'fail', reason: '加载章节超时' };
  }

  /** 确保第 index 个分段文本已加载（纯文本加载后续章节，不动屏幕）。返回 false 表示书尾或失败。 */
  private ensureSegments(index: number): Promise<boolean> {
    if (index < this.segments.length) return Promise.resolve(true);
    const run = async (): Promise<boolean> => {
      if (index < this.segments.length) return true;
      if (this.endOfBook || this.loadError) return false;
      let next = this.lastLoadedChapter + 1;
      let guard = 0;
      while (guard++ < 500) {
        const result = await this.loadChapterWithRetry(next);
        if (result.kind === 'ok') {
          if (result.units.length > 0) this.appendUnits(result.units, 0);
          this.lastLoadedChapter = next;
          if (index < this.segments.length) return true;
          next = this.lastLoadedChapter + 1;
        } else if (result.kind === 'end') {
          this.endOfBook = true;
          return false;
        } else {
          this.loadError = `加载第 ${next + 1} 章失败：${result.reason}`;
          return false;
        }
      }
      this.endOfBook = true;
      return false;
    };
    const chained = this.chapterMutex.then(run, run);
    this.chapterMutex = chained.then(
      () => undefined,
      () => undefined,
    );
    return chained;
  }

  /* ---------- 合成缓存与音频池 ---------- */

  private cacheKey(text: string, engine: TtsEngine, voiceId: string): string {
    return `${engine.id}|${voiceId}|${this.prefs.speed}|${this.prefs.pitch}|${text}`;
  }

  private cachePut(key: string, blob: Blob) {
    if (!this.blobCache.has(key)) {
      while (this.blobCache.size >= MAX_BLOB_CACHE) {
        const oldest = this.blobCache.keys().next().value;
        if (oldest === undefined) break;
        this.blobCache.delete(oldest);
      }
    }
    this.blobCache.set(key, blob);
  }

  private synthesizeToCache(key: string, engine: TtsEngine, voiceId: string, text: string): Promise<Blob> {
    const hit = this.blobCache.get(key);
    if (hit) return Promise.resolve(hit);
    const inflight = this.pendingSynth.get(key);
    if (inflight) return inflight;
    const p = synthesizeSpeech(engine, { text, voiceId, speed: this.prefs.speed, pitch: this.prefs.pitch })
      .then((r) => {
        this.cachePut(key, r.blob);
        this.pendingSynth.delete(key);
        return r.blob;
      })
      .catch((err) => {
        this.pendingSynth.delete(key);
        throw err;
      });
    this.pendingSynth.set(key, p);
    return p;
  }

  /* ---------- 公共控制入口 ---------- */

  async startFromView() {
    this.stopInternal();
    const mySession = this.session;
    this.patch({ active: true, playing: true, paused: false, synthesizing: true, error: null, currentText: '', totalSegments: 0 });
    const vs = await this.host.requestViewStart();
    if (mySession !== this.session) return;
    if (!vs) {
      this.patch({ playing: false, synthesizing: false, error: '无法定位当前阅读位置' });
      return;
    }
    await this.startAtInternal(vs.chapterIndex, vs.unitIndex, vs.title, mySession);
  }

  async startFromChapter(chapterIndex: number, unitIndex = 0, title = '') {
    this.stopInternal();
    const mySession = this.session;
    this.patch({ active: true, playing: true, paused: false, synthesizing: true, error: null, currentText: '', totalSegments: 0, title });
    await this.startAtInternal(chapterIndex, unitIndex, title, mySession);
  }

  private async startAtInternal(chapterIndex: number, unitIndex: number, titleHint: string, mySession: number) {
    const result = await this.loadChapterWithRetry(chapterIndex);
    if (mySession !== this.session) return;
    if (result.kind === 'end') {
      this.patch({ playing: false, synthesizing: false, error: '当前页没有可朗读的文字' });
      return;
    }
    if (result.kind === 'fail') {
      this.patch({ playing: false, synthesizing: false, error: `加载章节失败：${result.reason}` });
      return;
    }
    if (!result.units.length) {
      this.patch({ playing: false, synthesizing: false, error: '当前页没有可朗读的文字' });
      return;
    }
    const from = Math.min(result.units.length - 1, Math.max(0, unitIndex));
    this.segments = [];
    this.pool.clear();
    this.failedSegments.clear();
    this.appendUnits(result.units, from);
    this.lastLoadedChapter = chapterIndex;
    this.endOfBook = false;
    this.loadError = null;
    this.cursor = 0;
    this.detached = false;
    this.patch({ totalSegments: this.segments.length });
    this.playFromCursor(titleHint || result.title);
  }

  pause() {
    if (!this.state.playing) return;
    this.patch({ playing: false, paused: true, synthesizing: false });
    if (this.isSystemEngine()) {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
      const done = this.utteranceDone;
      this.utteranceDone = null;
      done?.();
    } else if (this.audio) {
      this.audioPausedInPlace = true;
      this.audio.pause();
    }
  }

  resume() {
    if (!this.state.paused) return;
    if (this.isSystemEngine() || !this.audio || !this.audioPausedInPlace) {
      this.playFromCursor(this.state.title);
      return;
    }
    this.audioPausedInPlace = false;
    this.patch({ playing: true, paused: false });
    this.audio.play().catch(() => {
      // 若元素状态异常则重读本段
      this.playFromCursor(this.state.title);
    });
  }

  togglePlayPause() {
    if (this.state.playing) this.pause();
    else if (this.state.paused) this.resume();
    else if (this.state.active && this.state.error) this.playFromCursor(this.state.title);
    else this.startFromView();
  }

  next() {
    if (!this.state.active && this.segments.length === 0) return;
    if (this.endOfBook && this.cursor + 1 >= this.segments.length) return;
    this.cursor += 1;
    this.detached = false;
    this.playFromCursor(this.state.title);
  }

  prev() {
    if (this.cursor <= 0) return;
    this.cursor -= 1;
    this.detached = false;
    this.playFromCursor(this.state.title);
  }

  stop() {
    this.stopInternal();
    this.patch({ ...IDLE_STATE });
  }

  followCurrent() {
    const a = this.currentAnchor;
    this.detached = false;
    this.patch({ detached: false });
    if (!a) return;
    this.autoNavigating = true;
    this.host
      .ensureAnchorVisible(a)
      .catch(() => false)
      .finally(() => {
        this.autoNavigating = false;
        if (a === this.currentAnchor) this.host.setHighlight(a, this.state.currentText);
      });
  }

  onViewChanged() {
    if (!this.state.active) return;
    const anchorAtEvent = this.currentAnchor;
    if (!anchorAtEvent) return;
    if (this.viewChangeTimer) clearTimeout(this.viewChangeTimer);
    this.viewChangeTimer = setTimeout(async () => {
      if (!this.state.active || this.autoNavigating) return;
      if (anchorAtEvent !== this.currentAnchor) return;
      const vis = await this.host.isAnchorVisible(anchorAtEvent).catch(() => false);
      if (!this.state.active || this.autoNavigating || anchorAtEvent !== this.currentAnchor) return;
      if (vis && this.detached) {
        this.detached = false;
        this.patch({ detached: false });
        this.host.setHighlight(anchorAtEvent, this.state.currentText);
      } else if (!vis && !this.detached) {
        this.detached = true;
        this.patch({ detached: true });
        if (this.prefs.pauseOnManualTurn) this.pause();
      }
    }, 120);
  }

  release() {
    if (this.configRestartTimer) clearTimeout(this.configRestartTimer);
    if (this.viewChangeTimer) clearTimeout(this.viewChangeTimer);
    this.stopInternal();
    this.listeners.clear();
  }

  /* ---------- 内部播放循环 ---------- */

  private playFromCursor(title: string) {
    const mySession = ++this.session;
    this.releaseMedia();
    this.stopSystemSpeech();
    this.failedSegments.clear();
    this.loadError = null;

    const first = this.segments[this.cursor];
    if (first) {
      this.currentAnchor = first.anchor;
    }

    this.patch({
      active: true,
      playing: true,
      paused: false,
      synthesizing: false,
      currentSegment: Math.max(0, this.cursor),
      totalSegments: this.segments.length,
      currentText: first?.text || '',
      title,
      error: null,
      detached: this.detached,
    });

    if (this.isSystemEngine()) {
      void this.runSystemLoop(mySession, title);
    } else {
      const engine = this.activeEngine();
      if (!engine) {
        this.patch({ playing: false, paused: true, error: '所选朗读引擎不存在或未启用' });
        return;
      }
      void this.runCloudLoop(mySession, engine, title);
    }
  }

  private async beginSegment(mySession: number, index: number, title: string): Promise<SpeechSeg | null> {
    if (mySession !== this.session) return null;
    const seg = this.segments[index];
    if (!seg) return null;
    this.currentAnchor = seg.anchor;

    if (this.detached) {
      const vis = await this.host.isAnchorVisible(seg.anchor).catch(() => false);
      if (vis) {
        this.detached = false;
        this.patch({ detached: false });
      }
    }
    if (mySession !== this.session) return null;
    if (!this.detached) {
      this.autoNavigating = true;
      try {
        await this.host.ensureAnchorVisible(seg.anchor);
      } catch {
        // ignore
      } finally {
        this.autoNavigating = false;
      }
    }
    if (mySession !== this.session) return null;
    this.host.setHighlight(seg.anchor, seg.text);
    this.patch({
      playing: true,
      paused: false,
      currentSegment: index,
      totalSegments: this.segments.length,
      currentText: seg.text,
      title,
      error: null,
      detached: this.detached,
    });
    return seg;
  }

  private finishAtBookEnd() {
    this.releaseMedia();
    this.stopSystemSpeech();
    this.host.setHighlight(null);
    this.segments = [];
    this.pool.clear();
    this.currentAnchor = '';
    this.cursor = 0;
    this.lastLoadedChapter = -1;
    this.endOfBook = false;
    this.detached = false;
    this.patch({ ...IDLE_STATE });
    this.onToast?.('已朗读到全书末尾');
  }

  private async runSystemLoop(mySession: number, title: string) {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      this.patch({ playing: false, paused: true, error: '当前浏览器不支持 Web Speech 语音合成' });
      return;
    }
    const synth = window.speechSynthesis;
    while (mySession === this.session && this.state.playing) {
      if (this.cursor >= this.segments.length) {
        const ok = await this.ensureSegments(this.cursor);
        if (mySession !== this.session) return;
        if (!ok) {
          if (this.loadError) this.patch({ playing: false, paused: true, error: this.loadError });
          else this.finishAtBookEnd();
          return;
        }
      }
      const seg = await this.beginSegment(mySession, this.cursor, title);
      if (!seg || mySession !== this.session) return;

      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          if (this.utteranceDone === finish) this.utteranceDone = null;
          clearInterval(keepAlive);
          resolve();
        };
        this.utteranceDone = finish;
        const utter = new SpeechSynthesisUtterance(seg.text);
        const sysVoices = synth.getVoices();
        if (this.prefs.voiceId) {
          const v = sysVoices.find(
            (v) => v.voiceURI === this.prefs.voiceId || v.name === this.prefs.voiceId || v.lang === this.prefs.voiceId,
          );
          if (v) utter.voice = v;
        }
        utter.lang = utter.voice?.lang || 'zh-CN';
        utter.rate = Math.min(4, Math.max(0.5, this.prefs.speed || 1));
        utter.pitch = Math.min(2, Math.max(0.5, this.prefs.pitch || 1));
        utter.onend = finish;
        utter.onerror = finish;
        // Chrome 长句偶发自动暂停的兼容保活
        const keepAlive = setInterval(() => {
          if (synth.speaking && !synth.paused) synth.resume();
        }, 10000);
        synth.speak(utter);
      });

      if (mySession !== this.session) return;
      if (!this.state.playing) return; // 被暂停（resume 时会重新从当前段 playFromCursor）
      this.cursor += 1;
      this.patch({ currentSegment: this.cursor });
    }
  }

  private async runCloudLoop(mySession: number, engine: TtsEngine, title: string) {
    const voiceId = this.prefs.voiceId || engine.voiceId;
    let producerDone = false;
    let producerStopped = false;

    // 生产者：预合成后续 bufferSize 段（含预加载下一章文本，不动屏幕）
    const producer = (async () => {
      try {
        let pIdx = this.cursor;
        while (mySession === this.session && !producerStopped) {
          const limit = Math.min(10, Math.max(3, this.prefs.bufferSize || 3));
          while (this.pool.size >= limit && mySession === this.session && !producerStopped) {
            await sleep(80);
          }
          if (mySession !== this.session || producerStopped) break;
          if (pIdx < this.cursor) pIdx = this.cursor;
          if (pIdx >= this.segments.length) {
            const ok = await this.ensureSegments(pIdx);
            if (!ok || mySession !== this.session || producerStopped) break;
          }
          if (this.pool.has(pIdx) || this.failedSegments.has(pIdx)) {
            pIdx++;
            continue;
          }
          const seg = this.segments[pIdx];
          if (!seg) {
            producerDone = true;
            break;
          }
          const key = this.cacheKey(seg.text, engine, voiceId);
          try {
            const blob = await this.synthesizeToCache(key, engine, voiceId, seg.text);
            if (mySession !== this.session || producerStopped) break;
            this.pool.set(pIdx, blob);
            this.patch({ buffered: this.pool.size });
          } catch (err: any) {
            if (mySession !== this.session || producerStopped) break;
            this.failedSegments.set(pIdx, err?.message || '语音合成失败');
            // 继续预取下一段没意义（接口/额度错误），停下等待消费端报错
            break;
          }
          pIdx++;
        }
      } finally {
        producerDone = true;
        if (mySession === this.session) this.patch({ buffered: this.pool.size });
      }
    })();

    // 消费端：顺序播放当前游标
    while (mySession === this.session) {
      if (this.cursor >= this.segments.length) {
        const ok = await this.ensureSegments(this.cursor);
        if (mySession !== this.session) return;
        if (!ok) {
          await producer.catch(() => undefined);
          if (mySession !== this.session) return;
          if (this.loadError) this.patch({ playing: false, paused: true, synthesizing: false, error: this.loadError });
          else this.finishAtBookEnd();
          return;
        }
      }

      const seg = await this.beginSegment(mySession, this.cursor, this.state.title || title);
      if (!seg || mySession !== this.session) return;

      const key = this.cacheKey(seg.text, engine, voiceId);
      let blob = this.pool.get(this.cursor) || this.blobCache.get(key);
      this.patch({ synthesizing: !blob, buffered: this.pool.size });
      try {
        if (!blob) {
          blob = await this.synthesizeToCache(key, engine, voiceId, seg.text);
        }
      } catch (err: any) {
        if (mySession !== this.session) return;
        this.patch({
          playing: false,
          paused: true,
          synthesizing: false,
          error: err?.message || '语音合成失败',
        });
        producerStopped = true;
        void producer;
        return;
      }

      this.pool.delete(this.cursor);
      this.failedSegments.delete(this.cursor);
      if (mySession !== this.session || !this.state.playing) {
        // pause 可能在 synthesize 期间发生：如果已 paused，保持暂停不播
        if (mySession === this.session && this.state.paused) {
          // 等 resume 重新触发
          return;
        }
        return;
      }
      this.patch({ synthesizing: false, buffered: this.pool.size });

      const reason = await this.playBlob(blob);
      if (mySession !== this.session) return;
      if (reason === 'ended') {
        this.cursor += 1;
        this.patch({ currentSegment: this.cursor });
      } else {
        // stopped（外部 releaseAudio 或暂停）：若仍处于暂停态但 session 未变，退出循环等 resume
        return;
      }
      // 避免未使用的变量告警
      void producerDone;
    }
  }

  private playBlob(blob: Blob): Promise<'ended' | 'stopped'> {
    return new Promise((resolve) => {
      this.releaseMedia();
      const audio = new Audio();
      const url = URL.createObjectURL(blob);
      let settled = false;
      const cleanup = () => {
        audio.onended = null;
        audio.onerror = null;
        audio.onloadedmetadata = null;
        URL.revokeObjectURL(url);
        if (this.audio === audio) {
          this.audio = null;
          this.audioDone = null;
        }
      };
      const done = (r: 'ended' | 'stopped') => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(r);
      };
      this.audio = audio;
      this.audioDone = done;
      this.audioPausedInPlace = false;
      audio.src = url;
      audio.preload = 'auto';
      audio.onended = () => done('ended');
      audio.onerror = () => done('stopped');
      audio.play().catch(() => done('stopped'));
    });
  }

  private releaseMedia() {
    const a = this.audio;
    const done = this.audioDone;
    this.audio = null;
    this.audioDone = null;
    this.audioPausedInPlace = false;
    if (a) {
      try {
        a.pause();
        a.removeAttribute('src');
        a.load();
      } catch {
        // ignore
      }
    }
    done?.('stopped');
  }

  private stopSystemSpeech() {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    const done = this.utteranceDone;
    this.utteranceDone = null;
    done?.();
  }

  private stopInternal() {
    this.session += 1;
    this.releaseMedia();
    this.stopSystemSpeech();
    this.host.setHighlight(null);
    this.pool.clear();
    this.failedSegments.clear();
    this.segments = [];
    this.lastLoadedChapter = -1;
    this.endOfBook = false;
    this.loadError = null;
    this.cursor = 0;
    this.currentAnchor = '';
    this.detached = false;
    this.autoNavigating = false;
  }
}

/** 获取浏览器系统语音列表（处理 Chrome 异步加载 voices） */
export function getSystemVoices(): Promise<SpeechSynthesisVoice[]> {
  return new Promise((resolve) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      resolve([]);
      return;
    }
    const existing = window.speechSynthesis.getVoices();
    if (existing.length) {
      resolve(existing);
      return;
    }
    let settled = false;
    const finish = (list: SpeechSynthesisVoice[]) => {
      if (settled) return;
      settled = true;
      resolve(list);
    };
    window.speechSynthesis.onvoiceschanged = () => finish(window.speechSynthesis.getVoices());
    setTimeout(() => finish(window.speechSynthesis.getVoices()), 1000);
  });
}

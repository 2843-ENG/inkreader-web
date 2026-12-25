import { defaultBaseUrlFor, TtsEngine, TtsProviderType, TtsVoice } from './types';

export interface SynthOptions {
  text: string;
  voiceId: string;
  speed: number;
  pitch: number;
  format?: string;
  instructions?: string;
}

export interface SynthResult {
  blob: Blob;
  format: string;
}

/** 错误信息脱敏，避免把密钥打印到界面或控制台 */
export function sanitizeError(raw: unknown, maxLen = 260): string {
  const text = String((raw as any)?.message || raw || '').trim();
  if (!text) return '未知错误';
  return text
    .replace(/Bearer\s+[A-Za-z0-9:._\-+=/]+/gi, 'Bearer ***')
    .replace(/(api[-_]?key["']?\s*(?:=|:)\s*["']?)[A-Za-z0-9:._\-+=/]+/gi, '$1***')
    .replace(/\b(?:sk|tp|ttp)-[A-Za-z0-9_\-]{4,}/g, '***')
    .replace(/\s+/g, ' ')
    .slice(0, maxLen);
}

function wrapNetworkError(e: unknown, providerLabel: string): Error {
  const msg = (e as any)?.message || '';
  if (e instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(msg)) {
    return new Error(
      `${providerLabel} 网络请求失败：可能是跨域(CORS)被浏览器拦截，或接口地址无法访问。可换用支持 CORS 的接口、系统内置语音，或开启代理后重试。`,
    );
  }
  return new Error(`${providerLabel}：${sanitizeError(e)}`);
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 120000): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal, mode: 'cors' });
  } finally {
    clearTimeout(timer);
  }
}

async function ensureOk(resp: Response, label: string): Promise<Response> {
  if (!resp.ok) {
    const raw = await resp.text().catch(() => '');
    let detail = sanitizeError(raw, 200);
    try {
      const j = JSON.parse(raw);
      detail = sanitizeError(j?.error?.message || j?.message || j?.error || detail, 200);
    } catch {
      // keep raw
    }
    throw new Error(`${label} 请求失败：HTTP ${resp.status}${detail ? '：' + detail : ''}`);
  }
  return resp;
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

/** 裸 PCM16 单声道包一层 WAV 头 */
export function pcm16MonoToWav(pcm: Uint8Array, sampleRate: number): Uint8Array {
  const buf = new ArrayBuffer(44 + pcm.length);
  const view = new DataView(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + pcm.length, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, pcm.length, true);
  new Uint8Array(buf, 44).set(pcm);
  return new Uint8Array(buf);
}

/* ===================== 纯 JS SHA-256 / HMAC（兼容非 HTTPS 环境） ===================== */

const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

export function sha256Bytes(input: Uint8Array): Uint8Array {
  const bitLen = input.length * 8;
  const withPad = new Uint8Array((((input.length + 9 + 63) >> 6) << 6));
  withPad.set(input);
  withPad[input.length] = 0x80;
  const dv = new DataView(withPad.buffer);
  dv.setUint32(withPad.length - 8, Math.floor(bitLen / 0x100000000));
  dv.setUint32(withPad.length - 4, bitLen >>> 0);

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Int32Array(64);

  for (let off = 0; off < withPad.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + w[i]) | 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + h) | 0;
  }
  const out = new Uint8Array(32);
  const odv = new DataView(out.buffer);
  [h0, h1, h2, h3, h4, h5, h6, h7].forEach((v, i) => odv.setUint32(i * 4, v >>> 0));
  return out;
}

function hmacSha256(key: Uint8Array, data: Uint8Array): Uint8Array {
  let k = key;
  if (k.length > 64) k = sha256Bytes(k);
  const pad = new Uint8Array(64);
  pad.set(k);
  const ipad = new Uint8Array(64 + data.length);
  const opad = new Uint8Array(64 + 32);
  for (let i = 0; i < 64; i++) {
    ipad[i] = pad[i] ^ 0x36;
    opad[i] = pad[i] ^ 0x5c;
  }
  ipad.set(data, 64);
  const inner = sha256Bytes(ipad);
  opad.set(inner, 64);
  return sha256Bytes(opad);
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/* ===================== 音色列表 ===================== */

const VOICES_OPENAI = [
  'alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx',
  'sage', 'shimmer', 'verse', 'marin', 'cedar',
].map((v) => ({ id: v, displayName: v.charAt(0).toUpperCase() + v.slice(1) }));

const VOICES_GEMINI = [
  'Kore', 'Aoede', 'Leda', 'Orus', 'Zephyr',
  'Puck', 'Charon', 'Fenrir', 'Atlas', 'Iapetus',
].map((v) => ({ id: v, displayName: v }));

const VOICES_AZURE: TtsVoice[] = [
  { id: 'zh-CN-XiaoxiaoNeural', displayName: '晓晓 · 女声' },
  { id: 'zh-CN-YunxiNeural', displayName: '云希 · 男声' },
  { id: 'zh-CN-YunjianNeural', displayName: '云健 · 男声' },
  { id: 'zh-CN-XiaoyiNeural', displayName: '晓伊 · 女声' },
  { id: 'zh-CN-YunyangNeural', displayName: '云扬 · 新闻' },
  { id: 'zh-CN-liaoning-XiaobeiNeural', displayName: '晓北 · 东北话' },
  { id: 'zh-CN-shaanxi-XiaoniNeural', displayName: '晓妮 · 陕西话' },
  { id: 'zh-HK-HiuGaaiNeural', displayName: '曉佳 · 粤语女声' },
  { id: 'zh-TW-HsiaoChenNeural', displayName: '曉臻 · 台湾女声' },
  { id: 'en-US-JennyNeural', displayName: 'Jenny · 英文女声' },
];

const VOICES_ALIBABA: TtsVoice[] = [
  { id: 'Cherry', displayName: 'Cherry · 女声' },
  { id: 'Bella', displayName: 'Bella · 女声' },
  { id: 'Ethan', displayName: 'Ethan · 男声' },
  { id: 'Dylan', displayName: 'Dylan · 男声' },
];

const VOICES_VOLC: TtsVoice[] = [
  { id: 'BV001_streaming', displayName: '通用女声' },
  { id: 'BV002_streaming', displayName: '通用男声' },
  { id: 'BV700_streaming', displayName: '情感女声' },
  { id: 'BV705_streaming', displayName: '阳光青年' },
];

const VOICES_POLLY: TtsVoice[] = [
  { id: 'Zhiyu', displayName: '知玉 · 中文女声' },
  { id: 'Joanna', displayName: 'Joanna · 英文女声' },
  { id: 'Matthew', displayName: 'Matthew · 英文男声' },
];

function stripSuffix(base: string, suffix: string): string {
  const b = base.trim().replace(/\/+$/, '');
  return b.endsWith(suffix) ? b.slice(0, -suffix.length) : b;
}

export async function fetchProviderVoices(engine: TtsEngine): Promise<TtsVoice[]> {
  const baseRaw = engine.baseUrl.trim();
  switch (engine.provider) {
    case 'openai_speech': {
      // 自建 OpenAI 兼容服务（如 gsv-relay / GPT-SoVITS / Kokoro）常提供 GET {base}/audio/voices
      if (baseRaw && !baseRaw.includes('api.openai.com')) {
        const clean = baseRaw.replace(/\/+$/, '').replace(/\/audio\/speech$/, '');
        const candidates = clean.endsWith('/v1') ? [`${clean}/audio/voices`] : [`${clean}/audio/voices`, `${clean}/v1/audio/voices`];
        for (const url of candidates) {
          try {
            const headers: Record<string, string> = {};
            if (engine.apiKey) headers.Authorization = `Bearer ${engine.apiKey}`;
            const resp = await fetchWithTimeout(url, { headers }, 10000);
            if (!resp.ok) continue;
            const data = await resp.json();
            const rawList = Array.isArray(data?.voices) ? data.voices : Array.isArray(data?.data) ? data.data : [];
            const list = rawList
              .map((it: any) => ({
                id: String(it?.id || it?.voice_id || ''),
                displayName: String(it?.name || it?.displayName || it?.id || ''),
              }))
              .filter((v: TtsVoice) => v.id);
            if (list.length) return list;
          } catch {
            // 尝试下一个候选地址
          }
        }
      }
      return VOICES_OPENAI;
    }
    case 'mimo':
      return VOICES_OPENAI;
    case 'gemini_tts':
      return VOICES_GEMINI;
    case 'azure_speech':
      return VOICES_AZURE;
    case 'alibaba_cloud':
      return VOICES_ALIBABA;
    case 'volcengine':
      return VOICES_VOLC;
    case 'aws_polly':
      return VOICES_POLLY;
    case 'http_custom':
      return [];
    case 'fish_audio': {
      const base = stripSuffix(baseRaw || 'https://api.fish.audio', '/v1');
      const fallback: TtsVoice[] = [{ id: '', displayName: '默认音色（无需 reference_id）' }];
      if (!engine.apiKey) return fallback;
      try {
        const resp = await fetchWithTimeout(`${base}/v1/reference-audio/list?limit=100`, {
          headers: { Authorization: `Bearer ${engine.apiKey}` },
        }, 20000);
        const data = await resp.json();
        const items = Array.isArray(data?.items) ? data.items : [];
        const list = items
          .filter((it: any) => it && it.id)
          .map((it: any) => ({ id: String(it.id), displayName: String(it.title || it.id) }));
        return list.length ? list : fallback;
      } catch {
        return fallback;
      }
    }
    case 'breeze_tts': {
      try {
        const opt = JSON.parse(engine.optionsJson || '{}');
        if (Array.isArray(opt.custom_voices) && opt.custom_voices.length) {
          return opt.custom_voices
            .filter((o: any) => o && o.id)
            .map((o: any) => ({ id: String(o.id), displayName: String(o.name || o.id) }));
        }
      } catch {
        // ignore
      }
      if (!engine.apiKey) return [];
      try {
        const base = stripSuffix(baseRaw || 'https://api.breeze.ai', '/v1');
        const resp = await fetchWithTimeout(`${base}/v1/voices`, {
          headers: { Authorization: `Bearer ${engine.apiKey}` },
        }, 20000);
        const text = await resp.text();
        let arr: any[] = [];
        try {
          const parsed = JSON.parse(text);
          arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.voices) ? parsed.voices : [];
        } catch {
          arr = [];
        }
        return arr
          .map((o) => ({ id: String(o?.id || o?.voice_id || ''), displayName: String(o?.name || o?.id || '') }))
          .filter((v) => v.id);
      } catch {
        return [];
      }
    }
    default:
      return [];
  }
}

/** 返回可直接给 <select> 使用的默认音色（同时把 engine.voiceId 补进去） */
export function staticVoicesFor(provider: TtsProviderType): TtsVoice[] {
  switch (provider) {
    case 'openai_speech':
    case 'mimo':
      return VOICES_OPENAI;
    case 'gemini_tts':
      return VOICES_GEMINI;
    case 'azure_speech':
      return VOICES_AZURE;
    case 'alibaba_cloud':
      return VOICES_ALIBABA;
    case 'volcengine':
      return VOICES_VOLC;
    case 'aws_polly':
      return VOICES_POLLY;
    default:
      return [];
  }
}

/** 从厂商接口拉取可用模型列表（TTS 相关模型优先排在前面） */
export async function fetchProviderModels(engine: TtsEngine): Promise<string[]> {
  const baseRaw = (engine.baseUrl || defaultBaseUrlFor(engine.provider)).trim().replace(/\/+$/, '');
  const headers: Record<string, string> = {};
  if (engine.apiKey) headers.Authorization = `Bearer ${engine.apiKey}`;

  const prioritizeTts = (ids: string[]): string[] => {
    const clean = Array.from(new Set(ids.filter(Boolean)));
    const isTts = (id: string) => /tts|speech|audio|voice|cosyvoice|sambert|sovits|polly|breeze|mimo/i.test(id);
    const tts = clean.filter(isTts).sort();
    const rest = clean.filter((id) => !isTts(id)).sort();
    return [...tts, ...rest];
  };

  if (engine.provider === 'gemini_tts') {
    if (!engine.apiKey.trim()) throw new Error('请先填写 API Key 再获取模型');
    const resp = await fetchWithTimeout(`${baseRaw}/models?key=${encodeURIComponent(engine.apiKey.trim())}&pageSize=200`, {}, 15000);
    if (!resp.ok) throw new Error(`获取模型失败（HTTP ${resp.status}）`);
    const data = await resp.json();
    const arr: any[] = Array.isArray(data?.models) ? data.models : [];
    return prioritizeTts(arr.map((m) => String(m?.name || '').replace(/^models\//, '')).filter(Boolean));
  }

  if (engine.provider === 'aws_polly') {
    return ['neural', 'standard', 'generative', 'long-form'];
  }

  if (engine.provider === 'azure_speech' || engine.provider === 'volcengine') {
    throw new Error('该服务商的模型/发音人由控制台资源决定，请直接在框内输入模型名称');
  }

  // OpenAI 兼容端点：openai_speech / mimo / alibaba_cloud / breeze_tts / fish_audio
  const cleanBase = baseRaw.replace(/\/audio\/speech$/, '');
  const candidates = cleanBase.endsWith('/v1') || cleanBase.includes('/compatible-mode')
    ? [`${cleanBase}/models`]
    : [`${cleanBase}/models`, `${cleanBase}/v1/models`];
  let lastErr = '';
  for (const url of candidates) {
    try {
      const resp = await fetchWithTimeout(url, { headers }, 15000);
      if (!resp.ok) {
        lastErr = `HTTP ${resp.status}`;
        continue;
      }
      const data = await resp.json();
      const arr: any[] = Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : Array.isArray(data?.models) ? data.models : [];
      const ids = arr.map((it) => String(typeof it === 'string' ? it : it?.id || it?.name || '')).filter(Boolean);
      if (ids.length) return prioritizeTts(ids);
      lastErr = '接口返回的模型列表为空';
    } catch (e: any) {
      lastErr = e?.name === 'AbortError' ? '请求超时' : e?.message || '网络请求失败';
    }
  }
  throw new Error(`该接口未提供模型列表（${lastErr || '无数据'}），可直接输入模型名称`);
}

/* ===================== 音频合成 ===================== */

export async function synthesizeSpeech(engine: TtsEngine, opts: SynthOptions): Promise<SynthResult> {
  switch (engine.provider) {
    case 'openai_speech':
      return synthOpenAI(engine, opts);
    case 'gemini_tts':
      return synthGemini(engine, opts);
    case 'fish_audio':
      return synthFish(engine, opts);
    case 'azure_speech':
      return synthAzure(engine, opts);
    case 'alibaba_cloud':
      return synthAlibaba(engine, opts);
    case 'volcengine':
      return synthVolc(engine, opts);
    case 'mimo':
      return synthMimo(engine, opts);
    case 'breeze_tts':
      return synthBreeze(engine, opts);
    case 'aws_polly':
      return synthPolly(engine, opts);
    case 'http_custom':
      return synthHttpCustom(engine, opts);
    default:
      throw new Error('该引擎类型不支持云端合成（系统语音请在浏览器端播放）');
  }
}

function toBlobResult(bytes: Uint8Array, format: string): SynthResult {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  const mimeMap: Record<string, string> = {
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    opus: 'audio/ogg',
    ogg: 'audio/ogg',
    ogg_opus: 'audio/ogg',
    aac: 'audio/aac',
    flac: 'audio/flac',
    pcm: 'application/octet-stream',
  };
  return { blob: new Blob([copy.buffer as ArrayBuffer], { type: mimeMap[format] || 'audio/mpeg' }), format };
}

async function responseToResult(resp: Response, fallbackFormat = 'mp3'): Promise<SynthResult> {
  const ab = await resp.arrayBuffer();
  if (!ab || ab.byteLength === 0) throw new Error('未返回音频数据（空响应）');
  const mime = (resp.headers.get('content-type') || '').split(';')[0].trim();
  if (mime.includes('wav')) return { blob: new Blob([ab], { type: 'audio/wav' }), format: 'wav' };
  if (mime.includes('ogg') || mime.includes('opus')) return { blob: new Blob([ab], { type: 'audio/ogg' }), format: 'opus' };
  if (mime.includes('aac')) return { blob: new Blob([ab], { type: 'audio/aac' }), format: 'aac' };
  if (mime.includes('flac')) return { blob: new Blob([ab], { type: 'audio/flac' }), format: 'flac' };
  return { blob: new Blob([ab], { type: mime.startsWith('audio/') ? mime : 'audio/mpeg' }), format: fallbackFormat };
}

async function synthOpenAI(engine: TtsEngine, req: SynthOptions): Promise<SynthResult> {
  try {
    const model = engine.model || 'gpt-4o-mini-tts';
    if (!req.voiceId) throw new Error('请选择音色');
    const base = (engine.baseUrl || 'https://api.openai.com/v1').trim().replace(/\/+$/, '');
    const endpoint = base.endsWith('/audio/speech')
      ? base
      : base.endsWith('/v1')
        ? `${base}/audio/speech`
        : `${base}/v1/audio/speech`;
    const body: Record<string, any> = {
      model,
      input: req.text,
      voice: req.voiceId.startsWith('voice_') ? { id: req.voiceId } : req.voiceId,
      response_format: 'mp3',
      speed: Math.min(4, Math.max(0.25, req.speed)),
    };
    if (req.instructions && !model.startsWith('tts-1') && !model.includes('gpt-sovits')) body.instructions = req.instructions;

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    // 自建服务（如本地 GPT-SoVITS 中转）通常无需 API Key，留空则不发送 Authorization 头
    if (engine.apiKey) headers.Authorization = `Bearer ${engine.apiKey}`;

    const resp = await ensureOk(
      await fetchWithTimeout(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      }, 120000),
      'OpenAI TTS',
    );
    return await responseToResult(resp, 'mp3');
  } catch (e) {
    if (e instanceof Error && !e.message.includes('OpenAI TTS') && !e.message.includes('不能为空') && !e.message.includes('请选择')) {
      throw wrapNetworkError(e, 'OpenAI TTS');
    }
    throw e;
  }
}

async function synthGemini(engine: TtsEngine, req: SynthOptions): Promise<SynthResult> {
  if (!engine.apiKey) throw new Error('Gemini API Key 不能为空');
  const model = engine.model || 'gemini-2.5-flash-preview-tts';
  const voice = req.voiceId || 'Kore';
  const base = (engine.baseUrl || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
  const url = `${base}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(engine.apiKey)}`;
  try {
    const resp = await ensureOk(
      await fetchWithTimeout(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: req.text }] }],
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
          },
        }),
      }, 180000),
      'Gemini TTS',
    );
    const json = await resp.json();
    const b64 = json?.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
    if (!b64) throw new Error('Gemini TTS 未返回音频数据');
    const pcm = base64ToBytes(b64);
    return toBlobResult(pcm16MonoToWav(pcm, 24000), 'wav');
  } catch (e) {
    if (e instanceof TypeError || /Failed to fetch/i.test((e as any)?.message || '')) throw wrapNetworkError(e, 'Gemini TTS');
    throw e;
  }
}

async function synthFish(engine: TtsEngine, req: SynthOptions): Promise<SynthResult> {
  if (!engine.apiKey) throw new Error('Fish Audio API Key 不能为空');
  const base = stripSuffix(engine.baseUrl || 'https://api.fish.audio', '/v1');
  let opt: Record<string, any> = {};
  try { opt = JSON.parse(engine.optionsJson || '{}'); } catch { /* ignore */ }
  const refId = opt.reference_id || req.voiceId;
  const body: Record<string, any> = {
    text: req.text,
    format: 'mp3',
    model: engine.model || 'speech-1.5',
  };
  if (refId) body.reference_id = refId;
  if (req.speed !== 1) {
    body.prosody = { speed: req.speed, volume: Math.min(2, Math.max(0.5, req.pitch)) };
  }
  if (opt.emotion) body.emotion = opt.emotion;

  try {
    const resp = await ensureOk(
      await fetchWithTimeout(`${base}/v1/tts`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${engine.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }, 180000),
      'Fish Audio',
    );
    return await responseToResult(resp, 'mp3');
  } catch (e) {
    if (e instanceof TypeError) throw wrapNetworkError(e, 'Fish Audio');
    throw e;
  }
}

async function synthAzure(engine: TtsEngine, req: SynthOptions): Promise<SynthResult> {
  if (!engine.apiKey) throw new Error('Azure 语音密钥不能为空');
  const region = engine.region || 'eastasia';
  const voice = req.voiceId || 'zh-CN-XiaoxiaoNeural';
  const ratePct = Math.round((req.speed - 1) * 100);
  const rate = ratePct === 0 ? '0%' : `${ratePct > 0 ? '+' : ''}${ratePct}%`;
  const pitchPct = Math.round((req.pitch - 1) * 100);
  const pitch = pitchPct === 0 ? '0%' : `${pitchPct > 0 ? '+' : ''}${pitchPct}%`;

  const ssml =
    `<speak version="1.0" xmlns="http://www.w3.org/2001/10/Synthesis" xml:lang="zh-CN">` +
    `<voice name="${escapeXml(voice)}"><prosody rate="${rate}" pitch="${pitch}">` +
    `${escapeXml(req.text)}</prosody></voice></speak>`;

  try {
    const resp = await ensureOk(
      await fetchWithTimeout(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
        method: 'POST',
        headers: {
          'Ocp-Apim-Subscription-Key': engine.apiKey,
          'Content-Type': 'application/ssml+xml',
          'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
        },
        body: ssml,
      }, 120000),
      'Azure 语音',
    );
    return await responseToResult(resp, 'mp3');
  } catch (e) {
    if (e instanceof TypeError) throw wrapNetworkError(e, 'Azure 语音');
    throw e;
  }
}

async function synthAlibaba(engine: TtsEngine, req: SynthOptions): Promise<SynthResult> {
  if (!engine.apiKey) throw new Error('阿里云 DashScope API Key 不能为空');
  const base = (engine.baseUrl || 'https://dashscope.aliyuncs.com/compatible-mode/v1').replace(/\/+$/, '');
  try {
    const resp = await ensureOk(
      await fetchWithTimeout(`${base}/audio/speech`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${engine.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: engine.model || 'qwen-tts-latest',
          input: { text: req.text, voice: req.voiceId || 'Cherry' },
          ...(req.instructions ? { instructions: req.instructions } : {}),
        }),
      }, 120000),
      '阿里云 TTS',
    );
    const ct = resp.headers.get('content-type') || '';
    if (ct.includes('json')) {
      const root = await resp.json();
      const audioObj = root?.audio || root || {};
      if (audioObj.data) {
        return toBlobResult(base64ToBytes(audioObj.data), 'wav');
      }
      if (audioObj.url) {
        const r2 = await fetchWithTimeout(audioObj.url, {}, 120000);
        await ensureOk(r2, '阿里云音频下载');
        return await responseToResult(r2, 'wav');
      }
      throw new Error('阿里云 TTS 未返回音频数据');
    }
    return await responseToResult(resp, 'mp3');
  } catch (e) {
    if (e instanceof TypeError) throw wrapNetworkError(e, '阿里云 TTS');
    throw e;
  }
}

async function synthVolc(engine: TtsEngine, req: SynthOptions): Promise<SynthResult> {
  if (!engine.apiKey) throw new Error('火山引擎 Access Token 不能为空');
  if (!engine.appId) throw new Error('火山引擎 App ID 不能为空');
  let opt: Record<string, any> = {};
  try { opt = JSON.parse(engine.optionsJson || '{}'); } catch { /* ignore */ }
  const cluster = opt.cluster || 'volcano_tts';
  const base = stripSuffix(engine.baseUrl || 'https://openspeech.bytedance.com', '/api/v1');

  try {
    const resp = await ensureOk(
      await fetchWithTimeout(`${base}/api/v1/tts`, {
        method: 'POST',
        headers: { Authorization: `Bearer;${engine.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          app: { appid: engine.appId, token: 'access_token', cluster },
          user: { uid: 'inkreader-web' },
          audio: {
            voice_type: req.voiceId || 'BV001_streaming',
            encoding: 'mp3',
            speed_ratio: req.speed,
            volume_ratio: 1,
          },
          request: {
            reqid: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
            text: req.text,
            text_type: 'plain',
          },
        }),
      }, 120000),
      '火山引擎 TTS',
    );
    const root = await resp.json();
    if (root.code !== 3000) throw new Error(`火山 TTS 错误：${root.message || root.code}`);
    if (!root.data) throw new Error('火山 TTS 未返回音频数据');
    return toBlobResult(base64ToBytes(root.data), 'mp3');
  } catch (e) {
    if (e instanceof TypeError) throw wrapNetworkError(e, '火山引擎 TTS');
    throw e;
  }
}

async function synthMimo(engine: TtsEngine, req: SynthOptions): Promise<SynthResult> {
  if (!engine.apiKey) throw new Error('MiMo API Key 不能为空');
  const base = (engine.baseUrl || 'https://api.mimo.ai/v1').replace(/\/+$/, '');
  try {
    const resp = await ensureOk(
      await fetchWithTimeout(`${base}/audio/speech`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${engine.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: engine.model || 'mimo-v2-tts',
          input: req.text,
          voice: req.voiceId || 'default',
          response_format: 'mp3',
          speed: req.speed,
        }),
      }, 120000),
      'MiMo TTS',
    );
    return await responseToResult(resp, 'mp3');
  } catch (e) {
    if (e instanceof TypeError) throw wrapNetworkError(e, 'MiMo TTS');
    throw e;
  }
}

async function synthBreeze(engine: TtsEngine, req: SynthOptions): Promise<SynthResult> {
  if (!engine.apiKey) throw new Error('Breeze API Key 不能为空');
  const base = stripSuffix(engine.baseUrl || 'https://api.breeze.ai', '/v1');
  try {
    const resp = await ensureOk(
      await fetchWithTimeout(`${base}/v1/tts`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${engine.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: req.text,
          voice: req.voiceId,
          model: engine.model || 'breeze-tts',
          format: 'mp3',
          speed: req.speed,
        }),
      }, 120000),
      'Breeze TTS',
    );
    return await responseToResult(resp, 'mp3');
  } catch (e) {
    if (e instanceof TypeError) throw wrapNetworkError(e, 'Breeze TTS');
    throw e;
  }
}

async function synthPolly(engine: TtsEngine, req: SynthOptions): Promise<SynthResult> {
  if (!engine.apiKey) throw new Error('AWS Access Key ID 不能为空');
  if (!engine.secretKey) throw new Error('AWS Secret Access Key 不能为空');
  const region = engine.region || 'ap-northeast-1';
  const body = JSON.stringify({
    Text: req.text,
    TextType: 'text',
    VoiceId: req.voiceId || 'Zhiyu',
    Engine: engine.model || 'standard',
    OutputFormat: 'mp3',
  });
  const host = `polly.${region}.amazonaws.com`;
  const now = new Date();
  const iso = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const amzDate = iso; // YYYYMMDDTHHMMSSZ
  const dateStamp = amzDate.slice(0, 8);
  const canonicalHeaders = `content-type:application/json\nhost:${host}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = 'content-type;host;x-amz-date';
  const payloadHash = toHex(sha256Bytes(new TextEncoder().encode(body)));
  const canonicalRequest = ['POST', '/v1/speech', '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${dateStamp}/${region}/polly/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, toHex(sha256Bytes(new TextEncoder().encode(canonicalRequest)))].join('\n');
  const enc = new TextEncoder();
  const kDate = hmacSha256(enc.encode(`AWS4${engine.secretKey}`), enc.encode(dateStamp));
  const kRegion = hmacSha256(kDate, enc.encode(region));
  const kService = hmacSha256(kRegion, enc.encode('polly'));
  const kSigning = hmacSha256(kService, enc.encode('aws4_request'));
  const signature = toHex(hmacSha256(kSigning, enc.encode(stringToSign)));
  const authorization =
    `AWS4-HMAC-SHA256 Credential=${engine.apiKey}/${scope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  try {
    const resp = await ensureOk(
      await fetchWithTimeout(`https://${host}/v1/speech`, {
        method: 'POST',
        headers: {
          Authorization: authorization,
          'Content-Type': 'application/json',
          'X-Amz-Date': amzDate,
        },
        body,
      }, 120000),
      'AWS Polly',
    );
    return await responseToResult(resp, 'mp3');
  } catch (e) {
    if (e instanceof TypeError) throw wrapNetworkError(e, 'AWS Polly');
    throw e;
  }
}

/* ===================== Legado 自定义 HTTP 规则 ===================== */

const VAR_PATTERN = /\{\{([^{}]+)\}\}/g;
const FORBIDDEN_HEADERS = new Set([
  'host', 'content-length', 'origin', 'referer', 'user-agent', 'connection',
  'accept-encoding', 'cookie', 'sec-fetch-mode', 'sec-fetch-site', 'sec-fetch-dest',
]);

type FillMode = 'url' | 'json' | 'form' | 'plain';

interface FillCtx {
  raw: string;
  encoded: string;
  speed: number;
  voiceId: string;
}

function fillVars(text: string, ctx: FillCtx, mode: FillMode): string {
  return text.replace(VAR_PATTERN, (_, expr: string) => {
    switch (expr.trim()) {
      case 'speakText':
        if (mode === 'url' || mode === 'form') return ctx.encoded;
        // 在 JSON 字符串模板里做 JSON 转义（不带首尾引号），防止引号/换行撑破 JSON；
        // 在 JS 对象 body 模式下由外层 JSON.stringify 统一转义，这里走 raw（调用方传 'plain'）
        return mode === 'json' ? JSON.stringify(ctx.raw).slice(1, -1) : ctx.raw;
      case 'speakTextRaw':
      case 'java.decodeURI(speakText)':
        return mode === 'url' || mode === 'form' ? ctx.raw : ctx.raw;
      case 'speakSpeed':
      case 'speed':
        return String(ctx.speed);
      case 'speakSpeedPercent':
        return String(Math.round((ctx.speed - 1) * 100));
      case 'voiceId':
      case 'voice':
      case 'speakVoice':
        return ctx.voiceId;
      case 'java.encodeURI(speakText)':
      case 'java.encodeURI(speakText,"UTF-8")':
      case "java.encodeURI(speakText, 'UTF-8')":
      case 'encodeURIComponent(speakText)':
        return ctx.encoded;
      default:
        return expr.trim() ? `{{${expr}}}` : '';
    }
  });
}

function splitUrlOption(rule: string): [string, any | null] {
  const m = /\s*,\s*(?=\{)/.exec(rule);
  if (!m || m.index === undefined) return [rule.trim(), null];
  const urlPart = rule.slice(0, m.index).trim();
  const optPart = rule.slice(m.index + m[0].length).trim();
  try {
    return [urlPart, JSON.parse(optPart)];
  } catch {
    return [urlPart, null];
  }
}

function cleanHeaders(h: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) {
    if (!FORBIDDEN_HEADERS.has(k.toLowerCase())) out[k] = v;
  }
  return out;
}

function fillJsonValue(val: any, ctx: FillCtx): any {
  if (typeof val === 'string') {
    // 纯变量占位时保留数值类型（如 {"speed":"{{speakSpeed}}"} -> 1.2）
    if (val.trim() === '{{speakSpeed}}' || val.trim() === '{{speed}}') return ctx.speed;
    return fillVars(val, ctx, 'plain');
  }
  if (Array.isArray(val)) return val.map((v) => fillJsonValue(v, ctx));
  if (val && typeof val === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) out[k] = fillJsonValue(v, ctx);
    return out;
  }
  return val;
}

async function synthHttpCustom(engine: TtsEngine, req: SynthOptions): Promise<SynthResult> {
  let cfg: any;
  try {
    cfg = JSON.parse(engine.baseUrl || '{}');
  } catch {
    throw new Error('Legado 自定义规则（接口配置框）不是合法的 JSON');
  }
  // 兼容把数组形式导入的情况（取第一条规则）
  if (Array.isArray(cfg)) cfg = cfg[0] || {};
  const urlRule = String(cfg.url || '').trim();
  if (!urlRule) throw new Error('Legado 规则缺少 url 字段');

  const ctx: FillCtx = {
    raw: req.text,
    encoded: encodeURIComponent(req.text),
    // Legado 的 speed 5 对应正常倍速 1.0；这里直接使用阅读器的实际语速倍率（如 1、1.2）
    speed: Number(Math.min(4, Math.max(0.25, req.speed || 1)).toFixed(3)),
    voiceId: req.voiceId || '',
  };

  const [rawUrl, option] = splitUrlOption(urlRule);
  const url = fillVars(rawUrl, ctx, 'url');
  const method = String(option?.method || cfg.method || 'GET').toUpperCase();

  const headers: Record<string, string> = {};
  const addHeaders = (raw: any) => {
    if (!raw) return;
    try {
      const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
      for (const k of Object.keys(obj || {})) {
        headers[k] = fillVars(String(obj[k]), ctx, 'url');
      }
    } catch {
      // 忽略无法解析的 header 片段
    }
  };
  addHeaders(cfg.header);
  addHeaders(cfg.headers);
  if (option) {
    addHeaders(option.header);
    addHeaders(option.headers);
  }
  const finalHeaders = cleanHeaders(headers);
  const hasContentType = () => Object.keys(finalHeaders).some((k) => k.toLowerCase() === 'content-type');

  const bodyTpl = option && option.body !== undefined ? option.body : cfg.body;
  let body: BodyInit | undefined;
  if (method !== 'GET' && method !== 'HEAD' && bodyTpl !== undefined && bodyTpl !== null) {
    if (typeof bodyTpl === 'string') {
      const trimmed = bodyTpl.trim();
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        body = fillVars(bodyTpl, ctx, 'json');
        if (!hasContentType()) finalHeaders['Content-Type'] = 'application/json';
      } else {
        body = fillVars(bodyTpl, ctx, 'plain');
      }
    } else if (typeof bodyTpl === 'object') {
      const filled = fillJsonValue(bodyTpl, ctx);
      const ctKey = Object.keys(finalHeaders).find((k) => k.toLowerCase() === 'content-type');
      const ct = ctKey ? finalHeaders[ctKey].toLowerCase() : '';
      if (!ctKey || ct.includes('json')) {
        body = JSON.stringify(filled);
        if (!hasContentType()) finalHeaders['Content-Type'] = 'application/json';
      } else {
        const params = new URLSearchParams();
        for (const [k, v] of Object.entries(filled)) params.append(k, String(v));
        body = params.toString();
        finalHeaders[ctKey] = 'application/x-www-form-urlencoded';
      }
    }
  }

  try {
    const resp = await fetchWithTimeout(url, { method, headers: finalHeaders, body, credentials: 'omit' }, 120000);
    const actualMime = (resp.headers.get('content-type') || '').split(';')[0].trim();
    if (!resp.ok) {
      await ensureOk(resp, 'Legado TTS');
    }
    if (actualMime === 'application/json' || actualMime.startsWith('text/')) {
      const txt = await resp.text();
      throw new Error(`TTS 服务器返回错误：${sanitizeError(txt, 200)}`);
    }
    return await responseToResult(resp, 'mp3');
  } catch (e) {
    if (e instanceof TypeError) throw wrapNetworkError(e, 'Legado TTS');
    throw e;
  }
}

/** 暴露给测试校验 */
export const __pollyTestHelpers = { sha256Bytes, hmacSha256, toHex, bytesToBase64 };

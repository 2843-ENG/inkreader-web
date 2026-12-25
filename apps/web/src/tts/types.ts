export type TtsProviderType =
  | 'system'
  | 'http_custom'
  | 'openai_speech'
  | 'gemini_tts'
  | 'mimo'
  | 'fish_audio'
  | 'azure_speech'
  | 'alibaba_cloud'
  | 'aws_polly'
  | 'volcengine'
  | 'breeze_tts';

export const PROVIDER_OPTIONS: { value: TtsProviderType; label: string }[] = [
  { value: 'system', label: '系统内置（浏览器语音）' },
  { value: 'openai_speech', label: 'OpenAI Speech' },
  { value: 'gemini_tts', label: 'Google Gemini TTS' },
  { value: 'fish_audio', label: 'Fish Audio' },
  { value: 'azure_speech', label: 'Azure 语音' },
  { value: 'alibaba_cloud', label: '阿里云百炼' },
  { value: 'volcengine', label: '火山引擎' },
  { value: 'aws_polly', label: 'AWS Polly' },
  { value: 'mimo', label: 'MiMo' },
  { value: 'breeze_tts', label: 'Breeze TTS' },
  { value: 'http_custom', label: '自定义 HTTP 接口（Legado 规则）' },
];

export const PROVIDER_LABELS: Record<string, string> = Object.fromEntries(
  PROVIDER_OPTIONS.map((p) => [p.value, p.label]),
);

export interface TtsEngine {
  id: string;
  name: string;
  provider: TtsProviderType;
  baseUrl: string;
  apiKey: string;
  secretKey: string;
  region: string;
  appId: string;
  model: string;
  voiceId: string;
  optionsJson: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface TtsVoice {
  id: string;
  displayName: string;
  locale?: string;
  gender?: string;
}

export interface ReadAloudPreferences {
  engineId: string;
  voiceId: string;
  speed: number;
  pitch: number;
  autoNextChapter: boolean;
  readChunkSize: number;
  bufferSize: number;
  pauseOnManualTurn: boolean;
}

export const SYSTEM_ENGINE_ID = 'system';
export const DEFAULT_BUFFER_SIZE = 3;

export const DEFAULT_TTS_PREFS: ReadAloudPreferences = {
  engineId: SYSTEM_ENGINE_ID,
  voiceId: '',
  speed: 1,
  pitch: 1,
  autoNextChapter: true,
  readChunkSize: 150,
  bufferSize: DEFAULT_BUFFER_SIZE,
  pauseOnManualTurn: false,
};

export function defaultModelFor(provider: TtsProviderType): string {
  switch (provider) {
    case 'openai_speech':
      return 'gpt-4o-mini-tts';
    case 'gemini_tts':
      return 'gemini-2.5-flash-preview-tts';
    case 'mimo':
      return 'mimo-v2-tts';
    case 'fish_audio':
      return 'speech-1.5';
    case 'alibaba_cloud':
      return 'qwen-tts-latest';
    case 'volcengine':
      return 'voice_creation';
    case 'breeze_tts':
      return 'breeze-tts';
    default:
      return '';
  }
}

export function defaultBaseUrlFor(provider: TtsProviderType): string {
  switch (provider) {
    case 'openai_speech':
      return 'https://api.openai.com/v1';
    case 'gemini_tts':
      return 'https://generativelanguage.googleapis.com/v1beta';
    case 'mimo':
      return 'https://api.mimo.ai/v1';
    case 'fish_audio':
      return 'https://api.fish.audio';
    case 'alibaba_cloud':
      return 'https://dashscope.aliyuncs.com/compatible-mode/v1';
    case 'breeze_tts':
      return 'https://api.breeze.ai';
    case 'volcengine':
      return 'https://openspeech.bytedance.com';
    default:
      return '';
  }
}

export function newEngine(provider: TtsProviderType, name?: string): TtsEngine {
  const label = PROVIDER_OPTIONS.find((p) => p.value === provider)?.label || provider;
  const now = Date.now();
  return {
    id: `tts_${now}_${Math.floor(Math.random() * 10000)}`,
    name: name || (provider === 'http_custom' ? '自定义 HTTP' : label),
    provider,
    baseUrl: defaultBaseUrlFor(provider),
    apiKey: '',
    secretKey: '',
    region: provider === 'aws_polly' ? 'ap-northeast-1' : provider === 'azure_speech' ? 'eastasia' : '',
    appId: '',
    model: defaultModelFor(provider),
    voiceId: '',
    optionsJson: '{}',
    enabled: true,
    createdAt: now,
    updatedAt: now,
  };
}

export function defaultVoiceIdFor(engine: TtsEngine): string {
  switch (engine.provider) {
    case 'openai_speech':
      return 'alloy';
    case 'gemini_tts':
      return 'Kore';
    case 'azure_speech':
      return 'zh-CN-XiaoxiaoNeural';
    case 'alibaba_cloud':
      return 'Cherry';
    case 'volcengine':
      return 'BV001_streaming';
    case 'aws_polly':
      return 'Zhiyu';
    default:
      return engine.voiceId || '';
  }
}

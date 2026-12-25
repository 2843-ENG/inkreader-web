import React, { useEffect, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { InkSlider, InkSwitch } from '../components/ink-ui';
import { getSystemVoices } from './player';
import { EngineManagerModal } from './EngineManagerModal';
import {
  PROVIDER_LABELS,
  ReadAloudPreferences,
  SYSTEM_ENGINE_ID,
  TtsEngine,
  TtsProviderType,
} from './types';

interface Props {
  engines: TtsEngine[];
  prefs: ReadAloudPreferences;
  dark?: boolean;
  onChangePrefs: (patch: Partial<ReadAloudPreferences>) => void;
  onSaveEngine: (engine: TtsEngine) => void;
  onDeleteEngine: (id: string) => void;
  onClose: () => void;
}

/**
 * 全屏语音朗读设置页（对齐安卓 TtsSettingsScreen / 截图 6）。
 */
export const TtsSettingsView: React.FC<Props> = ({
  engines,
  prefs,
  dark = false,
  onChangePrefs,
  onSaveEngine,
  onDeleteEngine,
  onClose,
}) => {
  const [editor, setEditor] = useState<{ engine: TtsEngine | null; provider?: TtsProviderType } | null>(null);
  const [sysVoices, setSysVoices] = useState<SpeechSynthesisVoice[]>([]);

  useEffect(() => {
    getSystemVoices().then(setSysVoices);
    const handler = () => {
      if ('speechSynthesis' in window) setSysVoices(window.speechSynthesis.getVoices());
    };
    if ('speechSynthesis' in window) window.speechSynthesis.addEventListener?.('voiceschanged', handler);
    return () => {
      if ('speechSynthesis' in window)
        window.speechSynthesis.removeEventListener?.('voiceschanged', handler);
    };
  }, []);

  const isSystemSelected = prefs.engineId === SYSTEM_ENGINE_ID || !engines.some((e) => e.id === prefs.engineId);

  const sortedSysVoices = [...sysVoices].sort((a, b) => {
    const az = /zh|cmn|yue/i.test(a.lang) ? 0 : 1;
    const bz = /zh|cmn|yue/i.test(b.lang) ? 0 : 1;
    return az - bz || a.lang.localeCompare(b.lang);
  });

  return (
    <div className={`tts-settings-page ${dark ? 'dark-app' : ''}`}>
      <div className="tts-settings-topbar" style={{ maxWidth: 712, width: '100%', margin: '0 auto' }}>
        <button className="tts-page-back" onClick={onClose} title="返回" aria-label="返回语音朗读">
          <ArrowLeft size={22} />
        </button>
        <div className="tts-page-title">语音朗读</div>
      </div>

      <div className="tts-settings-scroll">
        <div className="tts-settings-content">
          <div className="tts-sec-title">朗读引擎</div>

          {/* 系统内置 TTS */}
          <div
            className={`tts-engine-card ${isSystemSelected ? 'selected' : ''}`}
            onClick={() => onChangePrefs({ engineId: SYSTEM_ENGINE_ID, voiceId: '' })}
          >
            <span className="tts-engine-dot" />
            <div className="tts-engine-card-body">
              <div className="tts-engine-card-name">系统内置 TTS</div>
              <div className="tts-engine-card-sub">离线可用 · 依赖系统语音数据</div>
            </div>
          </div>

          {isSystemSelected && (
            <div style={{ padding: '6px 2px 10px' }}>
              <select
                className="text-input"
                value={prefs.voiceId}
                onChange={(e) => onChangePrefs({ voiceId: e.target.value })}
                aria-label="系统音色"
              >
                <option value="">默认系统音色（浏览器自动选择）</option>
                {sortedSysVoices.map((v) => (
                  <option key={v.voiceURI} value={v.voiceURI}>
                    {v.name}（{v.lang}）
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* 云端 / 自定义引擎 */}
          {engines.map((e) => {
            const selected = prefs.engineId === e.id;
            const subParts = [PROVIDER_LABELS[e.provider] || e.provider];
            if (e.voiceId) subParts.push(e.voiceId);
            else if (e.model) subParts.push(e.model);
            return (
              <div
                key={e.id}
                className={`tts-engine-card ${selected ? 'selected' : ''}`}
                onClick={() => {
                  if (!e.enabled) onSaveEngine({ ...e, enabled: true });
                  onChangePrefs({ engineId: e.id, voiceId: e.voiceId || '' });
                }}
              >
                <span className="tts-engine-dot" />
                <div className="tts-engine-card-body">
                  <div className="tts-engine-card-name">{e.name}</div>
                  <div className="tts-engine-card-sub">{subParts.join(' · ')}</div>
                </div>
                <div onClick={(ev) => ev.stopPropagation()}>
                  <InkSwitch
                    checked={e.enabled}
                    onChange={(checked) => onSaveEngine({ ...e, enabled: checked })}
                    label={`启用 ${e.name}`}
                  />
                </div>
                <button
                  className="tts-edit-text-btn"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    setEditor({ engine: e });
                  }}
                >
                  编辑
                </button>
              </div>
            );
          })}

          <button
            className="tts-add-engine-btn"
            onClick={() => setEditor({ engine: null, provider: 'openai_speech' })}
          >
            + 添加云端 / AI 引擎
          </button>

          <div className="tts-sec-title" style={{ marginTop: 8 }}>
            语速与音调
          </div>
          <div className="tts-full-slider-row">
            <span className="tts-full-slider-label">语速</span>
            <InkSlider
              min={0.5}
              max={2}
              step={0.05}
              value={prefs.speed}
              onChange={(v) => onChangePrefs({ speed: v })}
            />
            <span className="tts-full-slider-val">{prefs.speed.toFixed(2)}</span>
          </div>
          <div className="tts-full-slider-row">
            <span className="tts-full-slider-label">音调</span>
            <InkSlider
              min={0.5}
              max={2}
              step={0.05}
              value={prefs.pitch}
              onChange={(v) => onChangePrefs({ pitch: v })}
            />
            <span className="tts-full-slider-val">{prefs.pitch.toFixed(2)}</span>
          </div>

          <div className="tts-sec-title" style={{ marginTop: 10 }}>
            每段字数
          </div>
          <div className="tts-full-slider-row">
            <InkSlider
              min={40}
              max={300}
              step={5}
              value={prefs.readChunkSize}
              onChange={(v) => onChangePrefs({ readChunkSize: Math.round(v) })}
            />
            <span className="tts-full-slider-val" style={{ width: 46 }}>
              {prefs.readChunkSize} 字
            </span>
          </div>
          <div className="tts-range-hint">越小越快出声，本地 TTS 建议 60~120</div>

          <div className="tts-sec-title" style={{ marginTop: 12 }}>
            缓冲池大小
          </div>
          <div className="tts-full-slider-row">
            <InkSlider
              min={3}
              max={10}
              step={1}
              value={prefs.bufferSize}
              onChange={(v) => onChangePrefs({ bufferSize: Math.round(v) })}
            />
            <span className="tts-full-slider-val" style={{ width: 46 }}>
              {prefs.bufferSize} 段
            </span>
          </div>
          <div className="tts-range-hint">提前合成的段数，越大越流畅、占用内存/显存越多（3~10 段）</div>

          <div className="tts-page-divider" />
          <div className="tts-range-hint" style={{ lineHeight: 1.7 }}>
            提示：所有音频均由浏览器直接请求厂商或自建接口合成并播放，不经过本服务后端中转。若局域网服务（如
            192.168.x.x）仅在同一内网可达，外网访问网页时需通过内网穿透或组网工具连接。
          </div>
        </div>
      </div>

      {editor && (
        <EngineManagerModal
          initialEngine={editor.engine}
          initialProvider={editor.provider}
          dark={dark}
          onSave={onSaveEngine}
          onDelete={onDeleteEngine}
          onClose={() => setEditor(null)}
        />
      )}
    </div>
  );
};

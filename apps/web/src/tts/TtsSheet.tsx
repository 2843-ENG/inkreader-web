import React from 'react';
import { Loader2, Play, RefreshCw, Settings2, Square, Pause } from 'lucide-react';
import {
  PROVIDER_LABELS,
  ReadAloudPreferences,
  SYSTEM_ENGINE_ID,
  TtsEngine,
  TtsVoice,
} from './types';
import { ReadAloudState } from './player';

interface Props {
  engines: TtsEngine[];
  prefs: ReadAloudPreferences;
  state: ReadAloudState;
  systemVoices: SpeechSynthesisVoice[];
  providerVoices: TtsVoice[];
  loadingVoices: boolean;
  onChangePrefs: (patch: Partial<ReadAloudPreferences>) => void;
  onStartFromView: () => void;
  onTogglePlay: () => void;
  onStop: () => void;
  onRefreshVoices: () => void;
  onOpenEngineManager: () => void;
}

export const TtsSheet: React.FC<Props> = ({
  engines,
  prefs,
  state,
  systemVoices,
  providerVoices,
  loadingVoices,
  onChangePrefs,
  onStartFromView,
  onTogglePlay,
  onStop,
  onRefreshVoices,
  onOpenEngineManager,
}) => {
  const isSystem = prefs.engineId === SYSTEM_ENGINE_ID || !engines.some((e) => e.id === prefs.engineId);
  const currentEngine = engines.find((e) => e.id === prefs.engineId);

  const statusText = (() => {
    if (state.error) return state.error;
    if (state.synthesizing) return '正在合成语音…';
    if (state.playing) return state.detached ? '朗读中（自由浏览模式，不自动翻页）' : '朗读中';
    if (state.paused) return '已暂停';
    if (state.active) return '准备就绪';
    return '未在朗读';
  })();

  // 排序系统音色：中文优先
  const sortedSysVoices = [...systemVoices].sort((a, b) => {
    const az = /zh|cmn|yue/i.test(a.lang) ? 0 : 1;
    const bz = /zh|cmn|yue/i.test(b.lang) ? 0 : 1;
    return az - bz || a.lang.localeCompare(b.lang);
  });

  const datalistId = isSystem ? 'tts-sys-voice-list' : 'tts-cloud-voice-list';

  return (
    <div className="tts-sheet" onClick={(e) => e.stopPropagation()}>
      <div className={`tts-status-card ${state.error ? 'has-error' : ''}`}>
        <div className="tts-status-main">
          <div className="tts-status-dot-wrap">
            {state.synthesizing ? (
              <Loader2 size={16} className="spin-icon" />
            ) : (
              <span className={`tts-status-dot ${state.playing ? 'on' : ''}`} />
            )}
          </div>
          <div className="tts-status-text">
            <div className="tts-status-line">{statusText}</div>
            {state.currentText && !state.error && (
              <div className="tts-current-text" title={state.currentText}>
                {state.currentText}
              </div>
            )}
          </div>
        </div>
        <div className="tts-status-btns">
          {!state.active ? (
            <button className="btn btn-primary btn-sm" onClick={onStartFromView}>
              <Play size={15} /> 从当前页开始朗读
            </button>
          ) : (
            <>
              <button className="btn btn-primary btn-sm" onClick={onTogglePlay}>
                {state.playing ? (
                  <>
                    <Pause size={15} /> 暂停
                  </>
                ) : (
                  <>
                    <Play size={15} /> {state.error ? '重试' : '继续'}
                  </>
                )}
              </button>
              <button className="btn btn-ghost btn-sm" onClick={onStartFromView} title="从当前屏幕位置重新朗读">
                从本页重读
              </button>
              <button className="btn btn-ghost btn-sm" onClick={onStop}>
                <Square size={13} /> 停止
              </button>
            </>
          )}
        </div>
      </div>

      <div className="sheet-row">
        <span className="sheet-label">朗读引擎</span>
        <select
          className="tts-select"
          value={isSystem ? SYSTEM_ENGINE_ID : prefs.engineId}
          onChange={(e) => onChangePrefs({ engineId: e.target.value, voiceId: '' })}
        >
          <option value={SYSTEM_ENGINE_ID}>系统内置（浏览器语音，免费）</option>
          {engines
            .filter((e) => e.enabled)
            .map((e) => (
              <option key={e.id} value={e.id}>
                {e.name} · {PROVIDER_LABELS[e.provider] || e.provider}
              </option>
            ))}
        </select>
        <button className="btn btn-ghost btn-sm" onClick={onOpenEngineManager}>
          <Settings2 size={14} /> 管理引擎
        </button>
      </div>

      <div className="sheet-row">
        <span className="sheet-label">音色</span>
        <input
          className="tts-voice-input"
          list={datalistId}
          value={prefs.voiceId}
          placeholder={isSystem ? '默认音色（点击选择系统语音）' : currentEngine?.voiceId || '选择或输入音色 ID'}
          onChange={(e) => onChangePrefs({ voiceId: e.target.value })}
        />
        <datalist id={datalistId}>
          {isSystem
            ? sortedSysVoices.map((v) => (
                <option key={v.voiceURI} value={v.voiceURI}>
                  {v.name} ({v.lang})
                </option>
              ))
            : providerVoices.map((v) => (
                <option key={v.id || '__default__'} value={v.id}>
                  {v.displayName}
                </option>
              ))}
        </datalist>
        {!isSystem && (
          <button
            className="reader-icon-btn"
            title="拉取/刷新音色列表"
            onClick={onRefreshVoices}
            disabled={loadingVoices}
          >
            <RefreshCw size={16} className={loadingVoices ? 'spin-icon' : ''} />
          </button>
        )}
      </div>

      <div className="sheet-row">
        <span className="sheet-label">语速 {prefs.speed.toFixed(1)}x</span>
        <input
          type="range"
          min={0.5}
          max={2.5}
          step={0.1}
          value={prefs.speed}
          style={{ maxWidth: 180, flex: 1 }}
          onChange={(e) => onChangePrefs({ speed: Number(e.target.value) })}
        />
        {(isSystem || currentEngine?.provider === 'azure_speech') && (
          <>
            <span className="sheet-label">音调 {prefs.pitch.toFixed(2)}</span>
            <input
              type="range"
              min={0.5}
              max={2}
              step={0.05}
              value={prefs.pitch}
              style={{ maxWidth: 120, flex: 1 }}
              onChange={(e) => onChangePrefs({ pitch: Number(e.target.value) })}
            />
          </>
        )}
      </div>

      {!isSystem && (
        <div className="sheet-row">
          <span className="sheet-label">预合成缓冲</span>
          <div className="stepper">
            <button
              className="stepper-btn"
              onClick={() => onChangePrefs({ bufferSize: Math.max(3, prefs.bufferSize - 1) })}
            >
              -
            </button>
            <span className="stepper-val">{prefs.bufferSize} 段</span>
            <button
              className="stepper-btn"
              onClick={() => onChangePrefs({ bufferSize: Math.min(10, prefs.bufferSize + 1) })}
            >
              +
            </button>
          </div>
          <span className="tts-muted-note">后台提前合成后续段落，减少停顿</span>
        </div>
      )}

      <div className="sheet-row">
        <label className="tts-check-row">
          <input
            type="checkbox"
            checked={prefs.pauseOnManualTurn}
            onChange={(e) => onChangePrefs({ pauseOnManualTurn: e.target.checked })}
          />
          手动翻页离开朗读位置时自动暂停
        </label>
      </div>

      <div className="tts-tip">
        音频由浏览器直接请求厂商接口合成并播放，不经过本服务后端中转；API Key 只保存在你的配置中并直接发给对应厂商。若自定义接口不支持浏览器跨域（CORS），会提示网络错误。
      </div>
    </div>
  );
};

import React from 'react';
import { ChevronRight, Loader2, Pause, Play, SkipBack, SkipForward, X } from 'lucide-react';
import { InkSlider, InkSwitch } from '../components/ink-ui';
import { ReadAloudPreferences, SYSTEM_ENGINE_ID, TtsEngine } from './types';
import { ReadAloudState } from './player';

interface Props {
  engines: TtsEngine[];
  prefs: ReadAloudPreferences;
  state: ReadAloudState;
  onChangePrefs: (patch: Partial<ReadAloudPreferences>) => void;
  onStartFromView: () => void;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onStop: () => void;
  onFollow: () => void;
  onOpenTtsSettings: () => void;
}

/**
 * 语音朗读底部面板内容（对齐安卓 ReadAloudPanel / 截图 5）。
 * 放在 BottomPanel 内使用，外层负责标题与“收起”。
 */
export const TtsSheet: React.FC<Props> = ({
  engines,
  prefs,
  state,
  onChangePrefs,
  onStartFromView,
  onTogglePlay,
  onPrev,
  onNext,
  onStop,
  onFollow,
  onOpenTtsSettings,
}) => {
  const currentEngine = engines.find((e) => e.id === prefs.engineId && e.enabled);
  const isSystem = prefs.engineId === SYSTEM_ENGINE_ID || !currentEngine;
  const engineName = isSystem ? '系统内置 TTS' : currentEngine!.name;

  const previewText =
    state.currentText ||
    (state.active ? '正在准备朗读内容…' : '当前页内容将从可视位置开始朗读，点击中间按钮开始。');

  return (
    <div className="ra-panel">
      <div className="ra-preview" title={previewText}>
        {previewText}
      </div>
      {state.error && <div className="ra-error-line">{state.error}</div>}

      <div className="ra-big-controls">
        <button className="ra-ctrl-btn" onClick={onPrev} title="上一段" aria-label="上一段" disabled={!state.active}>
          <SkipBack size={23} />
        </button>
        <button
          className="ra-play-circle"
          onClick={onTogglePlay}
          title={state.playing ? '暂停' : '开始朗读'}
          aria-label={state.playing ? '暂停' : '开始朗读'}
        >
          {state.synthesizing && !state.playing ? (
            <Loader2 size={26} className="spin-icon" />
          ) : state.playing ? (
            <Pause size={27} />
          ) : (
            <Play size={27} />
          )}
        </button>
        <button className="ra-ctrl-btn" onClick={onNext} title="下一段" aria-label="下一段" disabled={!state.active}>
          <SkipForward size={23} />
        </button>
        <button className="ra-ctrl-btn muted" onClick={onStop} title="停止" aria-label="停止" disabled={!state.active}>
          <X size={23} />
        </button>
      </div>

      {(state.detached || !state.active) && (
        <div className="ra-detached-actions">
          {state.detached && (
            <button className="ra-text-link" onClick={onFollow}>
              回到朗读位置
            </button>
          )}
          <button className="ra-text-link" onClick={onStartFromView}>
            从本页开始读
          </button>
        </div>
      )}

      <div className="ink-divider" />

      <button className="ra-engine-line-btn" onClick={onOpenTtsSettings} title="切换引擎或编辑">
        <span className="ra-engine-line">朗读引擎 · {engineName}</span>
        <ChevronRight size={16} style={{ opacity: 0.45 }} />
      </button>

      <div className="ra-mini-slider-row">
        <span className="ra-mini-label">语速</span>
        <InkSlider
          min={0.5}
          max={2}
          step={0.05}
          value={prefs.speed}
          onChange={(v) => onChangePrefs({ speed: v })}
        />
        <span className="ra-mini-val">{prefs.speed.toFixed(1)}</span>
      </div>

      <div className="ra-mini-slider-row" style={{ marginTop: 4 }}>
        <span className="ra-mini-label">每段</span>
        <InkSlider
          min={40}
          max={300}
          step={5}
          value={prefs.readChunkSize}
          onChange={(v) => onChangePrefs({ readChunkSize: Math.round(v) })}
        />
        <span className="ra-mini-val">{prefs.readChunkSize}</span>
      </div>

      <div className="ra-switch-row">
        <div>
          <div className="ra-switch-title">手动翻页时暂停朗读</div>
          <div className="ra-switch-sub">回顾前文时不打扰，翻回朗读页可继续</div>
        </div>
        <InkSwitch
          checked={prefs.pauseOnManualTurn}
          onChange={(v) => onChangePrefs({ pauseOnManualTurn: v })}
          label="手动翻页时暂停朗读"
        />
      </div>

      <button className="ra-text-link ra-settings-entry" onClick={onOpenTtsSettings}>
        朗读设置（引擎等） ›
      </button>
    </div>
  );
};

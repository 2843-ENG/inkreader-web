import React from 'react';
import { AlertCircle, Pause, Play, SkipBack, SkipForward, X } from 'lucide-react';
import { ReadAloudState } from './player';

interface Props {
  state: ReadAloudState;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onStop: () => void;
  onFollow: () => void;
  onOpenPanel: () => void;
}

/**
 * 常驻朗读条（对齐安卓 ReadAloudBar.kt）：
 * 贴在底部的通栏条 + 顶部 2dp 进度线 + 纯图标控制键 + 居中单行状态文字。
 */
export const ReadAloudBar: React.FC<Props> = ({
  state,
  onTogglePlay,
  onPrev,
  onNext,
  onStop,
  onFollow,
  onOpenPanel,
}) => {
  if (!state.active) return null;

  const progress =
    state.totalSegments > 0
      ? Math.min(100, ((state.currentSegment + (state.paused ? 0 : 1)) / state.totalSegments) * 100)
      : state.synthesizing
        ? 35
        : 0;

  const statusLine = state.synthesizing
    ? `正在合成第 ${state.currentSegment + 1}/${Math.max(state.totalSegments, state.currentSegment + 1)} 段…（已缓存 ${state.buffered} 段）`
    : state.currentText || `文本 〔已缓存 ${state.buffered} 段〕`;

  return (
    <div className="ra-docked" onClick={(e) => e.stopPropagation()}>
      <div className="ra-docked-track">
        <div className="ra-docked-fill" style={{ width: `${progress}%` }} />
      </div>
      <div className="ra-docked-inner">
        <button className="ra-docked-btn" onClick={onPrev} title="上一段" aria-label="上一段">
          <SkipBack size={20} />
        </button>
        <button
          className="ra-docked-btn primary"
          onClick={onTogglePlay}
          title={state.playing ? '暂停' : '播放'}
          aria-label={state.playing ? '暂停' : '播放'}
        >
          {state.playing ? <Pause size={28} /> : <Play size={28} />}
        </button>
        <button className="ra-docked-btn" onClick={onNext} title="下一段" aria-label="下一段">
          <SkipForward size={20} />
        </button>

        <button className="ra-docked-center" onClick={onOpenPanel} title="打开语音朗读面板">
          <div className="ra-docked-text">{statusLine}</div>
          {state.error && <div className="ra-docked-error">{state.error}</div>}
        </button>

        {state.detached && (
          <button className="ra-docked-btn primary" onClick={onFollow} title="回到朗读位置" aria-label="回到朗读位置">
            <SkipBack size={16} />
          </button>
        )}
        {state.error ? (
          <button className="ra-docked-btn" onClick={onOpenPanel} title="查看错误详情">
            <AlertCircle size={19} />
          </button>
        ) : null}
        <button className="ra-docked-btn" onClick={onStop} title="停止朗读" aria-label="停止朗读">
          <X size={21} />
        </button>
      </div>
    </div>
  );
};

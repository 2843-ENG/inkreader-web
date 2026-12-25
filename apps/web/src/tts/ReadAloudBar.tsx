import React from 'react';
import {
  LocateFixed,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import { ReadAloudState } from './player';

interface Props {
  state: ReadAloudState;
  engineName: string;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onStop: () => void;
  onFollow: () => void;
  onOpenPanel: () => void;
}

export const ReadAloudBar: React.FC<Props> = ({
  state,
  engineName,
  onTogglePlay,
  onPrev,
  onNext,
  onStop,
  onFollow,
  onOpenPanel,
}) => {
  if (!state.active) return null;
  const pct = state.totalSegments > 0 ? ((state.currentSegment + 1) / state.totalSegments) * 100 : 0;

  return (
    <div className="readaloud-float" onClick={(e) => e.stopPropagation()}>
      <div className="ra-progress-track">
        <div className="ra-progress-bar" style={{ width: `${pct}%` }} />
      </div>
      <div className="ra-body">
        <div className="ra-controls">
          <button className="ra-btn" onClick={onPrev} title="上一段" disabled={state.currentSegment <= 0}>
            <SkipBack size={19} />
          </button>
          <button className="ra-btn ra-play-btn" onClick={onTogglePlay} title={state.playing ? '暂停' : '继续'}>
            {state.playing ? <Pause size={22} /> : <Play size={22} />}
          </button>
          <button className="ra-btn" onClick={onNext} title="下一段">
            <SkipForward size={19} />
          </button>
          <button className="ra-btn" onClick={onStop} title="停止朗读">
            <Square size={16} />
          </button>
        </div>

        <button className="ra-info" onClick={onOpenPanel} title="打开朗读设置">
          <div className="ra-info-top">
            <span className="ra-engine-name">{engineName}</span>
            {state.synthesizing && <span className="ra-tag">合成中</span>}
            {state.detached && <span className="ra-tag warn">自由浏览</span>}
            {state.paused && !state.error && <span className="ra-tag muted">已暂停</span>}
          </div>
          <div className={`ra-sentence ${state.error ? 'error' : ''}`}>
            {state.error || state.currentText || state.title || '朗读准备中…'}
          </div>
        </button>

        <div className="ra-side-actions">
          <button
            className={`ra-btn ${state.detached ? 'highlight' : ''}`}
            onClick={onFollow}
            title={state.detached ? '回到朗读位置并恢复自动翻页' : '定位到当前朗读段落'}
          >
            <LocateFixed size={19} />
          </button>
          <button className="ra-btn" onClick={onOpenPanel} title="朗读设置">
            <Volume2 size={19} />
          </button>
          <button className="ra-btn ra-close" onClick={onStop} title="关闭">
            <X size={17} />
          </button>
        </div>
      </div>
    </div>
  );
};

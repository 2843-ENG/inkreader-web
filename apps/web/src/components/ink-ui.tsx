import React from 'react';

/* ================= 色彩工具（对齐安卓 Paper.kt / Theme.kt） ================= */

export function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '').trim();
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const n = parseInt(full.slice(0, 6), 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** 按 alpha 混合前景到背景 */
export function blendHex(from: string, to: string, t: number): string {
  const [r1, g1, b1] = hexToRgb(from);
  const [r2, g2, b2] = hexToRgb(to);
  const k = Math.max(0, Math.min(1, t));
  return rgbToHex(r1 + (r2 - r1) * k, g1 + (g2 - g1) * k, b1 + (b2 - b1) * k);
}

/** 带透明度的颜色（用于边框/底色混合） */
export function alphaHex(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function isLightColor(hex: string): boolean {
  const [r, g, b] = hexToRgb(hex);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.5;
}

/** Paper.surface：阅读菜单/面板底色只由纸张推导 */
export function paperSurface(paperBg: string): string {
  if (!isLightColor(paperBg)) return blendHex(paperBg, '#2E2A24', 0.55);
  return blendHex(paperBg, '#FFFDF9', 0.55);
}

/* ================= Material3 竖条滑钮 Slider ================= */

interface SliderProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  onCommit?: (v: number) => void;
  accent?: string;
  trackColor?: string;
  className?: string;
}

export const InkSlider: React.FC<SliderProps> = ({
  value,
  min,
  max,
  step = 0.05,
  onChange,
  onCommit,
  accent,
  trackColor,
  className = '',
}) => {
  const pct = Math.max(0, Math.min(100, ((value - min) / (max - min || 1)) * 100));
  const active = accent || 'var(--slider-accent, #8A6A4B)';
  const track = trackColor || 'var(--slider-track, rgba(154, 144, 130, 0.28))';
  const bg = `linear-gradient(to right, ${active} 0%, ${active} ${pct}%, ${track} ${pct}%, ${track} 100%)`;

  return (
    <span
      className={`ink-slider-wrap ${className}`}
      style={
        {
          '--slider-accent': accent || undefined,
          '--slider-track': track || undefined,
          '--slider-pct': `${pct}%`,
        } as React.CSSProperties
      }
    >
      <input
        type="range"
        className="ink-slider"
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ background: bg }}
        onChange={(e) => onChange(Number(e.target.value))}
        onPointerUp={(e) => onCommit?.(Number((e.currentTarget as HTMLInputElement).value))}
        onKeyUp={(e) => onCommit?.(Number((e.currentTarget as HTMLInputElement).value))}
      />
    </span>
  );
};

/* ================= Material3 Switch ================= */

export const InkSwitch: React.FC<{ checked: boolean; onChange: (v: boolean) => void; label?: string }> = ({
  checked,
  onChange,
  label,
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    className={`ink-switch ${checked ? 'on' : ''}`}
    onClick={(e) => {
      e.stopPropagation();
      onChange(!checked);
    }}
  >
    <span className="ink-switch-knob" />
  </button>
);

/* ================= BottomPanel（对齐安卓 BottomPanel） ================= */

interface BottomPanelProps {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  className?: string;
  maxHeightVh?: number;
}

export const BottomPanel: React.FC<BottomPanelProps> = ({ title, onClose, children, className = '', maxHeightVh = 82 }) => (
  <div className={`ink-sheet ${className}`} style={{ maxHeight: `${maxHeightVh}vh` }} onClick={(e) => e.stopPropagation()}>
    <div className="ink-sheet-handle" />
    <div className="ink-sheet-head">
      <div className="ink-sheet-title">{title}</div>
      <button className="ink-sheet-collapse" onClick={onClose}>
        收起
      </button>
    </div>
    <div className="ink-sheet-body">{children}</div>
  </div>
);

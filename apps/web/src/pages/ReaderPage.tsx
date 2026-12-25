import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Bookmark as BookmarkIcon,
  Check,
  List,
  Settings2,
  Trash2,
  Volume2,
} from 'lucide-react';
import { api, postJson, putJson } from '../api';
import {
  Bookmark,
  Book,
  DEFAULT_READER_SETTINGS,
  ProgressRow,
  READER_THEMES,
  ReaderSettings,
  TocItem,
  TxtPayload,
} from '../types';
import {
  ChapterLoadResult,
  ReadAloudPlayer,
  ReadAloudState,
  ReaderTtsBridge,
  ViewStart,
  getSystemVoices,
} from '../tts/player';
import {
  DEFAULT_TTS_PREFS,
  ReadAloudPreferences,
  SYSTEM_ENGINE_ID,
  TtsEngine,
  TtsVoice,
} from '../tts/types';
import { fetchProviderVoices, staticVoicesFor } from '../tts/providers';
import { TtsSheet } from '../tts/TtsSheet';
import { ReadAloudBar } from '../tts/ReadAloudBar';
import { EngineManagerModal } from '../tts/EngineManagerModal';

type Panel = 'none' | 'toc' | 'bookmarks' | 'settings' | 'tts';

interface ProgressUi {
  percent: number;
  chapter: string;
  page: number;
  pages: number;
}

export default function ReaderPage() {
  const { bookId = '' } = useParams();
  const navigate = useNavigate();
  const iframeRef = useRef<HTMLIFrameElement>(null);

  const [book, setBook] = useState<Book | null>(null);
  const [settings, setSettings] = useState<ReaderSettings>(DEFAULT_READER_SETTINGS);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [toc, setToc] = useState<TocItem[]>([]);
  const [progressUi, setProgressUi] = useState<ProgressUi>({ percent: 0, chapter: '', page: 0, pages: 0 });
  const [sliderVal, setSliderVal] = useState(0);
  const [draggingSlider, setDraggingSlider] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [engineReady, setEngineReady] = useState(false);
  const [menuVisible, setMenuVisible] = useState(false);
  const [panel, setPanel] = useState<Panel>('none');
  const [toast, setToast] = useState('');
  const [brightness, setBrightness] = useState(() => {
    const saved = Number(localStorage.getItem('ink_brightness') || '1');
    return Number.isFinite(saved) && saved >= 0.3 && saved <= 1 ? saved : 1;
  });

  // TTS（纯浏览器端合成与播放）
  const [ttsEngines, setTtsEngines] = useState<TtsEngine[]>([]);
  const [ttsPrefs, setTtsPrefs] = useState<ReadAloudPreferences>(DEFAULT_TTS_PREFS);
  const [ttsState, setTtsState] = useState<ReadAloudState>({
    active: false, playing: false, paused: false, synthesizing: false, buffered: 0,
    currentSegment: 0, totalSegments: 0, currentText: '', title: '', error: null, detached: false,
  });
  const [ttsCfgLoaded, setTtsCfgLoaded] = useState(false);
  const [engineModalOpen, setEngineModalOpen] = useState(false);
  const [systemVoices, setSystemVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [providerVoices, setProviderVoices] = useState<TtsVoice[]>([]);
  const [loadingVoices, setLoadingVoices] = useState(false);

  const playerRef = useRef<ReadAloudPlayer | null>(null);
  const reqCounterRef = useRef(1);
  const pendingChaptersRef = useRef(new Map<string, (r: ChapterLoadResult) => void>());
  const pendingViewStartRef = useRef(new Map<string, (v: ViewStart | null) => void>());
  const pendingAnchorsRef = useRef(new Map<string, (ok: boolean) => void>());
  const ttsEnginesRef = useRef(ttsEngines);
  const ttsPrefsRef = useRef(ttsPrefs);
  const ttsSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  ttsEnginesRef.current = ttsEngines;
  ttsPrefsRef.current = ttsPrefs;

  const settingsRef = useRef(settings);
  const bookRef = useRef<Book | null>(null);
  const latestProgressRef = useRef<{ locator: string; percent: number; chapter: string }>({
    locator: '',
    percent: 0,
    chapter: '',
  });
  const openedRef = useRef(false);
  const openPayloadRef = useRef<any>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settingsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sliderTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(''), 2200);
  }, []);

  const getInkReader = useCallback((): any => {
    try {
      return (iframeRef.current?.contentWindow as any)?.InkReader || null;
    } catch {
      return null;
    }
  }, []);

  const callReader = useCallback(
    (fn: string, ...args: any[]) => {
      const R = getInkReader();
      if (R && typeof R[fn] === 'function') {
        return R[fn](...args);
      }
      const win = iframeRef.current?.contentWindow;
      if (win) {
        win.postMessage({ target: 'ink-reader', type: 'cmd', action: fn, args }, window.location.origin);
      }
    },
    [getInkReader],
  );

  const flushProgress = useCallback(
    (keepalive = false) => {
      const loc = latestProgressRef.current.locator;
      if (!loc || !bookId) return;
      const body = JSON.stringify({
        locator: loc,
        percent: latestProgressRef.current.percent,
        chapter: latestProgressRef.current.chapter,
      });
      if (keepalive) {
        fetch(`/api/books/${bookId}/progress`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body,
          keepalive: true,
          credentials: 'same-origin',
        }).catch(() => undefined);
      } else {
        putJson(`/api/books/${bookId}/progress`, JSON.parse(body)).catch(() => undefined);
      }
    },
    [bookId],
  );

  // 加载书籍、进度、书签、设置，以及 TXT 全文数据
  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const [b, s, p, bm] = await Promise.all([
          api<Book>(`/api/books/${bookId}`),
          api<ReaderSettings>('/api/settings/reader'),
          api<ProgressRow | null>(`/api/books/${bookId}/progress`),
          api<Bookmark[]>(`/api/books/${bookId}/bookmarks`),
        ]);
        if (cancelled) return;

        let txtData: TxtPayload | null = null;
        if (b.format === 'txt') {
          txtData = await api<TxtPayload>(`/api/books/${bookId}/txt`);
          if (cancelled || !txtData) return;
          const td = txtData;
          setToc(
            td.chapters.map((c) => ({
              label: c.title,
              percent: td.totalChars > 0 ? c.start / td.totalChars : 0,
              level: 0,
            })),
          );
        }

        setBook(b);
        bookRef.current = b;
        setSettings({ ...DEFAULT_READER_SETTINGS, ...s });
        settingsRef.current = { ...DEFAULT_READER_SETTINGS, ...s };
        setBookmarks(bm);
        setProgressUi({
          percent: p?.percent ?? b.progressPercent ?? 0,
          chapter: p?.chapter || '',
          page: 0,
          pages: 0,
        });
        setSliderVal(Math.round((p?.percent || 0) * 1000) / 10);
        latestProgressRef.current = {
          locator: p?.locator || '',
          percent: p?.percent ?? 0,
          chapter: p?.chapter || '',
        };

        openPayloadRef.current = {
          bookId: b.id,
          format: b.format,
          fileUrl: b.fileUrl,
          locator: p?.locator || null,
          txtData,
          settingsJson: JSON.stringify(buildStylePayload(settingsRef.current)),
        };
        setInitialLoading(false);
      } catch (e: any) {
        if (!cancelled) {
          alert(e.message || '加载书籍失败');
          navigate('/');
        }
      }
    }
    init();

    const onBeforeUnload = () => flushProgress(true);
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushProgress(true);
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      cancelled = true;
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('visibilitychange', onVisibility);
      flushProgress(true);
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (settingsTimerRef.current) clearTimeout(settingsTimerRef.current);
    };
  }, [bookId, flushProgress, navigate]);

  // 向 iframe 发送打开指令
  const sendOpen = useCallback(() => {
    if (openedRef.current || !openPayloadRef.current) return;
    const win = iframeRef.current?.contentWindow;
    if (!win || !(win as any).InkReader) return;
    openedRef.current = true;
    win.postMessage(
      { target: 'ink-reader', type: 'open', payload: openPayloadRef.current },
      window.location.origin,
    );
  }, []);

  // 监听 iframe 桥接脚本发来的消息
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== iframeRef.current?.contentWindow) return;
      const data = event.data || {};
      if (data.source !== 'ink-reader') return;

      switch (data.type) {
        case 'onEngineReady':
          sendOpen();
          break;
        case 'onReady': {
          setEngineReady(true);
          try {
            const o = JSON.parse(data.payload || '{}');
            setProgressUi((prev) => ({
              ...prev,
              percent: o.percent || prev.percent,
              chapter: o.chapter || prev.chapter,
              page: o.page || 0,
              pages: o.pages || 0,
            }));
          } catch {
            // ignore
          }
          break;
        }
        case 'onProgress': {
          try {
            const o = JSON.parse(data.payload);
            latestProgressRef.current = {
              locator: String(data.payload),
              percent: Number(o.percent) || 0,
              chapter: o.chapter || '',
            };
            setProgressUi({
              percent: o.percent || 0,
              chapter: o.chapter || '',
              page: o.page || 0,
              pages: o.pages || 0,
            });
            if (!draggingSliderRef.current) setSliderVal(Math.round((o.percent || 0) * 1000) / 10);
            if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
            saveTimerRef.current = setTimeout(() => flushProgress(false), 1500);
          } catch {
            // ignore
          }
          break;
        }
        case 'onToc': {
          try {
            setToc(JSON.parse(data.payload || '[]'));
          } catch {
            // ignore
          }
          break;
        }
        case 'onChapter':
          if (data.payload) setProgressUi((prev) => ({ ...prev, chapter: String(data.payload) }));
          break;
        case 'onTap':
          if (data.payload === 'left') callReader('prevPage');
          else if (data.payload === 'right') callReader('nextPage');
          else toggleMenu();
          break;
        case 'onEdge':
          showToast(data.payload === 'end' ? '已经是最后一页' : '已经是第一页');
          break;
        case 'onError':
          setInitialLoading(false);
          setEngineReady(true);
          showToast(data.payload || '阅读出错');
          break;
        case 'key':
          handleKeyAction(data.payload?.key);
          break;
        case 'onViewChanged':
          playerRef.current?.onViewChanged();
          break;
        case 'onViewStart': {
          try {
            const o = JSON.parse(data.payload || '{}');
            const cb = pendingViewStartRef.current.get(o.id);
            if (cb) {
              pendingViewStartRef.current.delete(o.id);
              cb(o.ok ? { chapterIndex: Number(o.chapterIndex) || 0, unitIndex: Number(o.unitIndex) || 0, title: o.title || '' } : null);
            }
          } catch {
            // ignore
          }
          break;
        }
        case 'onChapterUnits': {
          try {
            const o = JSON.parse(data.payload || '{}');
            const cb = pendingChaptersRef.current.get(o.id);
            if (cb) {
              pendingChaptersRef.current.delete(o.id);
              if (o.ok) {
                cb({
                  kind: 'ok',
                  chapterIndex: Number(o.chapterIndex) || 0,
                  title: o.title || '',
                  units: Array.isArray(o.units) ? o.units : [],
                });
              } else if (o.end) {
                cb({ kind: 'end' });
              } else {
                cb({ kind: 'fail', reason: o.error || 'error' });
              }
            }
          } catch {
            // ignore
          }
          break;
        }
        case 'onAnchorShown': {
          try {
            const o = JSON.parse(data.payload || '{}');
            const cb = pendingAnchorsRef.current.get(o.id);
            if (cb) {
              pendingAnchorsRef.current.delete(o.id);
              cb(!!o.ok);
            }
          } catch {
            // ignore
          }
          break;
        }
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  });

  /* ================= TTS 播放器与配置 ================= */

  // 创建/释放播放器（与当前书籍绑定）
  useEffect(() => {
    const nextReqId = (prefix: string) => `${prefix}_${Date.now()}_${reqCounterRef.current++}`;

    const callInk = (fn: string, ...args: any[]) => {
      try {
        const R = getInkReader();
        if (R && typeof R[fn] === 'function') R[fn](...args);
      } catch {
        // ignore
      }
    };

    const host: ReaderTtsBridge = {
      requestViewStart: () =>
        new Promise<ViewStart | null>((resolve) => {
          const id = nextReqId('vs');
          let settled = false;
          const finish = (v: ViewStart | null) => {
            if (settled) return;
            settled = true;
            pendingViewStartRef.current.delete(id);
            resolve(v);
          };
          pendingViewStartRef.current.set(id, finish);
          setTimeout(() => finish(null), 10000);
          callInk('requestViewStart', id);
        }),
      loadChapter: (chapterIndex: number) =>
        new Promise<ChapterLoadResult>((resolve) => {
          const id = nextReqId('ch');
          let settled = false;
          const finish = (r: ChapterLoadResult) => {
            if (settled) return;
            settled = true;
            pendingChaptersRef.current.delete(id);
            resolve(r);
          };
          pendingChaptersRef.current.set(id, finish);
          setTimeout(() => finish({ kind: 'fail', reason: '章节加载超时' }), 15000);
          callInk('requestChapterUnits', id, chapterIndex);
        }),
      ensureAnchorVisible: (anchor: string) =>
        new Promise<boolean>((resolve) => {
          const id = nextReqId('ev');
          let settled = false;
          const finish = (ok: boolean) => {
            if (settled) return;
            settled = true;
            pendingAnchorsRef.current.delete(id);
            resolve(ok);
          };
          pendingAnchorsRef.current.set(id, finish);
          setTimeout(() => finish(false), 10000);
          callInk('ensureAnchorVisible', id, anchor);
        }),
      isAnchorVisible: (anchor: string) =>
        new Promise<boolean>((resolve) => {
          const id = nextReqId('iv');
          let settled = false;
          const finish = (ok: boolean) => {
            if (settled) return;
            settled = true;
            pendingAnchorsRef.current.delete(id);
            resolve(ok);
          };
          pendingAnchorsRef.current.set(id, finish);
          setTimeout(() => finish(false), 5000);
          callInk('requestIsAnchorVisible', id, anchor);
        }),
      setHighlight: (anchor: string | null, text?: string) => {
        callInk(anchor ? 'setSpeakingAnchor' : 'clearSpeakingAnchor', ...(anchor ? [anchor, text || ''] : []));
      },
    };

    const player = new ReadAloudPlayer(host, ttsEnginesRef.current, ttsPrefsRef.current, (msg) => showToast(msg));
    playerRef.current = player;
    const unsub = player.subscribe(setTtsState);

    return () => {
      unsub();
      player.release();
      if (playerRef.current === player) playerRef.current = null;
      pendingChaptersRef.current.clear();
      pendingViewStartRef.current.clear();
      pendingAnchorsRef.current.clear();
    };
  }, [bookId, getInkReader, showToast]);

  // 读取 TTS 引擎配置与朗读偏好（存服务端 settings 表，localStorage 做兜底）
  useEffect(() => {
    let cancelled = false;
    (async () => {
      let saved: any = null;
      try {
        saved = await api('/api/settings/tts');
      } catch {
        // fallback to local
      }
      if (!saved) {
        try {
          const raw = localStorage.getItem('ink_tts_cfg');
          if (raw) saved = JSON.parse(raw);
        } catch {
          // ignore
        }
      }
      if (cancelled) return;
      if (saved && typeof saved === 'object') {
        const engs = Array.isArray(saved.engines)
          ? saved.engines.filter((e: any) => e && e.id && e.provider && e.provider !== SYSTEM_ENGINE_ID)
          : [];
        setTtsEngines(engs);
        setTtsPrefs({ ...DEFAULT_TTS_PREFS, ...(saved.prefs || {}) });
      }
      setTtsCfgLoaded(true);
    })();
    getSystemVoices().then(setSystemVoices);
  }, []);

  // 同步配置给播放器并持久化
  useEffect(() => {
    if (!ttsCfgLoaded) return;
    playerRef.current?.updateConfig(ttsEngines, ttsPrefs);
    localStorage.setItem('ink_tts_cfg', JSON.stringify({ engines: ttsEngines, prefs: ttsPrefs }));
    if (ttsSaveTimerRef.current) clearTimeout(ttsSaveTimerRef.current);
    ttsSaveTimerRef.current = setTimeout(() => {
      putJson('/api/settings/tts', { engines: ttsEngines, prefs: ttsPrefs }).catch(() => undefined);
    }, 400);
  }, [ttsEngines, ttsPrefs, ttsCfgLoaded]);

  // 当前云端引擎的音色列表（预设或远端拉取）
  useEffect(() => {
    const eng = ttsEngines.find((e) => e.id === ttsPrefs.engineId);
    if (!eng || ttsPrefs.engineId === SYSTEM_ENGINE_ID) {
      setProviderVoices([]);
      return;
    }
    setProviderVoices(staticVoicesFor(eng.provider));
    let cancelled = false;
    if (eng.provider === 'fish_audio' || eng.provider === 'breeze_tts') {
      fetchProviderVoices(eng)
        .then((list) => { if (!cancelled && list.length) setProviderVoices(list); })
        .catch(() => undefined);
    }
    return () => { cancelled = true; };
  }, [ttsEngines, ttsPrefs.engineId]);

  const handleTtsPrefsChange = (patch: Partial<ReadAloudPreferences>) => {
    setTtsPrefs((prev) => ({ ...prev, ...patch }));
  };

  const refreshProviderVoices = async () => {
    const eng = ttsEngines.find((e) => e.id === ttsPrefs.engineId);
    if (!eng) return;
    setLoadingVoices(true);
    try {
      const list = await fetchProviderVoices(eng);
      setProviderVoices(list);
      if (!list.length) showToast('该引擎无远端音色列表，可直接输入音色 ID');
      else showToast(`已获取 ${list.length} 个音色`);
    } catch {
      showToast('获取音色失败');
    } finally {
      setLoadingVoices(false);
    }
  };

  const handleSaveEngine = (engine: TtsEngine) => {
    const isNew = !ttsEnginesRef.current.some((e) => e.id === engine.id);
    setTtsEngines((prev) => {
      const exists = prev.some((e) => e.id === engine.id);
      return exists ? prev.map((e) => (e.id === engine.id ? engine : e)) : [...prev, engine];
    });
    if (isNew) {
      // 新增引擎自动选中，方便直接开始朗读
      setTtsPrefs((p) => ({ ...p, engineId: engine.id, voiceId: engine.voiceId || '' }));
    }
  };

  const handleDeleteEngine = (id: string) => {
    setTtsEngines((prev) => prev.filter((e) => e.id !== id));
    if (ttsPrefs.engineId === id) {
      handleTtsPrefsChange({ engineId: SYSTEM_ENGINE_ID, voiceId: '' });
    }
  };

  const draggingSliderRef = useRef(false);

  const handleKeyAction = useCallback((key: string) => {
    if (key === 'Escape') {
      setMenuVisible((v) => (v ? false : v));
      setPanel('none');
      return;
    }
    if (key === 'ArrowLeft' || key === 'PageUp') callReader('prevPage');
    else if (key === 'ArrowRight' || key === 'PageDown' || key === ' ') callReader('nextPage');
    else if (key === 'Home') callReader('goToPercent', 0);
    else if (key === 'End') callReader('goToPercent', 1);
  }, [callReader]);

  useEffect(() => {
    let lastKey = '';
    let lastAt = 0;
    const onKey = (e: KeyboardEvent) => {
      if (e.target && ['INPUT', 'TEXTAREA'].includes((e.target as HTMLElement).tagName)) return;
      const now = Date.now();
      if (e.key === lastKey && now - lastAt < 80) return;
      lastKey = e.key;
      lastAt = now;
      const keys = ['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', ' ', 'Escape', 'Home', 'End'];
      if (keys.includes(e.key)) {
        e.preventDefault();
        handleKeyAction(e.key);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleKeyAction]);

  const toggleMenu = useCallback(() => {
    setMenuVisible((v) => {
      if (v) setPanel('none');
      return !v;
    });
  }, []);

  const openPanel = (next: Panel) => {
    setMenuVisible(true);
    setPanel((p) => (p === next ? 'none' : next));
  };

  const updateSettings = (patch: Partial<ReaderSettings>) => {
    const next = { ...settingsRef.current, ...patch };
    settingsRef.current = next;
    setSettings(next);
    callReader('applyStyle', JSON.stringify(buildStylePayload(next)));
    if (settingsTimerRef.current) clearTimeout(settingsTimerRef.current);
    settingsTimerRef.current = setTimeout(() => {
      putJson('/api/settings/reader', next).catch(() => showToast('设置同步失败'));
    }, 350);
  };

  const changeBrightness = (val: number) => {
    setBrightness(val);
    localStorage.setItem('ink_brightness', String(val));
  };

  const handleSeek = (val: number) => {
    setSliderVal(val);
    setProgressUi((prev) => ({ ...prev, percent: val / 100 }));
    if (sliderTimerRef.current) clearTimeout(sliderTimerRef.current);
    sliderTimerRef.current = setTimeout(() => callReader('goToPercent', val / 100), 180);
  };

  const openTocItem = (item: TocItem) => {
    if (book?.format === 'epub' && item.href) {
      callReader('goToHref', item.href);
    } else if (typeof item.percent === 'number') {
      callReader('goToPercent', item.percent);
    }
    setMenuVisible(false);
    setPanel('none');
  };

  const openBookmark = (bm: Bookmark) => {
    callReader('goTo', bm.locator);
    setMenuVisible(false);
    setPanel('none');
  };

  const addBookmark = async () => {
    const R = getInkReader();
    let loc = latestProgressRef.current.locator;
    if (R && typeof R.getProgress === 'function') {
      try {
        loc = R.getProgress();
      } catch {
        // fallback to latestRef
      }
    }
    if (!loc) {
      showToast('阅读器尚未就绪');
      return;
    }
    try {
      const parsed = JSON.parse(loc);
      const label = parsed.chapter || latestProgressRef.current.chapter || `位置 ${Math.round((parsed.percent || 0) * 100)}%`;
      const bm = await postJson<Bookmark>(`/api/books/${bookId}/bookmarks`, {
        locator: loc,
        label,
        percent: parsed.percent || latestProgressRef.current.percent || 0,
      });
      setBookmarks((prev) => [...prev, bm].sort((a, b) => a.percent - b.percent));
      showToast('已添加书签');
    } catch {
      showToast('添加书签失败');
    }
  };

  const removeBookmark = async (id: string) => {
    await api(`/api/books/${bookId}/bookmarks/${id}`, { method: 'DELETE' }).catch(() => undefined);
    setBookmarks((prev) => prev.filter((b) => b.id !== id));
  };

  const goBack = () => {
    playerRef.current?.stop();
    flushProgress(false);
    navigate('/');
  };

  const theme = READER_THEMES[settings.themeIndex] || READER_THEMES[0];

  const containerStyle = {
    backgroundColor: theme.bg,
    color: theme.fg,
    '--reader-bg': theme.bg,
    '--reader-fg': theme.fg,
    '--reader-muted': theme.muted,
    '--reader-accent': theme.accent,
  } as React.CSSProperties;

  return (
    <div className="reader-root" style={containerStyle}>
      {!initialLoading && (
        <iframe
          ref={iframeRef}
          title="InkReader Engine"
          src="/reader/index.html"
          className="reader-iframe"
          onLoad={sendOpen}
        />
      )}

      {/* 亮度遮罩 */}
      <div className="brightness-mask" style={{ opacity: Math.max(0, 1 - brightness) }} />

      {/* 初始加载遮罩 */}
      {(initialLoading || (!engineReady && !initialLoading)) && (
        <div className="reader-loading-overlay" style={{ backgroundColor: theme.bg, color: theme.fg }}>
          <div className="ink-spinner" />
          <p>正在打开书籍…</p>
        </div>
      )}

      {/* 点击遮罩关闭菜单 */}
      {menuVisible && <div className="reader-scrim" onClick={() => { setMenuVisible(false); setPanel('none'); }} />}

      {/* 顶部栏 */}
      <div className={`reader-topbar ${menuVisible ? 'visible' : ''}`}>
        <button className="reader-icon-btn" onClick={goBack} title="返回书架">
          <ArrowLeft size={21} />
        </button>
        <div className="reader-title-box">
          <div className="reader-book-title">{book?.title || ''}</div>
          {progressUi.chapter && <div className="reader-chapter-sub">{progressUi.chapter}</div>}
        </div>
        <button className="reader-icon-btn" onClick={addBookmark} title="添加书签">
          <BookmarkIcon size={20} />
        </button>
      </div>

      {/* 抽屉面板：目录 / 书签 */}
      {menuVisible && (panel === 'toc' || panel === 'bookmarks') && (
        <div className="reader-drawer" onClick={(e) => e.stopPropagation()}>
          <div className="drawer-tabs">
            <button className={`drawer-tab ${panel === 'toc' ? 'active' : ''}`} onClick={() => setPanel('toc')}>
              目录
            </button>
            <button className={`drawer-tab ${panel === 'bookmarks' ? 'active' : ''}`} onClick={() => setPanel('bookmarks')}>
              书签 ({bookmarks.length})
            </button>
          </div>
          <div className="drawer-body">
            {panel === 'toc' ? (
              toc.length > 0 ? (
                toc.map((item, i) => (
                  <button
                    key={`${item.label}-${i}`}
                    className="toc-item"
                    style={{ paddingLeft: `${16 + (item.level || 0) * 16}px` }}
                    onClick={() => openTocItem(item)}
                  >
                    <span>{item.label || '未命名章节'}</span>
                    {typeof item.percent === 'number' && (
                      <small>{Math.round(item.percent * 100)}%</small>
                    )}
                  </button>
                ))
              ) : (
                <div className="panel-empty">{engineReady ? '本书暂无目录信息' : '目录生成中…'}</div>
              )
            ) : (
              <>
                <button className="toc-add-bm" onClick={addBookmark}>
                  <BookmarkIcon size={14} /> 收藏当前位置
                </button>
                {bookmarks.length > 0 ? (
                  bookmarks.map((bm) => (
                    <div key={bm.id} className="bookmark-row">
                      <button className="bookmark-open" onClick={() => openBookmark(bm)}>
                        <div className="bookmark-label">{bm.label}</div>
                        <div className="bookmark-meta">进度 {(bm.percent * 100).toFixed(1)}%</div>
                      </button>
                      <button className="reader-icon-btn" title="删除书签" onClick={() => removeBookmark(bm.id)}>
                        <Trash2 size={16} />
                      </button>
                    </div>
                  ))
                ) : (
                  <div className="panel-empty">还没有书签，点击上方按钮收藏当前阅读位置</div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* 常驻朗读控制条（菜单收起时显示） */}
      {!menuVisible && ttsState.active && (
        <ReadAloudBar
          state={ttsState}
          engineName={
            ttsEngines.find((e) => e.id === ttsPrefs.engineId)?.name || '系统语音'
          }
          onTogglePlay={() => playerRef.current?.togglePlayPause()}
          onPrev={() => playerRef.current?.prev()}
          onNext={() => playerRef.current?.next()}
          onStop={() => playerRef.current?.stop()}
          onFollow={() => playerRef.current?.followCurrent()}
          onOpenPanel={() => openPanel('tts')}
        />
      )}

      {/* 底部菜单 */}
      <div className={`reader-bottombar ${menuVisible ? 'visible' : ''}`} onClick={(e) => e.stopPropagation()}>
        {panel === 'tts' ? (
          <TtsSheet
            engines={ttsEngines}
            prefs={ttsPrefs}
            state={ttsState}
            systemVoices={systemVoices}
            providerVoices={providerVoices}
            loadingVoices={loadingVoices}
            onChangePrefs={handleTtsPrefsChange}
            onStartFromView={() => {
              void playerRef.current?.startFromView();
            }}
            onTogglePlay={() => playerRef.current?.togglePlayPause()}
            onStop={() => playerRef.current?.stop()}
            onRefreshVoices={refreshProviderVoices}
            onOpenEngineManager={() => setEngineModalOpen(true)}
          />
        ) : panel === 'settings' ? (
          <div className="settings-sheet">
            <div className="sheet-row">
              <span className="sheet-label">纸张</span>
              <div className="theme-options">
                {READER_THEMES.map((t, idx) => (
                  <button
                    key={t.name}
                    className={`theme-swatch ${settings.themeIndex === idx ? 'active' : ''}`}
                    style={{ backgroundColor: t.bg, color: t.fg, borderColor: t.accent }}
                    onClick={() => updateSettings({ themeIndex: idx })}
                  >
                    {t.name}
                    {settings.themeIndex === idx && <Check size={11} />}
                  </button>
                ))}
              </div>
            </div>

            <div className="sheet-row">
              <span className="sheet-label">字号</span>
              <div className="stepper">
                <button
                  className="stepper-btn"
                  onClick={() => updateSettings({ fontSize: Math.max(12, settings.fontSize - 1) })}
                >
                  A-
                </button>
                <span className="stepper-val">{settings.fontSize}</span>
                <button
                  className="stepper-btn"
                  onClick={() => updateSettings({ fontSize: Math.min(34, settings.fontSize + 1) })}
                >
                  A+
                </button>
              </div>
              <span className="sheet-label">字体</span>
              <div className="seg-group">
                <button
                  className={`seg-btn ${settings.fontFamily === 'serif' ? 'active' : ''}`}
                  onClick={() => updateSettings({ fontFamily: 'serif' })}
                >
                  衬线
                </button>
                <button
                  className={`seg-btn ${settings.fontFamily === 'sans' ? 'active' : ''}`}
                  onClick={() => updateSettings({ fontFamily: 'sans' })}
                >
                  无衬线
                </button>
              </div>
            </div>

            <div className="sheet-row">
              <span className="sheet-label">行距 {settings.lineHeight.toFixed(2)}</span>
              <input
                type="range"
                min={1.2}
                max={2.6}
                step={0.05}
                value={settings.lineHeight}
                onChange={(e) => updateSettings({ lineHeight: Number(e.target.value) })}
              />
            </div>

            <div className="sheet-row">
              <span className="sheet-label">页边距</span>
              <div className="dual-slider">
                <label>水平 {settings.marginH}</label>
                <input
                  type="range"
                  min={8}
                  max={60}
                  value={settings.marginH}
                  onChange={(e) => updateSettings({ marginH: Number(e.target.value) })}
                />
                <label>垂直 {settings.marginV}</label>
                <input
                  type="range"
                  min={10}
                  max={80}
                  value={settings.marginV}
                  onChange={(e) => updateSettings({ marginV: Number(e.target.value) })}
                />
              </div>
            </div>

            <div className="sheet-row">
              <span className="sheet-label">亮度 {Math.round(brightness * 100)}%</span>
              <input
                type="range"
                min={0.3}
                max={1}
                step={0.05}
                value={brightness}
                onChange={(e) => changeBrightness(Number(e.target.value))}
              />
            </div>
          </div>
        ) : (
          <div className="seek-box">
            <div className="seek-info">
              <span className="seek-chapter">{progressUi.chapter || book?.title}</span>
              <span className="seek-pct">{sliderVal.toFixed(1)}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              step={0.1}
              value={sliderVal}
              onPointerDown={() => {
                draggingSliderRef.current = true;
                setDraggingSlider(true);
              }}
              onPointerUp={() => {
                draggingSliderRef.current = false;
                setDraggingSlider(false);
                callReader('goToPercent', sliderVal / 100);
              }}
              onChange={(e) => handleSeek(Number(e.target.value))}
            />
            {progressUi.pages > 0 && (
              <div className="page-indicator">
                当前页 {progressUi.page} / {progressUi.pages}
              </div>
            )}
          </div>
        )}

        <div className="reader-actions-row">
          <button className={`reader-action ${panel === 'toc' ? 'active' : ''}`} onClick={() => openPanel('toc')}>
            <List size={20} />
            <span>目录</span>
          </button>
          <button className={`reader-action ${panel === 'bookmarks' ? 'active' : ''}`} onClick={() => openPanel('bookmarks')}>
            <BookmarkIcon size={20} />
            <span>书签</span>
          </button>
          <button className={`reader-action ${panel === 'tts' || ttsState.active ? 'active' : ''}`} onClick={() => openPanel('tts')}>
            <Volume2 size={20} />
            <span>朗读</span>
          </button>
          <button className={`reader-action ${panel === 'settings' ? 'active' : ''}`} onClick={() => openPanel('settings')}>
            <Settings2 size={20} />
            <span>设置</span>
          </button>
        </div>
      </div>

      {/* 朗读引擎管理弹窗 */}
      {engineModalOpen && (
        <EngineManagerModal
          engines={ttsEngines}
          onSave={handleSaveEngine}
          onDelete={handleDeleteEngine}
          onClose={() => setEngineModalOpen(false)}
        />
      )}

      {/* Toast 提示 */}
      {toast && <div className="ink-toast">{toast}</div>}
    </div>
  );
}

function buildStylePayload(s: ReaderSettings) {
  const t = READER_THEMES[s.themeIndex] || READER_THEMES[0];
  return {
    fontSize: s.fontSize,
    lineHeight: s.lineHeight,
    letterSpacing: s.letterSpacing,
    paraSpacing: s.paraSpacing,
    marginH: s.marginH,
    marginV: s.marginV,
    fontFamily: s.fontFamily === 'sans' ? 'sans' : 'serif',
    textAlign: s.textAlign || 'justify',
    themeIndex: s.themeIndex,
    bg: t.bg,
    fg: t.fg,
    muted: t.muted,
    accent: t.accent,
    safeTop: 0,
    safeBottom: 0,
  };
}

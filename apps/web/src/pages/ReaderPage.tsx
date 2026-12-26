import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Bookmark as BookmarkIcon,
  BookmarkPlus,
  List,
  Maximize,
  Minimize,
  Settings,
  Sun,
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
import { BottomPanel, InkSlider, InkSwitch, alphaHex, isLightColor, paperSurface } from '../components/ink-ui';
import {
  ChapterLoadResult,
  ReadAloudPlayer,
  ReadAloudState,
  ReaderTtsBridge,
  ViewStart,
} from '../tts/player';
import {
  DEFAULT_TTS_PREFS,
  ReadAloudPreferences,
  SYSTEM_ENGINE_ID,
  TtsEngine,
} from '../tts/types';
import { TtsSheet } from '../tts/TtsSheet';
import { TtsSettingsView } from '../tts/TtsSettingsView';

type Panel = 'none' | 'toc' | 'bookmarks' | 'settings' | 'brightness' | 'tts';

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
  const [ttsSettingsOpen, setTtsSettingsOpen] = useState(false);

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

  const handleTtsPrefsChange = (patch: Partial<ReadAloudPreferences>) => {
    setTtsPrefs((prev) => ({ ...prev, ...patch }));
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
      if (ttsSettingsOpen) {
        setTtsSettingsOpen(false);
        return;
      }
      if (panel !== 'none') {
        setPanel('none');
        return;
      }
      setMenuVisible(false);
      return;
    }
    if (ttsSettingsOpen) return;
    if (key === 'ArrowLeft' || key === 'PageUp') callReader('prevPage');
    else if (key === 'ArrowRight' || key === 'PageDown' || key === ' ') callReader('nextPage');
    else if (key === 'Home') callReader('goToPercent', 0);
    else if (key === 'End') callReader('goToPercent', 1);
  }, [callReader, ttsSettingsOpen, panel]);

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

  // 记录菜单弹出时刻，避免刚打开菜单时被伴随本次手势派发的残余 click（落在遮罩上）立刻关掉
  const menuOpenedAtRef = useRef(0);
  useEffect(() => {
    if (menuVisible) menuOpenedAtRef.current = Date.now();
  }, [menuVisible]);

  /* ================= 沉浸阅读（浏览器全屏） ================= */
  const [immersive, setImmersive] = useState(false);

  useEffect(() => {
    const syncFullscreen = () => {
      const doc = document as any;
      const active = !!(doc.fullscreenElement || doc.webkitFullscreenElement);
      setImmersive(active);
    };
    document.addEventListener('fullscreenchange', syncFullscreen);
    document.addEventListener('webkitfullscreenchange', syncFullscreen);
    return () => {
      document.removeEventListener('fullscreenchange', syncFullscreen);
      document.removeEventListener('webkitfullscreenchange', syncFullscreen);
    };
  }, []);

  // 离开阅读页时自动退出全屏，避免书架仍处于全屏状态
  useEffect(() => {
    return () => {
      const doc = document as any;
      const active = doc.fullscreenElement || doc.webkitFullscreenElement;
      if (active) {
        const exit = doc.exitFullscreen || doc.webkitExitFullscreen || doc.webkitCancelFullScreen;
        if (exit) {
          try {
            const p = exit.call(doc);
            if (p && typeof p.catch === 'function') p.catch(() => undefined);
          } catch {
            // ignore
          }
        }
      }
    };
  }, []);

  const toggleImmersive = async () => {
    const doc = document as any;
    const root = document.documentElement as any;
    const active = doc.fullscreenElement || doc.webkitFullscreenElement;

    // 立即收起控制菜单，呈现纯净阅读画面
    setMenuVisible(false);
    setPanel('none');

    try {
      if (active) {
        const exit = doc.exitFullscreen || doc.webkitExitFullscreen || doc.webkitCancelFullScreen;
        if (exit) {
          const r = exit.call(doc);
          if (r && typeof r.then === 'function') await r;
        }
        return;
      }

      if (root.requestFullscreen) {
        try {
          await root.requestFullscreen({ navigationUI: 'hide' });
        } catch (err: any) {
          // 部分浏览器不接受 options 参数，或拒绝 navigationUI: 'hide'
          if (err && err.name === 'TypeError') await root.requestFullscreen();
          else throw err;
        }
      } else if (root.webkitRequestFullscreen) {
        root.webkitRequestFullscreen();
      } else if (root.webkitRequestFullScreen) {
        root.webkitRequestFullScreen();
      } else {
        showToast('当前浏览器不支持网页全屏，可用浏览器菜单的全屏或“添加到主屏幕”');
      }
    } catch {
      showToast('进入全屏失败，请检查浏览器全屏权限或改用浏览器自带全屏');
    }
  };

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
    if (sliderTimerRef.current) clearTimeout(sliderTimerRef.current);
    sliderTimerRef.current = setTimeout(() => callReader('goToPercent', val / 100), 200);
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
  const barBg = paperSurface(theme.bg);
  const barLight = isLightColor(barBg);

  // 状态栏（通知栏）颜色与当前纸张主题无缝衔接，并防止深色模式下浏览器把顶栏染黑
  useEffect(() => {
    const upsertMeta = (name: string, content: string) => {
      let el = document.querySelector(`meta[name="${name}"]`) as HTMLMetaElement | null;
      if (!el) {
        el = document.createElement('meta');
        el.name = name;
        document.head.appendChild(el);
      }
      el.content = content;
    };
    upsertMeta('theme-color', theme.bg);
    upsertMeta('color-scheme', barLight ? 'light' : 'dark');
    upsertMeta('apple-mobile-web-app-status-bar-style', barLight ? 'default' : 'black-translucent');

    const prevHtmlBg = document.documentElement.style.backgroundColor;
    const prevBodyBg = document.body.style.backgroundColor;
    document.documentElement.style.backgroundColor = theme.bg;
    document.body.style.backgroundColor = theme.bg;
    return () => {
      document.documentElement.style.backgroundColor = prevHtmlBg;
      document.body.style.backgroundColor = prevBodyBg;
    };
  }, [theme.bg, barLight]);

  useEffect(() => {
    return () => {
      const m = document.querySelector('meta[name="theme-color"]') as HTMLMetaElement | null;
      if (m) m.content = '#F7F3EC';
      const cs = document.querySelector('meta[name="color-scheme"]') as HTMLMetaElement | null;
      if (cs) cs.content = 'light';
    };
  }, []);

  const containerStyle = {
    backgroundColor: theme.bg,
    color: theme.fg,
    '--bar-bg': barBg,
    '--bar-fg': theme.fg,
    '--bar-muted': theme.muted,
    '--bar-accent': theme.accent,
    '--bar-hairline': alphaHex(theme.muted, barLight ? 0.24 : 0.26),
    '--bar-soft-bg': alphaHex(theme.accent, barLight ? 0.08 : 0.14),
    '--bar-divider': alphaHex(theme.muted, 0.22),
    '--bar-play-bg': alphaHex(theme.accent, barLight ? 0.14 : 0.22),
    '--slider-track': alphaHex(theme.muted, 0.28),
    '--switch-accent': theme.accent,
  } as React.CSSProperties;

  const closeSheet = () => setPanel('none');

  const activeTocIdx = (() => {
    const exact = toc.findIndex((t) => t.label && t.label === progressUi.chapter);
    if (exact >= 0) return exact;
    let best = -1;
    toc.forEach((t, i) => {
      if (typeof t.percent === 'number' && t.percent <= progressUi.percent + 0.001) best = i;
    });
    return best;
  })();

  const pageLabel =
    progressUi.pages > 0
      ? `${progressUi.page || 1}/${progressUi.pages} 页`
      : `${(progressUi.percent * 100).toFixed(1)}%`;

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

      {/* 点击遮罩：先收起面板回主底栏，再点关闭菜单 */}
      {menuVisible && (
        <div
          className="reader-scrim"
          onClick={() => {
            if (Date.now() - menuOpenedAtRef.current < 300) return;
            if (panel !== 'none') setPanel('none');
            else setMenuVisible(false);
          }}
        />
      )}

      {/* 顶部栏（58dp） */}
      <div className={`reader-topbar ${menuVisible ? 'visible' : ''}`}>
        <div className="reader-topbar-inner">
          <button className="reader-icon-btn" onClick={goBack} title="返回书架" aria-label="返回书架">
            <ArrowLeft size={22} />
          </button>
          <div className="reader-title-box">
            <div className="reader-book-title">{book?.title || ''}</div>
            {progressUi.chapter && <div className="reader-chapter-sub">{progressUi.chapter}</div>}
          </div>
          <button className="reader-icon-btn" onClick={addBookmark} title="添加书签" aria-label="添加书签">
            <BookmarkPlus size={21} />
          </button>
        </div>
      </div>

      {/* 手动翻离朗读位置后的顶部悬浮提示胶囊（对齐安卓 ReaderUi） */}
      {ttsState.active && ttsState.detached && (ttsState.playing || ttsState.paused) && (
        <div
          className={`ra-float-pill ${menuVisible ? 'below-topbar' : ''}`}
          style={{ borderColor: barLight ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.10)' }}
          onClick={(e) => e.stopPropagation()}
        >
          <span className="ra-float-pill-hint">朗读在其他页</span>
          <button
            className="ra-float-pill-action"
            onClick={() => playerRef.current?.followCurrent()}
          >
            回到朗读
          </button>
          <button
            className="ra-float-pill-action"
            onClick={() => {
              setMenuVisible(false);
              setPanel('none');
              void playerRef.current?.startFromView();
            }}
          >
            从本页读
          </button>
        </div>
      )}

      {/* 底部主菜单（panel == None 时显示） */}
      {menuVisible && panel === 'none' && (
        <div className="reader-bottombar visible" onClick={(e) => e.stopPropagation()}>
          <div className="ink-bottombar-inner">
            <div className="seek-meta-row">
              <span className="seek-chapter">{progressUi.chapter || book?.title || ''}</span>
              <span className="seek-page-info">{pageLabel}</span>
            </div>
            <div style={{ margin: '3px 0 4px', display: 'flex' }}>
              <InkSlider
                min={0}
                max={100}
                step={0.1}
                value={draggingSlider ? sliderVal : Math.round(progressUi.percent * 1000) / 10}
                onChange={(v) => {
                  draggingSliderRef.current = true;
                  setDraggingSlider(true);
                  handleSeek(v);
                }}
                onCommit={(v) => {
                  draggingSliderRef.current = false;
                  setDraggingSlider(false);
                  setSliderVal(v);
                  if (sliderTimerRef.current) clearTimeout(sliderTimerRef.current);
                  callReader('goToPercent', v / 100);
                }}
              />
            </div>
            <div className="bar-actions-row">
              <button className="bar-action-btn" onClick={() => openPanel('toc')}>
                <List size={21} />
                <span>目录</span>
              </button>
              <button className="bar-action-btn" onClick={() => openPanel('bookmarks')}>
                <BookmarkIcon size={20} />
                <span>书签</span>
              </button>
              <button
                className={`bar-action-btn ${ttsState.active ? 'active' : ''}`}
                onClick={() => openPanel('tts')}
              >
                <Volume2 size={21} />
                <span>朗读</span>
              </button>
              <button className="bar-action-btn" onClick={() => openPanel('brightness')}>
                <Sun size={21} />
                <span>亮度</span>
              </button>
              <button className="bar-action-btn" onClick={() => openPanel('settings')}>
                <Settings size={20} />
                <span>设置</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 目录底部面板 */}
      {menuVisible && panel === 'toc' && (
        <BottomPanel title="目录" onClose={closeSheet}>
          {toc.length > 0 ? (
            <div className="toc-list">
              {toc.map((item, i) => (
                <button
                  key={`${item.label}-${i}`}
                  className={`toc-row ${activeTocIdx === i ? 'active' : ''}`}
                  style={{ paddingLeft: `${20 + Math.min(item.level || 0, 5) * 14}px` }}
                  onClick={() => openTocItem(item)}
                >
                  <span className="toc-bar" />
                  <span className={`toc-label ${(item.level || 0) > 0 ? 'sub' : ''}`}>{item.label || '未命名章节'}</span>
                </button>
              ))}
            </div>
          ) : (
            <div className="sheet-empty-hint">{engineReady ? '本书暂无目录信息' : '目录生成中…'}</div>
          )}
        </BottomPanel>
      )}

      {/* 书签底部面板 */}
      {menuVisible && panel === 'bookmarks' && (
        <BottomPanel title={`书签（${bookmarks.length}）`} onClose={closeSheet}>
          <div className="bm-panel-toolbar">
            <button className="bm-add-link" onClick={addBookmark}>
              <BookmarkPlus size={15} /> 收藏当前位置
            </button>
          </div>
          {bookmarks.length > 0 ? (
            bookmarks.map((bm) => (
              <div key={bm.id} className="bm-row">
                <button className="bm-open-btn" onClick={() => openBookmark(bm)}>
                  <div className="bm-label">{bm.label}</div>
                  <div className="bm-meta">进度 {(bm.percent * 100).toFixed(1)}%</div>
                </button>
                <button className="bm-del-btn" title="删除书签" aria-label="删除书签" onClick={() => removeBookmark(bm.id)}>
                  <Trash2 size={16} />
                </button>
              </div>
            ))
          ) : (
            <div className="sheet-empty-hint">还没有书签，点击上方「收藏当前位置」添加</div>
          )}
        </BottomPanel>
      )}

      {/* 语音朗读底部面板 */}
      {menuVisible && panel === 'tts' && (
        <BottomPanel title="语音朗读" onClose={closeSheet}>
          <TtsSheet
            engines={ttsEngines}
            prefs={ttsPrefs}
            state={ttsState}
            onChangePrefs={handleTtsPrefsChange}
            onStartFromView={() => {
              void playerRef.current?.startFromView();
            }}
            onTogglePlay={() => playerRef.current?.togglePlayPause()}
            onPrev={() => playerRef.current?.prev()}
            onNext={() => playerRef.current?.next()}
            onStop={() => playerRef.current?.stop()}
            onFollow={() => playerRef.current?.followCurrent()}
            onOpenTtsSettings={() => setTtsSettingsOpen(true)}
          />
        </BottomPanel>
      )}

      {/* 亮度底部面板 */}
      {menuVisible && panel === 'brightness' && (
        <BottomPanel title="亮度" onClose={closeSheet}>
          <div className="brightness-panel">
            <Sun size={19} style={{ color: theme.accent, flexShrink: 0 }} />
            <InkSlider
              min={0.3}
              max={1}
              step={0.02}
              value={brightness}
              onChange={changeBrightness}
            />
            <span className="brightness-val">{Math.round(brightness * 100)}%</span>
          </div>
        </BottomPanel>
      )}

      {/* 阅读设置底部面板（对齐 SettingsPanel / 截图 1） */}
      {menuVisible && panel === 'settings' && (
        <BottomPanel title="阅读设置" onClose={closeSheet}>
          <div className="settings-panel">
            <div className="swatch-row">
              {READER_THEMES.map((t, idx) => (
                <button
                  key={t.name}
                  className={`swatch-item ${settings.themeIndex === idx ? 'active' : ''}`}
                  onClick={() => updateSettings({ themeIndex: idx })}
                >
                  <span
                    className="swatch-circle"
                    style={{
                      backgroundColor: t.bg,
                      border:
                        settings.themeIndex === idx
                          ? `2px solid ${t.accent}`
                          : `1px solid ${alphaHex(t.muted, 0.4)}`,
                    }}
                  />
                  <span className="swatch-name">{t.name}</span>
                </button>
              ))}
            </div>

            <div className="stepper-row">
              <span className="stepper-label">字号</span>
              <div className="stepper-pill">
                <button
                  className="stepper-btn"
                  aria-label="减小字号"
                  onClick={() => updateSettings({ fontSize: Math.max(12, settings.fontSize - 1) })}
                >
                  −
                </button>
                <span className="stepper-val">{settings.fontSize}</span>
                <button
                  className="stepper-btn"
                  aria-label="增大字号"
                  onClick={() => updateSettings({ fontSize: Math.min(34, settings.fontSize + 1) })}
                >
                  +
                </button>
              </div>
            </div>

            <div className="slider-row">
              <span className="slider-label">行距</span>
              <InkSlider
                min={1.2}
                max={2.6}
                step={0.05}
                value={settings.lineHeight}
                onChange={(v) => updateSettings({ lineHeight: v })}
              />
              <span className="slider-val">{settings.lineHeight.toFixed(2)}</span>
            </div>

            <div className="slider-row">
              <span className="slider-label">页边距</span>
              <InkSlider
                min={8}
                max={56}
                step={1}
                value={settings.marginH}
                onChange={(v) => updateSettings({ marginH: Math.round(v) })}
              />
              <span className="slider-val">{settings.marginH}</span>
            </div>

            <div className="sp-label font-label-row">字体</div>
            <div className="font-pill-row">
              <button
                className={`font-pill ${settings.fontFamily === 'serif' ? 'active' : ''}`}
                style={settings.fontFamily === 'serif' ? { fontFamily: 'var(--font-serif)' } : undefined}
                onClick={() => updateSettings({ fontFamily: 'serif' })}
              >
                宋体
              </button>
              <button
                className={`font-pill ${settings.fontFamily === 'sans' ? 'active' : ''}`}
                onClick={() => updateSettings({ fontFamily: 'sans' })}
              >
                黑体
              </button>
            </div>

            <div className="sp-label font-label-row">分栏模式</div>
            <div className="font-pill-row">
              <button
                className={`font-pill ${(settings.columnMode || 'auto') === 'auto' ? 'active' : ''}`}
                onClick={() => updateSettings({ columnMode: 'auto' })}
              >
                自动
              </button>
              <button
                className={`font-pill ${settings.columnMode === 'single' ? 'active' : ''}`}
                onClick={() => updateSettings({ columnMode: 'single' })}
              >
                单栏
              </button>
              <button
                className={`font-pill ${settings.columnMode === 'double' ? 'active' : ''}`}
                onClick={() => updateSettings({ columnMode: 'double' })}
              >
                双栏
              </button>
            </div>
            <div className="column-mode-hint">
              自动模式下屏宽 ≥ 960px 时两栏对开显示（平板横屏、电脑宽屏适用）
            </div>

            <div className="ink-divider" />
            <div className="setting-immersive-row" onClick={() => void toggleImmersive()}>
              <span className="setting-nav-icon">
                {immersive ? <Minimize size={21} /> : <Maximize size={21} />}
              </span>
              <div className="setting-immersive-text">
                <div className="setting-nav-title">沉浸阅读</div>
                <div className="setting-nav-sub">浏览器全屏显示，隐藏地址栏与系统栏</div>
              </div>
              <InkSwitch
                checked={immersive}
                onChange={() => void toggleImmersive()}
                label="沉浸阅读"
              />
            </div>
          </div>
        </BottomPanel>
      )}

      {/* 全屏语音朗读设置页（对齐 TtsSettingsScreen / 截图 6） */}
      {ttsSettingsOpen && (
        <TtsSettingsView
          engines={ttsEngines}
          prefs={ttsPrefs}
          dark={!isLightColor(theme.bg)}
          onChangePrefs={handleTtsPrefsChange}
          onSaveEngine={handleSaveEngine}
          onDeleteEngine={handleDeleteEngine}
          onClose={() => setTtsSettingsOpen(false)}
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
    columnMode: s.columnMode || 'auto',
    bg: t.bg,
    fg: t.fg,
    muted: t.muted,
    accent: t.accent,
    safeTop: 0,
    safeBottom: 0,
  };
}

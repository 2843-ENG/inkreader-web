/*
 * 墨阅 阅读引擎
 * EPUB: epub.js  |  TXT: 自研分页引擎（CSS 多栏 + 字符偏移映射）
 */
(function () {
  'use strict';

  var Native = window.InkNative || null;

  var elEpub, elTxt, elClip, elFlow, elTap, elLoading, elToast;

  /** DOM 引用与手势是否已初始化 */
  var inited = false;

  /* ========================= 状态 ========================= */

  var S = {
    fontSize: 18,
    lineHeight: 1.75,
    letterSpacing: 0.01,
    paraSpacing: 0.6,
    marginH: 22,
    marginV: 34,
    fontFamily: 'serif',
    textAlign: 'justify',
    // 首帧兜底值，随后由原生 applyStyle() 覆盖；纸张定义只存在于 Kotlin 的 ReaderThemes
    bg: '#F7F3EC',
    fg: '#2B2620',
    muted: '#9A9082',
    accent: '#8A6A4B',
    themeIndex: 0,
    columnMode: 'auto' // 'auto' | 'single' | 'double'
  };

  var mode = null; // 'epub' | 'txt'

  var epubState = {
    book: null,
    rendition: null,
    toc: [],
    cfi: null,
    percent: 0,
    chapter: '',
    spineIndex: -1,
    locationsReady: false,
    rendering: false,
    renderedSpread: false,
    renderedGap: 0
  };

  var txtState = {
    bookId: '',
    totalChars: 0,
    chunkCount: 0,
    chunkIndex: -1,
    chunkStart: 0,
    chunkLen: 0,
    chunkTitle: '',
    pages: 1,
    page: 0,
    percent: 0,
    step: 0 // 单次翻页横向位移：单栏 = 栏宽 W，双栏 = 跨屏步长 (W + 中缝 G)
  };

  var reportTimer = null;
  var edgeTimer = null;

  /** 已渲染过的 EPUB iframe document，样式变更时需要重新注入 */
  var epubDocs = [];

  /* ========================= 工具 ========================= */

  function call(fn, arg) {
    try {
      if (Native && typeof Native[fn] === 'function') {
        if (arg === undefined) Native[fn]();
        else Native[fn](arg);
      }
    } catch (e) {
      /* ignore */
    }
  }

  /** 诊断日志：经 InkNative.log 打到 logcat 的 InkTTS-JS 标签 */
  function jlog(msg) {
    try { call('log', String(msg)); } catch (e) { /* ignore */ }
  }

  function toast(msg) {
    if (!elToast) return;
    elToast.textContent = msg;
    elToast.classList.add('show');
    clearTimeout(elToast.__t);
    elToast.__t = setTimeout(function () {
      elToast.classList.remove('show');
    }, 1800);
  }

  function showLoading() {
    if (!elLoading) return;
    elLoading.style.display = 'flex';
    elLoading.classList.remove('gone');
  }

  function hideLoading() {
    if (!elLoading) return;
    elLoading.classList.add('gone');
    setTimeout(function () {
      if (elLoading) elLoading.style.display = 'none';
    }, 340);
  }

  function clamp(v, a, b) {
    return v < a ? a : v > b ? b : v;
  }

  function fontStack(name) {
    // 只用系统真有的族名，最后落到 generic family。
    // 楷体在 Android 上没有内置字体，所以不再暴露成选项（见 ReaderUi 的字体列表）。
    if (name === 'sans') {
      return '"Noto Sans CJK SC", "Source Han Sans SC", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';
    }
    if (name === 'kai') {
      return '"Kaiti SC", "KaiTi", "STKaiti", "Noto Serif CJK SC", serif';
    }
    return '"Noto Serif CJK SC", "Source Han Serif SC", "Noto Serif SC", "Songti SC", "SimSun", serif';
  }

  /** 会改变分页结果的字段；只有它们变了才需要重新排版 */
  var LAYOUT_KEYS = [
    'fontSize', 'lineHeight', 'letterSpacing', 'paraSpacing',
    'marginH', 'marginV', 'fontFamily', 'textAlign', 'columnMode'
  ];

  /* ========================= 宽屏双栏（对开页） ========================= */

  function isSpreadLayout() {
    var cm = S.columnMode || 'auto';
    var vw = window.innerWidth || document.documentElement.clientWidth || 0;
    if (cm === 'double') return vw >= 560;
    if (cm === 'auto') return vw >= 960;
    return false;
  }

  function spreadMetrics() {
    var vw = window.innerWidth || document.documentElement.clientWidth || 800;
    if (!isSpreadLayout()) {
      return { active: false, outerM: S.marginH, gutter: 0, stageM: S.marginH };
    }
    // 对齐参考截图：外留白约屏宽 5.5%，中缝约屏宽 7%，两栏居中排布
    var gutter = Math.max(48, Math.round(vw * 0.07));
    var outerM = Math.max(S.marginH * 2, Math.round(vw * 0.055));
    if (vw - 2 * outerM - gutter < 320) {
      outerM = Math.max(20, Math.floor(vw * 0.035));
      gutter = Math.max(32, Math.floor((vw - 2 * outerM - 320) / 2));
    }
    // epub.js 的 body 在双栏时会左右各加 gutter/2 内边距，stage 左右相应内收
    return {
      active: true,
      outerM: outerM,
      gutter: gutter,
      stageM: Math.max(0, outerM - gutter / 2)
    };
  }

  function applyLayoutVars(sm) {
    sm = sm || spreadMetrics();
    var root = document.documentElement;
    root.style.setProperty('--epub-pad-h', (sm.active ? sm.stageM : S.marginH) + 'px');
    root.style.setProperty('--txt-pad-h', (sm.active ? sm.outerM : S.marginH) + 'px');
  }

  function currentSpreadGap() {
    var sm = spreadMetrics();
    return sm.active ? sm.gutter : -1;
  }

  function layoutChanged(before, after) {
    for (var i = 0; i < LAYOUT_KEYS.length; i++) {
      var k = LAYOUT_KEYS[i];
      if (String(before[k]) !== String(after[k])) return true;
    }
    return false;
  }

  /* ========================= 样式 ========================= */

  function applyStyle(s) {
    ensureInit();
    // 原生侧通过 evaluateJavascript 传进来的是一段 JSON 字符串（JSONObject.quote），
    // 不是对象。以前直接 for-in 遍历字符串，只会把下标 "0","1","2"… 塞进 S，
    // 真正的 bg/fg/fontSize 一个都没生效，表现就是「换纸张没反应」。
    var patch = s;
    if (typeof patch === 'string') {
      try {
        patch = JSON.parse(patch);
      } catch (e) {
        patch = null;
      }
    }
    // 先留一份旧值，用来判断这次变更是否需要重新分页
    var prev = {};
    for (var pk in S) {
      if (Object.prototype.hasOwnProperty.call(S, pk)) prev[pk] = S[pk];
    }
    var prevSpread = isSpreadLayout();
    if (patch && typeof patch === 'object') {
      for (var k in patch) {
        if (Object.prototype.hasOwnProperty.call(patch, k) &&
            patch[k] !== null && patch[k] !== undefined) {
          S[k] = patch[k];
        }
      }
    }
    var sm = spreadMetrics();
    applyLayoutVars(sm);
    var relayout = layoutChanged(prev, S) || prevSpread !== sm.active;
    var root = document.documentElement;
    root.style.setProperty('--bg', S.bg);
    root.style.setProperty('--fg', S.fg);
    root.style.setProperty('--muted', S.muted);
    root.style.setProperty('--accent', S.accent);
    root.style.setProperty('--fs', S.fontSize + 'px');
    root.style.setProperty('--lh', String(S.lineHeight));
    root.style.setProperty('--ls', S.letterSpacing + 'em');
    root.style.setProperty('--pad-h', S.marginH + 'px');
    root.style.setProperty('--pad-v', S.marginV + 'px');
    root.style.setProperty('--font', fontStack(S.fontFamily));
    root.style.setProperty('--safe-top', (S.safeTop || 0) + 'px');
    root.style.setProperty('--safe-bottom', (S.safeBottom || 0) + 'px');

    if (mode === 'epub') {
      applyEpubStyle();
      if (epubState.rendition &&
          (sm.active !== epubState.renderedSpread || currentSpreadGap() !== epubState.renderedGap)) {
        rebuildEpubForLayout();
      } else if (relayout && epubState.rendition) {
        try {
          epubState.rendition.resize(elEpub.clientWidth, elEpub.clientHeight);
        } catch (e) { /* ignore */ }
      }
    }
    if (mode === 'txt' && relayout) {
      // 只换颜色时不要重排：重排会让当前页重新定位，看起来就像「自己往回翻页」
      var keep = currentCharInChunk();
      layoutTxt(keep);
    }
  }

  function applyEpubStyle() {
    var r = epubState.rendition;
    if (!r) return;
    // epub.js 的 themes 只作用于 body，标题（h1/h2）自身声明的 line-height
    // 会覆盖继承值，书里若有极端行高就会出现标题重叠，所以详细排版改用注入样式表。
    try {
      r.themes.fontSize(S.fontSize + 'px');
      r.themes.override('color', S.fg);
      r.themes.override('background', S.bg);
    } catch (e) { /* ignore */ }
    for (var i = 0; i < epubDocs.length; i++) {
      injectEpubStyle(epubDocs[i]);
    }
  }

  function buildEpubCss() {
    var lh = S.lineHeight;
    var sm = spreadMetrics();
    // 双栏时 body 左右各留 gutter/2 内边距，保证内容宽 = l - gutter、跨屏步长 = l（与 layout.delta 一致）；
    // 单栏保持原来的 padding: 0，不改变既有排版。
    var padRule = sm.active
      ? '  padding: 0 ' + (sm.gutter / 2) + 'px !important;'
      : '  padding: 0 !important;';
    return [
      'html { background: ' + S.bg + ' !important; }',
      'body {',
      '  background: ' + S.bg + ' !important;',
      '  color: ' + S.fg + ' !important;',
      '  font-family: ' + fontStack(S.fontFamily) + ' !important;',
      '  font-size: ' + S.fontSize + 'px !important;',
      '  line-height: ' + lh + ' !important;',
      '  margin: 0 !important;',
      padRule,
      '  text-align: ' + S.textAlign + ' !important;',
      '  letter-spacing: ' + S.letterSpacing + 'em !important;',
      '}',
      '/* 统一行高：书内 CSS 常有 line-height:0 / 0.9 之类的极端值 */',
      '* { line-height: ' + lh + ' !important; }',
      '/* 标题单独给足行高与上下间距，避免多行标题叠在一起 */',
      'h1, h2, h3, h4, h5, h6,',
      '.title, .chapter-title, .chapterTitle, .ctitle, .head, .heading {',
      '  line-height: 1.38 !important;',
      '  margin: 0.85em 0 0.5em 0 !important;',
      '  padding: 0 !important;',
      '  font-weight: 600 !important;',
      '  page-break-after: avoid !important;',
      '}',
      'h1 { font-size: 1.45em !important; }',
      'h2 { font-size: 1.28em !important; }',
      'h3 { font-size: 1.14em !important; }',
      'p {',
      '  line-height: ' + lh + ' !important;',
      '  margin: 0 0 ' + S.paraSpacing + 'em 0 !important;',
      '  text-indent: 2em !important;',
      '  text-align: ' + S.textAlign + ' !important;',
      '}',
      'img { max-width: 100% !important; height: auto !important; }',
      'a { color: ' + S.accent + ' !important; }'
    ].join('\n');
  }

  function injectEpubStyle(doc) {
    if (!doc) return;
    try {
      var id = '__ink_reader_style';
      var old = doc.getElementById(id);
      if (old && old.parentNode) old.parentNode.removeChild(old);
      var style = doc.createElement('style');
      style.id = id;
      style.appendChild(doc.createTextNode(buildEpubCss()));
      var head = doc.head || doc.documentElement;
      if (head) head.appendChild(style);
    } catch (e) { /* ignore */ }
  }

  /* ========================= EPUB ========================= */

  function openEpub(url, locatorJson) {
    ensureInit();
    mode = 'epub';
    epubDocs = [];
    epubUnitsCache = {};
    clearSpeakingAnchor();
    elEpub.classList.remove('hidden');
    elTxt.classList.add('hidden');
    // 手势统一交给外层 tap-layer：
    // iframe 内部的 clientX / clientWidth 基准不可靠，会让中间区域也被判成左右。
    elTap.classList.remove('hidden');
    showLoading();

    var locator = null;
    try {
      locator = locatorJson ? (typeof locatorJson === 'string' ? JSON.parse(locatorJson) : locatorJson) : null;
    } catch (e) {
      locator = null;
    }

    try {
      epubState.book = ePub(url);
    } catch (e) {
      call('onError', '无法打开 EPUB：' + e.message);
      hideLoading();
      return;
    }

    var book = epubState.book;
    var settled = false;
    // epub.js 内部在类型判定失败时会让 book.ready 永远 pending（不 reject），
    // 所以必须自己加看门狗，否则界面会一直停在加载态。
    var watchdog = setTimeout(function () {
      if (settled) return;
      settled = true;
      hideLoading();
      call('onError', 'EPUB 打开超时，文件可能已损坏');
    }, 12000);

    function done() {
      if (settled) return false;
      settled = true;
      clearTimeout(watchdog);
      return true;
    }

    book.ready
      .then(function () {
        return book.loaded.navigation;
      })
      .then(function (nav) {
        epubState.toc = flattenToc(nav.toc || [], 0);
        call('onToc', JSON.stringify(epubState.toc));
        return book.loaded.metadata;
      })
      .then(function (meta) {
        call('onMeta', JSON.stringify({
          title: (meta && meta.title) || '',
          creator: (meta && meta.creator) || '',
          publisher: (meta && meta.publisher) || ''
        }));
        return buildRendition();
      })
      .then(function () {
        var target = locator && locator.cfi ? locator.cfi : undefined;
        return epubState.rendition.display(target).catch(function () {
          return epubState.rendition.display();
        });
      })
      .then(function () {
        if (!done()) return;
        hideLoading();
        emitReady();
        // 后台生成精确定位索引
        try {
          book.locations.generate(1650).then(function () {
            epubState.locationsReady = true;
            reportProgress(true);
          }).catch(function () {});
        } catch (e) { /* ignore */ }
      })
      .catch(function (err) {
        if (!done()) return;
        hideLoading();
        call('onError', 'EPUB 解析失败：' + (err && err.message ? err.message : err));
      });
  }

  function buildRendition() {
    var book = epubState.book;
    var sm = spreadMetrics();
    var opts = {
      width: '100%',
      height: '100%',
      flow: 'paginated',
      spread: sm.active ? 'auto' : 'none',
      allowScriptedContent: false,
      manager: 'default'
    };
    // 双栏时显式传入中缝宽度，并关闭 epub.js 的 800px 阈值（是否双栏由 spreadMetrics 决定）；
    // 单栏不传 gap，保持原有版式不变。
    if (sm.active) {
      opts.minSpreadWidth = 1;
      opts.gap = sm.gutter;
    }
    var r = book.renderTo(elEpub, opts);
    epubState.renderedSpread = sm.active;
    epubState.renderedGap = sm.active ? sm.gutter : -1;

    r.hooks.content.register(function (contents) {
      if (epubState.rendition && epubState.rendition !== r) return;
      var doc = contents.document;
      if (!doc) return;
      if (epubDocs.indexOf(doc) < 0) epubDocs.push(doc);
      injectEpubStyle(doc);
    });

    r.on('relocated', function (loc) {
      if (epubState.rendition !== r) return;
      if (!loc || !loc.start) return;
      epubState.cfi = loc.start.cfi;
      if (typeof loc.start.index === 'number') {
        epubState.spineIndex = loc.start.index;
      }
      var pct = 0;
      if (epubState.locationsReady && book.locations && book.locations.length()) {
        try {
          pct = book.locations.percentageFromCfi(loc.start.cfi) || 0;
        } catch (e) {
          pct = loc.start.percentage || 0;
        }
      } else {
        pct = loc.start.percentage || 0;
      }
      epubState.percent = clamp(pct, 0, 1);
      epubState.chapter = chapterOfHref(loc.start.href);
      call('onChapter', epubState.chapter);
      reportProgress();
      notifyViewChanged();
    });

    r.on('rendered', function () {
      if (epubState.rendition !== r) return;
      applyEpubStyle();
    });

    r.on('unloaded', function (view) {
      try {
        var doc = view && view.document;
        var idx = epubDocs.indexOf(doc);
        if (idx >= 0) epubDocs.splice(idx, 1);
      } catch (e) { /* ignore */ }
    });

    epubState.rendition = r;
    applyEpubStyle();
    return Promise.resolve(r);
  }

  /** 单双栏切换或跨断点缩放时重建 rendition，并保持当前阅读位置（CFI）不丢失。 */
  var epubRebuilding = false;
  function rebuildEpubForLayout() {
    if (epubRebuilding || mode !== 'epub' || !epubState.book) return;
    var cfi = epubState.cfi;
    var r = epubState.rendition;
    epubRebuilding = true;
    if (r) {
      try { r.destroy(); } catch (e) { /* ignore */ }
    }
    epubState.rendition = null;
    epubDocs = [];
    elEpub.innerHTML = '';
    buildRendition().then(function (nr) {
      return nr.display(cfi || undefined).catch(function () {
        return nr.display();
      });
    }).then(function () {
      epubRebuilding = false;
      reportProgress(true);
    }).catch(function () {
      epubRebuilding = false;
    });
  }

  function flattenToc(items, level) {
    var out = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      out.push({
        label: (it.label || '').trim(),
        href: it.href || '',
        level: level
      });
      if (it.subitems && it.subitems.length) {
        out = out.concat(flattenToc(it.subitems, level + 1));
      }
    }
    return out;
  }

  function chapterOfHref(href) {
    if (!href) return '';
    var clean = href.split('#')[0];
    var toc = epubState.toc;
    var found = '';
    for (var i = 0; i < toc.length; i++) {
      if (toc[i].href && toc[i].href.split('#')[0] === clean) found = toc[i].label;
    }
    return found;
  }

  /* ========================= TXT 引擎 ========================= */

  function openTxt(metaJson, locatorJson) {
    ensureInit();
    mode = 'txt';
    elEpub.classList.add('hidden');
    elTxt.classList.remove('hidden');
    elTap.classList.remove('hidden');
    showLoading();

    var meta = {};
    try {
      meta = typeof metaJson === 'string' ? JSON.parse(metaJson) : (metaJson || {});
    } catch (e) {
      meta = {};
    }
    var locator = null;
    try {
      locator = locatorJson ? (typeof locatorJson === 'string' ? JSON.parse(locatorJson) : locatorJson) : null;
    } catch (e) {
      locator = null;
    }

    txtState.bookId = meta.bookId || '';
    txtState.totalChars = meta.totalChars || 0;
    txtState.chunkCount = meta.chunkCount || 0;

    if (txtState.chunkCount <= 0) {
      hideLoading();
      elFlow.innerHTML = '<p class="heading">空文件</p>';
      call('onError', '文件内容为空');
      return;
    }

    var startChunk = locator && typeof locator.chunkIndex === 'number' ? locator.chunkIndex : 0;
    var startChar = locator && typeof locator.charInChunk === 'number' ? locator.charInChunk : 0;

    requestAnimationFrame(function () {
      var ok = loadChunk(clamp(startChunk, 0, txtState.chunkCount - 1), startChar);
      if (!ok) {
        hideLoading();
        call('onError', '文本解析失败，请重新导入');
        return;
      }
      hideLoading();
      emitReady();
      reportProgress(true);
    });
  }

  function loadChunk(index, charInChunk) {
    var raw;
    try {
      raw = Native && Native.getTxtChunk ? Native.getTxtChunk(index) : null;
    } catch (e) {
      raw = null;
    }
    if (!raw) {
      toast('章节加载失败');
      return false;
    }
    var data;
    try {
      data = JSON.parse(raw);
    } catch (e) {
      return false;
    }
    txtState.chunkIndex = index;
    txtState.chunkStart = data.charStart || 0;
    txtState.chunkLen = (data.text || '').length;
    txtState.chunkTitle = data.chapterTitle || '';
    renderChunk(data.text || '', data.heading || false);
    layoutTxt(charInChunk || 0);
    if (txtState.chunkTitle) call('onChapter', txtState.chunkTitle);
    reportProgress();
    return true;
  }

  function renderChunk(text, hasHeading) {
    var parts = text.split(/\r?\n/);
    var html = '';
    var off = 0;
    for (var i = 0; i < parts.length; i++) {
      var t = parts[i];
      var isHeading = hasHeading && i === 0 && t.trim().length > 0;
      if (t.length === 0) {
        html += '<p class="blank" data-off="' + off + '" data-len="0">\u200b</p>';
      } else {
        html += '<p' + (isHeading ? ' class="heading"' : '') + ' data-off="' + off + '" data-len="' + t.length + '">' +
          escapeHtml(t) + '</p>';
      }
      off += t.length + 1;
    }
    elFlow.innerHTML = html;
    elFlow.style.transform = 'translateX(0px)';
  }

  function escapeHtml(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function layoutTxt(charInChunk) {
    var w = elClip.clientWidth;
    if (w <= 0) {
      // 容器还没完成布局，下一帧重试（最多 20 次，避免死循环）
      layoutTxt.retry = (layoutTxt.retry || 0) + 1;
      if (layoutTxt.retry < 20) {
        requestAnimationFrame(function () {
          layoutTxt(charInChunk);
        });
      }
      return;
    }
    layoutTxt.retry = 0;
    var sm = spreadMetrics();
    elFlow.style.width = w + 'px';
    if (sm.active) {
      // 每屏（每个跨屏对开页）2 栏：列起点间距 colStep = (W + G) / 2，跨屏步长 = 2 * colStep = W + G
      elFlow.style.columnCount = '2';
      elFlow.style.columnWidth = 'auto';
      elFlow.style.columnGap = sm.gutter + 'px';
      txtState.step = w + sm.gutter;
    } else {
      elFlow.style.columnCount = 'auto';
      elFlow.style.columnWidth = w + 'px';
      elFlow.style.columnGap = '0px';
      txtState.step = w;
    }
    elFlow.classList.add('no-anim');
    // 强制重排
    void elFlow.offsetHeight;

    var sw = elFlow.scrollWidth;
    var pages;
    if (sm.active) {
      var colW = (w - sm.gutter) / 2;
      var nCols = Math.max(1, Math.round((sw - colW) / ((w + sm.gutter) / 2)) + 1);
      pages = Math.max(1, Math.ceil(nCols / 2));
    } else {
      pages = Math.max(1, Math.round(sw / w));
    }
    // 用最后一个字符实际所在页兜底校验总页数，避免边缘栏取整误差
    var lastOff = Math.max(0, txtState.chunkLen - 1);
    pages = Math.max(pages, findPageOfChar(lastOff) + 1);

    txtState.pages = pages;
    var page = findPageOfChar(charInChunk || 0);
    txtState.page = clamp(page, 0, txtState.pages - 1);
    elFlow.style.transform = 'translateX(' + (-txtState.page * txtState.step) + 'px)';
    requestAnimationFrame(function () {
      elFlow.classList.remove('no-anim');
    });
    updateTxtPercent();
    notifyViewChanged();
  }

  function findPageOfChar(offset) {
    var w = elClip.clientWidth;
    if (w <= 0) return 0;
    var step = txtState.step || w;
    var ps = elFlow.querySelectorAll('p');
    var flowRect = elFlow.getBoundingClientRect();
    for (var i = 0; i < ps.length; i++) {
      var p = ps[i];
      var base = parseInt(p.getAttribute('data-off') || '0', 10);
      var len = parseInt(p.getAttribute('data-len') || '0', 10);
      if (offset <= base + len) {
        var local = clamp(offset - base, 0, len);
        var node = p.firstChild;
        if (!node) {
          return Math.max(0, Math.floor((p.getBoundingClientRect().left - flowRect.left + 2) / step));
        }
        try {
          var range = document.createRange();
          range.setStart(node, Math.min(local, (node.nodeValue || '').length));
          range.setEnd(node, Math.min(local + 1, (node.nodeValue || '').length));
          var rect = range.getBoundingClientRect();
          var left = rect.left - flowRect.left;
          return Math.max(0, Math.floor((left + 2) / step));
        } catch (e) {
          return 0;
        }
      }
    }
    return 0;
  }

  function currentCharInChunk() {
    if (mode !== 'txt' || txtState.pages <= 0) return 0;
    var rect = elClip.getBoundingClientRect();
    if (rect.width <= 0) return 0;

    // caretRangeFromPoint 吃的是**视口坐标**。之前传的是 (page*w+4, 4)：
    // 既没算上 #txt-clip 的 pad-h / pad-v 偏移，又忘了当前页是靠 transform
    // 移到视口里的。结果永远取不到光标，只能走下面的比例估算，
    // 而估算值系统性偏早 → 每次重排、每次保存进度都会往回退一页。
    var x = rect.left + 3;
    var y = rect.top + 3;
    try {
      var range = document.caretRangeFromPoint(x, y);
      if (range && range.startContainer && range.startContainer.nodeType === 3) {
        var p = range.startContainer.parentElement;
        if (p && p.hasAttribute && p.hasAttribute('data-off')) {
          var base = parseInt(p.getAttribute('data-off'), 10);
          return base + range.startOffset;
        }
      }
    } catch (e) { /* ignore */ }

    // 回退：取当前页第一个可见段落的起始偏移。
    // 宁可回到段首，也不要用「按页比例」瞎估——那会稳定地退一页。
    var ps = elFlow.querySelectorAll('p');
    for (var i = 0; i < ps.length; i++) {
      var r = ps[i].getBoundingClientRect();
      if (r.width > 0 && r.right > rect.left + 1) {
        return parseInt(ps[i].getAttribute('data-off') || '0', 10);
      }
    }
    return 0;
  }

  function updateTxtPercent() {
    if (txtState.totalChars <= 0) {
      txtState.percent = 0;
      return;
    }
    var inChunk = txtState.pages > 0 ? (txtState.page / txtState.pages) * txtState.chunkLen : 0;
    var abs = txtState.chunkStart + inChunk;
    txtState.percent = clamp(abs / txtState.totalChars, 0, 1);
  }

  /* ========================= 翻页 ========================= */

  /** 等待 epubState.cfi 从 beforeCfi 变成新值（relocated 事件是异步派发的）。 */
  function waitCfiChanged(beforeCfi, timeoutMs) {
    return new Promise(function (resolve) {
      var t0 = Date.now();
      (function poll() {
        if (epubState.cfi && epubState.cfi !== beforeCfi) { resolve(true); return; }
        if (Date.now() - t0 >= timeoutMs) { resolve(false); return; }
        setTimeout(poll, 40);
      })();
    });
  }

  /**
   * EPUB 异步翻页：等 epub.js 真正翻完（含跨章加载 iframe）再 resolve。
   * 旧实现用固定 420ms 定时器判断「没翻动就手动跳下一个 spine」，
   * 跨章时新章节 iframe 还没加载完就被误判成章末，导致 TTS 读不完下一章。
   */
  function epubNextPageAsync() {
    return new Promise(function (resolve) {
      var r = epubState.rendition;
      var book = epubState.book;
      if (!r) { resolve(false); return; }
      var beforeCfi = epubState.cfi;
      var beforeIdx = epubState.spineIndex;
      var settled = false;
      function finish(ok) {
        if (settled) return;
        settled = true;
        resolve(!!ok);
      }
      function displaySpine(idx, timeoutMs) {
        return new Promise(function (res) {
          if (!book || !book.spine || idx < 0 || idx >= book.spine.length) { res(false); return; }
          var item = null;
          try { item = book.spine.get(idx); } catch (e) { item = null; }
          if (!item || !item.href) { res(false); return; }
          var p = null;
          try { p = r.display(item.href); } catch (e) { p = null; }
          Promise.resolve(p).then(function () {
            return waitCfiChanged(beforeCfi, timeoutMs || 2500);
          }).then(function (ok) { res(ok); }, function () { res(false); });
        });
      }

      var next = null;
      try { next = r.next(); } catch (e) { next = null; }
      Promise.resolve(next).then(function () {
        // reportLocation 在下一帧才派发 relocated，这里等 CFI 实际变化
        return waitCfiChanged(beforeCfi, 900);
      }).then(function (changed) {
        if (changed) { finish(true); return; }
        // epub.js 自己没翻动（章末或 scrollLeft 越界回弹）：手动跳到下一个 spine 项
        var nextIdx = (typeof beforeIdx === 'number' ? beforeIdx : -1) + 1;
        if (book && book.spine && nextIdx >= 0 && nextIdx < book.spine.length) {
          displaySpine(nextIdx, 2500).then(function (ok) {
            if (ok) { finish(true); return; }
            call('onEdge', 'end');
            finish(false);
          });
          return;
        }
        call('onEdge', 'end');
        finish(false);
      }, function () {
        call('onEdge', 'end');
        finish(false);
      });
    });
  }

  function nextPage() {
    if (mode === 'epub') {
      if (!epubState.rendition) return false;
      // 异步翻页，结果由 epubNextPageAsync 内部处理（含到书尾的 onEdge 提示）
      epubNextPageAsync();
      return true;
    }
    if (mode === 'txt') {
      if (txtState.page < txtState.pages - 1) {
        txtState.page++;
        slideTo(txtState.page);
        updateTxtPercent();
        reportProgress();
        return true;
      }
      if (txtState.chunkIndex < txtState.chunkCount - 1) {
        var ok = loadChunk(txtState.chunkIndex + 1, 0);
        if (ok) reportProgress(true);
        return ok;
      }
      call('onEdge', 'end');
      return false;
    }
    return false;
  }

  function prevPage() {
    if (mode === 'epub') {
      var r = epubState.rendition;
      var book = epubState.book;
      if (!r) return false;
      var before = epubState.cfi;
      var beforeIdx = epubState.spineIndex;
      try {
        r.prev();
      } catch (e) { /* ignore */ }
      clearTimeout(edgeTimer);
      edgeTimer = setTimeout(function () {
        if (epubState.cfi !== before) return;
        if (book && book.spine) {
          var prevIdx = (typeof beforeIdx === 'number' ? beforeIdx : 0) - 1;
          if (prevIdx >= 0 && prevIdx < book.spine.length) {
            var item = book.spine.get(prevIdx);
            if (item && item.href) {
              r.display(item.href);
              return;
            }
          }
        }
        call('onEdge', 'start');
      }, 420);
      return true;
    }
    if (mode === 'txt') {
      if (txtState.page > 0) {
        txtState.page--;
        slideTo(txtState.page);
        updateTxtPercent();
        reportProgress();
        return true;
      }
      if (txtState.chunkIndex > 0) {
        var idx = txtState.chunkIndex - 1;
        var raw = null;
        try {
          raw = Native.getTxtChunk(idx);
        } catch (e) { raw = null; }
        if (!raw) return false;
        var data = JSON.parse(raw);
        var endChar = (data.text || '').length;
        var ok = loadChunk(idx, endChar);
        if (ok) {
          txtState.page = txtState.pages - 1;
          slideTo(txtState.page);
          updateTxtPercent();
          reportProgress(true);
        }
        return ok;
      }
      call('onEdge', 'start');
      return false;
    }
    return false;
  }

  function slideTo(page) {
    var w = txtState.step || elClip.clientWidth;
    elFlow.style.transform = 'translateX(' + (-page * w) + 'px)';
    notifyViewChanged();
  }

  /* ========================= 进度 ========================= */

  function reportProgress(immediate) {
    clearTimeout(reportTimer);
    var fire = function () {
      call('onProgress', JSON.stringify(getProgressObject()));
    };
    if (immediate) fire();
    else reportTimer = setTimeout(fire, 320);
  }

  function getProgressObject() {
    if (mode === 'epub') {
      return {
        type: 'epub',
        cfi: epubState.cfi || '',
        percent: epubState.percent || 0,
        chapter: epubState.chapter || '',
        page: 0,
        pages: 0,
        updatedAt: Date.now()
      };
    }
    if (mode === 'txt') {
      return {
        type: 'txt',
        chunkIndex: txtState.chunkIndex,
        charInChunk: currentCharInChunk(),
        percent: txtState.percent || 0,
        chapter: txtState.chunkTitle || '',
        page: txtState.page + 1,
        pages: txtState.pages,
        updatedAt: Date.now()
      };
    }
    return { type: 'none', percent: 0, updatedAt: Date.now() };
  }

  function getProgress() {
    return JSON.stringify(getProgressObject());
  }

  /* ========================= 朗读定位（锚点） ========================= */

  var SKIP_TAGS = {
    IMG: 1, SVG: 1, SCRIPT: 1, STYLE: 1, AUDIO: 1, VIDEO: 1, NOSCRIPT: 1,
    HEAD: 1, LINK: 1, META: 1, TITLE: 1, IFRAME: 1, CANVAS: 1, OBJECT: 1, EMBED: 1
  };

  function cleanBlockText(s) {
    return (s || '').replace(/\u200b/g, '').replace(/\s+/g, ' ').trim();
  }

  /** 元素自身是否直接包含可见文字。 */
  function isLeafTextBlock(el) {
    for (var n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3 && /\S/.test(n.nodeValue || '')) return true;
    }
    return false;
  }

  function hasLeafBlockDescendant(el) {
    var kids = el.children;
    if (!kids) return false;
    for (var i = 0; i < kids.length; i++) {
      var c = kids[i];
      var tag = (c.tagName || '').toUpperCase();
      if (SKIP_TAGS[tag]) continue;
      if (isLeafTextBlock(c)) return true;
      if (hasLeafBlockDescendant(c)) return true;
    }
    return false;
  }

  /**
   * 朗读文本源与屏幕解耦：
   *  - 每章按「自然段」切成若干朗读单元（unit），每个单元带一个稳定的锚点
   *    （EPUB 用段落起始处的 CFI，TXT 用 chunk 索引 + 字符偏移）；
   *  - 朗读进度只跟单元走；屏幕由 ensureAnchorVisible 做绝对定位（幂等、可前可后）；
   *  - 用户手动翻页只改屏幕，不影响朗读位置。
   */

  var CONTAINER_TAGS = {
    DIV: 1, SECTION: 1, ARTICLE: 1, BLOCKQUOTE: 1, UL: 1, OL: 1, LI: 1,
    TABLE: 1, TR: 1, TD: 1, TH: 1, P: 1, H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1,
    DL: 1, DT: 1, DD: 1, FIGURE: 1, FIGCAPTION: 1, ASIDE: 1, HEADER: 1,
    FOOTER: 1, MAIN: 1, NAV: 1, PRE: 1
  };

  var BLOCK_TAGS = {
    P: 1, H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1, LI: 1,
    BLOCKQUOTE: 1, TD: 1, TH: 1, DT: 1, DD: 1, PRE: 1, FIGCAPTION: 1
  };

  var epubUnitsCache = {};
  var speakingEl = null;
  var SPEAK_COLOR = '#e0432b'; // 朗读中的段落文字变红

  function notifyViewChanged() {
    call('onViewChanged');
  }

  function hasContainerDescendant(el) {
    var kids = el.children;
    if (!kids) return false;
    for (var i = 0; i < kids.length; i++) {
      var c = kids[i];
      var tag = (c.tagName || '').toUpperCase();
      if (SKIP_TAGS[tag]) continue;
      if (CONTAINER_TAGS[tag]) return true;
      if (hasContainerDescendant(c)) return true;
    }
    return false;
  }

  /** 按文档顺序收集自然段：{ el, text }。行内标签（span/em/a…）不拆段。 */
  function collectTextBlocks(parent, out) {
    var kids = parent.childNodes;
    for (var i = 0; i < kids.length; i++) {
      var n = kids[i];
      if (n.nodeType !== 1) continue;
      var tag = (n.tagName || '').toUpperCase();
      if (SKIP_TAGS[tag]) continue;
      if (CONTAINER_TAGS[tag] && hasContainerDescendant(n)) {
        collectTextBlocks(n, out);
        continue;
      }
      var t = cleanBlockText(n.textContent || '');
      if (t) out.push({ el: n, text: t });
    }
  }

  /** 从 CFI 起点节点回溯到它所属的段落块元素。 */
  function blockElementOf(node) {
    var el = node && node.nodeType === 3 ? node.parentElement : node;
    if (!el || el.nodeType !== 1) return null;
    var cur = el;
    var leaf = null;
    while (cur && cur.nodeType === 1) {
      var tag = (cur.tagName || '').toUpperCase();
      if (tag === 'BODY' || tag === 'HTML') break;
      if (BLOCK_TAGS[tag]) return cur;
      if (!leaf && isLeafTextBlock(cur)) leaf = cur;
      cur = cur.parentElement;
    }
    return leaf || el;
  }

  /* ---------- 锚点可见性 / 绝对导航 ---------- */

  /**
   * EPUB 当前页几何信息：可见 iframe 文档 + 相对 iframe 的可见横向窗口。
   * epub.js 默认管理器把整章排版在一个超宽 iframe 里，靠外层容器横向滚动分页。
   */
  function epubViewWindow() {
    var title = epubState.chapter || '';
    var r = epubState.rendition;
    var mgr = r && r.manager;
    var view = null;
    try {
      if (mgr && typeof mgr.visible === 'function') {
        var vis = mgr.visible();
        if (vis && vis.length) view = vis[0];
      }
    } catch (e) { view = null; }
    if (!view) {
      try {
        var views = mgr && mgr.views;
        var arr = views && (views._views || views);
        if (arr && arr.length) {
          for (var i = 0; i < arr.length; i++) {
            if (arr[i] && arr[i].displayed) { view = arr[i]; break; }
          }
        }
      } catch (e) { /* ignore */ }
    }
    var doc = view && view.contents && view.contents.document;
    var iframeRect = null;
    try { iframeRect = view && view.iframe && view.iframe.getBoundingClientRect(); } catch (e) {}
    var stageRect = elEpub ? elEpub.getBoundingClientRect() : null;
    if (doc && iframeRect && stageRect && iframeRect.width > 0 && stageRect.width > 0) {
      var body = doc.body || doc.documentElement;
      if (body) {
        // iframe 视口坐标 = 主文档坐标 - iframe 左上角
        var visLeft = stageRect.left - iframeRect.left;
        var visRight = stageRect.right - iframeRect.left;
        return { doc: doc, root: body, visLeft: visLeft, visRight: visRight, title: title };
      }
    }
    return { doc: doc, root: null, visLeft: 0, visRight: 0, title: title };
  }

  /** 解析 EPUB 锚点：返回段落块元素、段落起点字符矩形、当前可见窗口。 */
  function epubAnchorInfo(anchor) {
    if (!anchor || anchor.t !== 'epub') return null;
    if (anchor.s !== epubState.spineIndex) return null;
    var r = epubState.rendition;
    if (!r) return null;
    var range = null;
    try { range = r.getRange(anchor.cfi); } catch (e) { range = null; }
    if (!range || !range.startContainer) return null;
    var win = epubViewWindow();
    if (!win || !win.root) return null;
    var block = blockElementOf(range.startContainer);
    if (!block || block.ownerDocument !== win.doc) return null;
    var rect = null;
    try {
      var sc = range.startContainer;
      var so = range.startOffset || 0;
      if (sc.nodeType === 3) {
        var len = (sc.nodeValue || '').length;
        var a = Math.min(Math.max(so, 0), Math.max(0, len - 1));
        var b = Math.min(len, a + 1);
        var rr = sc.ownerDocument.createRange();
        rr.setStart(sc, a);
        rr.setEnd(sc, b);
        rect = rr.getBoundingClientRect();
      }
    } catch (e) { rect = null; }
    if (!rect || (rect.width <= 0 && rect.height <= 0)) {
      try { rect = block.getBoundingClientRect(); } catch (e2) { rect = null; }
    }
    if (!rect) return null;
    return { el: block, rect: rect, win: win };
  }

  function isAnchorVisible(anchor) {
    if (!anchor) return false;
    try {
      if (anchor.t === 'epub') {
        var info = epubAnchorInfo(anchor);
        if (!info) return false;
        return info.rect.right > info.win.visLeft + 0.5 && info.rect.left < info.win.visRight - 0.5;
      }
      if (anchor.t === 'txt') {
        if (anchor.c !== txtState.chunkIndex) return false;
        return findPageOfChar(anchor.o || 0) === txtState.page;
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  function txtEnsureAnchorVisible(anchor) {
    var ci = clamp(anchor.c, 0, Math.max(0, txtState.chunkCount - 1));
    if (ci !== txtState.chunkIndex) {
      return !!loadChunk(ci, Math.max(0, anchor.o || 0));
    }
    var pg = findPageOfChar(anchor.o || 0);
    if (pg === txtState.page) return true;
    txtState.page = clamp(pg, 0, Math.max(0, txtState.pages - 1));
    try { elFlow.classList.add('no-anim'); } catch (e) { /* ignore */ }
    slideTo(txtState.page);
    updateTxtPercent();
    reportProgress();
    requestAnimationFrame(function () {
      try { elFlow.classList.remove('no-anim'); } catch (e) { /* ignore */ }
    });
    return true;
  }

  function epubEnsureAnchorVisible(anchor) {
    return new Promise(function (resolve) {
      if (isAnchorVisible(anchor)) { resolve(true); return; }
      var r = epubState.rendition;
      var book = epubState.book;
      if (!r || !anchor || !anchor.cfi) { resolve(false); return; }
      var done = false;
      function finish(ok) {
        if (done) return;
        done = true;
        if (!ok) {
          jlog('epubEnsureAnchorVisible failed s=' + anchor.s + ' spine=' + epubState.spineIndex + ' cfi=' + anchor.cfi);
        }
        resolve(!!ok);
      }

      // 在当前已渲染的章节里按几何滚到锚点所在页。
      // 不用 rendition.display(cfi)：epub.js 对「已渲染章节内的 CFI」用的是相对滚动，
      // 滚动基准算错时会落到错误页；这里直接按可见窗口宽度算出目标页偏移。
      function scrollToAnchor() {
        var info = epubAnchorInfo(anchor);
        if (!info) return false;
        var w = info.win.visRight - info.win.visLeft;
        if (!(w > 0)) return false;
        var page = Math.floor((info.rect.left + 1) / w);
        var delta = page * w - info.win.visLeft;
        if (Math.abs(delta) > 1) {
          var mgr = r.manager;
          var container = mgr && mgr.container;
          if (container) container.scrollLeft = container.scrollLeft + delta;
        }
        return true;
      }

      function pollVisible(t0, maxMs) {
        if (isAnchorVisible(anchor)) { finish(true); return; }
        if (Date.now() - t0 > maxMs) { finish(false); return; }
        setTimeout(function () { pollVisible(t0, maxMs); }, 60);
      }

      if (anchor.s === epubState.spineIndex && epubAnchorInfo(anchor)) {
        scrollToAnchor();
        pollVisible(Date.now(), 2500);
        return;
      }

      // 跨章：先让 epub.js 加载目标章节（从章首开始），再按几何滚到锚点所在页
      var section = null;
      try { section = book && book.spine ? book.spine.get(anchor.s) : null; } catch (e) { section = null; }
      if (!section || !section.href) { resolve(false); return; }
      var p = null;
      try { p = r.display(section.href); } catch (e) { p = null; }
      Promise.resolve(p).then(function () {
        var t0 = Date.now();
        (function waitChapter() {
          if (epubState.spineIndex === anchor.s && epubAnchorInfo(anchor)) {
            scrollToAnchor();
            pollVisible(Date.now(), 3000);
            return;
          }
          if (Date.now() - t0 > 8000) { finish(false); return; }
          setTimeout(waitChapter, 60);
        })();
      }, function () { finish(false); });
    });
  }

  /** 绝对定位到锚点：已在当前页则立即成功；跨章/跨页时导航并等待落位。 */
  function ensureAnchorVisible(id, anchorJson) {
    var anchor = null;
    try { anchor = typeof anchorJson === 'string' ? JSON.parse(anchorJson) : anchorJson; } catch (e) { anchor = null; }
    function reply(ok) {
      call('onAnchorShown', JSON.stringify({ id: id, ok: !!ok }));
    }
    if (!anchor) { reply(false); return; }
    if (isAnchorVisible(anchor)) { reply(true); return; }
    if (anchor.t === 'epub') {
      epubEnsureAnchorVisible(anchor).then(reply, function () { reply(false); });
      return;
    }
    if (anchor.t === 'txt') {
      var ok = false;
      try { ok = txtEnsureAnchorVisible(anchor); } catch (e) { ok = false; }
      reply(ok);
      return;
    }
    reply(false);
  }

  function requestIsAnchorVisible(id, anchorJson) {
    var anchor = null;
    try { anchor = typeof anchorJson === 'string' ? JSON.parse(anchorJson) : anchorJson; } catch (e) { anchor = null; }
    call('onAnchorShown', JSON.stringify({ id: id, ok: isAnchorVisible(anchor) }));
  }

  /* ---------- 章节朗读单元 ---------- */

  function firstTextNode(el) {
    for (var n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3 && /\S/.test(n.nodeValue || '')) return n;
      if (n.nodeType === 1) {
        var d = firstTextNode(n);
        if (d) return d;
      }
    }
    return null;
  }

  function buildEpubUnitsFromDoc(doc, section, ci) {
    var root = doc && (doc.body || doc.documentElement);
    var blocks = [];
    if (root) {
      try { collectTextBlocks(root, blocks); } catch (e) { blocks = []; }
    }
    var units = [];
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      var cfi = '';
      try {
        var tn = firstTextNode(b.el);
        var range = doc.createRange();
        if (tn) {
          range.setStart(tn, 0);
          range.setEnd(tn, 0);
        } else {
          range.setStart(b.el, 0);
          range.setEnd(b.el, 0);
        }
        cfi = section.cfiFromRange(range);
      } catch (e) { cfi = ''; }
      if (!cfi) continue;
      units.push({
        text: b.text,
        anchor: JSON.stringify({ t: 'epub', s: ci, cfi: cfi })
      });
    }
    return units;
  }

  function epubSectionTitle(section) {
    try { return chapterOfHref(section && section.href) || ''; } catch (e) { return ''; }
  }

  /** 不经过渲染，直接读取某一章 XHTML 的文档。 */
  function loadEpubSectionDoc(book, section) {
    return new Promise(function (resolve, reject) {
      var req = book && typeof book.load === 'function' ? book.load.bind(book) : null;
      var p = null;
      try {
        p = req ? req(section.url) : section.load();
      } catch (e) { reject(e); return; }
      Promise.resolve(p).then(function (res) {
        var doc = null;
        if (res && res.nodeType === 9) doc = res;
        else if (res && res.ownerDocument) doc = res.ownerDocument;
        else if (section.document) doc = section.document;
        resolve(doc || res);
      }, reject);
    });
  }

  function loadEpubUnits(ci, cb) {
    if (epubUnitsCache[ci]) { cb(epubUnitsCache[ci], null); return; }
    var book = epubState.book;
    if (!book || !book.spine) { cb(null, 'error'); return; }
    var spine = book.spine;
    if (!(ci >= 0)) { cb(null, 'error'); return; }
    if (ci >= spine.length) { cb(null, 'end'); return; }
    var section = null;
    try { section = spine.get(ci); } catch (e) { section = null; }
    if (!section) { cb(null, 'error'); return; }
    loadEpubSectionDoc(book, section).then(function (doc) {
      var entry = null;
      try {
        entry = { title: epubSectionTitle(section), units: buildEpubUnitsFromDoc(doc, section, ci) };
      } catch (e) {
        jlog('buildEpubUnits failed ci=' + ci + ' err=' + e);
        cb(null, 'parse_failed');
        return;
      }
      epubUnitsCache[ci] = entry;
      cb(entry, null);
    }, function (err) {
      jlog('loadEpubSectionDoc failed ci=' + ci + ' href=' + (section && section.href) + ' err=' + err);
      cb(null, 'load_failed');
    });
  }

  function txtChunkUnits(ci) {
    var raw = null;
    try { raw = Native && Native.getTxtChunk ? Native.getTxtChunk(ci) : null; } catch (e) { raw = null; }
    if (!raw) return null;
    var data = null;
    try { data = JSON.parse(raw); } catch (e) { return null; }
    var text = data.text || '';
    var parts = text.split(/\r?\n/);
    var off = 0;
    var units = [];
    for (var i = 0; i < parts.length; i++) {
      var t = parts[i];
      var clean = t.replace(/\s+/g, ' ').trim();
      if (clean) {
        units.push({
          text: clean,
          anchor: JSON.stringify({ t: 'txt', c: ci, o: off, n: t.length })
        });
      }
      off += t.length + 1;
    }
    return { title: data.chapterTitle || '', units: units };
  }

  function requestChapterUnits(id, chapterIndex) {
    var ci = Number(chapterIndex);
    function reply(obj, reason) {
      call('onChapterUnits', JSON.stringify({
        id: id,
        ok: !!obj,
        // end=true 只在确定是书尾（spine 越界）时给出；加载异常/解析异常统一 ok=false 且 end=false，
        // 让原生侧重试或报错，而不是把一次临时失败当成全书结束静默停住。
        end: reason === 'end',
        error: obj ? '' : (reason || 'error'),
        chapterIndex: ci,
        title: obj ? (obj.title || '') : '',
        units: obj ? (obj.units || []) : []
      }));
    }
    try {
      if (mode === 'epub') {
        if (!epubState.book || !epubState.book.spine) { reply(null, 'engine_unavailable'); return; }
        if (!(ci >= 0)) { reply(null, 'bad_index'); return; }
        if (ci >= epubState.book.spine.length) { reply(null, 'end'); return; }
        loadEpubUnits(ci, function (entry, err) {
          if (!entry) {
            jlog('requestChapterUnits ci=' + ci + ' failed: ' + err);
            reply(null, err === 'end' ? 'end' : (err || 'error'));
            return;
          }
          reply(entry, null);
        });
        return;
      }
      if (mode === 'txt') {
        if (!(ci >= 0)) { reply(null, 'bad_index'); return; }
        if (ci >= txtState.chunkCount) { reply(null, 'end'); return; }
        var u = txtChunkUnits(ci);
        if (!u) { reply(null, 'chunk_failed'); return; }
        reply(u, null);
        return;
      }
    } catch (e) {
      jlog('requestChapterUnits exception: ' + e);
    }
    reply(null, 'engine_unavailable');
  }

  function epubFirstVisibleUnit(units) {
    var win = epubViewWindow();
    var r = epubState.rendition;
    if (!units || !units.length) return 0;
    if (win && win.root && r) {
      var fallback = -1;
      for (var i = 0; i < units.length; i++) {
        var a = null;
        try { a = JSON.parse(units[i].anchor); } catch (e) { a = null; }
        if (!a) continue;
        var range = null;
        try { range = r.getRange(a.cfi); } catch (e) { range = null; }
        if (!range || !range.startContainer) continue;
        var block = blockElementOf(range.startContainer);
        if (!block || block.ownerDocument !== win.doc) continue;
        var rect = null;
        try { rect = block.getBoundingClientRect(); } catch (e) { rect = null; }
        if (!rect || (rect.width <= 0 && rect.height <= 0)) continue;
        if (rect.right > win.visLeft + 0.5 && rect.left < win.visRight - 0.5) return i;
        if (fallback < 0 && rect.left >= win.visRight - 0.5) fallback = i;
      }
      if (fallback >= 0) return fallback;
    }
    return 0;
  }

  function txtFirstVisibleUnit(units) {
    if (!units || !units.length) return 0;
    var page = txtState.page;
    for (var i = 0; i < units.length; i++) {
      var a = null;
      try { a = JSON.parse(units[i].anchor); } catch (e) { a = null; }
      if (!a) continue;
      var startPage = findPageOfChar(a.o || 0);
      var endPage = findPageOfChar((a.o || 0) + Math.max(0, (a.n || 1) - 1));
      if (startPage <= page && page <= endPage) return i;
      if (startPage > page) return i;
    }
    return units.length - 1;
  }

  /** 当前屏幕位置对应的朗读起点（本章第几段）。 */
  function requestViewStart(id) {
    function reply(obj) {
      if (!obj) {
        call('onViewStart', JSON.stringify({ id: id, ok: false }));
        return;
      }
      call('onViewStart', JSON.stringify({
        id: id, ok: true,
        chapterIndex: obj.chapterIndex,
        unitIndex: obj.unitIndex,
        title: obj.title || ''
      }));
    }
    try {
      if (mode === 'epub') {
        var ci = epubState.spineIndex;
        if (!(ci >= 0)) { reply(null); return; }
        loadEpubUnits(ci, function (entry) {
          if (!entry) { reply(null); return; }
          reply({ chapterIndex: ci, unitIndex: epubFirstVisibleUnit(entry.units), title: entry.title });
        });
        return;
      }
      if (mode === 'txt') {
        var ci2 = txtState.chunkIndex;
        if (!(ci2 >= 0)) { reply(null); return; }
        var entry2 = txtChunkUnits(ci2);
        if (!entry2) { reply(null); return; }
        reply({ chapterIndex: ci2, unitIndex: txtFirstVisibleUnit(entry2.units), title: entry2.title });
        return;
      }
    } catch (e) { /* ignore */ }
    reply(null);
  }

  /* ---------- 朗读高亮（按锚点定位段落节点） ---------- */

  function clearSpeakingAnchor() {
    if (speakingEl && speakingEl.style) {
      speakingEl.style.color = speakingEl.__speakPrevColor || '';
      speakingEl.style.fontWeight = speakingEl.__speakPrevWeight || '';
      try { delete speakingEl.__speakPrevColor; delete speakingEl.__speakPrevWeight; } catch (e) { /* ignore */ }
    }
    speakingEl = null;
  }

  /** 把当前朗读段落变红；同一段落被切成多句朗读时保持整段红字。 */
  function setSpeakingAnchor(anchorJson, text) {
    var anchor = null;
    try { anchor = typeof anchorJson === 'string' ? JSON.parse(anchorJson) : anchorJson; } catch (e) { anchor = null; }
    var el = null;
    if (anchor && anchor.t === 'epub') {
      var info = epubAnchorInfo(anchor);
      el = info ? info.el : null;
    } else if (anchor && anchor.t === 'txt') {
      if (anchor.c === txtState.chunkIndex && elFlow) {
        try { el = elFlow.querySelector('p[data-off="' + anchor.o + '"]'); } catch (e) { el = null; }
      }
    }
    if (!el || !el.style) { clearSpeakingAnchor(); return; }
    if (el === speakingEl) return;
    clearSpeakingAnchor();
    speakingEl = el;
    el.__speakPrevColor = el.style.color;
    el.__speakPrevWeight = el.style.fontWeight;
    el.style.color = SPEAK_COLOR;
    el.style.fontWeight = '600';
  }

  function emitReady() {
    var p = getProgressObject();
    call('onReady', JSON.stringify({
      type: mode,
      chapter: p.chapter,
      page: p.page,
      pages: p.pages,
      percent: p.percent
    }));
  }

  /* ========================= 跳转 ========================= */

  function goTo(target) {
    var t = target;
    if (typeof t === 'string') {
      try {
        t = JSON.parse(t);
      } catch (e) {
        return false;
      }
    }
    if (!t) return false;

    if (mode === 'epub' && t.cfi) {
      if (epubState.rendition) epubState.rendition.display(t.cfi);
      return true;
    }
    if (mode === 'txt') {
      var ci = typeof t.chunkIndex === 'number' ? t.chunkIndex : 0;
      var cc = typeof t.charInChunk === 'number' ? t.charInChunk : 0;
      var ok = loadChunk(clamp(ci, 0, txtState.chunkCount - 1), cc);
      if (ok) reportProgress(true);
      return ok;
    }
    return false;
  }

  function goToPercent(pct) {
    var p = clamp(Number(pct) || 0, 0, 1);
    if (mode === 'epub') {
      if (epubState.book && epubState.locationsReady) {
        var cfi = epubState.book.locations.cfiFromPercentage(p);
        if (cfi) epubState.rendition.display(cfi);
        return;
      }
      var spine = epubState.book && epubState.book.spine;
      if (spine && spine.length) {
        var idx = Math.floor(p * spine.length);
        var item = spine.get(idx);
        if (item) epubState.rendition.display(item.href);
      }
      return;
    }
    if (mode === 'txt' && txtState.totalChars > 0) {
      var target = Math.floor(p * txtState.totalChars);
      var guess = Math.floor(p * txtState.chunkCount);
      // 从估算块附近二分查找目标块
      var idx = clamp(guess, 0, txtState.chunkCount - 1);
      for (var i = idx; i < txtState.chunkCount; i++) {
        var d = chunkInfo(i);
        if (d && target < d.charStart + (d.text ? d.text.length : 0)) {
          loadChunk(i, Math.max(0, target - d.charStart));
          return;
        }
      }
      loadChunk(txtState.chunkCount - 1, 0);
    }
  }

  function chunkInfo(i) {
    try {
      var raw = Native.getTxtChunk(i);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  /* ========================= 目录跳转 ========================= */

  function goToHref(href) {
    if (mode === 'epub' && epubState.rendition && href) {
      epubState.rendition.display(href);
    }
  }

  function getToc() {
    return JSON.stringify(epubState.toc || []);
  }

  /* ========================= 手势 ========================= */

  var touchStartX = 0, touchStartY = 0, touchTime = 0, swiping = false;

  function bindGestures() {
    var layer = elTap;
    layer.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 1) return;
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
      touchTime = Date.now();
      swiping = false;
    }, { passive: true });

    layer.addEventListener('touchmove', function (e) {
      if (e.touches.length !== 1) return;
      var dx = e.touches[0].clientX - touchStartX;
      var dy = e.touches[0].clientY - touchStartY;
      if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.4) swiping = true;
    }, { passive: true });

    layer.addEventListener('touchend', function (e) {
      var t = e.changedTouches[0];
      if (!t) return;
      var dx = t.clientX - touchStartX;
      var dy = t.clientY - touchStartY;
      var dt = Date.now() - touchTime;

      if (Math.abs(dx) > 46 && Math.abs(dx) > Math.abs(dy) * 1.2 && dt < 700) {
        if (dx < 0) nextPage();
        else prevPage();
        return;
      }
      if (swiping) return;
      if (Math.abs(dx) > 12 || Math.abs(dy) > 12) return;
      if (dt > 600) return;

      var w = window.innerWidth;
      var r = t.clientX / w;
      if (r < 0.3) call('onTap', 'left');
      else if (r > 0.7) call('onTap', 'right');
      else call('onTap', 'center');
    }, { passive: true });

    layer.addEventListener('click', function (e) {
      // 兜底：某些 WebView 不派发 touchend
      if (e.__handled) return;
    });
  }

  /* ========================= 生命周期 ========================= */

  function onResize() {
    var prevSpread = isSpreadLayout();
    applyLayoutVars();
    if (mode === 'txt') {
      var keep = currentCharInChunk();
      layoutTxt(keep);
    } else if (mode === 'epub' && epubState.rendition) {
      if (prevSpread !== epubState.renderedSpread || currentSpreadGap() !== epubState.renderedGap) {
        rebuildEpubForLayout();
      } else {
        try {
          epubState.rendition.resize(elEpub.clientWidth, elEpub.clientHeight);
        } catch (e) { /* ignore */ }
      }
    }
  }

  function init(settingsJson) {
    if (inited) {
      if (settingsJson) applyStyle(settingsJson);
      return;
    }
    inited = true;

    elEpub = document.getElementById('epub-stage');
    elTxt = document.getElementById('txt-stage');
    elClip = document.getElementById('txt-clip');
    elFlow = document.getElementById('txt-flow');
    elTap = document.getElementById('tap-layer');
    elLoading = document.getElementById('loading');
    elToast = document.getElementById('toast');

    var s = null;
    try {
      s = settingsJson ? (typeof settingsJson === 'string' ? JSON.parse(settingsJson) : settingsJson) : null;
    } catch (e) { s = null; }
    if (s) {
      for (var k in s) {
        if (Object.prototype.hasOwnProperty.call(s, k) && s[k] !== null && s[k] !== undefined) S[k] = s[k];
      }
    }
    applyStyle();
    bindGestures();

    var rt = null;
    window.addEventListener('resize', function () {
      clearTimeout(rt);
      rt = setTimeout(onResize, 160);
    });
    window.addEventListener('orientationchange', function () {
      setTimeout(onResize, 320);
    });

    call('onEngineReady');
  }

  /** 任何入口被调用前都保证 DOM 引用与手势已就绪 */
  function ensureInit() {
    if (!inited) init(null);
  }

  window.InkReader = {
    init: init,
    openEpub: openEpub,
    openTxt: openTxt,
    applyStyle: applyStyle,
    nextPage: nextPage,
    prevPage: prevPage,
    goTo: goTo,
    goToPercent: goToPercent,
    goToHref: goToHref,
    getProgress: getProgress,
    requestViewStart: requestViewStart,
    requestChapterUnits: requestChapterUnits,
    ensureAnchorVisible: ensureAnchorVisible,
    requestIsAnchorVisible: requestIsAnchorVisible,
    setSpeakingAnchor: setSpeakingAnchor,
    clearSpeakingAnchor: clearSpeakingAnchor,
    getToc: getToc,
    toast: toast
  };

  // 自动启动：之前只把 init 挂在 window.InkReader 上却从未调用，
  // 导致 openEpub 里 elEpub 为 undefined 直接抛错，界面永远停在加载态。
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      init(null);
    });
  } else {
    init(null);
  }
})();

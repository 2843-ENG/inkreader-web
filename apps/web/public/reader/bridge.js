/*
 * InkReader Web 桥接层：替代 Android 端的 window.InkNative。
 * 通过 postMessage 与外层 React 页面通信，保持 reader.js 零改动运行。
 */
(function () {
  'use strict';

  var ORIGIN = window.location.origin;

  // TXT 全文与块元数据（由外层 React 通过 message 传入），按需同步切片，模拟 Android TxtStore
  var txtText = '';
  var txtChunksMeta = [];
  var txtChunkCache = {};

  function emit(type, payload) {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ source: 'ink-reader', type: type, payload: payload }, ORIGIN);
    }
  }

  function setTxtData(data) {
    txtText = (data && data.text) || '';
    txtChunksMeta = (data && data.chunks) || [];
    txtChunkCache = {};
  }

  window.InkNative = {
    onEngineReady: function () {
      emit('onEngineReady');
      tryOpen();
    },
    onReady: function (json) { emit('onReady', json); },
    onProgress: function (json) { emit('onProgress', json); },
    onToc: function (json) { emit('onToc', json); },
    onChapter: function (title) { emit('onChapter', title); },
    onMeta: function (json) { emit('onMeta', json); },
    onTap: function (zone) { emit('onTap', zone); },
    onEdge: function (where) { emit('onEdge', where); },
    onError: function (msg) { emit('onError', msg); },
    onViewChanged: function () { emit('onViewChanged'); },
    onChapterUnits: function (json) { emit('onChapterUnits', json); },
    onViewStart: function (json) { emit('onViewStart', json); },
    onAnchorShown: function (json) { emit('onAnchorShown', json); },
    log: function (msg) { /* 调试日志，如需排查可在此打开 */ },
    getTxtChunk: function (index) {
      if (Object.prototype.hasOwnProperty.call(txtChunkCache, index)) {
        return txtChunkCache[index];
      }
      var c = txtChunksMeta[index];
      if (!c) return null;
      var text = c.charEnd > c.charStart ? txtText.substring(c.charStart, c.charEnd) : '';
      var obj = {
        text: text,
        charStart: c.charStart,
        charEnd: c.charEnd,
        chapterIndex: c.chapterIndex,
        chapterTitle: c.chapterTitle,
        heading: c.heading,
        index: index
      };
      var json = JSON.stringify(obj);
      txtChunkCache[index] = json;
      return json;
    }
  };

  var pendingOpen = null;
  var engineReady = false;

  function tryOpen() {
    if (!pendingOpen || !window.InkReader) return false;
    var req = pendingOpen;
    pendingOpen = null;
    engineReady = true;
    if (req.settingsJson) {
      window.InkReader.applyStyle(req.settingsJson);
    }
    if (req.format === 'epub') {
      window.InkReader.openEpub(req.fileUrl, req.locator || null);
    } else {
      setTxtData(req.txtData || { text: '', chunks: [] });
      var meta = JSON.stringify({
        bookId: req.bookId,
        title: (req.txtData && req.txtData.title) || '',
        totalChars: (req.txtData && req.txtData.totalChars) || 0,
        chunkCount: (req.txtData && req.txtData.chunkCount) || 0
      });
      window.InkReader.openTxt(meta, req.locator || null);
    }
    return true;
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window.parent || event.origin !== ORIGIN) return;
    var msg = event.data || {};
    if (msg.target !== 'ink-reader') return;

    if (msg.type === 'open') {
      pendingOpen = msg.payload;
      tryOpen();
    } else if (msg.type === 'cmd') {
      var fn = msg.action;
      var R = window.InkReader;
      if (!R || typeof R[fn] !== 'function') return;
      if (msg.args && msg.args.length) R[fn].apply(R, msg.args);
      else R[fn]();
    }
  });

  // 桌面端鼠标点击翻页（reader.js 原生只处理了触摸事件）
  // 手机端一次点按：reader.js 在 touchend 中已处理并派发 onTap，而菜单弹出后会立刻出现遮罩，
  // 浏览器随后合成的鼠标 click 可能落到 iframe 内的点击层，也可能直接落到新出现的遮罩上。
  // 因此这里从源头拦截：对判定为「点按」的 touchend 调用 preventDefault() 阻止合成 click；
  // 并保留 click 侧的兜底过滤，双保险。
  var lastTouchTime = 0;
  var touchStartX = 0;
  var touchStartY = 0;
  var touchStartAt = 0;
  var touchSwiping = false;
  var touchMulti = false;

  window.addEventListener('touchstart', function (e) {
    lastTouchTime = Date.now();
    if (e.touches.length !== 1) {
      touchMulti = true;
      return;
    }
    touchMulti = false;
    touchStartX = e.touches[0].clientX;
    touchStartY = e.touches[0].clientY;
    touchStartAt = Date.now();
    touchSwiping = false;
  }, { capture: true, passive: true });

  window.addEventListener('touchmove', function (e) {
    lastTouchTime = Date.now();
    if (e.touches.length !== 1) return;
    var dx = e.touches[0].clientX - touchStartX;
    var dy = e.touches[0].clientY - touchStartY;
    if (Math.abs(dx) > 12 || Math.abs(dy) > 12) touchSwiping = true;
  }, { capture: true, passive: true });

  window.addEventListener('touchend', function () {
    lastTouchTime = Date.now();
  }, { capture: true, passive: true });

  window.addEventListener('touchcancel', function () {
    lastTouchTime = Date.now();
    touchMulti = true;
  }, { capture: true, passive: true });

  function bindTouchAndMouse() {
    var layer = document.getElementById('tap-layer');
    if (!layer) return;

    // 非 passive 监听：判定为有效点按时取消默认行为，彻底阻止浏览器合成 click
    layer.addEventListener('touchend', function (e) {
      if (touchMulti || e.touches.length > 0) return;
      var t = e.changedTouches[0];
      if (!t) return;
      var dx = Math.abs(t.clientX - touchStartX);
      var dy = Math.abs(t.clientY - touchStartY);
      var dt = Date.now() - touchStartAt;
      if (touchSwiping || dx > 12 || dy > 12 || dt > 600) return;
      e.preventDefault();
    }, { passive: false });

    layer.addEventListener('click', function (e) {
      var now = Date.now();
      // 近期发生过触摸的 click 属于触摸合成事件，已由 touchend 处理，直接忽略
      if (now - lastTouchTime < 700) return;
      if (e.sourceCapabilities && e.sourceCapabilities.firesTouchEvents) return;
      var t = e.target;
      while (t && t !== layer && !(t.getAttribute && t.getAttribute('data-zone'))) {
        t = t.parentElement;
      }
      var zone = t && t.getAttribute ? t.getAttribute('data-zone') : 'center';
      emit('onTap', zone || 'center');
    });
  }

  // 键盘翻页
  window.addEventListener('keydown', function (e) {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
    var keys = ['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', ' ', 'Escape', 'Home', 'End'];
    if (keys.indexOf(e.key) >= 0) {
      e.preventDefault();
      emit('key', { key: e.key, at: Date.now() });
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      bindTouchAndMouse();
      // reader.js 在同帧 DOMContentLoaded 里已先执行 init() 并触发 onEngineReady
    });
  } else {
    bindTouchAndMouse();
  }

  // 如果 bridge 在 DOMContentLoaded 之后加载，手动确认一次引擎状态
  setTimeout(function () {
    if (!engineReady && window.InkReader) {
      // 若 reader.js 已 init 过且未派发事件（bridge 后加载），主动触发 tryOpen
      tryOpen();
    }
  }, 50);
})();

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
  function bindMouse() {
    var layer = document.getElementById('tap-layer');
    if (!layer) return;
    layer.addEventListener('click', function (e) {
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
      bindMouse();
      // reader.js 在同帧 DOMContentLoaded 里已先执行 init() 并触发 onEngineReady
    });
  } else {
    bindMouse();
  }

  // 如果 bridge 在 DOMContentLoaded 之后加载，手动确认一次引擎状态
  setTimeout(function () {
    if (!engineReady && window.InkReader) {
      // 若 reader.js 已 init 过且未派发事件（bridge 后加载），主动触发 tryOpen
      tryOpen();
    }
  }, 50);
})();

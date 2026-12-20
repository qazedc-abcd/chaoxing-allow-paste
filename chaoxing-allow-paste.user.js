// ==UserScript==
// @name         超星作业解除粘贴限制（UEditor）
// @namespace    https://github.com/qazedc-abcd/chaoxing-allow-paste
// @version      1.0.1
// @description  移除超星作业作答页 UEditor 的 beforepaste 拦截监听器，让 Ctrl+V / 右键粘贴正常写入编辑器；无需禁用 JavaScript，提交逻辑保持原样。
// @author       qazedc-abcd
// @license      MITNC-1.0
// @match        *://*.chaoxing.com/*
// @updateURL    https://raw.githubusercontent.com/qazedc-abcd/chaoxing-allow-paste/main/chaoxing-allow-paste.user.js
// @downloadURL  https://raw.githubusercontent.com/qazedc-abcd/chaoxing-allow-paste/main/chaoxing-allow-paste.user.js
// @run-at       document-start
// @grant        none
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  /*
   * 实测机理（mooc1.chaoxing.com/mooc-ans/mooc2/work/dowork）：
   *   页面内联脚本定义了
   *     function editorPaste(o, html) { html.html = ""; $.toast(..."只能录入不能粘贴!"); return false; }
   *   并在每个 UEditor 实例上注册
   *     editor1.addListener('beforepaste', editorPaste);
   *   UEditor 的 paste 插件读到剪贴板内容后触发 beforepaste；editorPaste 把 html.html 清空，
   *   UEditor 随即 return，不执行 insertHtml，所以内容进不了编辑器。
   *   编辑器本身工作正常，题目要求的“提交”依赖编辑器 sync 回填隐藏 textarea，
   *   因此不能靠禁用 JS 解决，只需摘掉这个拦截监听器。
   *
   * 做法：
   *   1) 包一层 UE.EventBase.prototype.addListener：页面之后注册的同类拦截器直接丢弃；
   *   2) 扫描已存在的 UEditor 实例（__allListeners.beforepaste），只摘除“清空 html 并拒绝”的项；
   *   3) 轻量定时轮询兜底，覆盖稍后创建的实例。
   *   其余 beforepaste 监听（列表、表格等正常粘贴处理）、afterpaste 与 paste 读取监听全部保留；
   *   不修改 DOM，不禁用 JS，不拦截保存/提交请求。
   */

  var pageWin = window;
  try {
    if (typeof unsafeWindow !== 'undefined' && unsafeWindow && unsafeWindow !== window) {
      pageWin = unsafeWindow;
    }
  } catch (e) {
    /* 沙箱中不暴露 unsafeWindow 时退回 window */
  }

  var PREFIX = '[解除粘贴限制]';
  var POLL_MS = 250;

  function log(message) {
    try {
      if (typeof console !== 'undefined' && console.info) {
        console.info(PREFIX + ' ' + message);
      }
    } catch (e) {
      /* 日志失败不影响功能 */
    }
  }

  function sourceOf(fn) {
    try {
      return Function.prototype.toString.call(fn);
    } catch (e) {
      return '';
    }
  }

  /**
   * 是否为“清空 html 并拒绝粘贴”的拦截监听器。
   * 按函数源码特征判断，不依赖函数名，页面改名/压缩后仍能识别。
   */
  function isBlockingPasteListener(fn) {
    if (typeof fn !== 'function') {
      return false;
    }
    var src = sourceOf(fn);
    if (!src || src.indexOf('[native code]') !== -1) {
      return false;
    }
    // 形参名可能是 html、e、t 等（压缩后常见单字母），只要求“某个对象的 .html 被赋成空串”
    var emptiesHtml = /\b[A-Za-z_$][\w$]*\s*\.\s*html\s*=\s*(?:""|''|``)/.test(src);
    var rejectsPaste = /\breturn\s+(?:false|!1)\b/.test(src);
    var denyMessage = /只能录入不能粘贴/.test(src);
    return denyMessage || (emptiesHtml && rejectsPaste);
  }

  function report(action, editor, fn) {
    var parts = [action];
    if (fn && fn.name) {
      parts.push('：' + fn.name);
    }
    if (editor && editor.key) {
      parts.push('（编辑器 ' + editor.key + '）');
    }
    log(parts.join(''));
  }

  /**
   * 从单个 UEditor 实例上移除拦截器，只动 beforepaste 队列中命中特征的项。
   */
  function scrubEditor(editor) {
    if (!editor || (typeof editor !== 'object' && typeof editor !== 'function')) {
      return;
    }
    var listeners = editor.__allListeners;
    if (!listeners || !listeners.beforepaste || !listeners.beforepaste.length) {
      return;
    }

    var snapshot = Array.prototype.slice.call(listeners.beforepaste);
    for (var i = 0; i < snapshot.length; i++) {
      var fn = snapshot[i];
      if (!isBlockingPasteListener(fn)) {
        continue;
      }

      try {
        if (typeof editor.removeListener === 'function') {
          editor.removeListener('beforepaste', fn);
        }
      } catch (e) {
        /* 下面用数组删除兜底 */
      }

      var current = editor.__allListeners && editor.__allListeners.beforepaste;
      if (current && current.indexOf(fn) !== -1) {
        var kept = [];
        for (var j = 0; j < current.length; j++) {
          if (current[j] !== fn) {
            kept.push(current[j]);
          }
        }
        Array.prototype.splice.apply(current, [0, current.length].concat(kept));
      }

      if (!current || current.indexOf(fn) === -1) {
        report('已移除粘贴拦截监听器', editor, fn);
      }
    }
  }

  /**
   * 包一层 UEditor 事件基类的 addListener：之后新注册的同类拦截器直接丢弃。
   */
  function patchEventBase(UE) {
    var Base = UE && UE.EventBase;
    var proto = Base && Base.prototype;
    if (!proto || proto.__allowPastePatched) {
      return;
    }
    var originalAdd = proto.addListener;
    if (typeof originalAdd !== 'function') {
      return;
    }

    function guardedAddListener(types, listener) {
      if (typeof types === 'string' &&
          /beforepaste/i.test(types) &&
          typeof listener === 'function' &&
          isBlockingPasteListener(listener)) {
        report('已拦截页面重新注册的粘贴拦截监听器', this, listener);
        return;
      }
      return originalAdd.apply(this, arguments);
    }

    proto.addListener = guardedAddListener;
    try {
      Object.defineProperty(proto, '__allowPastePatched', {
        value: true,
        enumerable: false,
        configurable: true,
        writable: true
      });
    } catch (e) {
      proto.__allowPastePatched = true;
    }
  }

  function tick() {
    var UE = pageWin.UE;
    if (!UE) {
      return;
    }
    patchEventBase(UE);
    var instants = UE.instants;
    if (!instants) {
      return;
    }
    for (var key in instants) {
      if (Object.prototype.hasOwnProperty.call(instants, key)) {
        scrubEditor(instants[key]);
      }
    }
  }

  tick();
  pageWin.setInterval(tick, POLL_MS);
})();

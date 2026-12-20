'use strict';
// 离线单元测试：用最小化的 UEditor 事件系统模型验证油猴脚本逻辑（不联网、不接触真实账号）。
// 运行：node tests/unit.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, '..', 'chaoxing-allow-paste.user.js'), 'utf8');

function createSandbox() {
  const logs = [];
  const timers = [];
  const win = {
    console: { info: (...a) => logs.push(a.join(' ')) },
    setInterval(fn, ms) { timers.push({ fn, ms }); return timers.length; },
    clearInterval() {},
    addEventListener() {}
  };
  const ctx = vm.createContext({ window: win, console: win.console, setInterval: win.setInterval, clearInterval: win.clearInterval });
  return { win, ctx, logs, timers };
}

function makeUE(win) {
  // 忠实模拟 UEditor 的 getListener / addListener / removeListener / fireEvent。
  // 注意：真实 getListener 会把事件类型转成小写后作为键。
  function getListener(obj, type, force) {
    type = type.toLowerCase();
    const all = (obj.__allListeners = obj.__allListeners || {});
    return force ? (all[type] = all[type] || []) : all[type];
  }
  function EventBase() {}
  EventBase.prototype.addListener = function (types, listener) {
    for (const t of types.trim().split(' ')) getListener(this, t, true).push(listener);
  };
  EventBase.prototype.removeListener = function (types, listener) {
    for (const t of types.trim().split(' ')) {
      const q = getListener(this, t);
      if (!q) continue;
      const i = q.indexOf(listener);
      if (i !== -1) q.splice(i, 1);
    }
  };
  EventBase.prototype.fireEvent = function () {
    const types = arguments[0];
    let r;
    for (const t of types.trim().split(' ')) {
      const listeners = getListener(this, t);
      if (!listeners) continue;
      for (const fn of [...listeners]) {
        const ret = fn.apply(this, arguments);
        if (ret !== undefined) r = ret;
      }
    }
    return r;
  };
  function Editor() { this.__allListeners = {}; }
  Editor.prototype = Object.create(EventBase.prototype);
  Editor.prototype.constructor = Editor;
  win.UE = { EventBase, instants: {}, Editor };
  return win.UE;
}

const editorPaste = function editorPaste(o, html) {
  html.html = '';
  winToast('只能录入不能粘贴!');
  return false;
};
let winToast = () => {};

test('移除已注册的拦截器，保留正常 beforepaste 监听与 afterpaste', () => {
  const { win, ctx, logs } = createSandbox();
  const UE = makeUE(win);
  const bus = new UE.Editor();
  const adjustList = function (type, html) { /* 正常列表粘贴处理 */ html.html = html.html.replace(/<ul>/g, '<ol>').replace(/<\/ul>/g, '</ol>'); };
  const adjustTable = function () { return undefined; };
  const afterPaste = function () { /* 正常 afterpaste */ };
  bus.addListener('beforepaste beforepaste', editorPaste);
  bus.addListener('beforepaste', adjustList);
  bus.addListener('beforepaste', adjustTable);
  bus.addListener('afterpaste', afterPaste);
  UE.instants.ueditorInstant0 = bus;

  vm.runInContext(source, ctx);

  const names = bus.__allListeners.beforepaste.map(fn => fn.name || '(anon)');
  assert.deepEqual(names, ['adjustList', 'adjustTable']);
  assert.deepEqual(bus.__allListeners.afterpaste, [afterPaste]);
  assert.ok(logs.some(l => l.includes('已移除粘贴拦截监听器')), '应输出移除日志');

  // 现在触发一次 beforepaste：html 不再被清空，正常监听器仍被调用
  const payload = { html: '<ul><li>abc</li></ul>' };
  const ret = bus.fireEvent('beforepaste', payload);
  assert.equal(payload.html, '<ol><li>abc</li></ol>'); // adjustList 生效，未被清空
  assert.equal(ret, undefined); // 拦截器返回的 false 不再出现
});

test('补丁阻止页面之后重新注册同类拦截器，但不影响其它事件和正常监听器', () => {
  const { win, ctx, logs } = createSandbox();
  const UE = makeUE(win);
  const bus = new UE.Editor();
  UE.instants.ueditorInstant1 = bus;
  vm.runInContext(source, ctx);

  assert.equal(typeof UE.EventBase.prototype.__allowPastePatched, 'boolean');
  // 页面想重新挂回 editorPaste：应被丢弃
  bus.addListener('beforepaste', editorPaste);
  assert.deepEqual(bus.__allListeners.beforepaste || [], []);
  assert.ok(logs.some(l => l.includes('已拦截页面重新注册')));

  // 其他事件仍走原始逻辑
  const onContentChange = function () {};
  bus.addListener('contentChange', onContentChange);
  // UEditor 的 getListener 把事件类型统一转小写后作为键
  assert.deepEqual(bus.__allListeners.contentchange, [onContentChange]);
  // 正常的 beforepaste 监听依然可以注册
  const normal = function normal() {};
  bus.addListener('beforepaste', normal);
  assert.deepEqual(bus.__allListeners.beforepaste, [normal]);
  // 多事件字符串里的 beforepaste 也会被检查
  const sneaky = function () { html.html = ''; return !1; };
  bus.addListener('afterpaste beforepaste', sneaky);
  assert.equal(bus.__allListeners.afterpaste, undefined);
  assert.deepEqual(bus.__allListeners.beforepaste, [normal]);
});

test('识别压缩/改名后的拦截器（""、\'\'、!1、无中文提示）', () => {
  const { win, ctx } = createSandbox();
  const UE = makeUE(win);
  const bus = new UE.Editor();
  const a = function (o, e) { e.html = ''; return !1; };          // 压缩常见形态
  const b = function (o, e) { e.html = ""; return false; };
  const c = function (o, e) { e.html = ``; return false; };
  const keep1 = function (o, e) { e.html += ''; return false; }; // 只是拼接，不清空
  const keep2 = function (o, e) { e.html = '<p>x</p>'; return false; }; // 非空设置
  bus.addListener('beforepaste', a);
  bus.addListener('beforepaste', b);
  bus.addListener('beforepaste', c);
  bus.addListener('beforepaste', keep1);
  bus.addListener('beforepaste', keep2);
  bus.addListener('beforepaste', Array.prototype.slice); // native code 不处理
  UE.instants.ueditorInstant2 = bus;
  vm.runInContext(source, ctx);
  const left = bus.__allListeners.beforepaste;
  assert.ok(left.includes(keep1));
  assert.ok(left.includes(keep2));
  assert.ok(!left.includes(a) && !left.includes(b) && !left.includes(c));
});

test('脚本早于 UE 创建运行：轮询在实例出现后自动生效，且重复执行不产生重复移除', () => {
  const { win, ctx, timers } = createSandbox();
  vm.runInContext(source, ctx);           // 此时 window.UE 尚不存在
  assert.equal(win.UE, undefined);
  assert.equal(timers.length, 1);

  const UE = makeUE(win);                 // 页面稍后才加载 UEditor
  const bus = new UE.Editor();
  bus.addListener('beforepaste', editorPaste); // 甚至先注册了拦截器
  UE.instants.ueditorInstant0 = bus;

  timers[0].fn();                          // 下一次轮询
  assert.ok(UE.EventBase.prototype.__allowPastePatched);
  assert.deepEqual(bus.__allListeners.beforepaste, []);

  // 多次轮询、再次执行脚本都不应报错或重复包装
  timers[0].fn();
  timers[0].fn();
  vm.runInContext(source, ctx);
  assert.deepEqual(bus.__allListeners.beforepaste, []);
  assert.equal(UE.EventBase.prototype.addListener.name, 'guardedAddListener');
});

test('不带 html 形参名的拦截器仍可按“清空+拒绝”特征识别', () => {
  const { win, ctx } = createSandbox();
  const UE = makeUE(win);
  const bus = new UE.Editor();
  const weird = function (a, b) { b.html = ''; return false; };
  const fine = function (a, b) { return false; };
  bus.addListener('beforepaste', weird);
  bus.addListener('beforepaste', fine);
  UE.instants.ueditorInstant0 = bus;
  vm.runInContext(source, ctx);
  assert.deepEqual(bus.__allListeners.beforepaste, [fine]);
});

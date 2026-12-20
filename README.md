# 超星作业解除粘贴限制（油猴脚本）

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](https://github.com/the-shop/mitnc/blob/main/LICENSE)

解决学习通/超星**作业作答页**富文本编辑器禁止粘贴的问题，无需禁用 JavaScript，也不会影响提交。

- 主脚本：[chaoxing-allow-paste.user.js](chaoxing-allow-paste.user.js)
- 适用范围：`*://*.chaoxing.com/*`（对 `mooc1.chaoxing.com/.../dowork` 作业作答页实测验证）
- 权限：`@grant none`，不读写任何数据、不联网

## 为什么禁用 JS 的方法不好用

作答区是 UEditor 富文本（`ueditor_0/1/2`）。页面的内联脚本定义了：

```js
function editorPaste(o, html) {
  html.html = "";
  $.toast({ type: 'notice', content: "只能录入不能粘贴!" });
  return false;
}
// 每个编辑器初始化时：
editor1.addListener('beforepaste', editorPaste);
```

UEditor 的 paste 插件在收到剪贴板数据后触发 `beforepaste`，如果 `html.html` 被清空就直接 `return`，不执行 `insertHtml`——所以内容进不去。而提交时页面依赖 UEditor 把内容 `sync()` 回隐藏的 `textarea`，并靠 `contentChange` 标记“内容有改动”，禁用 JS 会让这条链路一起失效，正是题述方法要反复开关开发者工具的原因。

## 安装

1. Edge/Chrome 安装 **篡改猴（Tampermonkey）** 扩展（本机 Edge 已经装好）。
2. **推荐：直接点安装直链** → [chaoxing-allow-paste.user.js](https://raw.githubusercontent.com/qazedc-abcd/chaoxing-allow-paste/main/chaoxing-allow-paste.user.js)（Tampermonkey 会自动弹出安装页，点「安装」即可）。
   离线或想手动装：扩展图标 → **添加新脚本** → 清空模板 → 粘贴脚本全文 → `Ctrl+S`。
3. 打开作业作答页（脚本为 `document-start`，进入页面即生效），直接 `Ctrl+V` 或右键粘贴。

### 在线更新

- 脚本头已带 `@updateURL` / `@downloadURL`，均指向仓库 `main` 分支的 raw 直链。
- 篡改猴默认每天检查一次更新；想立刻生效：扩展图标 → **管理面板** → 找到「超星作业解除粘贴限制（UEditor）」→ **检查更新**。
- 手动重装也行：重新打开安装直链，在 Tampermonkey 的更新确认页点「更新」。

### 怎么发版（改几个字就行）

1. 在 GitHub 网页打开 `chaoxing-allow-paste.user.js` → 铅笔图标 → 改代码，**把 `@version` 调大**（例如 `1.0.1` → `1.0.2`；Tampermonkey 只比较版本号，不比较时间戳，版本号不变不会推送更新）。
2. Commit 到 `main`（可直接提交到 `main`，不必开分支）；raw 直链立刻生效。
3. 用户端触发更新后即用上新版。也可在命令行：`gh api repos/qazedc-abcd/chaoxing-allow-paste/contents/chaoxing-allow-paste.user.js` 改完推送，或本地改完 `git push`。

> 注意：raw.githubusercontent.com 在国内网络可能需要代理才能访问；如果用户访问不了，脚本安装/更新会失败，但已装好的脚本本身照常运行。

## 使用

- 正常作答即可：粘贴后内容会出现在编辑器里，`contentChange`、`sync()`、字数、保存与提交都与手输完全一样。
- 不再出现“只能录入不能粘贴!”提示。
- 题目原有的最少/最多个数限制、保存和提交校验全部保留。

## 原理

1. 包装 `UE.EventBase.prototype.addListener`：之后页面若再向 `beforepaste` 注册“清空 html 并拒绝”的监听器，直接丢弃。
2. 每 250ms 扫描 `UE.instants` 中的实例，从 `__allListeners.beforepaste` 里仅摘除命中特征的拦截器；其余 `beforepaste` 正常监听（列表/表格处理）和 `afterpaste`、`paste` 读取监听原样保留。
3. 特征按函数源码判断：`某个对象.html = ""/' '/`` ` 且 `return false/!1`，或包含“只能录入不能粘贴”，因此页面改函数名或压缩后仍能识别。
4. 不修改 DOM、不禁用 JS、不拦截任何保存/提交请求。

## 验证记录（真实页面，2026-12-20）

在 bsk 管理的独立 Edge 代理窗口中加载真实作业页，注入与 `.user.js` 同一份源码（未触碰已有标签页；测试文本仅用于第一题，未调用任何保存/提交接口；结束后重载丢弃输入并恢复剪贴板）：

| 检查 | 结果 |
| --- | --- |
| 基线：未注入时 Ctrl+V 被拦截，编辑器为空，提示“只能录入不能粘贴!” | 通过 |
| 注入后 3 个 UEditor 实例的 `editorPaste` 被移除，另外 2 个 `beforepaste` 监听与 2 个 `afterpaste` 监听保留 | 通过 |
| 真实 Ctrl+V 多行文本进入编辑器，无拦截提示 | 通过 |
| `contentChange` 触发（`isContentChanged = true`） | 通过 |
| 本地 `editor.sync()` 后隐藏 textarea 值包含粘贴内容（提交序列化的字段） | 通过 |
| 页面再次 `addListener('beforepaste', window.editorPaste)` 被丢弃，原函数未被改写 | 通过 |
| 网络缓冲无 POST/保存/提交请求 | 通过 |

## 测试

离线单元测试（不需要浏览器）：

```powershell
node tests/unit.test.mjs
```

真实页面 E2E（通过 browser-skill 的 bsk 代理窗口；需先有 `bsk open <作业页URL>` 的独立作用域会话）：

```powershell
node tests/e2e.bsk.mjs "<dowork URL>" cx-inspect
```

## 文件

- `chaoxing-allow-paste.user.js` — 油猴脚本本体
- `tests/unit.test.mjs` — 事件系统模型上的离线单测（5 项）
- `tests/e2e.bsk.mjs` — 真实页面端到端验证

## 说明与限制

- 脚本只解除页面客户端“禁止粘贴”的体验限制，用于让正常作答的粘贴操作可用；若站点另有由服务端判定的作答规则，仍以站点规则为准。
- 若超星后续把拦截迁移到其它钩子（例如无论 `beforepaste` 如何都在 `paste` 阶段清空），需要按新机理补充规则。

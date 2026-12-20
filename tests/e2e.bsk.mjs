'use strict';
// 真实页面验证（E2E）：在 bsk 管理的独立 Edge 代理窗口（Agent Window）中加载超星作业作答页，
// 运行与 .user.js 完全同一份源码的油猴脚本，验证：
//   1) 未注入时 Ctrl+V 被页面拦截并提示“只能录入不能粘贴!”
//   2) 注入后 UEditor 三个实例的拦截器被移除、其它监听器保留
//   3) 真实 Ctrl+V 可以写入多行文本
//   4) contentChange 链路触发、editor.sync() 能将内容写入提交用的隐藏 textarea（不发送任何保存/提交请求）
//   5) 页面之后再次 addListener 同类拦截器会被丢弃
// 运行：node tests/e2e.bsk.mjs <dowork-url> [scope]
// 前提：目标作用域的代理窗口里，第一题作答区必须为空（脚本会先检查，非空则不动页面直接退出），
//       否则会污染已有草稿。结束时会关闭代理窗口丢弃测试输入，并恢复测试前保存的原剪贴板文本。
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
// bsk CLI：可通过环境变量 BSK_BIN 指定；默认取 PATH 中的 bsk
const bsk = process.env.BSK_BIN || 'bsk';
const source = readFileSync(join(here, '..', 'chaoxing-allow-paste.user.js'), 'utf8');
const scope = process.argv[3] || 'cx-inspect';
const url = process.argv[2];
if (!url) { console.error('usage: node tests/e2e.bsk.mjs <dowork-url> [scope]'); process.exit(2); }

const sleep = ms => new Promise(r => setTimeout(r, ms));
const CLIPBOARD_BACKUP = join(tmpdir(), 'cx-e2e-clipboard-backup-' + process.pid + '.txt');

// 测试开始前备份当前剪贴板文本（base64 存到系统临时目录；若为空则记为 NULL，结束时清空）
function backupClipboard() {
  const out = execFileSync('pwsh', ['-NoProfile', '-Command',
    "$c = Get-Clipboard -Raw -ErrorAction SilentlyContinue; if ($null -eq $c) { 'NULL' } else { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($c)) }"
  ], { encoding: 'utf8' }).trim();
  if (out === 'NULL') { writeFileSync(CLIPBOARD_BACKUP, 'NULL', 'utf8'); return; }
  writeFileSync(CLIPBOARD_BACKUP, out, 'utf8');
}
function restoreClipboard() {
  if (!existsSync(CLIPBOARD_BACKUP)) return null;
  const saved = readFileSync(CLIPBOARD_BACKUP, 'utf8').trim();
  unlinkSync(CLIPBOARD_BACKUP);
  if (saved === 'NULL') return '';
  execFileSync('pwsh', ['-NoProfile', '-Command',
    `Set-Clipboard -Value ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${saved}')))`
  ], { stdio: ['ignore', 'inherit', 'inherit'] });
  return execFileSync('pwsh', ['-NoProfile', '-Command',
    "[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((Get-Clipboard -Raw)))"
  ], { encoding: 'utf8' }).trim();
}
    backupClipboard();

let failures = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS  ' : 'FAIL  ') + msg); if (!cond) failures++; };
const raw = args => execFileSync(bsk, ['--scope', scope, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

function setClipboard(text) {
  const b64 = Buffer.from(text, 'utf8').toString('base64');
  execFileSync('pwsh', ['-NoProfile', '-Command', `Set-Clipboard -Value ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}')))`], { stdio: ['ignore', 'inherit', 'inherit'] });
}

function parseObject(out) {
  const start = out.indexOf('{');
  const end = out.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('没有找到 JSON 对象：' + out.slice(0, 500));
  return JSON.parse(out.slice(start, end + 1));
}

function evalPage(expression) {
  return parseObject(raw(['evaluate', '--unverified', expression]));
}

// 点击第一个作答区并对其发送真实 Ctrl+V（bsk 代理窗口内，不改动用户已有标签页）
async function clickFirstAndPaste(ref) {
  raw(['click', ref]);
  await sleep(800);
  const obs = JSON.parse(raw(['sync', '--json'])).observation_id;
  raw(['press', 'Ctrl+V', '--observation', obs]);
  await sleep(1100);
}

const STATE_EXPR = `(()=>{
  const U = window.UE, ed = U && U.instants && U.instants.ueditorInstant0;
  if (!ed) return {ready:false};
  const toastEl = document.getElementById('dialogToast');
  return {
    ready:true,
    keys:Object.keys(U.instants),
    editors:Object.keys(U.instants).map(k=>{const e=U.instants[k]; return {key:e.key, bp:(e.__allListeners.beforepaste||[]).map(f=>f.name||'(anon)'), after:(e.__allListeners.afterpaste||[]).length};}),
    patched:!!U.EventBase.prototype.__allowPastePatched,
    addName:U.EventBase.prototype.addListener.name || '',
    content:ed.getContent(), bodyText:ed.body.innerText,
    ta:document.getElementById('answer406055327').value,
    toast:(toastEl ? toastEl.innerText : '').replace(/\\s+/g,' ').trim(),
    changed:(typeof isContentChanged !== 'undefined') ? isContentChanged : 'unknown'
  };
})()`;

let touched = false;
console.log('== 0. 打开作业页（独立代理窗口） ==');
// max-tokens 给足：作答区已有较长内容时，快照前半段可能只有题目而看不到 textbox 行
const opened = raw(['open', url, '--no-focus', '--timeout-ms', '30000', '--max-tokens', '4000']);
const refMatch = opened.match(/@e\d+ textbox/);
ok(!!refMatch, '页面已打开并定位到第一个作答区 ' + (refMatch ? refMatch[0] : ''));
if (!refMatch) { restoreClipboard(); process.exit(1); }
const firstBox = refMatch[0].split(/\s+/)[0];
await sleep(1200);

// 污染保护：基线必须为空作答区，否则不进行任何点击/粘贴
let initial = evalPage(STATE_EXPR);
if (!initial.ready || String(initial.bodyText || '').trim() !== '') {
  console.log('SKIP  代理窗口的作答区已有内容（或编辑器未就绪），拒绝在已有草稿上做粘贴测试；未修改页面。');
  restoreClipboard();
  process.exit(0);
}

console.log('\n== 1. 基线：未注入脚本时页面确实拦截粘贴 ==');
touched = true;
setClipboard('BASELINE_SHOULD_BE_BLOCKED_' + Date.now());
let s = evalPage(STATE_EXPR);
ok(s.ready && s.patched === false && s.editors[0].bp.includes('editorPaste'), '基线：UEditor 已初始化，editorPaste 拦截器在位，未打补丁 → bp=' + JSON.stringify(s.editors[0].bp));
await clickFirstAndPaste(firstBox);
s = evalPage(STATE_EXPR);
ok(s.bodyText.trim() === '' && /只能录入不能粘贴/.test(s.toast), '基线：Ctrl+V 被拦截，编辑器仍为空，提示="' + s.toast + '"');

console.log('\n== 2. 注入脚本本体 ==');
const b64 = Buffer.from(source, 'utf8').toString('base64');
const injected = evalPage(`(()=>{try{ (0,eval)(new TextDecoder().decode(Uint8Array.from(atob('${b64}'),c=>c.charCodeAt(0)))); return {ok:true}; }catch(e){ return {ok:false, err:String(e)}; }})()`);
ok(injected.ok, '脚本在页面全局作用域执行成功' + (injected.ok ? '' : '：' + injected.err));
await sleep(900);
s = evalPage(STATE_EXPR);
ok(s.patched && s.addName === 'guardedAddListener', 'UE.EventBase.prototype.addListener 已包一层补丁 → ' + s.addName);
ok(s.editors.length === 3 && s.editors.every(e => !e.bp.includes('editorPaste') && e.bp.length === 2 && e.after === 2), '三个编辑器：拦截器已移除，另外两个 beforepaste 正常监听与两个 afterpaste 保留 → ' + JSON.stringify(s.editors.map(e => ({key:e.key, bp:e.bp, after:e.after}))));

  console.log('\n== 3. 真实 Ctrl+V 粘贴多行文本 ==');
// 说明：脚本在编辑器初始化后才注入，属于“热注入”。为新实例生成的 DOM 监听仍会正常触发。
const pasteText = '粘贴测试：第一行\n第二行：d(y)/dx + P(x)y = Q(x)';
setClipboard(pasteText);
await clickFirstAndPaste(firstBox);
s = evalPage(STATE_EXPR);
ok(s.bodyText.includes('粘贴测试：第一行') && s.bodyText.includes('Q(x)'), 'Ctrl+V 后粘贴文本已写入编辑器：' + JSON.stringify(s.bodyText.trim()));
ok(!/只能录入不能粘贴/.test(s.toast), '粘贴后没有出现拦截提示（toast="' + s.toast + '"）');
ok(s.changed === true, 'contentChange 链路被触发：isContentChanged = true');

console.log('\n== 4. 提交链路验证（仅本地 editor.sync()，不发送请求） ==');
s = evalPage(`(()=>{const ed=UE.instants.ueditorInstant0; try{ed.sync();}catch(e){return {err:String(e)};} return {ta:document.getElementById('answer406055327').value};})()`);
ok(typeof s.ta === 'string' && s.ta.includes('粘贴测试：第一行') && s.ta.includes('Q(x)'), 'editor.sync() 将粘贴内容写入隐藏 textarea（提交表单序列化的就是该字段）：' + JSON.stringify(String(s.ta).slice(0, 140)));

console.log('\n== 5. 防回挂：页面再次注册同类拦截器会被丢弃 ==');
s = evalPage(`(()=>{const ed=UE.instants.ueditorInstant0; const before=ed.__allListeners.beforepaste.length; ed.addListener('beforepaste', window.editorPaste); const after=ed.__allListeners.beforepaste.length; return {before, after, editorPasteStillDefined: typeof window.editorPaste==='function'};})()`);
ok(s.before === s.after && s.editorPasteStillDefined, 'addListener(beforepaste, editorPaste) 被丢弃且页面原函数未被修改（before=' + s.before + ', after=' + s.after + '）');

console.log('\n== 6. 未触发保存/提交请求 ==');
const net = JSON.parse(raw(['network', '--since', '0', '--limit', '200', '--json']));
const posts = (net.entries || []).filter(e => e.method === 'POST' || /savework|saveanswer|submitwork|confirmSubmit/i.test(e.url));
ok(posts.length === 0, '测试期间网络缓冲中无 POST/保存/提交请求（缓冲条目 ' + (net.entries || []).length + ' 条，均为页面正常 GET）');

console.log('\n== 7. 清理：关闭代理窗口丢弃测试输入并恢复原剪贴板 ==');
if (touched) { try { raw(['close']); } catch (e) { /* 会话可能已结束 */ } }
restoreClipboard();
for (const f of ['.baseline.txt', '.paste.txt']) { try { unlinkSync(join(here, f)); } catch (e) {} }

console.log('\n结果：' + (failures === 0 ? '全部通过' : failures + ' 项失败'));
process.exit(failures === 0 ? 0 : 1);

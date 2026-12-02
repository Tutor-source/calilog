#!/usr/bin/env node
/*
 * tools/browser.js — zero-dependency headless browser driver (Chrome DevTools Protocol).
 * Drives the installed Edge/Chrome so you can LOOK at pages (PNG screenshots) and script them.
 *
 * Usage
 *   node tools/browser.js <url | file path[?query][#hash]> [options] [actions...]
 *
 * Options (apply to the whole run, position does not matter)
 *   --w <px> --h <px>      viewport size (default 390 x 844, a phone)
 *   --scale <n>            device scale factor (default 1; 2 = sharper, bigger PNG)
 *   --mobile               emulate a touch/mobile device (honours the viewport meta tag)
 *   --ls key=value         set a localStorage item before the page's scripts run (repeatable, first load only)
 *   --ls-file <file.json>  same, from a JSON object {key: stringOrObject, ...} (objects are JSON.stringified)
 *   --reduce-motion        emulate prefers-reduced-motion: reduce
 *   --timeout <ms>         overall timeout (default 120000)
 *   --strict               exit code 2 if the page logged console.error / threw / failed to load a resource
 *   --quiet                only print warnings and errors from the page console
 *
 * Actions (run left to right, after the first page load)
 *   --wait <ms>            sleep
 *   --wait-for <css>       wait until a selector matches (10 s max)
 *   --js "<code>"          run code as the body of an async function in the page; prints its return value as JSON
 *   --eval <file.js>       same, code read from a file
 *   --shot <out.png>       screenshot of the viewport
 *   --full <out.png>       full-page screenshot (whole scrollable document)
 *   --clip <css> <out.png> screenshot of one element
 *   --dom <out.html>       save the current DOM (outerHTML)
 *   --click <css>          real mouse click at the element's centre
 *   --type <css> <text>    set an input's value (fires input + change)
 *   --hash <route>         set location.hash without reloading, e.g. --hash library/exercise/pull-up ("#/" is added)
 *   --goto <url|path>      navigate (localStorage is kept)
 *   --reload               reload the page (localStorage is kept)
 *   --size <w>x<h>         change the viewport
 *
 * Helpers available inside --js / --eval code
 *   $(sel), $$(sel), sleep(ms), waitFor(selectorOrFn, timeoutMs), click(selOrEl), type(selOrEl, text),
 *   text(selOrEl), visible(selOrEl)
 *
 * Output: one line per event on stdout, prefixed:  [shot] [eval] [dom] [console.log] [console.error] [exception] [log.error]
 * Exit codes: 0 ok · 1 tool/usage/page-script failure · 2 --strict and the page reported errors · 3 timeout
 *
 * Examples
 *   node tools/browser.js index.html#/library --shot out/library.png
 *   node tools/browser.js index.html --w 1280 --h 800 --click "[data-tab=skills]" --wait 300 --shot out/skills.png
 *   node tools/browser.js index.html --js "return document.title" --reload --js "return localStorage.length"
 *
 * Git Bash note: Git Bash rewrites arguments that look like Unix paths (anything starting with "/" or "#/").
 * So: write project paths as D:/..., give --hash routes without the leading "#/", and put any non-trivial
 * page code in a file and use --eval instead of --js.
 *
 * Each run uses its own throw-away browser profile, so parallel runs do not interfere.
 * Set BROWSER_BIN to force a particular Chromium-based browser executable.
 */
'use strict';
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const sleep = ms => new Promise(r => setTimeout(r, ms));

function findBrowser() {
  const env = process.env.BROWSER_BIN;
  if (env && fs.existsSync(env)) return env;
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = process.env.LOCALAPPDATA || '';
  const candidates = [
    path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    local && path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge',
  ].filter(Boolean);
  return candidates.find(p => fs.existsSync(p)) || null;
}

function toUrl(target) {
  if (/^(https?|file|about|data|chrome):/i.test(target)) return target;
  const m = String(target).match(/^([^?#]*)([?#][\s\S]*)?$/);
  return pathToFileURL(path.resolve(m[1])).href + (m[2] || '');
}

function normaliseHash(v) {
  let s = String(v);
  // Git Bash (MSYS) rewrites "#/route" into "#C:/Program Files/Git/route" — undo that.
  const m = /^#?[A-Za-z]:[\\/].*?[\\/]Git[\\/](.*)$/.exec(s);
  if (m) s = '#/' + m[1];
  if (!s.startsWith('#')) s = '#/' + s.replace(/^\/+/, '');
  return s;
}

function ensureDir(file) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  return path.resolve(file);
}

function parseArgs(argv) {
  const opt = { w: 390, h: 844, scale: 1, mobile: false, ls: {}, reduce: false, timeout: 120000, strict: false, quiet: false };
  const actions = [];
  let target = null;
  const need = (i, n, flag) => { if (i + n >= argv.length) throw new Error(flag + ' needs ' + n + ' value(s)'); };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '--w': need(i, 1, a); opt.w = parseInt(argv[++i], 10); break;
      case '--h': need(i, 1, a); opt.h = parseInt(argv[++i], 10); break;
      case '--scale': need(i, 1, a); opt.scale = parseFloat(argv[++i]); break;
      case '--mobile': opt.mobile = true; break;
      case '--ls': { need(i, 1, a); const kv = argv[++i]; const k = kv.indexOf('='); if (k < 1) throw new Error('--ls expects key=value'); opt.ls[kv.slice(0, k)] = kv.slice(k + 1); break; }
      case '--ls-file': { need(i, 1, a); const obj = JSON.parse(fs.readFileSync(argv[++i], 'utf8')); for (const k of Object.keys(obj)) opt.ls[k] = typeof obj[k] === 'string' ? obj[k] : JSON.stringify(obj[k]); break; }
      case '--reduce-motion': opt.reduce = true; break;
      case '--timeout': need(i, 1, a); opt.timeout = parseInt(argv[++i], 10); break;
      case '--strict': opt.strict = true; break;
      case '--quiet': opt.quiet = true; break;
      case '--wait': need(i, 1, a); actions.push({ type: 'wait', ms: parseInt(argv[++i], 10) }); break;
      case '--wait-for': need(i, 1, a); actions.push({ type: 'waitFor', sel: argv[++i] }); break;
      case '--js': need(i, 1, a); actions.push({ type: 'eval', code: argv[++i], label: 'inline' }); break;
      case '--eval': { need(i, 1, a); const f = argv[++i]; actions.push({ type: 'eval', code: fs.readFileSync(f, 'utf8'), label: path.basename(f) }); break; }
      case '--shot': need(i, 1, a); actions.push({ type: 'shot', out: argv[++i] }); break;
      case '--full': need(i, 1, a); actions.push({ type: 'shot', out: argv[++i], full: true }); break;
      case '--clip': need(i, 2, a); actions.push({ type: 'shot', sel: argv[++i], out: argv[++i] }); break;
      case '--dom': need(i, 1, a); actions.push({ type: 'dom', out: argv[++i] }); break;
      case '--click': need(i, 1, a); actions.push({ type: 'click', sel: argv[++i] }); break;
      case '--type': need(i, 2, a); actions.push({ type: 'type', sel: argv[++i], text: argv[++i] }); break;
      case '--hash': need(i, 1, a); actions.push({ type: 'hash', hash: normaliseHash(argv[++i]) }); break;
      case '--goto': need(i, 1, a); actions.push({ type: 'goto', url: argv[++i] }); break;
      case '--reload': actions.push({ type: 'reload' }); break;
      case '--size': { need(i, 1, a); const m = /^(\d+)x(\d+)$/i.exec(argv[++i]); if (!m) throw new Error('--size expects <w>x<h>'); actions.push({ type: 'size', w: +m[1], h: +m[2] }); break; }
      case '-h': case '--help': opt.help = true; break;
      default:
        if (a.startsWith('--')) throw new Error('unknown option ' + a);
        if (target === null) target = a; else throw new Error('unexpected argument ' + a);
    }
  }
  return { opt, actions, target };
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.handlers = new Map();
    ws.addEventListener('message', ev => {
      let msg;
      try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8')); } catch (e) { return; }
      if (msg.id) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message + (msg.error.data ? ': ' + msg.error.data : '')));
        else p.resolve(msg.result);
      } else if (msg.method) {
        (this.handlers.get(msg.method) || []).slice().forEach(fn => { try { fn(msg.params); } catch (e) { /* ignore */ } });
      }
    });
  }
  send(method, params) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  on(method, fn) { if (!this.handlers.has(method)) this.handlers.set(method, []); this.handlers.get(method).push(fn); }
  once(method) {
    return new Promise(resolve => {
      const fn = p => { const arr = this.handlers.get(method); arr.splice(arr.indexOf(fn), 1); resolve(p); };
      this.on(method, fn);
    });
  }
}

const HELPERS = `
const sleep = ms => new Promise(r => setTimeout(r, ms));
const $ = (s, root) => (root || document).querySelector(s);
const $$ = (s, root) => Array.from((root || document).querySelectorAll(s));
const waitFor = async (cond, timeout = 5000) => {
  const t0 = performance.now();
  for (;;) {
    const v = typeof cond === 'function' ? cond() : document.querySelector(cond);
    if (v) return v;
    if (performance.now() - t0 > timeout) throw new Error('waitFor timed out: ' + (typeof cond === 'function' ? String(cond).slice(0, 100) : cond));
    await sleep(50);
  }
};
const visible = s => {
  const el = typeof s === 'string' ? document.querySelector(s) : s;
  if (!el) return false;
  const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
  return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none';
};
const click = async s => {
  const el = typeof s === 'string' ? await waitFor(s) : s;
  el.scrollIntoView({ block: 'center', inline: 'center' });
  const r = el.getBoundingClientRect();
  const o = { bubbles: true, cancelable: true, composed: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
  const po = Object.assign({ pointerId: 1, pointerType: 'mouse', isPrimary: true }, o);
  el.dispatchEvent(new PointerEvent('pointerdown', po));
  el.dispatchEvent(new MouseEvent('mousedown', o));
  el.dispatchEvent(new PointerEvent('pointerup', po));
  el.dispatchEvent(new MouseEvent('mouseup', o));
  el.dispatchEvent(new MouseEvent('click', o));
  await sleep(30);
  return el;
};
const type = async (s, value) => {
  const el = typeof s === 'string' ? await waitFor(s) : s;
  el.focus();
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
    : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(20);
  return el;
};
const text = s => { const el = typeof s === 'string' ? document.querySelector(s) : s; return el ? el.textContent.replace(/\\s+/g, ' ').trim() : null; };
`;

async function evalIn(cdp, code) {
  const expression = '(async () => {' + HELPERS + '\n' + code + '\n})()';
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  if (r.exceptionDetails) {
    const d = r.exceptionDetails;
    throw new Error('page script failed: ' + ((d.exception && (d.exception.description || d.exception.value)) || d.text));
  }
  return r.result ? r.result.value : undefined;
}

async function settle(cdp, ms) {
  try { await evalIn(cdp, 'try { await Promise.race([document.fonts.ready, sleep(2000)]); } catch (e) {}'); } catch (e) { /* page may be mid-navigation */ }
  await sleep(ms);
}

async function navigate(cdp, url) {
  const loaded = cdp.once('Page.loadEventFired');
  const r = await cdp.send('Page.navigate', { url });
  if (r.errorText) throw new Error('navigation failed: ' + r.errorText + ' (' + url + ')');
  if (r.loaderId) await Promise.race([loaded, sleep(30000)]);
  await settle(cdp, 300);
}

async function setViewport(cdp, opt, w, h) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: opt.scale, mobile: !!opt.mobile });
  if (opt.mobile) await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
}

async function screenshot(cdp, action) {
  const params = { format: 'png' };
  if (action.sel) {
    const rect = await evalIn(cdp, 'const el = await waitFor(' + JSON.stringify(action.sel) + '); el.scrollIntoView({block:"center"}); await sleep(60); const r = el.getBoundingClientRect(); return { x: r.left + window.scrollX, y: r.top + window.scrollY, width: r.width, height: r.height };');
    params.clip = { x: Math.max(0, rect.x), y: Math.max(0, rect.y), width: Math.max(1, rect.width), height: Math.max(1, rect.height), scale: 1 };
    params.captureBeyondViewport = true;
  } else if (action.full) {
    const m = await cdp.send('Page.getLayoutMetrics');
    const size = m.cssContentSize || m.contentSize;
    params.clip = { x: 0, y: 0, width: Math.ceil(size.width), height: Math.min(16000, Math.ceil(size.height)), scale: 1 };
    params.captureBeyondViewport = true;
  }
  const r = await cdp.send('Page.captureScreenshot', params);
  const out = ensureDir(action.out);
  fs.writeFileSync(out, Buffer.from(r.data, 'base64'));
  console.log('[shot] ' + out);
}

async function main() {
  let parsed;
  try { parsed = parseArgs(process.argv.slice(2)); } catch (e) { console.error('browser.js: ' + e.message); process.exit(1); }
  const { opt, actions, target } = parsed;
  if (opt.help || !target) {
    const src = fs.readFileSync(__filename, 'utf8');
    console.log(src.slice(src.indexOf('/*'), src.indexOf('*/') + 2));
    process.exit(opt.help ? 0 : 1);
  }
  const bin = findBrowser();
  if (!bin) { console.error('browser.js: no Edge/Chrome found. Set BROWSER_BIN.'); process.exit(1); }

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'calilog-browser-'));
  const child = spawn(bin, [
    '--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-gpu',
    '--hide-scrollbars', '--mute-audio', '--disable-sync', '--disable-features=Translate,msEdgeSidebarV2',
    '--window-size=' + opt.w + ',' + opt.h, 'about:blank',
  ], { stdio: 'ignore', windowsHide: true });

  let errors = 0;
  let exitCode = 0;
  let done = false;
  const cleanup = () => {
    if (done) return; done = true;
    try {
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      else child.kill('SIGKILL');
    } catch (e) { /* ignore */ }
    for (let i = 0; i < 6; i++) {
      try { fs.rmSync(profile, { recursive: true, force: true }); break; } catch (e) { spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},250)']); }
    }
  };
  const timer = setTimeout(() => { console.error('browser.js: timed out after ' + opt.timeout + ' ms'); cleanup(); process.exit(3); }, opt.timeout);

  try {
    // wait for the debugging port
    const portFile = path.join(profile, 'DevToolsActivePort');
    let port = null;
    for (let i = 0; i < 300 && port === null; i++) {
      try { const txt = fs.readFileSync(portFile, 'utf8').split(/\r?\n/); if (txt[0] && /^\d+$/.test(txt[0].trim())) port = parseInt(txt[0].trim(), 10); } catch (e) { /* not yet */ }
      if (port === null) await sleep(100);
    }
    if (port === null) throw new Error('browser did not open a debugging port');
    let page = null;
    for (let i = 0; i < 50 && !page; i++) {
      try {
        const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
        page = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
      } catch (e) { /* retry */ }
      if (!page) await sleep(100);
    }
    if (!page) throw new Error('no page target found');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', () => reject(new Error('websocket error')), { once: true }); });
    const cdp = new CDP(ws);

    const fmtArg = a => a.value !== undefined ? (typeof a.value === 'string' ? a.value : JSON.stringify(a.value)) : (a.description || a.unserializableValue || a.type);
    cdp.on('Runtime.consoleAPICalled', p => {
      const isErr = p.type === 'error' || p.type === 'assert';
      if (isErr) errors++;
      if (!opt.quiet || isErr || p.type === 'warning') console.log('[console.' + p.type + '] ' + p.args.map(fmtArg).join(' '));
    });
    cdp.on('Runtime.exceptionThrown', p => {
      errors++;
      const d = p.exceptionDetails;
      console.log('[exception] ' + ((d.exception && d.exception.description) || d.text) + (d.url ? ' (' + d.url + ':' + (d.lineNumber + 1) + ')' : ''));
    });
    cdp.on('Log.entryAdded', p => {
      const e = p.entry;
      if (e.level === 'error') { errors++; console.log('[log.error] ' + e.text + (e.url ? ' ' + e.url : '')); }
    });

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await setViewport(cdp, opt, opt.w, opt.h);
    if (opt.reduce) await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    if (Object.keys(opt.ls).length) {
      const src = '(function(){try{if(sessionStorage.getItem("__ls_preset"))return;var d=' + JSON.stringify(opt.ls) +
        ';for(var k in d)localStorage.setItem(k,d[k]);sessionStorage.setItem("__ls_preset","1");}catch(e){}})();';
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: src });
    }

    await navigate(cdp, toUrl(target));

    for (const a of actions) {
      switch (a.type) {
        case 'wait': await sleep(a.ms); break;
        case 'waitFor': await evalIn(cdp, 'await waitFor(' + JSON.stringify(a.sel) + ', 10000);'); break;
        case 'eval': {
          const v = await evalIn(cdp, a.code);
          console.log('[eval] ' + (v === undefined ? 'undefined' : JSON.stringify(v)));
          break;
        }
        case 'shot': await screenshot(cdp, a); break;
        case 'dom': {
          const html = await evalIn(cdp, 'return "<!doctype html>\\n" + document.documentElement.outerHTML;');
          const out = ensureDir(a.out); fs.writeFileSync(out, html); console.log('[dom] ' + out);
          break;
        }
        case 'click': {
          const pt = await evalIn(cdp, 'const el = await waitFor(' + JSON.stringify(a.sel) + '); el.scrollIntoView({block:"center",inline:"center"}); await sleep(60); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };');
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
          await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
          await sleep(150);
          break;
        }
        case 'type': await evalIn(cdp, 'await type(' + JSON.stringify(a.sel) + ', ' + JSON.stringify(a.text) + ');'); break;
        case 'hash': await evalIn(cdp, 'location.hash = ' + JSON.stringify(a.hash) + '; await sleep(250);'); break;
        case 'goto': await navigate(cdp, toUrl(a.url)); break;
        case 'reload': {
          const loaded = cdp.once('Page.loadEventFired');
          await cdp.send('Page.reload', { ignoreCache: true });
          await Promise.race([loaded, sleep(30000)]);
          await settle(cdp, 300);
          break;
        }
        case 'size': await setViewport(cdp, opt, a.w, a.h); await sleep(200); break;
      }
    }
    await sleep(50);
    if (opt.strict && errors > 0) { console.log('[strict] page reported ' + errors + ' error(s)'); exitCode = 2; }
  } catch (e) {
    console.error('browser.js: ' + (e && e.message ? e.message : e));
    exitCode = 1;
  } finally {
    clearTimeout(timer);
    cleanup();
  }
  process.exit(exitCode);
}

main();

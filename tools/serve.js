#!/usr/bin/env node
/*
 * tools/serve.js — tiny zero-dependency static file server for local preview.
 * Usage: node tools/serve.js [port=4174] [rootDir=project root]
 * Sends Cache-Control: no-store so edits show up on reload (the service worker still caches for offline use).
 *
 * It listens on this computer only (127.0.0.1 and ::1), so nobody else on the network can read the folder.
 * To open the preview from another device on purpose, set HOST first, for example HOST=0.0.0.0.
 * Anything whose path has a part starting with a dot (.git, .claude, .superpowers ...) is never served, and it only
 * answers requests addressed to localhost, 127.0.0.1 or [::1].
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const port = parseInt(process.argv[2], 10) || 4174;
const root = path.resolve(process.argv[3] || path.join(__dirname, '..'));
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8', '.map': 'application/json',
};

function answer(res, code, text) { res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(text); }

function handler(req, res) {
  try {
    if (!process.env.HOST) {
      // Only answer when the browser really asked for this computer: another web site cannot then read the preview
      // by pointing its own name at 127.0.0.1.
      const asked = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
      if (asked !== 'localhost' && asked !== '127.0.0.1' && asked !== '[::1]') { answer(res, 403, 'Forbidden'); return; }
    }
    let pathname;
    try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); }
    catch (e) { answer(res, 400, 'Bad request'); return; }
    if (pathname.indexOf('\0') >= 0) { answer(res, 400, 'Bad request'); return; }
    // no dot folders, and no Windows short names (GIT~1 is another spelling of .git on some drives)
    if (pathname.split(/[\\/]/).some(part => part.startsWith('.') || /~\d/.test(part))) { answer(res, 404, 'Not found'); return; }
    let file = path.normalize(path.join(root, pathname));
    if (file !== root && !file.startsWith(root + path.sep)) { answer(res, 403, 'Forbidden'); return; }
    fs.stat(file, (err, st) => {
      if (!err && st.isDirectory()) file = path.join(file, 'index.html');
      fs.readFile(file, (err2, data) => {
        if (err2) { answer(res, 404, 'Not found'); return; }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
        res.end(req.method === 'HEAD' ? undefined : data);
      });
    });
  } catch (e) {
    // A request must never be able to stop the preview.
    try { answer(res, 400, 'Bad request'); } catch (e2) { /* the answer had already started */ }
  }
}

const hosts = process.env.HOST ? [process.env.HOST] : ['127.0.0.1', '::1'];
let pending = hosts.length, up = 0;
function settled() {
  if (--pending > 0) return;
  if (up) console.log('CaliLog preview: http://localhost:' + port + '/  (serving ' + root + ')');
  else { console.error('CaliLog preview could not start on port ' + port); process.exit(1); }
}
hosts.forEach((host) => {
  const server = http.createServer(handler);
  server.on('error', (e) => {
    // A computer without IPv6 has no ::1 to listen on; the IPv4 listener is enough then.
    if (!process.env.HOST && host === '::1' && (e.code === 'EADDRNOTAVAIL' || e.code === 'EAFNOSUPPORT')) { settled(); return; }
    console.error('CaliLog preview could not start on ' + (host.indexOf(':') >= 0 ? '[' + host + ']' : host) + ':' + port + ' (' + (e.code || e.message) + ')');
    process.exit(1);
  });
  server.listen(port, host, () => { up++; settled(); });
});

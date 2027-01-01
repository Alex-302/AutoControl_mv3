// ac_test_server.js - the one static server every live harness in Test/ uses: serves fixtures from any root on 127.0.0.1 and records /__ac_hit pings so code inside a CDP-invisible sandbox frame is still measurable.
//
// WHY: the cdp_* drivers (cdp_dialog_proof.js, cdp_v7_toggle_test.js, cdp_api_* ...) spawn this file as
// a child process; until 2026-12-29 it lived only outside the repo, so the spawn died silently and
// live runs proceeded against chrome-error pages - nine "failures" that measured nothing. Routes:
// static files with no-store + CORS * (path-trapped to root), /slow + /slowimg load-timing fixtures,
// and the /__ac_hit?id=X + /__ac_hits server-side hit log - the only way to prove a manifest-"sandbox"
// iframe body ran and where it stalled (Test/cdp_dialog_proof.js C7, Test/LIVE-BASELINE.md §15.4).
//
// Usage:
//   node Test/ac_test_server.js [rootDir] [port]   (defaults: this folder, 127.0.0.1:18777)
// Requires: none (plain http, no dependencies). Harnesses start it themselves with stdio ignored and hard-fail when the port never binds.
// Exit: prints "listening <port> root=..." and serves until killed; no verdict codes, writes nothing.
'use strict';
/* ============================================================================
 * ac_test_server.js — the one static server every live harness in Test/ uses.
 *
 * WHY: cdp_v7_toggle_test.js (and friends) spawn this file to serve the probe
 * fixtures from Test/ (or any root) on 127.0.0.1. Until 2026-12-29 the script
 * existed only as a copy outside the repository, so `spawn(process.execPath,
 * [path.join(__dirname,'ac_test_server.js'), …])` started a NON-EXISTENT file,
 * the child died silently (stdio ignore) and a live run proceeded against
 * chrome-error pages — nine "failures" that measured nothing. Keep it in the
 * repo, keep it byte-compatible with that copy (/slow and /slowimg handlers
 * included), and make the harnesses hard-fail when it never binds.
 *
 * usage: node Test/ac_test_server.js [rootDir] [port]   (default: this folder, 18777)
 * Routes:  /<file>            static from rootDir, no-store, CORS *
 *          /slow              html page whose image is served after 900 ms
 *          /slowimg           1x1 gif delivered 900 ms late (load-timing fixtures)
 *          /__ac_hit?id=X     records a hit and answers "ok" — the SERVER-SIDE hit log
 *                             is how a frame CDP cannot see (a manifest-"sandbox"
 *                             iframe, see LIVE-BASELINE.md §15.4) is still measured:
 *                             "before" and "after" a blocking call prove whether code
 *                             in it ran and where it stalled (Test/cdp_dialog_proof.js)
 *          /__ac_hits         dumps the recorded hits as JSON and clears them
 * Binds 127.0.0.1 only. Writes: nothing.
 * ========================================================================== */
const http = require('http');
const fs = require('fs');
const path = require('path');
const root = path.resolve(process.argv[2] || __dirname);
const port = Number(process.argv[3] || 18777);
const acHits = [];
http.createServer((req, res) => {
  const clean = decodeURIComponent((req.url || '/').split('?')[0]);
  const file = clean === '/' ? 'index.html' : clean.replace(/^\/+/, '');
  if ((req.url || '').startsWith('/__ac_hits')) {
    const dump = JSON.stringify(acHits.splice(0));
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(dump);
    return;
  }
  if ((req.url || '').startsWith('/__ac_hit')) {
    const m = /[?&]id=([^&]*)/.exec(req.url || '');
    acHits.push({ id: m ? m[1] : '', at: Date.now(), ua: req.headers['user-agent'] || '' });
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
    res.end('ok');
    return;
  }
  if ((req.url || '').startsWith('/slowimg')) {
    setTimeout(() => { res.writeHead(200, { 'Content-Type': 'image/gif' }); res.end(Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')); }, 900);
    return;
  }
  if ((req.url || '').startsWith('/slow')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><title>slow</title></head><body><h1>slow</h1><img src="/slowimg?x=' + Date.now() + '"></body></html>');
    return;
  }
  const fp = path.join(root, file);
  if (!fp.startsWith(root)) { res.writeHead(403); res.end('no'); return; }
  const sendFile = () => fs.readFile(fp, (e, d) => {
    if (e) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); return; }
    const ext = path.extname(fp).toLowerCase();
    const ct = ext === '.json' ? 'application/json' : ext === '.html' ? 'text/html' : 'text/plain';
    res.writeHead(200, { 'Content-Type': ct + '; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
    res.end(d);
  });
  if ((req.url || '').startsWith('/slow')) setTimeout(sendFile, 2500); else sendFile();
}).listen(port, '127.0.0.1', () => console.log('listening ' + port + ' root=' + root));

// build.mjs: CSP と、禁止の API・見えない文字の検査
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build, buildPages, checkLanding, CSP } from '../build.mjs';

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qa-box-build-')), 'index.html');

test('生成した index.html の CSP が要件と同じで、JS と CSS が入る', () => {
  const html = build(tmp());
  const m = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/);
  assert.equal(m[1], CSP);
  assert.equal(CSP, "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; font-src 'none'; form-action 'none'");
  assert.ok(!html.includes('/*__JS__*/') && !html.includes('/*__CSS__*/'));
  assert.ok(html.includes('g.MsgXlsx = api'));
});

test('禁止の API・見えない文字があると止まる', () => {
  const bad = [
    'fetch("x")', 'new XMLHttpRequest()', 'navigator.sendBeacon("x")', 'window.open("x")',
    'el.innerHTML = s', 'el.insertAdjacentHTML("x", s)', 'eval(s)', 'new Function("x")',
    'var s = "' + String.fromCharCode(0x2028) + '"', 'var s = "</script>"',
    'Function("x")()', 'setTimeout("x()", 1)', 'import("x")', 'open("https://x")', 'location.href = u',
    'document.createElement("script")', 'el.setHTMLUnsafe(s)', 'r.createContextualFragment(s)', 'f.srcdoc = s'
  ];
  for (const js of bad) assert.throws(() => build(tmp(), { extraJs: js }), Error, js);
  // 似ているが禁止でないもの
  build(tmp(), { extraJs: 'var prefetch = 1; var o = { fetchedAt: 1 }; el.textContent = s; indexedDB.open("x", 1); var open = {}; d.open = true; setTimeout(f, 1);' });
});

test('--pages: docs に入口と本体を作り、入口は JS・外の URL を持たない', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-box-pages-'));
  const r = buildPages(dir);
  assert.equal(fs.readFileSync(path.join(dir, 'qa-box.html'), 'utf8'), r.tool);
  const landing = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  assert.ok(landing.includes('href="qa-box.html" download="qa-box.html"'));
  assert.ok(!/<script/i.test(landing));
  assert.ok(r.tool.includes("connect-src 'none'"));
});

test('入口の検査: script・外の URL・イベントの属性があると止まる', () => {
  const ok = fs.readFileSync(new URL('../src/landing.html', import.meta.url), 'utf8');
  checkLanding(ok);
  const bad = ['<script>x</script>', '<a href="https://example.com">x</a>', '<img src="//x/y.png">', '<a onclick="x">x</a>', '<link rel="stylesheet" href="a.css">'];
  for (const s of bad) assert.throws(() => checkLanding(ok.replace('</body>', s + '</body>')), Error, s);
});

test('--pages: guide.html（使い方と仕組み）も docs に写り、入口から辿れて、同じ検査が通る', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-box-guide-'));
  const r = buildPages(dir);
  const guide = fs.readFileSync(path.join(dir, 'guide.html'), 'utf8');
  assert.equal(guide, r.guide);
  checkLanding(guide, 'guide.html');
  assert.ok(r.landing.includes('href="guide.html"'));
  // 図は 5 枚（全体の流れ・振り分け・探す・変換・入れた）。marker の id はページの中で重ならない
  assert.equal((guide.match(/<svg\b/g) || []).length, 5);
  const ids = (guide.match(/<marker id="([^"]+)"/g) || []);
  assert.equal(new Set(ids).size, ids.length);
  assert.throws(() => checkLanding(guide.replace('</body>', '<script>x</script></body>'), 'guide.html'), /guide\.html に script/);
});

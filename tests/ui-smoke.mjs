// 画面の通しテスト。index.html を file:// でヘッドレス Chrome / Edge に開き、偽のフォルダ（File System Access API の代わり）で操作して確かめる。
// 使い方: node build.mjs && node tests/ui-smoke.mjs
// 骨組みは pm-knowledge の hub/tests/ui-smoke.mjs と同じ（DevTools Protocol を Node 標準の WebSocket で使う）。
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeXlsx } from './zip.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const html = join(here, '..', 'index.html');
if (!existsSync(html)) { console.error('先に node build.mjs を実行してください'); process.exit(1); }
const URL_ = pathToFileURL(html).href;
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
if (!CHROME) { console.error('Chrome / Edge が見つかりません'); process.exit(1); }

const DBG_PORT = 9341;
const profile = mkdtempSync(join(tmpdir(), 'qa-box-ui-'));
const proc = spawn(CHROME, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${DBG_PORT}`, `--user-data-dir=${profile}`, '--window-size=1440,1000', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let ws;
for (let i = 0; i < 50 && !ws; i++) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${DBG_PORT}/json`)).json();
    const p = list.find((x) => x.type === 'page');
    if (p) ws = new WebSocket(p.webSocketDebuggerUrl);
  } catch { /* 起動待ち */ }
  if (!ws) await sleep(200);
}
if (!ws) { proc.kill(); console.error('Chrome に接続できません'); process.exit(1); }
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0;
const pending = new Map(), errors = [], waiters = [];
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value || a.description).join(' '));
  if (m.method === 'Page.loadEventFired') waiters.splice(0).forEach((w) => w());
});
const send = (method, params = {}) => new Promise((r) => { const id = ++seq; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
await send('Runtime.enable');
await send('Page.enable');

// ---------- ダミーの資料（Node で組んで base64 で渡す） ----------
const b64 = (u8) => Buffer.from(u8).toString('base64');
const ASSETS = {
  xlsx: b64(makeXlsx([{ name: '画面一覧', rows: [['画面ID', '画面名'], ['G-01', 'ログイン']] }, { name: '隠し', hidden: true, rows: [['x']] }])),
  xlsx2: b64(makeXlsx([{ name: '画面一覧', rows: [['画面ID', '画面名'], ['G-01', 'ログイン'], ['G-02', '一覧']] }])),
  team: b64(makeXlsx([{ name: '体制', rows: [['役割', '名前'], ['PM', '架空 太郎']] }])),
  broken: b64(Buffer.from('これは xlsx ではない')),
  cfb: b64(Buffer.from([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1, 0, 0, 0, 0])),
  html: b64(Buffer.from('<html><head><title>運用手順</title></head><body><h1>手順</h1><p>起動する</p></body></html>'))
};

// ---------- ページ側の道具（偽のフォルダ） ----------
function pageTools(ASSETS) {
  const dec = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const err = (name, msg) => { const e = new Error(msg || name); e.name = name; return e; };
  let clock = Date.parse('2026-12-20T10:00:00+09:00');
  const tick = () => (clock += 60000);
  const F = window.FAKE = { failWrite: null, failMkdir: null, failRead: null, failRemove: null };
  class FFile {
    constructor(name, data, parent) { this.kind = 'file'; this.name = name; this.data = data; this.mtime = tick(); this.parent = parent; }
    async getFile() { if (F.failRead && F.failRead(this.name)) throw new DOMException('偽のフォルダが読み取りを断りました', 'NotReadableError'); return new File([this.data], this.name, { lastModified: this.mtime }); }
    async createWritable() {
      const h = this, parts = [];
      return {
        write: async (d) => { if (F.failWrite && F.failWrite(h.name)) throw new DOMException('偽のフォルダが書き込みを断りました', 'NotAllowedError'); parts.push(d); },
        close: async () => { h.data = new Uint8Array(await new Blob(parts).arrayBuffer()); h.mtime = tick(); },
        abort: async () => {}
      };
    }
  }
  class FDir {
    constructor(name) { this.kind = 'directory'; this.name = name; this.map = new Map(); }
    async *values() { for (const v of [...this.map.values()]) yield v; }
    async getDirectoryHandle(n, o) {
      const e = this.map.get(n);
      if (e) { if (e.kind !== 'directory') throw err('TypeMismatchError'); return e; }
      if (!o || !o.create) throw err('NotFoundError');
      if (F.failMkdir && F.failMkdir(n)) throw new DOMException('作れません', 'NotAllowedError');
      const d = new FDir(n); this.map.set(n, d); return d;
    }
    async getFileHandle(n, o) {
      const e = this.map.get(n);
      if (e) { if (e.kind !== 'file') throw err('TypeMismatchError'); return e; }
      if (!o || !o.create) throw err('NotFoundError');
      const f = new FFile(n, new Uint8Array(0), this); this.map.set(n, f); return f;
    }
    async removeEntry(n) {
      if (!this.map.has(n)) throw err('NotFoundError');
      if (F.failRemove && F.failRemove(n)) throw new DOMException('消せません', 'NotAllowedError');
      this.map.delete(n);
    }
    async queryPermission() { return 'granted'; }
    async requestPermission() { return 'granted'; }
  }
  const toBytes = (v) => (v instanceof Uint8Array ? v : typeof v === 'string' && v.startsWith('@') ? dec(ASSETS[v.slice(1)]) : new TextEncoder().encode(String(v)));
  /** spec: { 'a/b.xlsx': '@xlsx' | '文字' | Uint8Array, 'c/': null（空のフォルダ） } */
  F.make = (spec, name) => {
    const root = new FDir(name || 'A案件');
    for (const [path, v] of Object.entries(spec)) {
      const parts = path.split('/');
      let d = root;
      const last = parts.pop();
      for (const p of parts) { if (!d.map.has(p)) d.map.set(p, new FDir(p)); d = d.map.get(p); }
      if (last) d.map.set(last, new FFile(last, toBytes(v), d));
    }
    F.root = root;
    return root;
  };
  F.get = (path) => { let d = F.root; for (const p of path.split('/')) { if (!d || !d.map) return null; d = d.map.get(p); } return d || null; };
  F.text = async (path) => { const f = F.get(path); return f ? new TextDecoder().decode(f.data) : null; };
  F.names = (path) => { const d = F.get(path); return d ? [...d.map.keys()].sort() : []; };
  F.set = (path, v) => { const f = F.get(path); f.data = toBytes(v); f.mtime = tick(); };
  F.index = async () => JSON.parse(await F.text('00_管理/notebooklm/_index.json'));

  window.T = {
    S: () => QbApp.state,
    btn: (text, scope) => [...(scope || document).querySelectorAll('button')].find((b) => b.textContent.trim() === text),
    btnStart: (text, scope) => [...(scope || document).querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(text)),
    sec: (id) => document.getElementById(id),
    row: (rel) => document.querySelector('tr[data-rel="' + CSS.escape(rel) + '"]'),
    rowBtn: (rel, text) => T.btn(text, T.row(rel)),
    view: (kind, rel) => QbApp.state.view[kind].find((r) => r.rel === rel),
    toasts: () => [...document.querySelectorAll('#toast .toast-text')].map((t) => t.textContent),
    clearToasts: () => { document.getElementById('toast').textContent = ''; },
    wait: (ms) => new Promise((r) => setTimeout(r, ms || 50)),
    until: async (fn, ms) => { const t0 = Date.now(); for (;;) { let v; try { v = await fn(); } catch (e) { v = false; } if (v) return v; if (Date.now() - t0 > (ms || 6000)) return false; await new Promise((r) => setTimeout(r, 30)); } },
    idle: () => T.until(() => !QbApp.state.busy && !QbApp.state.scanning),
    /** 偽のフォルダを作って選ぶ */
    open: async (spec, name) => {
      const root = F.make(spec, name);
      window.showDirectoryPicker = async () => root;
      const b = T.btn('案件のフォルダを選ぶ') || T.btn('別のフォルダを選ぶ');
      b.click();
      return T.until(() => QbApp.state.dir === root && !QbApp.state.scanning && document.getElementById('summary'));
    },
    rescan: async () => { T.btn('探し直す').click(); await T.wait(10); return T.idle(); },
    click: async (el) => { el.click(); await T.wait(10); return T.idle(); }
  };
}

// ---------- Q&A の画面の道具（仕様 ③） ----------
const QAFX = Object.fromEntries(['reply', 'reask', 'merge', 'broken'].map((n) => [n, readFileSync(join(here, 'fixtures', 'qa', n + '.md'), 'utf8')]));
function qaTools(FX) {
  window.QAFX = FX;
  // クリップボードは偽物にして、書いた文を見る
  window.CLIP = null;
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.CLIP = t; } } });
  const QS = () => QbQaUi.state();
  Object.assign(T, {
    QS,
    QA: 'A案件',
    qaDir: '00_管理/notebooklm/qa',
    card: (id) => document.querySelector('article.qa-card[data-id="' + id + '"]'),
    cardIds: () => [...document.querySelectorAll('#qa-list article.qa-card')].map((a) => a.getAttribute('data-id')),
    qaIdle: () => T.until(() => QS().loaded && !QS().saving && !QS().dirty && !QS().exporting),
    /** フォルダを開いて Q&A に切り替え、読み終わるまで待つ */
    qaOpen: async (spec) => {
      await T.open(spec || { '00_管理/': null, '01/a.txt': 'x' });
      QbApp.setArea('qa');
      return T.until(() => QS().loaded);
    },
    setText: (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('input')); },
    /** 返答を貼って下見 → 取り込む */
    qaImport: async (text) => {
      T.setText('qa-paste', text);
      T.btn('下見', T.sec('qa-import')).click();
      await T.wait(10);
      const b = T.btnStart('取り込む', T.sec('qa-import'));
      if (!b) return false;
      b.click();
      return T.qaIdle();
    },
    /** カードの「直す」で値を変えて保存 */
    qaEdit: async (id, vals) => {
      T.btn('直す', T.card(id)).click();
      await T.wait(10);
      const form = T.card(id).querySelector('.qa-edit');
      for (const [k, v] of Object.entries(vals)) {
        const el = form.querySelector('[aria-label="' + ({ kind: '種類', status: '状態', source: '根拠', reason: '理由', note: '人のメモ', answer: '回答' })[k] + '"]');
        el.value = v;
      }
      T.btn('保存', form).click();
      await T.wait(10);
      return T.qaIdle();
    },
    qaJson: async () => JSON.parse(await FAKE.text(T.qaDir + '/qa.json')),
    block: (q, o) => {
      o = Object.assign({ kind: '設計・開発', status: '確認済み', a: '回答' }, o);
      return `## 新規\n種類: ${o.kind}\n状態: ${o.status}\n根拠: \n理由: \n### 質問\n${q}\n### 回答\n${o.a}\n`;
    }
  });
}

/** ページを開いて読み込みを待ち、道具を入れる。遷移と評価を同じ式に入れない */
async function open() {
  const loaded = new Promise((r) => waiters.push(r));
  await send('Page.navigate', { url: URL_ });
  await Promise.race([loaded, sleep(8000)]);
  await sleep(150);
  await send('Runtime.evaluate', { expression: `(${pageTools})(${JSON.stringify(ASSETS)})` });
  await send('Runtime.evaluate', { expression: `window.BASE = ${JSON.stringify(BASE)};` });
  await send('Runtime.evaluate', { expression: `(${qaTools})(${JSON.stringify(QAFX)})` });
}
// --shot <フォルダ>: 要所で画面を撮る（1440px と 390px・ライトとダーク）。見た目の確認用で、合否には関わらない
const SHOT_AT = process.argv.indexOf('--shot');
const SHOT_DIR = SHOT_AT >= 0 ? process.argv[SHOT_AT + 1] : null;
async function shot(name) {
  if (!SHOT_DIR) return;
  mkdirSync(SHOT_DIR, { recursive: true });
  for (const [w, hgt] of [[1440, 1000], [390, 844]]) {
    for (const scheme of ['light', 'dark']) {
      await send('Emulation.setDeviceMetricsOverride', { width: w, height: hgt, deviceScaleFactor: 1, mobile: w < 600 });
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
      await sleep(150);
      // ページ全体（下の表まで）を撮る
      const m = await send('Page.getLayoutMetrics');
      const full = m.result.cssContentSize;
      const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: w, height: Math.min(Math.ceil(full.height), 6000), scale: 1 } });
      writeFileSync(join(SHOT_DIR, `${name}-${w}-${scheme}.png`), Buffer.from(r.result.data, 'base64'));
    }
  }
  await send('Emulation.clearDeviceMetricsOverride');
  await send('Emulation.setEmulatedMedia', { features: [] });
}

let failed = 0;
async function run(name, fn) {
  const r = await send('Runtime.evaluate', { expression: `(${fn})()`, awaitPromise: true, returnByValue: true });
  const v = r.result?.result?.value;
  const ex = r.result?.exceptionDetails;
  const ok = !ex && v && v.ok;
  if (!ok) failed++;
  console.log(`${ok ? '✔' : '✖'} ${name}${ok ? '' : ' … ' + JSON.stringify(ex ? ex.exception?.description : v)}`);
  return ok;
}

const BASE = {
  '00_管理/体制図.xlsx': '@team',
  '00_管理/notebooklm/sources/案件ボード_20261229.md': '# 案件ボード',
  '03_設計/仕様.xlsx': '@xlsx',
  '03_設計/画面.html': '@html',
  '03_設計/~$仕様.xlsx': 'lock',
  '03_設計/_old/古.xlsx': '@xlsx',
  '99_アーカイブ/古い.xlsx': '@xlsx',
  '.git/x.html': '@html',
  '06_受領/要件.pdf': 'pdf',
  '06_受領/説明.pptx': 'pptx',
  '06_受領/メモ.txt': 'txt',
  '06_受領/図.png': 'png'
};

try {
  // ================= 表の分け方 =================
  await open();
  await run('起動: フォルダを選ぶボタンが出る', async () => ({ ok: !!T.btn('案件のフォルダを選ぶ') && document.querySelector('meta[http-equiv="Content-Security-Policy"]').content.includes("connect-src 'none'") }));
  await shot('1-empty');
  await run('2 つの表に分かれ、除外が効き、対象外は件数だけ', async () => {
    await T.open(window.BASE);
    const S = T.S();
    const conv = S.view.convert.map((r) => r.rel), asis = S.view.asis.map((r) => r.rel);
    const sum = T.sec('summary').textContent;
    return {
      ok: JSON.stringify(conv) === JSON.stringify(['00_管理\\体制図.xlsx', '03_設計\\仕様.xlsx', '03_設計\\画面.html']) &&
        JSON.stringify(asis) === JSON.stringify(['06_受領\\メモ.txt', '06_受領\\要件.pdf', '06_受領\\説明.pptx']) &&
        S.other === 1 && /対象外 1/.test(sum) && !document.body.textContent.includes('図.png') &&
        !!T.row('03_設計\\仕様.xlsx') && !!T.row('06_受領\\要件.pdf') && T.sec('folder').textContent.includes('管理フォルダ: 00_管理'),
      conv, asis, other: S.other, sum
    };
  });
  await shot('2-loaded');

  // ================= 変換 =================
  await run('まとめて変換で sources\\ に md ができ、_index.json が書かれる', async () => {
    const b = T.btnStart('要るものをまとめて変換');
    const label = b.textContent;
    await T.click(b);
    const names = FAKE.names('00_管理/notebooklm/sources');
    const idx = await FAKE.index();
    const md = await FAKE.text('00_管理/notebooklm/sources/資料_仕様.xlsx.md');
    const S = T.S();
    return {
      ok: label === '要るものをまとめて変換（3 件）' &&
        JSON.stringify(names) === JSON.stringify(['案件ボード_20261229.md', '資料_仕様.xlsx.md', '資料_体制図.xlsx.md', '資料_画面.html.md']) &&
        Object.keys(idx.items).length === 3 && idx.items['03_設計\\仕様.xlsx'].md === '資料_仕様.xlsx.md' &&
        md.startsWith('# 資料: 仕様.xlsx\n\n- 元の場所: 03_設計\\仕様.xlsx') && md.includes('非表示のシート 1 は除いた') && md.includes('| G-01 | ログイン |') &&
        S.view.convert.every((r) => r.conv === 'ok' && r.enter === 'unchecked') &&
        T.toasts().includes('3 件を変換しました（失敗 0 件）'),
      label, names, toasts: T.toasts()
    };
  });
  await run('2 回目は「最新」で、まとめて変換は 0 件', async () => {
    await T.rescan();
    const b = T.btnStart('要るものをまとめて変換');
    return { ok: T.S().view.convert.every((r) => r.conv === 'ok') && b.textContent === '要るものをまとめて変換（0 件）' && b.disabled, label: b.textContent };
  });
  await run('変換が済むと主ボタンが「md をまとめて入れたにする」に替わり、ステップは 3 つで ③ が今ここ', async () => {
    const conv = T.btnStart('要るものをまとめて変換'), md = T.btnStart('md をまとめて入れたにする');
    const steps = [...document.querySelectorAll('#steps .step')];
    const cur = document.querySelector('#steps [aria-current="step"]');
    const copy = T.btn('名前をコピー', T.row('03_設計\\仕様.xlsx'));
    return {
      ok: !conv.classList.contains('primary') && !!md && md.classList.contains('primary') && md.textContent === 'md をまとめて入れたにする（3 件）' &&
        steps.length === 3 && !!cur && cur.textContent.includes('NotebookLM に入れて記録') && cur.textContent.includes('未記録 6 件') && !!copy &&
        T.rowBtn('03_設計\\仕様.xlsx', '変換').classList.contains('quiet') && !document.getElementById('toast').hasAttribute('aria-live'),
      md: md && md.textContent, steps: steps.length, cur: cur && cur.textContent
    };
  });
  await run('元を変えると「更新あり」になり、変換し直すと同じ名前に上書き', async () => {
    FAKE.set('03_設計/仕様.xlsx', '@xlsx2');
    await T.rescan();
    const before = T.view('convert', '03_設計\\仕様.xlsx').conv;
    await T.click(T.rowBtn('03_設計\\仕様.xlsx', '変換'));
    const md = await FAKE.text('00_管理/notebooklm/sources/資料_仕様.xlsx.md');
    const names = FAKE.names('00_管理/notebooklm/sources');
    return { ok: before === 'upd' && md.includes('| G-02 | 一覧 |') && !names.some((n) => /_2\.md$/.test(n)) && T.view('convert', '03_設計\\仕様.xlsx').conv === 'ok', before, names };
  });

  // ================= 入れた印・絞り込み =================
  await run('絞り込み: 既定で「最新かつ入れた」は隠れ、「すべて表示」で出る', async () => {
    await T.click(T.rowBtn('03_設計\\仕様.xlsx', '入れた'));
    const v = T.view('convert', '03_設計\\仕様.xlsx');
    const kept = !!T.row('03_設計\\仕様.xlsx');   // 押した行はその場に残る
    const box = T.sec('convert').querySelector('input[type=checkbox]');
    box.click();
    await T.wait(20);
    const shown = !!T.row('03_設計\\仕様.xlsx');
    T.sec('convert').querySelector('input[type=checkbox]').click();
    await T.wait(20);
    const hidden = !T.row('03_設計\\仕様.xlsx');
    return { ok: v.enter === 'entered' && !v.todo && kept && shown && hidden && T.toasts().includes('「入れた」にしました: 仕様.xlsx'), enter: v.enter, kept, hidden, shown };
  });
  await run('変換する資料: 入れた → 元を変えても「入れた」のまま → 変換し直すと「入れた後に更新あり」', async () => {
    FAKE.set('03_設計/仕様.xlsx', '@xlsx');
    await T.rescan();
    const a = T.view('convert', '03_設計\\仕様.xlsx');
    const s1 = [a.conv, a.enter];
    await T.click(T.rowBtn('03_設計\\仕様.xlsx', '変換'));
    const b = T.view('convert', '03_設計\\仕様.xlsx');
    return { ok: s1[0] === 'upd' && s1[1] === 'entered' && b.conv === 'ok' && b.enter === 'changed' && !!T.row('03_設計\\仕様.xlsx'), s1, s2: [b.conv, b.enter] };
  });
  await run('そのまま入れる資料: 入れた → 元を変えると「入れた後に更新あり」', async () => {
    await T.click(T.rowBtn('06_受領\\要件.pdf', '入れた'));
    const e1 = T.view('asis', '06_受領\\要件.pdf').enter;
    const idx = await FAKE.index();
    FAKE.set('06_受領/要件.pdf', 'pdf の新しい版');
    await T.rescan();
    const e2 = T.view('asis', '06_受領\\要件.pdf').enter;
    return { ok: e1 === 'entered' && idx.items['06_受領\\要件.pdf'].kind === 'asis' && e2 === 'changed', e1, e2 };
  });
  await run('表示中をまとめて入れたにする: 表示中の押せる行だけ', async () => {
    const shown = [...T.sec('asis').querySelectorAll('tbody tr')].map((tr) => tr.dataset.rel);
    const b = T.btnStart('表示中をまとめて入れたにする');
    const label = b.textContent;
    await T.click(b);
    const S = T.S();
    return { ok: label === '表示中をまとめて入れたにする（3 件）' && shown.length === 3 && S.view.asis.every((r) => r.enter === 'entered') && T.sec('asis').querySelectorAll('tbody tr').length === 3, label, shown };
  });
  await open();
  await run('読み込み直すと「前回のフォルダを開く: A案件」が出る（AC-02）', async () => ({ ok: !!(await T.until(() => T.btn('前回のフォルダを開く: A案件'), 3000)) }));

  // ================= 上書きしない・管理フォルダ =================
  await open();
  await run('sources\\ に _index.json に無い同じ名前のファイルがあると _2 で作る', async () => {
    await T.open({ '00_管理/notebooklm/sources/資料_仕様.xlsx.md': '人が置いたメモ', '03_設計/仕様.xlsx': '@xlsx' });
    await T.click(T.btnStart('要るものをまとめて変換'));
    const mine = await FAKE.text('00_管理/notebooklm/sources/資料_仕様.xlsx.md');
    const made = await FAKE.text('00_管理/notebooklm/sources/資料_仕様.xlsx_2.md');
    return { ok: mine === '人が置いたメモ' && !!made && made.startsWith('# 資料: 仕様.xlsx') && T.view('convert', '03_設計\\仕様.xlsx').md === '資料_仕様.xlsx_2.md', mine };
  });
  await open();
  await run('管理フォルダが無いと変換のボタンが押せず、警告が出る', async () => {
    await T.open({ '03_設計/仕様.xlsx': '@xlsx', '06/a.pdf': 'x' });
    const warn = T.sec('folder').querySelector('.warn');
    return {
      ok: !!warn && warn.textContent === '案件のフォルダに『00_管理』（または『管理』）のフォルダがありません。作ってから選び直してください' &&
        T.btnStart('要るものをまとめて変換').disabled && T.rowBtn('03_設計\\仕様.xlsx', '変換').disabled && T.rowBtn('06\\a.pdf', '入れた').disabled &&
        !FAKE.get('00_管理'),
      warn: warn && warn.textContent
    };
  });
  await open();
  await run('管理フォルダが 2 つなら 00_管理 を使う旨が出る', async () => {
    await T.open({ '管理/x.txt': 'x', '00_管理/y.txt': 'y', '03/仕様.xlsx': '@xlsx' });
    await T.click(T.btnStart('要るものをまとめて変換'));
    return { ok: T.sec('folder').textContent.includes('管理フォルダが 2 つあります。00_管理 を使います') && FAKE.names('00_管理/notebooklm/sources').length === 1 && !FAKE.get('管理/notebooklm') };
  });

  // ================= 失敗 =================
  await open();
  await run('壊れた xlsx・パスワード付きを混ぜてもほかは変換され、行に理由が出る', async () => {
    await T.open({ '00_管理/': null, '03/仕様.xlsx': '@xlsx', '03/壊れ.xlsx': '@broken', '03/保護.xlsx': '@cfb', '03/画面.html': '@html' });
    await T.click(T.btnStart('要るものをまとめて変換'));
    const e1 = T.row('03\\壊れ.xlsx').querySelector('.err'), e2 = T.row('03\\保護.xlsx').querySelector('.err');
    return {
      ok: T.toasts().includes('2 件を変換しました（失敗 2 件）') && e1 && e1.textContent === 'ファイルが壊れているか、xlsx ではありません' &&
        e2 && e2.textContent === 'パスワード付きか古い形式の Excel です' && FAKE.names('00_管理/notebooklm/sources').length === 2 &&
        T.view('convert', '03\\壊れ.xlsx').conv === 'new',
      toasts: T.toasts(), e1: e1 && e1.textContent
    };
  });
  await open();
  await run('md の書き込みで例外 → 理由が出て、_index.json は前のまま', async () => {
    await T.open({ '00_管理/': null, '03/仕様.xlsx': '@xlsx', '03/画面.html': '@html' });
    await T.click(T.rowBtn('03\\画面.html', '変換'));
    const before = await FAKE.text('00_管理/notebooklm/_index.json');
    FAKE.failWrite = (n) => n === '資料_仕様.xlsx.md';
    await T.click(T.rowBtn('03\\仕様.xlsx', '変換'));
    FAKE.failWrite = null;
    const after = await FAKE.text('00_管理/notebooklm/_index.json');
    const e = T.row('03\\仕様.xlsx').querySelector('.err');
    return { ok: before === after && !!e && e.textContent.startsWith('書き込めません: ') && T.toasts().includes('0 件を変換しました（失敗 1 件）'), err: e && e.textContent };
  });
  await open();
  await run('_index.json の書き込みで例外 → まとめて変換が止まり、次に探すと md が取り戻される（_2 なし）', async () => {
    await T.open({ '00_管理/': null, '03/a.xlsx': '@xlsx', '03/b.xlsx': '@xlsx' });
    FAKE.failWrite = (n) => n === '_index.json';
    await T.click(T.btnStart('要るものをまとめて変換'));
    FAKE.failWrite = null;
    const names1 = FAKE.names('00_管理/notebooklm/sources');
    const stopped = T.toasts().some((t) => t.startsWith('まとめて変換を止めました。_index.json を書き込めません'));
    const blocked = T.btnStart('要るものをまとめて変換').disabled && T.rowBtn('03\\b.xlsx', '変換').disabled && /探し直す/.test(T.sec('folder').textContent);
    await T.rescan();
    const v = T.view('convert', '03\\a.xlsx');
    await T.click(T.btnStart('要るものをまとめて変換'));
    const names2 = FAKE.names('00_管理/notebooklm/sources');
    return {
      ok: stopped && blocked && JSON.stringify(names1) === JSON.stringify(['資料_a.xlsx.md']) && v.conv === 'upd' && v.md === '資料_a.xlsx.md' &&
        JSON.stringify(names2) === JSON.stringify(['資料_a.xlsx.md', '資料_b.xlsx.md']),
      names1, names2, conv: v.conv, toasts: T.toasts()
    };
  });
  await open();
  await run('探すのに失敗したら、書き込みを止める（古い index で上書きしない）', async () => {
    await T.open({ '00_管理/notebooklm/_index.json': JSON.stringify({ version: 1, tool: 'qa-box', items: { 'x\\y.xlsx': { kind: 'convert', md: '資料_y.xlsx.md' } } }), '03/a.xlsx': '@xlsx' });
    FAKE.failRead = (n) => n === '_index.json';
    await T.rescan();
    FAKE.failRead = null;
    const t = await FAKE.text('00_管理/notebooklm/_index.json');
    const ok = T.btnStart('要るものをまとめて変換').disabled && /フォルダを読めませんでした/.test(T.sec('folder').textContent) && T.toasts().some((x) => x.startsWith('フォルダを読めません'));
    return { ok: ok && t.includes('資料_y.xlsx.md'), folder: T.sec('folder').textContent };
  });
  await open();
  await run('探した後に人が sources\\ に置いた同じ名前のファイルも上書きしない', async () => {
    await T.open({ '00_管理/notebooklm/sources/案件ボード_20261229.md': 'x', '03/仕様.xlsx': '@xlsx' });
    FAKE.get('00_管理/notebooklm/sources').map.set('資料_仕様.xlsx.md', { kind: 'file', name: '資料_仕様.xlsx.md', data: new TextEncoder().encode('後から人が置いた'), mtime: 1, getFile: async function () { return new File([this.data], this.name); }, createWritable: async () => { throw new Error('上書きした'); } });
    await T.click(T.btnStart('要るものをまとめて変換'));
    return { ok: (await FAKE.text('00_管理/notebooklm/sources/資料_仕様.xlsx.md')) === '後から人が置いた' && !!FAKE.get('00_管理/notebooklm/sources/資料_仕様.xlsx_2.md'), names: FAKE.names('00_管理/notebooklm/sources') };
  });
  await open();
  await run('押せない理由が出る・「入れた」の後はフォーカスが次の行へ移る', async () => {
    await T.open({ '03/a.xlsx': '@xlsx', '06/a.pdf': 'x', '06/b.pdf': 'y' });
    const r1 = T.sec('convert').querySelector('.reason');
    const noAdmin = r1 && r1.textContent === '管理フォルダがありません';
    await T.open({ '00_管理/': null, '06/a.pdf': 'x', '06/b.pdf': 'y' });
    const b = T.rowBtn('06\\a.pdf', '入れた');
    b.focus();
    await T.click(b);
    const a = document.activeElement;
    const moved = a && a.closest('tr') && a.closest('tr').dataset.rel === '06\\b.pdf' && a.textContent === '入れた';
    const label = T.rowBtn('06\\b.pdf', '入れた').getAttribute('aria-label') === '入れた: 06\\b.pdf';
    return { ok: noAdmin && moved && label, noAdmin, moved, active: a && a.outerHTML.slice(0, 120) };
  });
  await open();
  await run('壊れた _index.json は _index.broken-*.json に写され、空で作り直され、既存の md が取り戻される', async () => {
    const head = '# 資料: a.xlsx\n\n- 元の場所: 03\\a.xlsx\n- 元の更新: 2026-12-20 10:00\n';
    await T.open({ '00_管理/notebooklm/_index.json': '{壊れ', '00_管理/notebooklm/sources/資料_a.xlsx.md': head, '03/a.xlsx': '@xlsx' });
    const nb = FAKE.names('00_管理/notebooklm');
    const broken = nb.find((n) => /^_index\.broken-\d{8}-\d{6}\.json$/.test(n));
    const copied = broken && (await FAKE.text('00_管理/notebooklm/' + broken));
    const idx = await FAKE.index();
    const v = T.view('convert', '03\\a.xlsx');
    return {
      ok: copied === '{壊れ' && idx.items['03\\a.xlsx'].md === '資料_a.xlsx.md' && v.conv === 'upd' && v.enter === 'unchecked' &&
        T.sec('folder').textContent.includes('_index.json が読めなかったので、' + broken + ' に写して'),
      nb, idx
    };
  });
  await open();
  await run('壊れた _index.json を写せないときは触らず、変換と「入れた」を止める', async () => {
    window.FAKE.failWrite = (n) => n.startsWith('_index.broken-');
    await T.open({ '00_管理/notebooklm/_index.json': '{壊れ', '03/a.xlsx': '@xlsx', '06/a.pdf': 'x' });
    window.FAKE.failWrite = null;
    const t = await FAKE.text('00_管理/notebooklm/_index.json');
    return { ok: t === '{壊れ' && T.btnStart('要るものをまとめて変換').disabled && T.rowBtn('06\\a.pdf', '入れた').disabled && /控えにも写せませんでした/.test(T.sec('folder').textContent) };
  });
  await open();
  await run('「入れた」を押しても表の中のスクロール位置が先頭へ戻らない', async () => {
    const spec = { '00_管理/': null };
    for (let i = 0; i < 80; i++) spec['06/f' + String(i).padStart(2, '0') + '.txt'] = 'x';
    await T.open(spec);
    const box = () => T.sec('asis').querySelector('.scroll');
    box().scrollTop = 900;
    const before = box().scrollTop;
    await T.click(T.rowBtn('06\\f40.txt', '入れた'));
    const after = box().scrollTop;
    return { ok: before > 0 && after === before && T.view('asis', '06\\f40.txt').enter === 'entered', before, after };
  });
  await open();
  await run('5,001 件のフォルダで打ち切りの旨が出る', async () => {
    const spec = { '00_管理/': null };
    for (let i = 0; i < 5001; i++) spec['01/f' + i + '.txt'] = 'x';
    await T.open(spec);
    return { ok: T.S().cut && T.sec('folder').textContent.includes('ファイルが 5,000 件を超えたので、そこで探すのを打ち切りました') && T.S().view.asis.length === 5000 };
  });
  await open();
  await run('「使い方と印の意味」を開くと全体の流れの図が出て、描き直しても 1 枚のまま', async () => {
    const d = T.sec('help').querySelector('details');
    d.open = true;
    QbApp.render();
    const svgs = T.sec('help').querySelectorAll('.help-flow svg');
    const boxes = T.sec('help').querySelectorAll('.help-flow svg rect').length;
    return { ok: T.sec('help').querySelector('details').open && svgs.length === 1 && boxes > 7 && T.sec('help').textContent.includes('① フォルダを選ぶ'), svgs: svgs.length, boxes };
  });
  // ================= Q&A（仕様 ③） =================
  await open();
  await run('Q&A: 切り替えても資料の絞り込みが残る・ステップは Q&A で隠れる・変換中も切り替えられる', async () => {
    await T.open(window.BASE);
    const tabs = [...document.querySelectorAll('#area .area-tab')].map((b) => b.textContent + (b.getAttribute('aria-current') === 'page' ? '*' : ''));
    const box = T.sec('convert').querySelector('input[type=checkbox]');
    box.click();
    await T.wait(10);
    QbApp.setArea('qa');
    await T.until(() => QbQaUi.state().loaded);
    const stepsHidden = document.getElementById('steps').hidden && !T.sec('convert') && !!T.sec('qa-import');
    T.btn('資料', T.sec('folder') && document.getElementById('area')).click();
    await T.wait(10);
    const kept = T.S().showAll.convert && T.sec('convert').querySelector('input[type=checkbox]').checked && !document.getElementById('steps').hidden;
    T.S().busy = true;
    QbApp.render();
    const tab = T.btn('Q&A', document.getElementById('area'));
    const enabled = !tab.disabled;
    tab.click();
    const moved = T.S().area === 'qa';
    T.S().busy = false;
    QbApp.setArea('files');
    return { ok: tabs.join() === '資料*,Q&A' && stepsHidden && kept && enabled && moved, tabs, stepsHidden, kept, enabled, moved };
  });
  await open();
  await run('Q&A: 管理フォルダが無い案件では案内だけが出る', async () => {
    await T.open({ '01/a.txt': 'x' });
    QbApp.setArea('qa');
    await T.wait(20);
    return { ok: !!T.sec('qa-none') && T.sec('qa-none').textContent.includes('管理フォルダがありません') && !T.sec('qa-import') };
  });
  await open();
  await run('Q&A: 指示文をコピー → 貼って下見 → 取り込むと qa.json ができ、種類別に件数と内訳が出る', async () => {
    await T.qaOpen();
    T.btn('指示文をコピー').click();
    await T.wait(10);
    const prompt = window.CLIP || '';
    T.setText('qa-paste', QAFX.reply);
    T.btn('下見', T.sec('qa-import')).click();
    await T.wait(10);
    const rows = T.sec('qa-import').querySelectorAll('.qa-plan tbody tr').length;
    const noFile = !FAKE.get(T.qaDir + '/qa.json');
    T.btnStart('取り込む', T.sec('qa-import')).click();
    await T.qaIdle();
    const j = await T.qaJson();
    const kinds = [...document.querySelectorAll('#qa-list .qa-kind-name')].map((e) => e.textContent);
    const head = [...document.querySelectorAll('#qa-list .qa-kind > summary')].find((s) => s.textContent.includes('提供データの理解')).textContent;
    return {
      ok: prompt.includes('## 新規') && prompt.includes('回答が怪しい') && rows === 4 && noFile && j.items.length === 4 && j.version === 3 &&
        kinds.join() === '提供データの理解,要件・仕様,運用・移行,進め方・体制' && head.includes('1 件') && head.includes('要確認 1') &&
        T.toasts().some((t) => t.includes('追加 4 件')) && T.cardIds().length === 4 && !!T.card('Q-001').querySelector('.qa-answer table'),
      rows, kinds, head, n: j.items.length
    };
  });
  await run('Q&A: 状態・関係する ID・検索で絞り込め、0 件なら文言が出る', async () => {
    T.btnStart('要確認', T.sec('qa-filter')).click();
    await T.wait(10);
    const a = T.cardIds().join();
    T.btn('すべて ' + 4, T.sec('qa-filter')).click();
    await T.wait(10);
    T.btn('DEC-003', T.card('Q-002')).click();
    await T.wait(10);
    const b = T.cardIds().join() + '|' + document.getElementById('qa-ref').value + (document.activeElement && document.activeElement.id === 'qa-reftag' ? '|tag' : '');
    T.btn('絞り込みを外す').click();
    await T.wait(10);
    // 検索の欄は作り直さない（フォーカスも欄もそのまま）。変換中は一覧を描き直さず、確定してから描く
    const s0 = document.getElementById('qa-search');
    s0.focus();
    s0.dispatchEvent(new CompositionEvent('compositionstart'));
    T.setText('qa-search', 'ﾊﾞｯﾁ 再実行');
    await T.wait(250);
    const whileComposing = T.cardIds().length;
    s0.dispatchEvent(new CompositionEvent('compositionend'));
    await T.wait(250);
    const c = T.cardIds().join();
    const focused = document.activeElement === s0 && document.getElementById('qa-search') === s0 && !document.getElementById('qa-clear').hidden;
    T.setText('qa-search', '無い語のならび');
    await T.wait(250);
    const none = T.sec('qa-list').textContent.includes('当てはまる Q&A はありません');
    T.setText('qa-search', '');
    await T.wait(250);
    const cleared = document.getElementById('qa-clear').hidden && T.cardIds().length === 4;
    return { ok: a === 'Q-002' && b === 'Q-002|DEC-003|tag' && whileComposing === 4 && c === 'Q-003' && focused && none && cleared, a, b, c, whileComposing, focused, cleared };
  });
  await run('Q&A: 「直す」の入力中に絞り込んでも打った値は消えず、絞り込みで外れても出し続ける', async () => {
    T.btn('直す', T.card('Q-001')).click();
    await T.wait(10);
    const firstFocused = document.activeElement && document.activeElement.tagName === 'SELECT' && T.card('Q-001').contains(document.activeElement);
    const note = T.card('Q-001').querySelector('.qa-edit [aria-label="人のメモ"]');
    note.value = '打ちかけ';
    note.dispatchEvent(new Event('input'));
    T.btnStart('要確認', T.sec('qa-filter')).click();
    await T.wait(10);
    const kept = !!T.card('Q-001') && T.card('Q-001').querySelector('.qa-edit [aria-label="人のメモ"]').value === '打ちかけ';
    T.btnStart('すべて', T.sec('qa-filter')).click();
    await T.wait(10);
    T.btn('やめる', T.card('Q-001')).click();
    await T.wait(10);
    const back = document.activeElement && document.activeElement.getAttribute('data-op') === 'edit' && T.card('Q-001').contains(document.activeElement);
    T.btn('直す', T.card('Q-001')).click();
    await T.wait(10);
    const fresh = T.card('Q-001').querySelector('.qa-edit [aria-label="人のメモ"]').value === '';
    T.btn('やめる', T.card('Q-001')).click();
    await T.wait(10);
    return { ok: firstFocused && kept && back && fresh && !T.QS().draft, firstFocused, kept, back, fresh };
  });
  await run('Q&A: 手で直した状態は聞き直しの返答でも残り、回答は更新されて前の版に入る', async () => {
    await T.qaEdit('Q-002', { status: '回答が怪しい', note: '担当者に確認中' });
    await T.qaImport(QAFX.reask);
    const j = await T.qaJson();
    const it = j.items.find((x) => x.id === 'Q-002');
    const prevShown = T.card('Q-002').textContent.includes('前の版 1 件');
    return { ok: it.status === '回答が怪しい' && it.edited.status === true && it.note === '担当者に確認中' && it.answer.includes('10 桁に統一') && it.prevAnswers.length === 1 && prevShown, it };
  });
  await run('Q&A: 下見の後に Q&A が変わると、取り込むで下見を捨ててやり直させる', async () => {
    T.setText('qa-paste', T.block('新しい質問'));
    T.btn('下見', T.sec('qa-import')).click();
    await T.wait(10);
    await T.qaEdit('Q-001', { note: 'メモ' });
    T.clearToasts();
    T.btnStart('取り込む', T.sec('qa-import')).click();
    await T.wait(10);
    return { ok: T.toasts().some((t) => t.includes('下見をやり直してください')) && !T.QS().plan && (await T.qaJson()).items.length === 4 };
  });
  await run('Q&A: 1MB を超える文は読まずに文言が出る', async () => {
    T.clearToasts();
    T.setText('qa-paste', 'x'.repeat(1000001));
    T.btn('下見', T.sec('qa-import')).click();
    await T.wait(10);
    const ok = T.toasts().some((t) => t.includes('貼った文が大きすぎます（1MB まで）')) && !T.QS().plan;
    T.setText('qa-paste', '');
    return { ok };
  });
  await run('Q&A: 言い換えをまとめると一覧から外れ、「まとめを外す」で戻る', async () => {
    await T.qaImport(T.block('帳票の締めの日付は？', { kind: '要件・仕様', status: '要確認' }) + T.block('顧客コードは何桁？', { kind: '提供データの理解' }));
    T.btn('まとめの依頼文をコピー').click();
    await T.wait(10);
    const req = window.CLIP || '';
    T.setText('qa-merge-paste', QAFX.merge);
    T.btn('下見', T.sec('qa-tools')).click();
    await T.wait(10);
    const boxes = [...T.sec('qa-tools').querySelectorAll('.qa-groups > li > label input')];
    const ng = boxes[1].disabled;
    boxes[0].click();
    await T.wait(10);
    T.btnStart('まとめる（1 組）', T.sec('qa-tools')).click();
    await T.qaIdle();
    const merged = !T.cardIds().includes('Q-005') && T.card('Q-001').textContent.includes('言い換え 1 件') && (await T.qaJson()).items.find((x) => x.id === 'Q-005').mergedInto === 'Q-001';
    const d = T.card('Q-001').querySelector('details[data-key="al:Q-001"]');
    d.open = true;
    await T.wait(10);
    T.btn('まとめを外す', T.card('Q-001')).click();
    await T.qaIdle();
    const back = T.cardIds().includes('Q-005') && (await T.qaJson()).items.find((x) => x.id === 'Q-005').mergedInto === '';
    return { ok: req.includes('Q-006 [提供データの理解] 顧客コードは何桁？') && ng && merged && back, ng, merged, back };
  });
  await run('Q&A: 人に聞くことの一覧と件数・コピー', async () => {
    const sum = T.sec('qa-tools').querySelector('details[data-key="ask"] > summary').textContent;
    window.CLIP = null;
    T.btn('人に聞くことをコピー').click();
    await T.wait(10);
    return { ok: sum.startsWith('一覧 2 件') && (window.CLIP || '').startsWith('人に聞くこと（2 件）') && window.CLIP.includes('- Q-005 帳票の締めの日付は？') && window.CLIP.includes('- Q-003 夜間バッチ'), sum, clip: window.CLIP };
  });
  await run('Q&A: 聞き直しの文（1 件・カードから）', async () => {
    window.CLIP = null;
    T.btnStart('怪しい回答を聞き直す').click();
    await T.wait(10);
    const many = window.CLIP || '';
    T.btn('聞き直しの文をコピー', T.card('Q-004')).click();
    await T.wait(10);
    const one = window.CLIP || '';
    return { ok: many.includes('## Q-002') && many.includes('## Q-004') && one.includes('「## Q-004」のまま') && !one.includes('Q-002'), many, one };
  });
  await run('Q&A: 削除は画面の中で確かめてから消える', async () => {
    T.btn('削除', T.card('Q-006')).click();
    await T.wait(10);
    const asked = !!T.card('Q-006').querySelector('.qa-confirm') && !!T.card('Q-006');
    const toCancel = document.activeElement && document.activeElement.getAttribute('data-op') === 'cancel-del';
    T.btn('消す', T.card('Q-006')).click();
    await T.qaIdle();
    const toHead = document.activeElement && document.activeElement.tagName === 'H2';
    return { ok: asked && toCancel && toHead && !T.card('Q-006') && !(await T.qaJson()).items.some((x) => x.id === 'Q-006'), toCancel, toHead };
  });
  await run('Q&A: Q&A 集を qa\\Q&A集_YYYYMMDD.md に書き、もう一度で同じファイルを上書きする', async () => {
    T.btn('Q&A 集を書き出す').click();
    await T.qaIdle();
    const names1 = FAKE.names(T.qaDir).filter((n) => n.startsWith('Q&A集_'));
    const t1 = await FAKE.text(T.qaDir + '/' + names1[0]);
    await T.qaEdit('Q-001', { note: '書き出しの後に直した' });
    T.btn('Q&A 集を書き出す').click();
    await T.qaIdle();
    const names2 = FAKE.names(T.qaDir).filter((n) => n.startsWith('Q&A集_'));
    const t2 = await FAKE.text(T.qaDir + '/' + names2[0]);
    return { ok: names1.length === 1 && /^Q&A集_\d{8}\.md$/.test(names1[0]) && names2.join() === names1.join() && t1.startsWith('# Q&A 集') && !t1.includes('書き出しの後に直した') && t2.includes('書き出しの後に直した') && t2.includes('## 要件・仕様'), names1, names2 };
  });
  await run('Q&A: 控えは最初の書き換えで 1 本、10 分以内の次では増えない', async () => {
    const n = FAKE.names(T.qaDir + '/history').length;
    await T.qaEdit('Q-001', { note: 'もう一度' });
    const n2 = FAKE.names(T.qaDir + '/history').length;
    return { ok: n === 1 && n2 === 1 && /^qa_\d{8}-\d{6}\.json$/.test(FAKE.names(T.qaDir + '/history')[0]), n, n2 };
  });
  await run('Q&A: Q&A の操作で sources\\ と _index.json は変わらない', async () => {
    return { ok: FAKE.names('00_管理/notebooklm/sources').length === 0 && !FAKE.get('00_管理/notebooklm/_index.json') && FAKE.names('00_管理/notebooklm').join() === 'qa' };
  });
  await open();
  await run('Q&A: 控えが 31 本あると 30 本に減り、qa_ の形でないものは消えない', async () => {
    const spec = { '00_管理/notebooklm/qa/qa.json': JSON.stringify({ app: 'qa-box', kind: 'qa', version: 3, lastId: 0, items: [] }), '00_管理/notebooklm/qa/history/メモ.json': '{}' };
    for (let i = 0; i < 31; i++) spec['00_管理/notebooklm/qa/history/qa_20261201-0000' + String(i).padStart(2, '0') + '.json'] = '{}';
    await T.qaOpen(spec);
    await T.qaImport(T.block('控えの確かめ'));
    const names = FAKE.names(T.qaDir + '/history');
    const qa = names.filter((n) => n.startsWith('qa_'));
    return { ok: qa.length === 30 && names.includes('メモ.json') && !qa.includes('qa_20261201-000000.json') && !qa.includes('qa_20261201-000001.json'), n: qa.length };
  });
  await run('Q&A: 外から書き換えると保存が止まり、変更のボタンが押せず、コピーはできる', async () => {
    FAKE.set(T.qaDir + '/qa.json', JSON.stringify({ app: 'qa-box', kind: 'qa', version: 3, lastId: 0, items: [] }));
    const before = await FAKE.text(T.qaDir + '/qa.json');
    T.clearToasts();
    await T.qaEdit('Q-001', { note: '外の後' });
    const banner = T.sec('qa-status') && T.sec('qa-status').textContent;
    const after = await FAKE.text(T.qaDir + '/qa.json');
    window.CLIP = null;
    T.btn('指示文をコピー').click();
    await T.wait(10);
    return {
      ok: !!banner && banner.includes('qa.json がほかで書き換えられています') && banner.includes('保存できていない変更があります') && after === before &&
        T.btn('直す', T.card('Q-001')).disabled && T.btn('下見', T.sec('qa-import')).disabled && T.btn('Q&A 集を書き出す').disabled && !!window.CLIP,
      banner
    };
  });
  await run('Q&A: 開き直すと最後に保存した状態に戻る・外から消されても止まる', async () => {
    T.btn('開き直す').click();
    await T.until(() => T.QS().loaded);
    const reset = T.cardIds().length === 0 && !T.QS().blocked;
    await T.qaImport(T.block('消される前'));
    FAKE.get(T.qaDir).map.delete('qa.json');
    await T.qaEdit('Q-001', { note: '消された後' });
    return { ok: reset && T.QS().blocked.includes('ほかで書き換えられています') && !FAKE.get(T.qaDir + '/qa.json'), blocked: T.QS().blocked };
  });
  for (const [label, setup, name] of [
    ['qa.json に書けない', () => { FAKE.failWrite = (n) => n === 'qa.json'; }, 'qa.json を書けません'],
    ['控えに書けない', () => { FAKE.failWrite = (n) => n.startsWith('qa_'); }, '控えを書けません']
  ]) {
    await open();
    await run('Q&A: ' + label + 'と止まり、qa.json は前のまま', `async () => {
      await T.qaOpen({ '00_管理/notebooklm/qa/qa.json': JSON.stringify({ app: 'qa-box', kind: 'qa', version: 3, lastId: 0, items: [] }) });
      const before = await FAKE.text(T.qaDir + '/qa.json');
      (${setup})();
      await T.qaImport(T.block('書けない'));
      FAKE.failWrite = null;
      const after = await FAKE.text(T.qaDir + '/qa.json');
      return { ok: T.QS().blocked.startsWith(${JSON.stringify(name)}) && after === before && T.btn('直す', T.card('Q-001')).disabled, blocked: T.QS().blocked };
    }`);
  }
  await open();
  await run('Q&A: qa フォルダを作れないと止まる', async () => {
    await T.qaOpen();
    FAKE.failMkdir = (n) => n === 'qa';
    await T.qaImport(T.block('作れない'));
    FAKE.failMkdir = null;
    return { ok: T.QS().blocked.startsWith('qa フォルダを作れません') && !FAKE.get(T.qaDir), blocked: T.QS().blocked };
  });
  for (const [label, body, msg] of [
    ['壊れた JSON', '"{壊れた"', 'JSON として読めません'],
    ['新しい版', 'JSON.stringify({ app: "qa-box", kind: "qa", version: 4, items: [] })', '新しい版のファイルです（version 4）'],
    ['20MB 超え', 'new Uint8Array(20 * 1024 * 1024 + 1)', 'qa.json が大きすぎます（20MB まで）']
  ]) {
    await open();
    await run('Q&A: ' + label + 'の qa.json では止まり、qa.json に触らない', `async () => {
      await T.qaOpen({ '00_管理/notebooklm/qa/qa.json': ${body} });
      const f = FAKE.get(T.qaDir + '/qa.json'), m = f.mtime, size = f.data.length;
      const sec = T.sec('qa-error');
      return { ok: !!sec && sec.textContent.includes(${JSON.stringify(msg)}) && sec.textContent.includes('history') && !T.sec('qa-import') && f.mtime === m && f.data.length === size, text: sec && sec.textContent };
    }`);
  }
  await open();
  await run('Q&A: 語の一覧に無い状態は直して知らせ、読んだだけでは qa.json を書かない', async () => {
    const j = { app: 'qa-box', kind: 'qa', version: 3, lastId: 1, items: [{ id: 'Q-001', kind: '設計', status: 'たぶん', question: 'q', answer: 'a' }] };
    await T.qaOpen({ '00_管理/notebooklm/qa/qa.json': JSON.stringify(j) });
    const f = FAKE.get(T.qaDir + '/qa.json'), m = f.mtime;
    await T.wait(50);
    const s = T.sec('qa-status') && T.sec('qa-status').textContent;
    return { ok: !!s && s.includes('読み込みで直したところ: 2 件') && f.mtime === m && T.card('Q-001').textContent.includes('要確認'), s };
  });

  if (SHOT_DIR) {
    // 撮るときだけ: 途中（変換済み・未記録あり）と、全部済んだ画面
    await open();
    await send('Runtime.evaluate', { expression: `(async () => { await T.open(window.BASE); await T.click(T.btnStart('要るものをまとめて変換')); T.clearToasts(); })()`, awaitPromise: true });
    await shot('3-converted');
    await send('Runtime.evaluate', { expression: `(async () => { await T.click(T.btnStart('表示中をまとめて入れたにする')); for (const r of T.S().view.convert) { const b = T.rowBtn(r.rel, '入れた'); if (b && !b.disabled) await T.click(b); } T.clearToasts(); window.scrollTo(0, 0); })()`, awaitPromise: true });
    await shot('4-alldone');
    // Q&A: 取り込んで、まとめを 1 つ・手で直したものを 1 つ
    await open();
    await send('Runtime.evaluate', { expression: `(async () => {
      await T.qaOpen();
      await T.qaImport(QAFX.reply);
      await T.qaImport(T.block('帳票の締めの日付は？', { kind: '要件・仕様', status: '要確認' }));
      QbQaUi.state().open['import'] = false;
      T.setText('qa-merge-paste', '代表: Q-001 / まとめる: Q-005');
      T.btn('下見', T.sec('qa-tools')).click();
      await T.wait(10);
      T.sec('qa-tools').querySelector('.qa-groups input').click();
      await T.wait(10);
      T.btnStart('まとめる', T.sec('qa-tools')).click();
      await T.qaIdle();
      await T.qaEdit('Q-002', { note: '担当者に確認中' });
      await T.qaImport(QAFX.reask);
      QbQaUi.state().open['al:Q-001'] = true;
      QbQaUi.state().open['prev:Q-002'] = true;
      QbApp.render();
      T.clearToasts();
      window.scrollTo(0, 0);
    })()`, awaitPromise: true });
    await shot('5-qa');
  }
} finally {
  const ok = errors.length === 0;
  if (!ok) failed++;
  console.log(`${ok ? '✔' : '✖'} 例外と console.error が 0${ok ? '' : ' … ' + JSON.stringify(errors)}`);
  ws.close();
  proc.kill();
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* Chrome が掴んでいることがある */ }
}
console.log(failed ? `✖ ${failed} 件失敗` : '✔ すべて通過');
process.exit(failed ? 1 : 0);

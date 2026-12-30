// 画面の通しテスト。index.html を file:// でヘッドレス Chrome / Edge に開き、偽のフォルダ（File System Access API の代わり）で操作して確かめる。
// 使い方: node build.mjs && node tests/ui-smoke.mjs
// 骨組みは pm-knowledge の hub/tests/ui-smoke.mjs と同じ（DevTools Protocol を Node 標準の WebSocket で使う）。
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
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
  const F = window.FAKE = { failWrite: null, failMkdir: null, failRead: null };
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

/** ページを開いて読み込みを待ち、道具を入れる。遷移と評価を同じ式に入れない */
async function open() {
  const loaded = new Promise((r) => waiters.push(r));
  await send('Page.navigate', { url: URL_ });
  await Promise.race([loaded, sleep(8000)]);
  await sleep(150);
  await send('Runtime.evaluate', { expression: `(${pageTools})(${JSON.stringify(ASSETS)})` });
  await send('Runtime.evaluate', { expression: `window.BASE = ${JSON.stringify(BASE)};` });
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
  if (SHOT_DIR) {
    // 撮るときだけ: 途中（変換済み・未記録あり）と、全部済んだ画面
    await open();
    await send('Runtime.evaluate', { expression: `(async () => { await T.open(window.BASE); await T.click(T.btnStart('要るものをまとめて変換')); T.clearToasts(); })()`, awaitPromise: true });
    await shot('3-converted');
    await send('Runtime.evaluate', { expression: `(async () => { await T.click(T.btnStart('表示中をまとめて入れたにする')); for (const r of T.S().view.convert) { const b = T.rowBtn(r.rel, '入れた'); if (b && !b.disabled) await T.click(b); } T.clearToasts(); window.scrollTo(0, 0); })()`, awaitPromise: true });
    await shot('4-alldone');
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

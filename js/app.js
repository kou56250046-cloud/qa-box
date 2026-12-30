/*
 * 画面。案件のフォルダを選ぶ → 探す → 2 つの表（変換する・そのまま入れる）→ 変換・入れた。
 * 資料由来の文字は textContent でだけ描く。書くのは <管理フォルダ>\notebooklm\ の下だけ。
 * 仕様: .claude/specs/qa-box-convert/
 */
(function (g) {
  'use strict';
  var U = g.QbUtil, Scan = g.QbScan, Src = g.QbSources, Store = g.QbStore;
  var MAX_BYTES = 50 * 1024 * 1024;
  var NB = 'notebooklm', SOURCES = 'sources', INDEX = '_index.json';
  var HEAD_BYTES = 2048;
  var INDEX_MAX = 10 * 1024 * 1024;   // _index.json の大きさの上限

  var S = {
    prev: null,          // 前回のフォルダ（IndexedDB）
    dir: null,           // 選んだ案件のフォルダ
    admin: null, adminAll: [],
    files: [], other: 0, cut: false, deep: false,
    index: Src.empty(), mdNames: [],
    view: { convert: [], asis: [], missing: [] },
    showAll: { convert: false, asis: false },
    errors: {},          // rel → 失敗の理由
    notes: {},           // rel → 注意（50 万字を超えた）
    idxBlocked: null,    // _index.json を扱えないときの理由（変換と「入れた」を止める）
    idxNote: null,       // 壊れた _index.json を写したときの知らせ
    busy: false, scanning: false, progress: 0,
    conv: null,          // 変換中の { i, n, name }
    last: null,          // 直近の変換の結果（トーストが消えても出す）
    keep: {},            // 「入れた」を押した行。次に探すか表示を切り替えるまで隠さない
    pendingFocus: null,  // 処理中で戻せなかったフォーカスの行き先
    area: 'files'        // 画面: files（資料）／ qa（Q&A。js/ui-qa.js。仕様 ③）
  };

  // ---------- 描画の道具 ----------

  function h(tag, attrs, kids) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'text') el.textContent = v;
      else if (k === 'class') el.className = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'disabled' || k === 'checked' || k === 'open') el[k] = !!v;
      else el.setAttribute(k, v === true ? '' : String(v));
    });
    (kids || []).forEach(function (c) { if (c != null && c !== false) el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return el;
  }

  function toast(msg, isError) {
    var box = document.getElementById('toast');
    var t = h('div', { class: 'toast' + (isError ? ' error' : ''), role: isError ? 'alert' : 'status' }, [h('span', { class: 'toast-text', text: msg })]);
    function close() { if (t.parentNode) t.parentNode.removeChild(t); }
    // 失敗は見落とさないよう、閉じるまで残す
    if (isError) t.appendChild(h('button', { class: 'toast-close', 'aria-label': 'この知らせを閉じる', text: '×', onclick: close }));
    else setTimeout(close, 5000);
    box.appendChild(t);
  }

  function errText(e) { return (e && (e.message || e.name)) || String(e); }
  function baseName(rel) { var p = rel.split('\\'); return p[p.length - 1]; }
  function canWrite() { return !!(S.dir && S.admin && !S.idxBlocked && !S.busy && !S.scanning); }

  // ---------- 管理フォルダの下 ----------

  async function nbDir(create) {
    var admin = await Store.subDir(S.dir, S.admin, false);
    if (!admin) throw new Error('管理フォルダ（' + S.admin + '）が見つかりません');
    return Store.subDir(admin, NB, create);
  }
  async function sourcesDir(create) {
    var nb = await nbDir(create);
    return nb ? Store.subDir(nb, SOURCES, create) : null;
  }
  async function saveIndex(index) {
    var nb = await nbDir(true);
    await Store.writeFile(nb, INDEX, Src.stringify(index));
  }
  /** _index.json に書けなかった。画面の index と実際の中身がずれるので、探し直すまで書き込みを止める（書いた md は探し直すと取り戻す） */
  function blockIndex(e) {
    S.idxBlocked = '_index.json を書き込めませんでした（' + errText(e) + '）。「探し直す」を押してください。変換と「入れた」を止めています';
  }
  function cloneIndex() { return JSON.parse(JSON.stringify(S.index)); }

  /** _index.json を読む。壊れていれば写してから空で上書きする（AC-21） */
  async function loadIndex() {
    S.idxBlocked = null;
    S.idxNote = null;
    var nb = await nbDir(false);
    if (!nb) return Src.empty();
    var f = await Store.readFile(nb, INDEX);
    if (!f) return Src.empty();
    if (f.size > INDEX_MAX) {
      // 普通は数百 KB。大きすぎるものは作り直さず（消さず）、触らないで止める
      S.idxBlocked = '_index.json が大きすぎます（' + U.size(f.size) + '）。中身を確かめてください。変換と「入れた」を止めています';
      return Src.empty();
    }
    var r = Src.parseIndex(await f.text());
    if (r.ok) return r.index;
    var name = Src.brokenName(new Date());
    try {
      await Store.writeFile(nb, name, await f.arrayBuffer());
    } catch (e) {
      S.idxBlocked = '_index.json が読めず、控えにも写せませんでした（' + errText(e) + '）。変換と「入れた」を止めています';
      return Src.empty();
    }
    try {
      await Store.writeFile(nb, INDEX, Src.stringify(Src.empty()));
    } catch (e) {
      S.idxBlocked = '_index.json が読めず、作り直せませんでした（' + errText(e) + '）。変換と「入れた」を止めています';
      return Src.empty();
    }
    S.idxNote = '_index.json が読めなかったので、' + name + ' に写して空から作り直しました。入れた印は「未確認」に戻ります';
    return Src.empty();
  }

  /** sources\ の md のうち _index.json に載っていないものを取り戻す（AC-10b） */
  async function reclaim() {
    var src = await sourcesDir(false);
    var names = await Store.fileNames(src);
    S.mdNames = names;
    var list = Src.untracked(S.index, names);
    if (!list.length) return;
    var heads = [];
    for (var i = 0; i < list.length; i++) {
      try { heads.push({ name: list[i], head: await Store.readHead(src, list[i], HEAD_BYTES) }); } catch (e) { /* 読めないものは人のファイル */ }
    }
    var next = cloneIndex();
    var got = Src.reclaim(next, heads);
    if (!got.length) return;
    if (S.idxBlocked) return;
    try { await saveIndex(next); S.index = next; } catch (e) { blockIndex(e); toast('_index.json を書き込めません: ' + errText(e), true); }
  }

  // ---------- 開く・探す ----------

  async function openDir(dir) {
    try {
      if (!(await Store.ensurePerm(dir))) { toast('フォルダの読み書きが許可されませんでした', true); return; }
    } catch (e) { toast('フォルダを開けません: ' + errText(e), true); return; }
    await Store.remember(dir);
    S.prev = dir;
    S.dir = dir;
    S.errors = {};
    S.notes = {};
    if (g.QbQaUi) g.QbQaUi.reset();   // Q&A は開き直したフォルダから読み直す
    await scan();
  }

  async function pick() {
    var dir;
    try { dir = await Store.pickDir(); } catch (e) { if (e && e.name === 'AbortError') return; toast('フォルダを選べません: ' + errText(e), true); return; }
    await openDir(dir);
  }

  async function scan() {
    if (!S.dir || S.scanning) return;
    S.scanning = true;
    S.progress = 0;
    S.keep = {};
    // 前のフォルダ・前の回の状態を残さない（途中で失敗したとき、古い index で書かないように）
    S.admin = null;
    S.adminAll = [];
    S.files = [];
    S.other = 0;
    S.cut = false;
    S.deep = false;
    S.index = Src.empty();
    S.mdNames = [];
    S.idxBlocked = null;
    S.idxNote = null;
    render();
    try {
      var p = Scan.pickAdmin(await Store.dirNames(S.dir));
      var w = await Store.walk(S.dir, p.name, function (n) { S.progress = n; render(); });
      S.admin = p.name;
      S.adminAll = p.all;
      S.files = w.files;
      S.other = w.other;
      S.cut = w.cut;
      S.deep = w.deep;
      if (S.admin) {
        S.index = await loadIndex();
        await reclaim();
      }
    } catch (e) {
      S.idxBlocked = 'フォルダを読めませんでした（' + errText(e) + '）。「探し直す」を押してください。変換と「入れた」を止めています';
      toast('フォルダを読めません: ' + errText(e), true);
    } finally {
      S.scanning = false;
      refresh();
    }
  }

  /** 表の行を作り直して描く（フォルダは読み直さない） */
  function refresh() {
    S.view = Src.rows(S.files, S.index, S.mdNames);
    render();
  }

  // ---------- 変換 ----------

  function fileOf(rel) {
    for (var i = 0; i < S.files.length; i++) if (S.files[i].rel === rel) return S.files[i];
    return null;
  }

  /** 1 件を変換して md と _index.json を書く。→ { ok } / { error } / { error, stop }（_index.json が書けない） */
  async function convertOne(rel) {
    var f = fileOf(rel);
    if (!f) return { error: '元のファイルが見つかりません' };
    var file, md;
    try { file = await f.handle.getFile(); } catch (e) { return { error: '読めません: ' + errText(e) }; }
    if (file.size > MAX_BYTES) return { error: '大きすぎます（50MB まで）' };
    var meta = { name: baseName(rel), rel: rel, mtime: file.lastModified, now: Date.now() };
    try {
      var bytes = new Uint8Array(await file.arrayBuffer());
      md = f.format === 'xlsx' ? await g.QbXlsx2md.convert(bytes, meta) : await g.QbHtml2md.convert(bytes, meta);
    } catch (e) { return { error: errText(e) }; }
    var src, name;
    try {
      src = await sourcesDir(true);
      // 探した後に人が置いたファイルも避けるため、名前を決める直前に読み直す
      var now = await Store.fileNames(src);
      var known = S.mdNames.map(U.key);
      now.forEach(function (n) { if (known.indexOf(U.key(n)) < 0) S.mdNames.push(n); });
    } catch (e) { return { error: '書き込めません: ' + errText(e) }; }
    name = Src.assignName(rel, S.index, S.mdNames);
    if (!name) return { error: '書き込めません: 同じ名前が多すぎます' };
    try {
      await Store.writeFile(src, name, md.text);
    } catch (e) { return { error: '書き込めません: ' + errText(e) }; }
    if (S.mdNames.map(U.key).indexOf(U.key(name)) < 0) S.mdNames.push(name);
    var next = cloneIndex();
    Src.recordConverted(next, rel, { md: name, size: file.size, mtime: file.lastModified, chars: md.chars, now: meta.now });
    try { await saveIndex(next); } catch (e) { blockIndex(e); return { error: '_index.json を書き込めません: ' + errText(e), stop: true }; }
    S.index = next;
    f.size = file.size;
    f.lastModified = file.lastModified;
    if (md.over) S.notes[rel] = '50 万字を超えています（' + md.chars.toLocaleString() + ' 字）。NotebookLM に入りきらないことがあります';
    else delete S.notes[rel];
    return { ok: true };
  }

  async function convertMany(rels) {
    if (!canWrite() || !rels.length) return;
    S.busy = true;
    var done = 0, failed = 0, stopped = null;
    try {
      for (var i = 0; i < rels.length; i++) {
        S.conv = { i: i + 1, n: rels.length, name: baseName(rels[i]) };   // 進み具合（変換の表の上に出す）
        render();
        var r = await convertOne(rels[i]);
        if (r.ok) { done++; delete S.errors[rels[i]]; } else { failed++; S.errors[rels[i]] = r.error; }
        if (r.stop) { stopped = r.error; break; }
        refresh();
      }
    } finally {
      S.busy = false;
      S.conv = null;
    }
    var msg = done + ' 件を変換しました（失敗 ' + failed + ' 件）';
    S.last = U.ymdhm(Date.now()) + '　' + msg + (stopped ? '。途中で止めました' : '');   // トーストが消えても残す
    toast(msg, failed > 0);
    if (stopped) toast('まとめて変換を止めました。' + stopped, true);
    refresh();
  }

  // ---------- 入れた ----------

  async function enter(rows) {
    if (!canWrite()) return;
    var next = cloneIndex();
    var n = 0, now = Date.now();
    rows.forEach(function (r) { if (Src.markEntered(next, r, now)) n++; });
    if (!n) return;
    S.busy = true;
    render();
    try {
      await saveIndex(next);
      S.index = next;
      // 押した行は、探し直すか表示を切り替えるまでその場に残す（行が詰まって隣を押し間違えないように）
      rows.forEach(function (r) { S.keep[r.rel] = true; });
      toast(rows.length > 1 ? n + ' 件を「入れた」にしました' : '「入れた」にしました: ' + baseName(rows[0].rel));
    } catch (e) {
      blockIndex(e);
      toast('_index.json を書き込めません: ' + errText(e), true);
    } finally {
      S.busy = false;
      refresh();
    }
  }

  // ---------- 描画 ----------

  // 記号は CSS の ::before で付ける（印の文字は変えない）
  var CONV_CLASS = { 'new': 'm-new', nomd: 'm-ng', upd: 'm-upd', ok: 'm-ok' };
  var ENTER_CLASS = { none: 'm-none', unchecked: 'm-wait', changed: 'm-upd', entered: 'm-ok' };   // 未確認は灰色（新規の青と分ける）
  var CONV_TITLE = {
    'new': 'まだ変換していません', nomd: '記録はあるが、md が sources\\ にありません（変換し直してください）',
    upd: '前に変換した後で、元が変わりました（変換し直してください）', ok: '前に変換したときから変わっていません'
  };
  var ENTER_TITLE = {
    none: 'md を作ってから「入れた」を押せます', unchecked: 'まだ「入れた」を押していません',
    changed: '入れた後で、元か md が変わりました（NotebookLM のソースを入れ直してください）', entered: '入れた時点から変わっていません'
  };
  function mark(label, cls, title) { return h('span', { class: 'mark' + (cls ? ' ' + cls : ''), text: label, title: title }); }

  function folderSection() {
    if (!Store.supported()) {
      return h('section', { id: 'folder', class: 'hero' }, [h('div', { class: 'hero-icon', 'aria-hidden': 'true' }), h('h2', { text: 'Chrome か Edge で開いてください' }),
        h('p', { class: 'warn', text: 'このブラウザはフォルダの読み書きに対応していません。Chrome か Edge で開いてください' })]);
    }
    var btns = [];
    if (S.prev && !S.dir) btns.push(h('button', { class: 'primary', text: '前回のフォルダを開く: ' + S.prev.name, disabled: S.busy || S.scanning, onclick: function () { openDir(S.prev); } }));
    btns.push(h('button', { class: S.dir || S.prev ? '' : 'primary', text: S.dir ? '別のフォルダを選ぶ' : '案件のフォルダを選ぶ', disabled: S.busy || S.scanning, onclick: pick }));
    if (S.dir) btns.push(h('button', { text: '探し直す', disabled: S.busy || S.scanning, onclick: function () { S.errors = {}; scan(); } }));
    if (!S.dir) {
      // 空の状態: 何をするツールで、まず何を押すか
      return h('section', { id: 'folder', class: 'hero' }, [
        h('div', { class: 'hero-icon', 'aria-hidden': 'true' }),
        h('h2', { text: '案件のフォルダを選んで始めましょう' }),
        h('p', { class: 'muted', text: 'NotebookLM が受け付けない xlsx・html を md にして、管理フォルダの notebooklm\\sources\\ に置きます。外へは何も送りません' }),
        h('div', { class: 'row hero-btns' }, btns),
        h('ol', { class: 'hero-steps' }, [
          h('li', null, [h('b', { text: '選ぶ' }), h('span', { text: '案件のフォルダ（例: 案件\\A案件）を選び、読み書きを許可する' })]),
          h('li', null, [h('b', { text: '変換する' }), h('span', { text: '「要るものをまとめて変換」で md を作る' })]),
          h('li', null, [h('b', { text: '入れて記録' }), h('span', { text: 'NotebookLM に入れたら「入れた」を押す' })])
        ])
      ]);
    }
    var kids = [h('div', { class: 'sec-head' }, [h('h2', { text: '案件のフォルダ' }), h('div', { class: 'row' }, btns)])];
    if (S.scanning) kids.push(h('p', { class: 'muted', text: '探しています…' + (S.progress ? '（' + S.progress.toLocaleString() + ' 件）' : '') }));
    if (S.admin) {
      kids.push(h('p', { class: 'small' }, ['管理フォルダ: ', h('code', { text: S.admin }), '　md の置き場: ', h('code', { text: S.admin + '\\' + NB + '\\' + SOURCES + '\\' })]));
      if (S.adminAll.length > 1) kids.push(h('p', { class: 'note', text: '管理フォルダが ' + S.adminAll.length + ' つあります。' + S.admin + ' を使います' }));
    } else if (!S.scanning && !S.idxBlocked) {
      kids.push(h('p', { class: 'warn', text: '案件のフォルダに『00_管理』（または『管理』）のフォルダがありません。作ってから選び直してください' }));
    }
    if (S.idxBlocked) kids.push(h('p', { class: 'warn', text: S.idxBlocked }));
    if (S.idxNote) kids.push(h('p', { class: 'note', text: S.idxNote }));
    if (S.cut) kids.push(h('p', { class: 'warn', text: 'ファイルが ' + Scan.MAX_FILES.toLocaleString() + ' 件を超えたので、そこで探すのを打ち切りました' }));
    if (S.deep) kids.push(h('p', { class: 'note', text: Scan.MAX_DEPTH + ' 段より深いフォルダは探していません' }));
    return h('section', { id: 'folder' }, kids);
  }

  function count(rows, key, v) { return rows.filter(function (r) { return r[key] === v; }).length; }

  /** 進み具合の数（ステップと件数カードで使う） */
  function progress() {
    var c = S.view.convert, a = S.view.asis, both = c.concat(a);
    var ready = !!(S.dir && S.admin && !S.scanning);
    var need = Src.needConvert(c).length;
    var wait = count(both, 'enter', 'unchecked'), changed = count(both, 'enter', 'changed');
    return { ready: ready, need: need, wait: wait, changed: changed, pend: wait + changed, total: both.length };
  }
  function reduced() { return !!(g.matchMedia && g.matchMedia('(prefers-reduced-motion: reduce)').matches); }
  function jump(id) {
    var el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: reduced() ? 'auto' : 'smooth', block: 'start' });
  }

  /**
   * ヘッダーの 3 ステップ。済み・今ここ・まだ の 3 つ。
   * NotebookLM に入れるのは人の手で、このツールが分かるのは「入れた」を押したかだけなので、入れると記録は 1 つにまとめる
   */
  function stepsBar() {
    var p = progress();
    var done = [p.ready, p.ready && !p.need, p.ready && !p.need && !p.pend];
    var subs = [
      S.dir ? (p.ready ? S.dir.name : S.scanning ? '探しています' : '管理フォルダが無い') : 'まだ選んでいません',
      p.ready ? (p.need ? '要変換 ' + p.need + ' 件' : '済み') : '',
      p.ready ? (p.pend ? '未記録 ' + p.pend + ' 件' : '済み') : ''
    ];
    var labels = ['フォルダを選ぶ', '変換する', 'NotebookLM に入れて記録'];
    // 入れる対象は、未記録の多い方の表へ
    var pendConv = S.view.convert.filter(function (r) { return r.enter === 'unchecked' || r.enter === 'changed'; }).length;
    var targets = ['folder', 'convert', pendConv && pendConv >= p.pend - pendConv ? 'convert' : 'asis'];
    var cur = done.indexOf(false);
    return h('ol', { class: 'steps-list' }, labels.map(function (label, i) {
      var st = done[i] ? 'done' : i === cur ? 'cur' : 'todo';
      return h('li', { class: 'step s-' + st }, [
        h('button', { type: 'button', class: 'step-btn', 'aria-current': i === cur ? 'step' : null, disabled: !document.getElementById(targets[i]), onclick: function () { jump(targets[i]); } }, [
          h('span', { class: 'step-no', 'aria-hidden': 'true', text: done[i] ? '✓' : String(i + 1) }),
          h('span', { class: 'step-txt' }, [h('span', { class: 'step-label', text: label }), subs[i] ? h('span', { class: 'step-sub', text: subs[i] }) : null])
        ])
      ]);
    }));
  }

  function summarySection() {
    var c = S.view.convert, a = S.view.asis, p = progress();
    function card(label, n, detail, tone, target) {
      var kids = [h('span', { class: 'card-label', text: label + ' ' }), h('b', { class: 'card-num', text: String(n) }), h('span', { class: 'card-sub', text: detail })];
      // 0 のカードは淡く（行動につながる数字だけを目立たせる）
      var cls = 'card' + (n && tone ? ' ' + tone : '') + (n ? '' : ' is-zero');
      return target ? h('button', { type: 'button', class: cls, onclick: function () { jump(target); } }, kids) : h('div', { class: cls }, kids);
    }
    var kids = [];
    if (p.total && !p.need && !p.pend) {
      kids.push(h('div', { class: 'all-done' }, [h('span', { class: 'all-done-icon', 'aria-hidden': 'true', text: '✓' }),
        h('div', null, [h('b', { text: 'すべて NotebookLM に入っています' }), h('div', { class: 'muted small', text: '資料が更新されたら「探し直す」を押してください。印が変わったものだけが表に出ます' })])]));
    }
    kids.push(h('div', { class: 'cards' }, [
      card('要変換', p.need, '新規 ' + count(c, 'conv', 'new') + '・更新あり ' + count(c, 'conv', 'upd') + '・md が無い ' + count(c, 'conv', 'nomd'), 't-new', 'convert'),
      card('未記録', p.wait, '変換 ' + count(c, 'enter', 'unchecked') + '・そのまま ' + count(a, 'enter', 'unchecked') + '（「入れた」をまだ押していない）', 't-wait', a.length ? 'asis' : 'convert'),
      card('入れた後に更新あり', p.changed, 'NotebookLM のソースを入れ直す', 't-upd', count(a, 'enter', 'changed') ? 'asis' : 'convert'),
      card('対象外', S.other, '画像・xls など。一覧には出さない', '', null)
    ]));
    if (S.last) kids.push(h('p', { class: 'muted small last', text: '直近の変換: ' + S.last }));
    return h('section', { id: 'summary', class: 'plain' }, kids);
  }

  /** 位置をファイル名（太字）とフォルダ（薄い色）の 2 段で */
  function pathCell(rel) {
    var i = rel.lastIndexOf('\\');
    return [h('span', { class: 'fname', text: i < 0 ? rel : rel.slice(i + 1) }), i < 0 ? null : h('span', { class: 'fdir', text: rel.slice(0, i) })];
  }

  /** 表のすぐ上の凡例 */
  function legend(withConv) {
    var kids = [];
    if (withConv) {
      kids.push(h('span', { class: 'legend-k', text: '変換' }));
      ['new', 'upd', 'nomd', 'ok'].forEach(function (k) { kids.push(mark(Src.CONV_LABEL[k], CONV_CLASS[k], CONV_TITLE[k])); });
    }
    kids.push(h('span', { class: 'legend-k', text: '入れた' }));
    ['unchecked', 'changed', 'entered'].forEach(function (k) { kids.push(mark(Src.ENTER_LABEL[k], ENTER_CLASS[k], ENTER_TITLE[k])); });
    return h('div', { class: 'legend', role: 'group', 'aria-label': '印の見本（重ねると意味が出ます）' }, kids);
  }

  /** 文をクリップボードへ。label はトーストに出す名前（省けば文そのもの） */
  function copyText(text, label) {
    var cb = g.navigator && g.navigator.clipboard;
    var what = label || text;
    if (!cb || !cb.writeText) { toast('このブラウザではコピーできません: ' + what, true); return Promise.resolve(false); }
    return cb.writeText(text).then(function () { toast('コピーしました: ' + what); return true; }, function (e) { toast('コピーできません: ' + errText(e), true); return false; });
  }
  /** 入れる対象の md 名をクリップボードへ（NotebookLM のファイル選択で名前を貼れるように） */
  function copyName(name) { copyText(name); }

  function showAllBox(kind) {
    return h('label', null, [h('input', { type: 'checkbox', checked: S.showAll[kind], onchange: function (e) { S.showAll[kind] = e.target.checked; S.keep = {}; render(); } }), ' すべて表示']);
  }

  /** 既定の表示（手を動かすもの）。「入れた」を押したばかりの行は残す */
  function visible(kind, all) {
    return S.showAll[kind] ? all : all.filter(function (r) { return r.todo || S.keep[r.rel]; });
  }

  function hiddenNote(all, shown) {
    var n = all.length - shown.length;
    return n ? h('p', { class: 'muted small', text: n + ' 件を隠しています（変換も入れるのも済んだもの）。「すべて表示」で出ます' }) : null;
  }

  /** 書き込みのボタンが押せない理由（押せるなら null） */
  function blockedReason() {
    if (S.busy) return '処理しています';
    if (S.scanning) return '探しています';
    if (S.idxBlocked) return '上の赤い知らせのとおり、止めています';
    if (!S.admin) return '管理フォルダがありません';
    return null;
  }

  function th(t) { return h('th', { scope: 'col', text: t }); }
  function convText() { return '変換中 ' + S.conv.i + ' / ' + S.conv.n + ': ' + S.conv.name; }

  function convertSection() {
    var all = S.view.convert;
    var shown = visible('convert', all);
    var need = Src.needConvert(all);
    var can = shown.filter(function (r) { return r.canEnter && r.enter !== 'entered'; });
    var why = blockedReason() || (need.length ? null : '変換の要るものはありません');
    // 次の一手を 1 つにする: 変換が要るうちは変換、済んだら「入れた」を主ボタンにする
    var tools = h('div', { class: 'tools' }, [
      h('button', { class: need.length ? 'primary' : '', text: '要るものをまとめて変換（' + need.length + ' 件）', disabled: !canWrite() || !need.length,
        onclick: function () { convertMany(need.map(function (r) { return r.rel; })); } }),
      can.length ? h('button', { class: need.length ? '' : 'primary', text: 'md をまとめて入れたにする（' + can.length + ' 件）', disabled: !canWrite(),
        title: '表示中の md を NotebookLM に入れたら押します', onclick: function () { enter(can); } }) : null,
      why && !S.conv ? h('span', { class: 'muted small reason', text: why }) : null,
      showAllBox('convert')
    ]);
    var kids = [h('div', { class: 'sec-head' }, [h('h2', null, ['変換する資料', h('span', { class: 'h2-sub', text: '（xlsx・html）' })]), h('span', { class: 'count', text: all.length + ' 件' })]),
      h('p', { class: 'muted small', text: 'NotebookLM が受け付けない形式です。md にして sources\\ に置きます' }), tools];
    if (all.length) kids.push(legend(true));
    // 読み上げは page.html の #live が担う（ここは描き直すたびに作り直されるので role を付けない）
    if (S.conv) kids.push(h('p', { class: 'progress', text: convText() }));
    if (!all.length) kids.push(h('p', { class: 'muted', text: '変換する資料はありません' }));
    else {
      var body = shown.map(function (r) {
        var err = S.errors[r.rel], note = S.notes[r.rel];
        return h('tr', { 'data-rel': r.rel }, [
          h('td', { class: 'path', 'data-label': '位置' }, pathCell(r.rel).concat([err ? h('div', { class: 'err', text: err }) : null, note ? h('div', { class: 'note small', text: note }) : null])),
          h('td', { class: 'when', 'data-label': '更新日時', text: U.ymdhm(r.mtime) }),
          h('td', { class: 'num', 'data-label': '大きさ', text: U.size(r.size) }),
          h('td', { 'data-label': '変換の印' }, [mark(Src.CONV_LABEL[r.conv], CONV_CLASS[r.conv], CONV_TITLE[r.conv])]),
          h('td', { 'data-label': '入れた印' }, [mark(Src.ENTER_LABEL[r.enter], ENTER_CLASS[r.enter], ENTER_TITLE[r.enter])]),
          h('td', { class: 'path small', 'data-label': 'md' }, r.md ? [h('span', { text: r.md }),
            h('div', { class: 'md-meta' }, [r.chars != null ? h('span', { class: 'muted', text: r.chars.toLocaleString() + ' 字' }) : null,
              h('button', { type: 'button', class: 'link', text: '名前をコピー', 'data-op': 'copy', 'aria-label': 'md の名前をコピー: ' + r.md, onclick: function () { copyName(r.md); } })])] : []),
          h('td', { class: 'ops' }, [
            // 最新の行の「変換」は控えめに（押しても同じ md を作り直すだけ）
            h('button', { class: 'small' + (r.conv === 'ok' ? ' quiet' : ' accent'), text: '変換', 'data-op': 'convert', 'aria-label': '変換: ' + r.rel,
              title: r.conv === 'ok' ? '最新です。押すと作り直します' : null, disabled: !canWrite(), onclick: function () { convertMany([r.rel]); } }),
            ' ',
            h('button', { class: 'small', text: '入れた', 'data-op': 'enter', 'aria-label': '入れた: ' + r.rel, title: r.canEnter ? null : ENTER_TITLE.none,
              disabled: !canWrite() || !r.canEnter || r.enter === 'entered', onclick: function () { enter([r]); } })
          ])
        ]);
      });
      kids.push(h('div', { class: 'scroll' }, [h('table', null, [
        h('thead', null, [h('tr', null, ['位置', '更新日時', '大きさ', '変換の印', '入れた印', 'md', '操作'].map(th))]),
        h('tbody', null, body)
      ])]));
      kids.push(hiddenNote(all, shown));
    }
    return h('section', { id: 'convert' }, kids);
  }

  function asisSection() {
    var all = S.view.asis;
    var shown = visible('asis', all);
    var can = shown.filter(function (r) { return r.canEnter && r.enter !== 'entered'; });
    var why = blockedReason();
    var tools = h('div', { class: 'tools' }, [
      showAllBox('asis'),
      h('button', { class: can.length && !Src.needConvert(S.view.convert).length ? 'primary' : '', text: '表示中をまとめて入れたにする（' + can.length + ' 件）', disabled: !canWrite() || !can.length, onclick: function () { enter(can); } }),
      why ? h('span', { class: 'muted small reason', text: why }) : null
    ]);
    var kids = [h('div', { class: 'sec-head' }, [h('h2', null, ['そのまま入れる資料', h('span', { class: 'h2-sub', text: '（pdf・pptx・docx・csv・txt・md）' })]), h('span', { class: 'count', text: all.length + ' 件' })]),
      h('p', { class: 'muted small', text: 'NotebookLM が受け付ける形式です。元の場所から NotebookLM に入れて、「入れた」を押します' }), tools];
    if (all.length) kids.push(legend(false));
    if (!all.length) kids.push(h('p', { class: 'muted', text: 'そのまま入れる資料はありません' }));
    else {
      var body = shown.map(function (r) {
        return h('tr', { 'data-rel': r.rel }, [
          h('td', { class: 'path', 'data-label': '位置' }, pathCell(r.rel)),
          h('td', { class: 'when', 'data-label': '更新日時', text: U.ymdhm(r.mtime) }),
          h('td', { class: 'num', 'data-label': '大きさ', text: U.size(r.size) }),
          h('td', { 'data-label': '入れた印' }, [mark(Src.ENTER_LABEL[r.enter], ENTER_CLASS[r.enter], ENTER_TITLE[r.enter])]),
          h('td', { class: 'ops' }, [h('button', { class: 'small', text: '入れた', 'data-op': 'enter', 'aria-label': '入れた: ' + r.rel,
            disabled: !canWrite() || r.enter === 'entered', onclick: function () { enter([r]); } })])
        ]);
      });
      kids.push(h('div', { class: 'scroll' }, [h('table', null, [
        h('thead', null, [h('tr', null, ['位置', '更新日時', '大きさ', '入れた印', '操作'].map(th))]),
        h('tbody', null, body)
      ])]));
      kids.push(hiddenNote(all, shown));
    }
    return h('section', { id: 'asis' }, kids);
  }

  function missingSection() {
    var m = S.view.missing;
    if (!m.length) return null;
    return h('section', { id: 'missing' }, [h('details', null, [
      h('summary', { text: '元が無い（' + m.length + ' 件）' }),
      h('p', { class: 'muted small', text: '_index.json に載っているのに、元の場所に資料がありません。md も記録も消していません' }),
      S.cut || S.deep ? h('p', { class: 'note small', text: '探すのを打ち切ったか、深すぎて探していないフォルダがあります。そこにある資料もここに出ます' }) : null,
      h('ul', null, m.map(function (rel) {
        var it = Src.itemOf(S.index, rel);
        return h('li', { 'data-rel': rel }, [h('span', { text: rel }), it && it.md ? h('span', { class: 'muted small', text: '（md: ' + it.md + '）' }) : null]);
      }))
    ])]);
  }

  function helpSection() {
    var steps = [
      '「要るものをまとめて変換」で、xlsx・html を md にします。md は <管理フォルダ>\\notebooklm\\sources\\ にできます',
      'sources\\ の md を NotebookLM のソースに入れます（案件ハブの「案件ボード_….md」も同じ場所にあります）',
      'そのまま入れる資料（pdf・pptx など）は、元の場所から NotebookLM に入れます',
      '入れたら「入れた」を押します。元や md が変わると「入れた後に更新あり」になるので、NotebookLM のソースを入れ直します',
      '上書きするのは、このツールが作った md（_index.json に載っているもの）だけです。md は消しません'
    ];
    // 印の意味は CONV_TITLE・ENTER_TITLE（バッジの title と同じ文）から作る。説明を 1 か所で持つため
    function meanings(labels, titles, keys) {
      return h('dl', { class: 'meanings' }, [].concat.apply([], keys.map(function (k) {
        return [h('dt', null, [mark(labels[k], (titles === CONV_TITLE ? CONV_CLASS : ENTER_CLASS)[k])]), h('dd', { text: titles[k] })];
      })));
    }
    // 全体の流れの図は page.html の template にある（SVG を JS で組まず、複製して差し込む）
    var tpl = document.getElementById('help-flow');
    var figure = tpl && tpl.content ? tpl.content.cloneNode(true) : null;
    // 初回の手順は空の状態のカードが見せるので、ここは閉じておく
    return h('section', { id: 'help' }, [h('details', null, [
      h('summary', { text: '使い方と印の意味' }),
      figure ? h('div', { class: 'help-flow' }, [figure]) : null,
      h('ol', null, steps.map(function (s) { return h('li', { text: s }); })),
      h('h3', { text: '変換の印' }), meanings(Src.CONV_LABEL, CONV_TITLE, ['new', 'upd', 'nomd', 'ok']),
      h('h3', { text: '入れた印' }), meanings(Src.ENTER_LABEL, ENTER_TITLE, ['unchecked', 'changed', 'entered', 'none']),
      h('p', { class: 'muted small', text: '詳しい説明（ファイルの振り分け・印の変わり方・押したときに中で起きること）は、配布ページの「詳しい使い方と仕組み」（guide.html）にあります' })
    ])]);
  }

  /** フォーカスのあったボタン（行と操作）を控える。描き直すと DOM が替わるので、後で同じものに戻す */
  function focusKey() {
    var a = document.activeElement;
    if (!a || !(a.tagName === 'BUTTON' || (a.tagName === 'INPUT' && a.type === 'checkbox'))) return null;
    // 行（tr）か Q&A のカード（article）など、data-rel を持つ入れ物の中の操作として覚える
    var r = a.closest('[data-rel]'), sec = a.closest('section[id]');
    return { sec: sec && sec.id, rel: r && r.getAttribute('data-rel'), row: !!(r && r.tagName === 'TR'), op: a.getAttribute('data-op'), text: a.textContent };
  }
  function restoreFocus(k) {
    if (!k || !k.sec) return false;
    var sec = document.getElementById(k.sec);
    if (!sec) return false;
    var btns = Array.prototype.slice.call(sec.querySelectorAll('button, input[type="checkbox"]'));
    var same = btns.filter(function (b) {
      var r = b.closest('[data-rel]');
      return k.rel ? (r && r.getAttribute('data-rel') === k.rel && b.getAttribute('data-op') === k.op) : b.textContent === k.text;
    })[0];
    // 押した行のボタンが押せなくなったら、次の押せる同じ操作のボタンへ（表の行だけ。カードで別の Q&A へ飛ばさない）
    var target = same && !same.disabled ? same : k.row ? btns.filter(function (b) { return !b.disabled && k.op && b.getAttribute('data-op') === k.op; })[0] : null;
    if (target) target.focus();
    return !!target;
  }

  // ---------- 画面の切り替え（資料 ／ Q&A） ----------

  /** Q&A の画面（js/ui-qa.js）に渡す道具と状態 */
  function qaCtx() {
    return {
      h: h, toast: toast, errText: errText, copyText: copyText, render: render,
      admin: S.admin, scanning: S.scanning, dirName: S.dir ? S.dir.name : '',
      nbDir: function (create) { return nbDir(create); }
    };
  }
  function setArea(a) {
    if (S.area === a) return;
    S.area = a;
    render();
    window.scrollTo(0, 0);
  }
  /** ヘッダーの「資料」「Q&A」。フォルダを開くまでは出さない */
  function areaTabs() {
    var nav = document.getElementById('area');
    if (!nav) return;
    nav.textContent = '';
    nav.hidden = !S.dir || !g.QbQaUi;
    if (nav.hidden) return;
    var tabs = [['files', '資料'], ['qa', 'Q&A']];
    // タブの ARIA（tabpanel・矢印キー）は持たないので、ナビゲーションのボタンと aria-current で表す
    nav.setAttribute('aria-label', '画面の切り替え');
    nav.appendChild(h('div', { class: 'area-tabs' }, tabs.map(function (t) {
      var on = S.area === t[0];
      return h('button', { type: 'button', class: 'area-tab' + (on ? ' on' : ''), 'aria-current': on ? 'page' : null, 'data-area': t[0], text: t[1],
        onclick: function () { setArea(t[0]); } });
    })));
  }

  function render() {
    var main = document.getElementById('main');
    if (!main) return;
    var c = document.getElementById('case');
    if (c) c.textContent = S.dir ? S.dir.name : '';
    // 処理中はボタンが押せないのでフォーカスを置けない。終わって描き直すときに置くため控えておく
    var fk = focusKey() || S.pendingFocus;
    S.pendingFocus = null;
    var qa = S.area === 'qa' && S.dir && g.QbQaUi;
    var parts = [folderSection()];
    if (qa) { if (!S.scanning) parts = parts.concat(g.QbQaUi.sections(qaCtx())); }
    else {
      if (S.dir && !S.scanning) parts.push(summarySection(), convertSection(), asisSection(), missingSection());
      parts.push(helpSection());
    }
    areaTabs();
    // 開いている details と、表の中のスクロール位置を描き直しで失わない
    var open = {}, scrolled = {};
    main.querySelectorAll('section[id] details').forEach(function (d) { if (d.open) open[d.parentNode.id] = true; });
    main.querySelectorAll('section[id] .scroll').forEach(function (s) { if (s.scrollTop) scrolled[s.closest('section[id]').id] = s.scrollTop; });
    main.textContent = '';
    parts.forEach(function (p) {
      if (!p) return;
      // Q&A の節（qa-*）は ui-qa.js が開閉を覚えているので触らない
      if (open[p.id] && p.id.indexOf('qa-') !== 0) { var d = p.querySelector('details'); if (d) d.open = true; }
      main.appendChild(p);
      var sc = scrolled[p.id] && p.querySelector('.scroll');
      if (sc) sc.scrollTop = scrolled[p.id];
    });
    // ステップは節を描いた後に作る（移る先の節があるかで押せるかが決まる）
    var steps = document.getElementById('steps');
    if (steps) { steps.textContent = ''; steps.hidden = !!qa; if (!qa) steps.appendChild(stepsBar()); }
    // 固定のヘッダーの高さに合わせて、節へ移ったときの頭の位置を決める
    var top = document.querySelector('.top');
    if (top) document.documentElement.style.scrollPaddingTop = (top.offsetHeight + 12) + 'px';
    // 読み上げ用の知らせ（要素を作り直さず、文だけ変える）
    var live = document.getElementById('live');
    var say = S.conv ? convText() : S.scanning ? '探しています' : '';
    if (live && live.textContent !== say) live.textContent = say;
    // Q&A の画面が置き先を決めていればそこへ（削除の確認・直すなど、押したボタンが消える操作）
    var placed = qa && g.QbQaUi.afterRender ? g.QbQaUi.afterRender() : false;
    if (!placed && !restoreFocus(fk) && fk && (S.busy || S.scanning)) S.pendingFocus = fk;
  }

  async function init() {
    render();
    if (Store.supported()) {
      S.prev = await Store.remembered();
      render();
    }
  }

  g.QbApp = { state: S, render: render, scan: scan, openDir: openDir, setArea: setArea };
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);

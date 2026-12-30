/*
 * _index.json・印・md の名前・取り戻し（純粋な関数）。
 * 仕様: .claude/specs/qa-box-convert/ の AC-06・AC-07・AC-09・AC-10・AC-10b・AC-19・AC-21
 */
(function (g) {
  'use strict';

  var U = g.QbUtil || (typeof require === 'function' ? require('./util.js') : null);

  var NAME_LIMIT = 200;    // md の名前全体の字数の上限
  var SUFFIX_MAX = 999;
  var MD_RE = /^資料_.+\.md$/i;
  var CONVERT_RE = /\.(xlsx|xlsm|html|htm)$/i;   // scan.js の CONVERT と同じ形式
  var BAD_KEYS = Object.create(null);
  ['__proto__', 'constructor', 'prototype'].forEach(function (k) { BAD_KEYS[k] = true; });
  var hasOwn = function (o, k) { return Object.prototype.hasOwnProperty.call(o, k); };

  var CONV_LABEL = { 'new': '新規', nomd: 'md が無い', upd: '更新あり', ok: '最新' };
  var ENTER_LABEL = { none: '—', unchecked: '未確認', changed: '入れた後に更新あり', entered: '入れた' };

  function empty() { return { version: 1, tool: 'qa-box', items: {} }; }

  function num(x) { return typeof x === 'number' && isFinite(x) ? x : null; }
  function str(x) { return typeof x === 'string' ? x : null; }
  function isObj(x) { return !!x && typeof x === 'object' && !Array.isArray(x); }
  function srcOf(x) {
    if (!isObj(x) || num(x.size) == null || num(x.mtime) == null) return null;
    return { size: x.size, mtime: x.mtime };
  }
  function enteredOf(x) {
    if (!isObj(x) || num(x.size) == null || num(x.mtime) == null) return null;
    return { size: x.size, mtime: x.mtime, md: str(x.md), at: str(x.at) };
  }
  /** md の名前は sources\ の中の「資料_….md」だけを認める（区切りの入った名前で外に書かないように） */
  function mdName(x) { return typeof x === 'string' && MD_RE.test(x) && !/[\\\/]/.test(x) ? x : null; }

  /**
   * _index.json の文字 → { ok: true, index } か { ok: false }（JSON でない・形が違う）
   * 項目は安全に読む: 危ないキーを捨て、形の違う項目は無視する
   */
  function parseIndex(text) {
    var raw;
    try { raw = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch (e) { return { ok: false }; }
    if (!isObj(raw) || raw.version !== 1 || !isObj(raw.items)) return { ok: false };
    var index = empty();
    var mdSeen = Object.create(null);   // 同じ md を 2 つの資料が指していたら、2 つ目以降を捨てる（互いに上書きしないように）
    Object.keys(raw.items).forEach(function (rel) {
      if (BAD_KEYS[rel] || !rel) return;
      var it = raw.items[rel];
      if (!isObj(it)) return;
      if (it.kind === 'convert') {
        var md = mdName(it.md);
        if (!md || mdSeen[U.key(md)]) return;
        mdSeen[U.key(md)] = true;
        var c = { kind: 'convert', md: md, src: srcOf(it.src), convertedAt: str(it.convertedAt), chars: num(it.chars) };
        var ce = enteredOf(it.entered);
        if (ce) c.entered = ce;
        index.items[rel] = c;
      } else if (it.kind === 'asis') {
        var a = { kind: 'asis', src: srcOf(it.src) };
        var ae = enteredOf(it.entered);
        if (ae) a.entered = ae;
        index.items[rel] = a;
      }
    });
    return { ok: true, index: index };
  }

  function stringify(index) { return JSON.stringify(index, null, 2) + '\n'; }

  /** 壊れた _index.json を写す先の名前 */
  function brokenName(now) { return '_index.broken-' + U.stamp(now) + '.json'; }

  /** items の中で rel に当たるキー（同じものが無ければ大文字小文字を無視して探す）。無ければ null */
  function itemKey(index, rel, keyMap) {
    if (hasOwn(index.items, rel)) return rel;
    var k = U.key(rel);
    if (keyMap) return keyMap[k] != null ? keyMap[k] : null;
    var keys = Object.keys(index.items);
    for (var i = 0; i < keys.length; i++) { if (U.key(keys[i]) === k) return keys[i]; }
    return null;
  }
  /** U.key → items のキー の索引（rows で 1 回だけ作る。行ごとに全キーを比べると重いため） */
  function keyMapOf(index) {
    var m = Object.create(null);
    Object.keys(index.items).forEach(function (k) { var kk = U.key(k); if (m[kk] == null) m[kk] = k; });
    return m;
  }
  function itemOf(index, rel) { var k = itemKey(index, rel); return k == null ? null : index.items[k]; }

  function sameSrc(a, file) { return !!a && a.size === file.size && a.mtime === file.lastModified; }

  /** 変換の印。file は { size, lastModified }、mdExists は sources\ にその md があるか */
  function convMark(item, file, mdExists) {
    if (!item || item.kind !== 'convert') return 'new';
    if (!mdExists) return 'nomd';
    if (!item.src || !sameSrc(item.src, file)) return 'upd';
    return 'ok';
  }

  /** 入れた印。kind は 'convert' か 'asis' */
  function enterMark(kind, item, file, mdExists) {
    if (kind === 'convert') {
      var c = convMark(item, file, mdExists);
      if (c === 'new' || c === 'nomd') return 'none';
      if (!item.entered) return 'unchecked';
      return item.entered.md !== item.convertedAt ? 'changed' : 'entered';
    }
    if (!item || !item.entered) return 'unchecked';
    return sameSrc(item.entered, file) ? 'entered' : 'changed';
  }

  /** 既定の絞り込み（手を動かすものだけ）に入るか */
  function todo(kind, conv, enter) {
    if (kind === 'convert' && conv !== 'ok') return true;
    return enter === 'unchecked' || enter === 'changed';
  }

  function baseName(rel) { var p = String(rel).split('\\'); return p[p.length - 1]; }

  /** 「資料_<名前>(_n).md」。全体が 200 字を超えるときは元の名前の後ろを切る */
  function candidate(name, n) {
    var tail = (n > 1 ? '_' + n : '') + '.md';
    var stem = Array.from('資料_' + name);
    var room = NAME_LIMIT - U.len(tail);
    if (stem.length > room) stem = stem.slice(0, room);
    return stem.join('') + tail;
  }

  /**
   * md の名前を決める（AC-09・AC-10）。existingNames は sources\ にあるファイル名。決められなければ null
   */
  function assignName(rel, index, existingNames) {
    var own = itemOf(index, rel);
    if (own && own.kind === 'convert' && own.md) return own.md;
    var mine = itemKey(index, rel);
    var used = Object.create(null);
    Object.keys(index.items).forEach(function (k) {
      var it = index.items[k];
      if (it.kind === 'convert' && it.md) used[U.key(it.md)] = k === mine ? 'self' : 'other';
    });
    var taken = Object.create(null);
    Object.keys(used).forEach(function (k) { if (used[k] === 'other') taken[k] = true; });
    (existingNames || []).forEach(function (n) { var k = U.key(n); if (!used[k]) taken[k] = true; });
    var name = baseName(rel);
    for (var i = 1; i <= SUFFIX_MAX; i++) {
      var c = candidate(name, i);
      if (!taken[U.key(c)]) return c;
    }
    return null;
  }

  /** sources\ の名前のうち、どの項目の md でもない「資料_….md」（名前の順） */
  function untracked(index, names) {
    var known = Object.create(null);
    Object.keys(index.items).forEach(function (k) { var it = index.items[k]; if (it.md) known[U.key(it.md)] = true; });
    return (names || []).filter(function (n) { return MD_RE.test(n) && !known[U.key(n)]; })
      .sort(function (a, b) { return a < b ? -1 : a > b ? 1 : 0; });
  }

  /** md の先頭 → { name, rel }。形が合わなければ null */
  function parseHead(head) {
    var ls = String(head).replace(/^\uFEFF/, '').split(/\r?\n/);
    var m1 = /^# 資料: (.+)$/.exec(ls[0] || '');
    if (!m1) return null;
    for (var i = 1; i < ls.length; i++) {
      if (!ls[i].trim()) continue;
      var m2 = /^- 元の場所: (.+)$/.exec(ls[i]);
      return m2 ? { name: m1[1].trim(), rel: m2[1].trim() } : null;
    }
    return null;
  }

  /**
   * 取り戻し（AC-10b）。list は untracked の順の [{ name, head }]（head は先頭 2KB の文字）。
   * index を書き換え、取り戻した rel の配列を返す
   */
  function reclaim(index, list) {
    var got = [];
    (list || []).forEach(function (x) {
      if (!mdName(x.name)) return;
      var p = parseHead(x.head);
      if (!p || BAD_KEYS[p.rel] || itemKey(index, p.rel) != null) return;
      if (!CONVERT_RE.test(p.rel)) return;   // 変換する形式（xlsx・html）の位置だけ。ほかは人のファイルとして扱う
      index.items[p.rel] = { kind: 'convert', md: x.name, src: null, convertedAt: null, chars: null };
      got.push(p.rel);
    });
    return got;
  }

  /**
   * 表の行を作る。files: [{ rel, size, lastModified, group: 'convert'|'asis', format }]、mdNames: sources\ のファイル名
   * @returns {{ convert: object[], asis: object[], missing: string[] }}
   */
  function rows(files, index, mdNames) {
    var have = Object.create(null);
    (mdNames || []).forEach(function (n) { have[U.key(n)] = true; });
    var seen = Object.create(null);
    var out = { convert: [], asis: [], missing: [] };
    var keyMap = keyMapOf(index);
    files.forEach(function (f) {
      if (f.group !== 'convert' && f.group !== 'asis') return;
      var k = itemKey(index, f.rel, keyMap);
      var item = k == null ? null : index.items[k];
      if (k != null) seen[k] = true;
      var file = { size: f.size, lastModified: f.lastModified };
      var mdExists = !!(item && item.md && have[U.key(item.md)]);
      var conv = f.group === 'convert' ? convMark(item, file, mdExists) : null;
      var enter = enterMark(f.group, item, file, mdExists);
      out[f.group].push({
        rel: f.rel, format: f.format || null, size: f.size, mtime: f.lastModified,
        conv: conv, enter: enter,
        canEnter: enter !== 'none',
        todo: todo(f.group, conv, enter),
        md: item && item.kind === 'convert' ? item.md : null,
        mdExists: mdExists,
        chars: item && item.kind === 'convert' ? item.chars : null
      });
    });
    Object.keys(index.items).forEach(function (k) { if (!seen[k]) out.missing.push(k); });
    out.missing.sort();
    return out;
  }

  /** 要るものをまとめて変換の対象（表示に関係なく 新規・更新あり・md が無い） */
  function needConvert(convertRows) {
    return convertRows.filter(function (r) { return r.conv !== 'ok'; });
  }

  /** 変換を書き終えた後の項目（entered は前の値のまま） */
  function recordConverted(index, rel, r) {
    var k = itemKey(index, rel);
    var prev = k == null ? null : index.items[k];
    var it = { kind: 'convert', md: r.md, src: { size: r.size, mtime: r.mtime }, convertedAt: new Date(r.now).toISOString(), chars: r.chars };
    if (prev && prev.entered) it.entered = prev.entered;
    index.items[k == null ? rel : k] = it;
    return it;
  }

  /** 「入れた」（AC-19）。押せない行なら false */
  function markEntered(index, row, now) {
    if (!row.canEnter) return false;
    var at = new Date(now).toISOString();
    var k = itemKey(index, row.rel);
    if (row.conv != null) {
      var it = index.items[k];
      it.entered = { size: row.size, mtime: row.mtime, md: it.convertedAt, at: at };
    } else {
      if (k == null) { k = row.rel; index.items[k] = { kind: 'asis', src: { size: row.size, mtime: row.mtime } }; }
      index.items[k].src = { size: row.size, mtime: row.mtime };
      index.items[k].entered = { size: row.size, mtime: row.mtime, md: null, at: at };
    }
    return true;
  }

  var api = {
    empty: empty, parseIndex: parseIndex, stringify: stringify, brokenName: brokenName, itemKey: itemKey, itemOf: itemOf,
    convMark: convMark, enterMark: enterMark, todo: todo, assignName: assignName, untracked: untracked, parseHead: parseHead,
    reclaim: reclaim, rows: rows, needConvert: needConvert, recordConverted: recordConverted, markEntered: markEntered,
    CONV_LABEL: CONV_LABEL, ENTER_LABEL: ENTER_LABEL, NAME_LIMIT: NAME_LIMIT
  };
  g.QbSources = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

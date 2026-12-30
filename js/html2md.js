/*
 * html → md。文字コードの判定・自前の字句解析（DOMParser を使わない。Node のテストでも同じ結果にするため）・md の組み立て。
 * 仕様: .claude/specs/qa-box-convert/ の AC-11・AC-16〜AC-18
 */
(function (g) {
  'use strict';

  var U = g.QbUtil || (typeof require === 'function' ? require('./util.js') : null);

  function set(list) { var o = Object.create(null); list.split(' ').forEach(function (k) { o[k] = true; }); return o; }
  // 閉じタグまで中身を飛ばす（title は「形式」に使うので控える）
  var RAW = set('script style noscript template svg iframe textarea select button object math title');
  var VOID = set('area base br col embed hr img input link meta param source track wbr');
  var BLOCK = set('address article aside blockquote body caption center dd details dialog div dl dt fieldset figcaption figure footer form ' +
    'h1 h2 h3 h4 h5 h6 header hgroup hr html legend li main nav ol p pre section summary table tbody thead tfoot tr td th ul');
  var P_SCOPE = set('table td th caption html body');   // ここより外の p は、ブロックの開始で閉じない
  var DROP = set('head');                                // 中身を描かない
  var HEAD_OK = set('html head meta link base title style script noscript template');  // head の中にあってよいもの
  var MAX_NEST = 256;          // 入れ子の深さの上限。これより下は平らにする
  var TABLE_COLS = 200;        // 表の列の上限（Excel と同じ）
  var TABLE_CELLS = 200000;    // 表 1 つのセルの上限（空のセルで埋める分も含む）
  var CUT_TABLE = '（ここまで。表が大きすぎるので以降の行・列は省いた）';
  var CUT_BIG = '（ここまで。md が大きすぎるので、以降は省いた）';
  var BR = '\u0001';                                     // 段落の中の改行の目印（本文の制御文字は先に消す）

  // ---------- 文字コード（AC-16） ----------

  function decoderFor(label) {
    try { return new TextDecoder(label); } catch (e) { throw new Error('文字コードが読めません: ' + label); }
  }

  /** バイト列 → 文字列。BOM → meta → UTF-8（壊れていたら失敗）→ Shift_JIS */
  function decode(bytes) {
    var b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (b.length >= 3 && b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) return new TextDecoder('utf-8').decode(b);
    if (b.length >= 2 && b[0] === 0xFF && b[1] === 0xFE) return new TextDecoder('utf-16le').decode(b);
    if (b.length >= 2 && b[0] === 0xFE && b[1] === 0xFF) return new TextDecoder('utf-16be').decode(b);
    // meta は先頭の 4KB の ASCII の部分で探す
    var head = '';
    for (var i = 0; i < Math.min(b.length, 4096); i++) head += String.fromCharCode(b[i] < 0x80 ? b[i] : 0x20);
    var m = /<meta\b[^>]*?charset\s*=\s*["']?\s*([^"'\s;\/>]+)/i.exec(head);
    if (m) return decoderFor(m[1]).decode(b);
    try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch (e) { return new TextDecoder('shift_jis').decode(b); }
  }

  // ---------- 文字参照 ----------

  var NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  function unent(s) {
    return String(s).replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos|nbsp);/g, function (all, k) {
      if (k.charAt(0) !== '#') return NAMED[k];
      var cp = k.charAt(1) === 'x' || k.charAt(1) === 'X' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
      if (!(cp > 0 && cp <= 0x10FFFF) || (cp >= 0xD800 && cp <= 0xDFFF)) return String.fromCharCode(0xFFFD);
      return String.fromCodePoint(cp);
    });
  }

  // ---------- 字句解析と木 ----------

  var TAG_RE = /<([a-zA-Z][a-zA-Z0-9:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/y;
  var END_RE = /<\/([a-zA-Z][a-zA-Z0-9:-]*)[^>]*>/y;
  var ATTR_RE = /([^\s=\/>"']+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/g;

  function attrsOf(s) {
    var out = Object.create(null), m;
    ATTR_RE.lastIndex = 0;
    while ((m = ATTR_RE.exec(s))) {
      var v = m[2] == null ? '' : m[2];
      if (v.charAt(0) === '"' || v.charAt(0) === "'") v = v.slice(1, -1);
      out[m[1].toLowerCase()] = unent(v);
    }
    return out;
  }

  /** html の文字列 → { root, title } */
  function parse(src) {
    var root = { tag: '#root', attrs: {}, children: [] };
    var stack = [root];
    var title = null;
    function top() { return stack[stack.length - 1]; }
    var headSeen = false;
    function text(s) {
      if (!s) return;
      s = unent(s.replace(/[\u0000-\u0008\u000e-\u001f\u007f]/g, ''));
      if (!s) return;
      if (headSeen && /\S/.test(s)) leaveHead();
      top().children.push(s);
    }
    /** 上から探して、stop に当たる前に want があれば、そこまで閉じる */
    function closeIn(want, stop) {
      for (var k = stack.length - 1; k > 0; k--) {
        var t = stack[k].tag;
        if (want[t]) { stack.length = k; return; }
        if (stop[t]) return;
      }
    }
    /** 開いている head を閉じる（</head> を省いた html で、本文が head の中に入らないように） */
    function leaveHead() {
      if (!headSeen) return;
      for (var k = stack.length - 1; k > 0; k--) { if (stack[k].tag === 'head') { stack.length = k; break; } }
      headSeen = false;
    }
    function start(name, attrs, selfClose) {
      if (!HEAD_OK[name]) leaveHead();
      if (name === 'head') headSeen = true;
      // 入れ子が深すぎるときは、それより下を平らにする（再帰があふれないように）
      if (stack.length > MAX_NEST && !VOID[name]) return;
      if (BLOCK[name]) closeIn({ p: true }, P_SCOPE);
      if (name === 'li') closeIn({ li: true }, { ul: true, ol: true });
      else if (name === 'dt' || name === 'dd') closeIn({ dt: true, dd: true }, { dl: true });
      else if (name === 'tr') closeIn({ tr: true }, { table: true });
      else if (name === 'td' || name === 'th') closeIn({ td: true, th: true }, { tr: true, table: true });
      else if (name === 'thead' || name === 'tbody' || name === 'tfoot') closeIn({ thead: true, tbody: true, tfoot: true }, { table: true });
      var node = { tag: name, attrs: attrs, children: [] };
      top().children.push(node);
      // ブロックを含むインラインの要素（<font><h2>…）は、描くときに中へ降りる。そのための印を先祖に付ける
      if (BLOCK[name]) {
        for (var a = stack.length - 1; a > 0 && !stack[a].hasBlock; a--) stack[a].hasBlock = true;
      }
      if (!VOID[name] && !selfClose) stack.push(node);
    }
    function end(name) {
      for (var k = stack.length - 1; k > 0; k--) { if (stack[k].tag === name) { stack.length = k; return; } }
    }

    var i = 0, n = src.length;
    var gt = -1;   // j 以降で最初の '>'（毎回末尾まで探すと 2 乗の時間になるので控える）
    while (i < n) {
      var j = src.indexOf('<', i);
      if (j < 0) { text(src.slice(i)); break; }
      text(src.slice(i, j));
      if (src.substr(j, 4) === '<!--') { var c = src.indexOf('-->', j + 4); i = c < 0 ? n : c + 3; continue; }
      if (gt < j) gt = src.indexOf('>', j);
      if (gt < 0) { text(src.slice(j)); break; }   // この先に '>' が無ければ、残りは文字
      var nx = src.charAt(j + 1);
      if (nx === '!' || nx === '?') { i = gt + 1; continue; }
      END_RE.lastIndex = j;
      var em = END_RE.exec(src);
      if (em) { end(em[1].toLowerCase()); i = END_RE.lastIndex; continue; }
      TAG_RE.lastIndex = j;
      var tm = /[a-zA-Z]/.test(src.charAt(j + 1)) ? TAG_RE.exec(src) : null;
      if (!tm) {
        // 文字の '<'（a < b）はそのまま。タグに見えて閉じない引用符があるものは、次の '>' までを文字にする
        if (/[a-zA-Z\/]/.test(src.charAt(j + 1))) { text(src.slice(j, gt + 1)); i = gt + 1; } else { text('<'); i = j + 1; }
        continue;
      }
      var name = tm[1].toLowerCase();
      i = TAG_RE.lastIndex;
      if (RAW[name]) {
        var closeRe = new RegExp('</' + name + '(?=[\\s/>])[^>]*>', 'ig');
        closeRe.lastIndex = i;
        var cm = closeRe.exec(src);
        var inner = cm ? src.slice(i, cm.index) : src.slice(i);
        if (name === 'title' && title == null) title = U.one(unent(inner));
        i = cm ? closeRe.lastIndex : n;
        continue;
      }
      start(name, attrsOf(tm[2]), /\/\s*$/.test(tm[2]));
    }
    return { root: root, title: title };
  }

  // ---------- md の組み立て ----------

  function isLink(href) { return /^https?:\/\//i.test(href || ''); }

  /** 段落の中の文字。改行（br）は BR の目印 */
  function inline(nodes) {
    var s = '';
    nodes.forEach(function (x) {
      if (typeof x === 'string') { s += x; return; }
      var t = x.tag;
      if (DROP[t]) return;
      if (t === 'br') { s += BR; return; }
      if (t === 'img') { var alt = U.one(x.attrs.alt || ''); if (alt) s += '［画像: ' + alt + '］'; return; }
      if (t === 'a') {
        var inner = inline(x.children);
        var href = String(x.attrs.href || '').trim();
        if (isLink(href)) {
          var shown = U.one(inner.split(BR).join(' '));
          s += !shown ? href : shown === href ? inner : inner + '（' + href + '）';
        } else s += inner;
        return;
      }
      s += BLOCK[t] ? ' ' + inline(x.children) + ' ' : inline(x.children);
    });
    return s;
  }

  /** 文字 → 行（空白の並びを 1 つに。行頭が md の構造に見えないようにする） */
  function lines(s) {
    return s.split(BR).map(function (l) { return l.replace(/\s+/g, ' ').trim(); }).filter(Boolean).map(U.safe);
  }
  function oneLine(s) { return s.split(BR).join(' ').replace(/\s+/g, ' ').trim(); }

  /** 中身の文字そのまま（pre 用） */
  function rawText(nodes) {
    var s = '';
    nodes.forEach(function (x) {
      if (typeof x === 'string') s += x;
      else if (x.tag === 'br') s += '\n';
      else if (x.tag === 'img') { if (x.attrs.alt) s += '［画像: ' + U.one(x.attrs.alt) + '］'; }
      else if (!DROP[x.tag]) s += rawText(x.children);
    });
    return s;
  }

  function listLines(list, depth, out) {
    var ordered = list.tag === 'ol';
    var pad = new Array(depth + 1).join('  ');
    list.children.forEach(function (x) {
      if (typeof x === 'string') { var t = oneLine(x); if (t) out.push(pad + (ordered ? '1.' : '-') + ' ' + U.safe(t)); return; }
      if (x.tag === 'ul' || x.tag === 'ol') { listLines(x, depth + 1, out); return; }
      var own = x.children.filter(function (c) { return typeof c === 'string' || (c.tag !== 'ul' && c.tag !== 'ol'); });
      var text = oneLine(inline(own));
      if (text) out.push(pad + (ordered ? '1.' : '-') + ' ' + U.safe(text));
      x.children.forEach(function (c) { if (typeof c !== 'string' && (c.tag === 'ul' || c.tag === 'ol')) listLines(c, depth + 1, out); });
    });
  }

  function tableRows(node, rows, caps) {
    node.children.forEach(function (x) {
      if (typeof x === 'string') return;
      if (x.tag === 'tr') rows.push(x);
      else if (x.tag === 'thead' || x.tag === 'tbody' || x.tag === 'tfoot') tableRows(x, rows, caps);
      else if (x.tag === 'caption') caps.push(x);
    });
  }

  function table(node, out) {
    var trs = [], caps = [];
    tableRows(node, trs, caps);
    caps.forEach(function (c) { var t = lines(inline(c.children)); if (t.length) out.push(t.join('\n')); });
    // 列は 200、セルは表 1 つで 200,000 まで（空のセルで埋めて膨らむのを防ぐ）。超えたら切って注記を付ける
    var cut = false, total = 0, rows = [];
    for (var ri = 0; ri < trs.length; ri++) {
      var cells = [];
      trs[ri].children.forEach(function (c) {
        if (typeof c === 'string' || (c.tag !== 'td' && c.tag !== 'th')) return;
        if (cells.length >= TABLE_COLS) { cut = true; return; }
        cells.push(U.cell(oneLine(inline(c.children))));
        var span = Math.min(parseInt(c.attrs.colspan, 10) || 1, TABLE_COLS);
        for (var k = 1; k < span && cells.length < TABLE_COLS; k++) cells.push('');
      });
      if (!cells.length) continue;
      rows.push(cells);
      total += cells.length;
      if (total > TABLE_CELLS) { cut = true; break; }
    }
    if (!rows.length) return;
    var width = 0;
    rows.forEach(function (r) { if (r.length > width) width = r.length; });
    if (rows.length * width > TABLE_CELLS) { rows.length = Math.max(1, Math.floor(TABLE_CELLS / width)); cut = true; }
    rows.forEach(function (r) { while (r.length < width) r.push(''); });
    // 1 行目を見出しの行にする（th があってもなくても）
    var md = ['| ' + rows[0].join(' | ') + ' |', '|' + new Array(width + 1).join('---|')];
    rows.slice(1).forEach(function (r) { md.push('| ' + r.join(' | ') + ' |'); });
    if (cut) md.push('', CUT_TABLE);
    out.push(md.join('\n'));
  }

  function block(x, out) {
    var t = x.tag;
    if (DROP[t] || t === 'hr') return;
    var h = /^h([1-6])$/.exec(t);
    if (h) {
      var ht = oneLine(inline(x.children));
      if (ht) out.push(new Array(Math.min(6, +h[1] + 1) + 1).join('#') + ' ' + ht);
      return;
    }
    if (t === 'ul' || t === 'ol') { var ls = []; listLines(x, 0, ls); if (ls.length) out.push(ls.join('\n')); return; }
    if (t === 'table') { table(x, out); return; }
    if (t === 'pre') {
      var body = rawText(x.children).replace(/\r\n?/g, '\n').replace(/^\n/, '').replace(/\s+$/, '');
      if (!body) return;
      var fence = '```';
      while (body.indexOf(fence) >= 0) fence += '`';
      out.push(fence + '\n' + body + '\n' + fence);
      return;
    }
    if (t === 'blockquote') {
      var sub = [];
      flow(x.children, sub);
      if (sub.length) out.push(sub.join('\n\n').split('\n').map(function (l) { return l ? '> ' + l : '>'; }).join('\n'));
      return;
    }
    flow(x.children, out);
  }

  /** 子の並び → ブロック（段落・見出し・表…）の配列 */
  function flow(nodes, out) {
    var buf = [];
    function flush() { var ls = lines(inline(buf)); if (ls.length) out.push(ls.join('\n')); buf = []; }
    nodes.forEach(function (x) {
      if (typeof x !== 'string' && BLOCK[x.tag]) { flush(); block(x, out); }
      else if (typeof x !== 'string' && DROP[x.tag]) return;
      else if (typeof x !== 'string' && x.hasBlock) { flush(); flow(x.children, out); }
      else buf.push(x);
    });
    flush();
  }

  /**
   * バイト列 → md（AC-11・AC-16〜AC-18）。文字コードが読めなければ Error
   * @returns {{ text:string, chars:number, title:string, over:boolean }}
   */
  function toMd(bytes, meta) {
    var p = parse(decode(bytes));
    var blocks = [];
    flow(p.root.children, blocks);
    var title = p.title || 'タイトルなし';
    var body = blocks.join('\n\n');
    if (body.length > U.OUT_LIMIT) body = body.slice(0, U.OUT_LIMIT) + '\n\n' + CUT_BIG;
    var text = U.mdHead(meta, 'HTML（' + title + '）') + (blocks.length ? '\n' + body + '\n' : '\n（本文なし）\n');
    var chars = U.len(text);
    return { text: text, chars: chars, title: title, over: chars > U.CHAR_LIMIT };
  }

  function convert(bytes, meta) {
    return new Promise(function (resolve) { resolve(toMd(bytes, meta)); });
  }

  var api = { toMd: toMd, convert: convert, decode: decode, parse: parse, unent: unent };
  g.QbHtml2md = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

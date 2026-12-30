/*
 * 小さな道具（日付・文字数・md の 1 行の書き方・名前の比べ方）。ブラウザと Node の両方で読める。
 */
(function (g) {
  'use strict';

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function toDate(x) { var d = x instanceof Date ? x : new Date(x); return isNaN(d) ? null : d; }
  /** ローカル時刻の YYYY-MM-DD HH:mm。読めなければ '' */
  function ymdhm(x) {
    var d = toDate(x);
    if (!d) return '';
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  /** ファイル名に使う YYYYMMDD-HHmmss */
  function stamp(x) {
    var d = toDate(x) || new Date();
    return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
  }
  /** 文字数（サロゲートペアを 1 字に数える） */
  function len(s) { return Array.from(String(s)).length; }
  /** 1 行にする: 改行・タブ・行区切りを空白に、空白の並びを 1 つに、前後を除く */
  function one(s) {
    return String(s == null ? '' : s).replace(/[\r\n\t\u00a0\u2028\u2029]+/g, ' ').replace(/ {2,}/g, ' ').trim();
  }
  /** 箇条書きの値の頭が構造（見出し・箇条・引用・番号）に見えないようにする */
  function safe(s) { return /^(#|-|\*|>|\+|\d+[.)])/.test(s) ? '　' + s : s; }
  /** md の表のセル */
  function cell(s) { return one(s).replace(/\|/g, '\\|'); }
  /** ファイル名の比べ方（Windows は大文字小文字を区別しない） */
  function key(name) { return String(name).normalize('NFC').toLowerCase(); }
  /** 0 始まりの列番号 → A・B…・Z・AA */
  function colLetter(i) {
    var s = '';
    i = i + 1;
    while (i > 0) { var m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); }
    return s;
  }
  /** 大きさの表示 */
  function size(n) {
    if (!(n >= 0)) return '';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return Math.round(n / 1024) + ' KB';
    return (Math.round(n / 1024 / 1024 * 10) / 10) + ' MB';
  }

  /**
   * md の先頭（AC-11）。meta: { name, rel, mtime, now }、format: 「Excel（…）」「HTML（…）」
   * 1 行目が見出し、空の行を挟んで 4 行の「- 項目: 値」（取り戻しはこの形で読む）
   */
  function mdHead(meta, format) {
    return [
      '# 資料: ' + one(meta.name),
      '',
      '- 元の場所: ' + one(meta.rel),
      '- 元の更新: ' + ymdhm(meta.mtime),
      '- 変換: ' + ymdhm(meta.now),
      '- 形式: ' + one(format)
    ].join('\n') + '\n';
  }

  var CHAR_LIMIT = 500000; // NotebookLM の 1 ソースは 50 万語まで。字数で控えめに見る
  var OUT_LIMIT = 2000000; // md 1 つの字数の上限。小さなファイルが展開で膨らんでタブが落ちないように、ここで切る

  var api = { pad: pad, ymdhm: ymdhm, stamp: stamp, len: len, one: one, safe: safe, cell: cell, key: key, colLetter: colLetter, size: size, mdHead: mdHead, CHAR_LIMIT: CHAR_LIMIT, OUT_LIMIT: OUT_LIMIT };
  g.QbUtil = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

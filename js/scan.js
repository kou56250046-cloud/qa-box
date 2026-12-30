/*
 * 探す範囲と分け方（純粋な関数）。パスは案件のフォルダからの位置で、区切りは \。
 * 仕様: .claude/specs/qa-box-convert/ の AC-03〜AC-05
 */
(function (g) {
  'use strict';

  var ADMIN_RE = /^([0-9]+_)?管理$/;          // 数字は半角だけ（pm-knowledge の isNotebook と同じ）
  var ARCHIVE_RE = /^([0-9]+_)?アーカイブ$/;
  var CONVERT = { xlsx: 'xlsx', xlsm: 'xlsx', html: 'html', htm: 'html' };
  var ASIS = ['pdf', 'pptx', 'docx', 'csv', 'txt', 'md'];
  var MAX_DEPTH = 32;
  var MAX_FILES = 5000;

  function cmp(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

  /**
   * 直下のフォルダ名から管理フォルダを選ぶ。名前の順（コード順）で最初。'00_管理' は '管理' より先
   * @returns {{ name: string|null, all: string[] }}
   */
  function pickAdmin(dirNames) {
    var all = (dirNames || []).filter(function (n) { return ADMIN_RE.test(String(n)); }).map(String).sort(cmp);
    return { name: all.length ? all[0] : null, all: all };
  }

  /**
   * そのフォルダの下を探さないか。parts は案件のフォルダからの位置の各段（最後がそのフォルダ）
   */
  function skipDir(parts, admin) {
    var last = String(parts[parts.length - 1] || '');
    if (!last || last.charAt(0) === '_' || last.charAt(0) === '.') return true;
    if (parts.length === 1 && ARCHIVE_RE.test(last)) return true;
    if (parts.length === 2 && admin && parts[0] === admin && last.toLowerCase() === 'notebooklm') return true;
    return parts.length > MAX_DEPTH;
  }

  /** そのファイルを一覧に入れないか（_ . で始まる・Office の一時ファイル ~$） */
  function skipFile(name) {
    var n = String(name || '');
    return !n || n.charAt(0) === '_' || n.charAt(0) === '.' || n.slice(0, 2) === '~$';
  }

  /** 位置全体で除外か（テストと確かめ用）。途中のどこかの段が skipDir に当たるか、名前が skipFile に当たれば真 */
  function excluded(rel, admin) {
    var parts = String(rel).split('\\');
    for (var i = 1; i < parts.length; i++) { if (skipDir(parts.slice(0, i), admin)) return true; }
    return skipFile(parts[parts.length - 1]);
  }

  function ext(name) {
    var m = /\.([^.\\]+)$/.exec(String(name));
    return m ? m[1].toLowerCase() : '';
  }

  /** → { group: 'convert'|'asis'|'other', format: 'xlsx'|'html'|null } */
  function classify(name) {
    var e = ext(name);
    if (Object.prototype.hasOwnProperty.call(CONVERT, e)) return { group: 'convert', format: CONVERT[e] };
    if (ASIS.indexOf(e) >= 0) return { group: 'asis', format: null };
    return { group: 'other', format: null };
  }

  var api = {
    pickAdmin: pickAdmin, skipDir: skipDir, skipFile: skipFile, excluded: excluded, classify: classify, ext: ext,
    ADMIN_RE: ADMIN_RE, MAX_DEPTH: MAX_DEPTH, MAX_FILES: MAX_FILES
  };
  g.QbScan = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

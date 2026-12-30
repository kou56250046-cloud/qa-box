/*
 * 案件のフォルダ（File System Access API）と IndexedDB。ブラウザ専用（Node のテストでは使わない）。
 * 使うのは values・getFileHandle・getDirectoryHandle・createWritable・getFile だけ（ui-smoke の偽のフォルダもこれだけを持つ）。
 * 書くのは <管理フォルダ>\notebooklm\ の下だけ（呼び出し側の app.js が守る）
 */
(function (g) {
  'use strict';
  var DB = 'qa-box', STORE = 'kv', KEY = 'dir';
  var Scan = g.QbScan;

  function idb() {
    return new Promise(function (res, rej) {
      var r = indexedDB.open(DB, 1);
      r.onupgradeneeded = function () { r.result.createObjectStore(STORE); };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
  }
  function kv(mode, fn) {
    return idb().then(function (db) {
      return new Promise(function (res, rej) {
        var tx = db.transaction(STORE, mode);
        var req = fn(tx.objectStore(STORE));
        tx.oncomplete = function () { res(req && req.result); };
        tx.onerror = function () { rej(tx.error); };
        tx.onabort = function () { rej(tx.error); };
      });
    });
  }

  function supported() { return typeof g.showDirectoryPicker === 'function'; }

  /** 前回のフォルダ（無い・読めないときは null） */
  async function remembered() {
    try { return (await kv('readonly', function (s) { return s.get(KEY); })) || null; } catch (e) { return null; }
  }
  /** 覚える。覚えられなくても開くのは続ける（false を返す） */
  async function remember(dir) {
    try { await kv('readwrite', function (s) { return s.put(dir, KEY); }); return true; } catch (e) { return false; }
  }

  function pickDir() { return g.showDirectoryPicker({ id: 'qa-box', mode: 'readwrite' }); }

  /** 権限を確かめ、無ければ求める（ボタンを押した直後に呼ぶ） */
  async function ensurePerm(dir) {
    var opt = { mode: 'readwrite' };
    if (typeof dir.queryPermission !== 'function') return true;
    if ((await dir.queryPermission(opt)) === 'granted') return true;
    return (await dir.requestPermission(opt)) === 'granted';
  }

  function notFound(e) { return e && (e.name === 'NotFoundError' || e.name === 'TypeMismatchError'); }

  async function subDir(dir, name, create) {
    try { return await dir.getDirectoryHandle(name, { create: !!create }); } catch (e) { if (!create && notFound(e)) return null; throw e; }
  }
  async function fileHandle(dir, name) {
    try { return await dir.getFileHandle(name); } catch (e) { if (notFound(e)) return null; throw e; }
  }

  /** 直下のフォルダの名前 */
  async function dirNames(dir) {
    var out = [];
    for await (var h of dir.values()) { if (h.kind === 'directory') out.push(h.name); }
    return out;
  }
  /** 直下のファイルの名前 */
  async function fileNames(dir) {
    var out = [];
    if (!dir) return out;
    for await (var h of dir.values()) { if (h.kind === 'file') out.push(h.name); }
    return out;
  }

  /**
   * 下のフォルダまでたどる（スタック式）。分け方は QbScan
   * @returns {Promise<{ files: {rel:string, handle:object, size:number, lastModified:number, group:string, format:string|null}[], other:number, cut:boolean, deep:boolean }>}
   */
  async function walk(dir, admin, onProgress) {
    var files = [], other = 0, count = 0, cut = false, deep = false;
    var stack = [{ handle: dir, parts: [] }];
    while (stack.length && !cut) {
      var cur = stack.pop();
      for await (var h of cur.handle.values()) {
        var parts = cur.parts.concat([h.name]);
        if (h.kind === 'directory') {
          if (parts.length > Scan.MAX_DEPTH) { deep = true; continue; }
          if (!Scan.skipDir(parts, admin)) stack.push({ handle: h, parts: parts });
          continue;
        }
        if (Scan.skipFile(h.name)) continue;
        if (count >= Scan.MAX_FILES) { cut = true; break; }
        count++;
        var c = Scan.classify(h.name);
        if (c.group === 'other') { other++; } else {
          var f = await h.getFile();
          files.push({ rel: parts.join('\\'), handle: h, size: f.size, lastModified: f.lastModified, group: c.group, format: c.format });
        }
        if (onProgress && count % 200 === 0) onProgress(count);
      }
    }
    files.sort(function (a, b) { return a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0; });
    return { files: files, other: other, cut: cut, deep: deep };
  }

  /** File か、無ければ null */
  async function readFile(dir, name) {
    var fh = await fileHandle(dir, name);
    return fh ? fh.getFile() : null;
  }
  /** 先頭の n バイトを文字に（取り戻しで md の先頭を読む） */
  async function readHead(dir, name, n) {
    var f = await (await dir.getFileHandle(name)).getFile();
    return f.slice(0, n).text();
  }
  /** 書く（createWritable は一時ファイルに書いてから入れ替わるので、途中で失敗しても前の中身が残る） */
  async function writeFile(dir, name, data) {
    var fh = await dir.getFileHandle(name, { create: true });
    var w = await fh.createWritable();
    try { await w.write(data); } catch (e) { try { await w.abort(); } catch (e2) { /* 閉じられない */ } throw e; }
    await w.close();
  }
  /** ファイルを消す（Q&A の古い控えだけに使う。仕様 ③ AC-14） */
  async function removeFile(dir, name) {
    await dir.removeEntry(name);
  }

  var api = {
    supported: supported, remembered: remembered, remember: remember, pickDir: pickDir, ensurePerm: ensurePerm,
    subDir: subDir, dirNames: dirNames, fileNames: fileNames, walk: walk, readFile: readFile, readHead: readHead, writeFile: writeFile,
    removeFile: removeFile
  };
  g.QbStore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

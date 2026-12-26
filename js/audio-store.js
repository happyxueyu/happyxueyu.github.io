/* ==========================================================
   音频预存（本机离线副本）—— 只给“个人音频播放器”（audio.html）用
   ------------------------------------------------------------
   把播放列表里的音频按 1 MB 一块存到本机（IndexedDB），可以断点续存；
   存好的音频直接从本机副本播放（不走网络），没存好的照常在线播放，任何一步出问题都退回在线播放。
   和播放页的视频预存（js/offline.js）各用各的数据库：互不相干，也不会互相删除。

   什么时候存：打开页面就在后台自动存，什么网络都存（和播放页的视频预加载一个规矩）；
     只有系统开着“省流量”、或者没联网的时候先不存，连上、关掉省流量之后自动接着存。
   音频按“路径”识别（不看域名）；线上文件大小和存的时候不一样 = 音频被换过 → 自动作废重存。
   ========================================================== */
"use strict";
window.JJQAudioStore = (function () {
  const DB_NAME = "jjq-audio-offline";
  const MIME = "audio/mpeg";
  const CHUNK = 1048576;                  /* 每次取 1 MB：中断最多损失这么多，下次从这里接着存 */
  const STALL_MS = 40000;                 /* 一块数据这么久没有动静：放弃这次，稍后重试 */
  const CHECK_EVERY_MS = 6 * 3600 * 1000; /* 多久核对一次线上文件有没有更换（只取文件头，几乎不耗流量） */
  const STARVE_AHEAD = 6;                 /* 正在在线播放、缓冲不到这么多秒：后台下载让路 */
  const NOPLAY_KEY = "jjq_audio_noplay";  /* 这台设备最近一次“播不了本机副本”的时刻：之后 7 天只用在线播放 */

  const st = {
    ok: false, reason: "", db: null, blobOk: true,
    files: new Map(),   /* 路径 → {key, size, have, n, done} */
    bad: new Set(),     /* 本页内副本播放出过错的音频：改走网络 */
    list: [],           /* 要存的文件 [{key, rel, url, size, fails, drops, dead}] */
    probe: null, statusCb: null,
    running: false, wakeRes: null, fails: 0, lastErr: "",
    persisted: false, badCount: 0, playBroken: false,
    initAt: 0, settled: true, waiters: [], naps: [],
  };

  /* ---------- 小工具 ---------- */
  function netUrl(rel) { return new URL(rel, location.origin + "/").href; }
  function keyOf(rel) {
    if (!rel) return "";
    try { return new URL(rel, location.origin + "/").pathname.replace(/^\/+/, ""); } catch (e) { return String(rel); }
  }
  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
  /* 能被叫醒的等待：点“继续”、点“预存到手机”、网络变了的时候马上接着干，不用干等 */
  function nap(ms) {
    return new Promise((res) => {
      const done = () => { clearTimeout(tm); const i = st.naps.indexOf(done); if (i >= 0) st.naps.splice(i, 1); res(); };
      const tm = setTimeout(done, ms);
      st.naps.push(done);
    });
  }
  function lsGet(k) { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* 存不了就下次再问 */ } }
  /* 现在是什么网络：offline 没联网 / saver 系统开着省流量 / wifi（含有线）/ cellular 流量 / unknown 问不出来 */
  function netKind() {
    if (typeof navigator.onLine === "boolean" && !navigator.onLine) return "offline";
    const c = navigator.connection || {};
    if (c.saveData) return "saver";
    const t = String(c.type || "").toLowerCase();
    if (t === "wifi" || t === "ethernet") return "wifi";
    if (t) return "cellular";
    return "unknown";
  }
  /* 现在为什么不能自动存（空串 = 可以存）。和播放页的视频预加载一个规矩：什么网络都自动存，只有系统开着“省流量”、没联网时先不存 */
  function blocker() {
    if (st.playBroken) return "noplay";
    if (st.reason === "space") return "space";               /* 刚才存的时候手机空间不够：这一页不再存，状态里照实说 */
    if (!st.ok) return st.reason || "unsupported";
    const k = netKind();
    if (k === "offline") return "offline";
    return k === "saver" ? "saver" : "";
  }

  /* ---------- 本机存储（IndexedDB） ---------- */
  function openDb() {
    return new Promise((resolve) => {
      let req;
      try { req = indexedDB.open(DB_NAME, 1); } catch (e) { resolve(null); return; }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("files")) db.createObjectStore("files", { keyPath: "key" });
        if (!db.objectStoreNames.contains("chunks")) db.createObjectStore("chunks");
        if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "k" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    });
  }
  function txDone(t) {
    return new Promise((res, rej) => {
      t.oncomplete = () => res();
      t.onerror = () => rej(t.error || new Error("idb"));
      t.onabort = () => rej(t.error || new Error("idb abort"));
    });
  }
  function chunkRange(key) { return IDBKeyRange.bound([key, -1], [key, Number.MAX_SAFE_INTEGER]); }
  function rec(m) { return { key: m.key, size: m.size, have: m.have, n: m.n, done: m.done ? 1 : 0 }; }
  function saveMeta(m) {
    const t = st.db.transaction("files", "readwrite");
    t.objectStore("files").put(rec(m));
    return txDone(t);
  }
  function dropKey(key) {
    const t = st.db.transaction(["chunks", "files"], "readwrite");
    t.objectStore("chunks").delete(chunkRange(key));
    t.objectStore("files").delete(key);
    return txDone(t);
  }
  function readChunks(key) {
    return new Promise((res, rej) => {
      const out = [];
      let rq;
      try { rq = st.db.transaction("chunks", "readonly").objectStore("chunks").openCursor(chunkRange(key)); } catch (e) { rej(e); return; }
      rq.onsuccess = () => { const c = rq.result; if (!c) { res(out); return; } out.push(c.value); c.continue(); };
      rq.onerror = () => rej(rq.error || new Error("idb"));
    });
  }
  function readAllMeta() {
    return new Promise((res, rej) => {
      const out = [];
      let rq;
      try { rq = st.db.transaction("files", "readonly").objectStore("files").openCursor(); } catch (e) { rej(e); return; }
      rq.onsuccess = () => { const c = rq.result; if (!c) { res(out); return; } out.push(c.value); c.continue(); };
      rq.onerror = () => rej(rq.error || new Error("idb"));
    });
  }
  function metaGet(k) {
    return new Promise((res, rej) => {
      const r = st.db.transaction("meta", "readonly").objectStore("meta").get(k);
      r.onsuccess = () => res(r.result ? r.result.v : 0);
      r.onerror = () => rej(r.error || new Error("idb"));
    });
  }
  function metaSet(k, v) {
    const t = st.db.transaction("meta", "readwrite");
    t.objectStore("meta").put({ k, v });
    return txDone(t);
  }
  /* 一块数据和“已存了多少”的记录写在同一笔事务里：中途断电也不会对不上 */
  async function putChunk(m, i, data) {
    const t = st.db.transaction(["chunks", "files"], "readwrite");
    t.objectStore("chunks").put(st.blobOk ? new Blob([data], { type: MIME }) : data, [m.key, i]);
    t.objectStore("files").put(rec(m));
    await txDone(t);
  }
  /* 个别浏览器的本机存储放不进音频块（Blob）：那就换成原始字节来放 */
  async function probeBlob() {
    const t = st.db.transaction("chunks", "readwrite");
    t.objectStore("chunks").put(new Blob(["x"], { type: MIME }), ["__probe__", 0]);
    await txDone(t);
    const rows = await readChunks("__probe__");
    const t2 = st.db.transaction("chunks", "readwrite");
    t2.objectStore("chunks").delete(chunkRange("__probe__"));
    await txDone(t2);
    return rows.length === 1 && rows[0] instanceof Blob;
  }
  async function readBlob(m) {
    const rows = await readChunks(m.key);
    if (!rows || rows.length !== m.n) return null;
    const parts = st.blobOk ? rows : rows.map((b) => new Blob([b]));
    const blob = new Blob(parts, { type: MIME });
    return blob.size === m.size ? blob : null;
  }

  /* ---------- 取数据 ---------- */
  /* 正在在线播放、缓冲已经很少：后台下载必须让路 */
  function starving() {
    const p = st.probe ? st.probe() : null;
    return !!(p && p.playing && !p.local && !p.paused && p.ahead < STARVE_AHEAD);
  }
  /* 取第 start 到 end-1 字节。返回 {data, total}；total 是线上文件的总字节数（拿不到时为 0） */
  async function fetchChunk(url, start, end) {
    const ac = new AbortController();
    const watch = setInterval(() => { if (starving()) ac.abort(); }, 1000);
    let timer = 0;
    const touch = () => { clearTimeout(timer); timer = setTimeout(() => ac.abort(), STALL_MS); };
    touch();
    try {
      const res = await fetch(url, {
        headers: { Range: "bytes=" + start + "-" + (end - 1) },
        cache: "no-store", signal: ac.signal, priority: "low", /* 低优先级：给正在播放的音频让路 */
      });
      if (res.status !== 206) {
        try { if (res.body) res.body.cancel(); } catch (e) { /* 忽略 */ }
        throw new Error("http " + res.status);
      }
      const mt = /\/(\d+)\s*$/i.exec(res.headers.get("content-range") || "");
      const parts = [];
      let n = 0;
      if (res.body && res.body.getReader) {
        const rd = res.body.getReader();
        for (;;) {
          const r = await rd.read();
          if (r.done) break;
          parts.push(r.value); n += r.value.length; touch();
        }
      } else {
        const b = await res.arrayBuffer();
        parts.push(new Uint8Array(b)); n = b.byteLength;
      }
      const data = new Uint8Array(n);
      let o = 0;
      for (const p of parts) { data.set(p, o); o += p.length; }
      return { data, total: mt ? +mt[1] : 0 };
    } finally {
      clearInterval(watch);
      clearTimeout(timer);
    }
  }
  async function headSize(url) {
    const ac = new AbortController();
    const tm = setTimeout(() => ac.abort(), 8000);
    try {
      const r = await fetch(url, { method: "HEAD", cache: "no-store", signal: ac.signal });
      return r.ok ? (+r.headers.get("content-length") || 0) : 0;
    } finally {
      clearTimeout(tm);
    }
  }

  /* ---------- 下载一个文件（可断点续存） ---------- */
  async function downloadFile(it) {
    let m = st.files.get(it.key) || { key: it.key, size: it.size || 0, have: 0, n: 0, done: 0 };
    while (st.ok && !st.playBroken) {
      if (m.size && m.have >= m.size) break;
      const why = blocker();
      if (why) { setReason(why); await nap(3000); continue; }
      setReason("");
      /* 清单里没写字节数的：先问一下线上文件多大（只取文件头）；分段响应里带总长的话，以它为准 */
      if (!m.size) {
        const s = await headSize(it.url).catch(() => 0);
        if (!s) { await nap(5000); continue; }
        m.size = s;
      }
      const start = m.have;
      const end = Math.min(m.size, start + CHUNK);
      const h0 = m.have, n0 = m.n;
      try {
        const r = await fetchChunk(it.url, start, end);
        const changed = (r.total && m.size !== r.total) || r.data.length !== end - start;
        if (changed) {
          /* 线上的文件和手里的对不上（被换过）：这份作废，按线上的大小从头重存 */
          it.drops = (it.drops || 0) + 1;
          st.files.delete(it.key);
          try { await dropKey(it.key); } catch (e) { /* 忽略 */ }
          m = { key: it.key, size: r.total || it.size || 0, have: 0, n: 0, done: 0 };
          if (it.drops >= 3) it.dead = true; /* 反复对不上：这个文件本页不再存，播放照常走网络 */
          await sleep(3000);
          return "done";
        }
        m.have += r.data.length; m.n += 1;
        await putChunk(m, n0, r.data);
        st.fails = 0;
        st.files.set(it.key, m);
        emit();
      } catch (e) {
        m.have = h0; m.n = n0;
        const name = (e && e.name) || "";
        st.lastErr = name + ": " + String((e && e.message) || e).slice(0, 160); /* 诊断用 */
        if (/quota/i.test(name)) { setReason("space"); return "fatal"; }
        if (name === "AbortError" && starving()) continue; /* 给正在播放的让路，不算失败 */
        st.fails += 1;
        await sleep(Math.min(4000 * Math.pow(2, Math.min(st.fails, 6)), 180000)); /* 失败了隔一会儿再试，间隔逐次加长 */
      }
    }
    if (!st.ok || st.playBroken) return "fatal";
    m.done = 1;
    st.files.set(it.key, m);
    try { await saveMeta(m); } catch (e) { /* 忽略 */ }
    if (!st.persisted) {
      st.persisted = true;
      /* 请浏览器别在空间紧张时清掉这些音频（是否答应由浏览器决定） */
      try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (e) { /* 忽略 */ }
    }
    emit();
    return "done";
  }
  function pickNext() {
    const p = st.probe ? st.probe() : null;
    const curKey = p && p.cur ? keyOf(p.cur) : "";
    const streaming = p && p.playing && !p.local ? curKey : "";
    const n = st.list.length;
    const at = st.list.findIndex((it) => it.key === curKey);
    /* 顺序：正在播放的这首的下一首先存（马上就要放到），依次往后。
       正在在线播放的那一首不存：浏览器本来就在下它，再下一遍是白白多花流量；等它放完、换歌或暂停了再存 */
    for (let k = 1; k <= n; k++) {
      const it = st.list[(at + k + n) % n];
      if (!it || it.dead || it.key === streaming) continue;
      const m = st.files.get(it.key);
      if (m && m.done) continue;
      return it;
    }
    return null;
  }
  async function loop() {
    if (st.running) return;
    st.running = true;
    try {
      while (st.ok && !st.playBroken) {
        const it = pickNext();
        if (!it) { await idle(); continue; }
        const r = await downloadFile(it);
        if (r === "fatal") break;
      }
    } catch (e) {
      setTimeout(wake, 60000);
    }
    st.running = false;
  }
  function wake() {
    if (st.wakeRes) { const r = st.wakeRes; st.wakeRes = null; r(); }
    st.naps.splice(0).forEach((fn) => fn());
    if (st.ok && !st.running) loop();
  }
  function idle() {
    return new Promise((res) => { st.wakeRes = res; setTimeout(wake, 60000); });
  }

  /* ---------- 对外：查副本、取副本 ---------- */
  function has(key) {
    const m = st.files.get(key);
    return !!(st.ok && !st.playBroken && !st.bad.has(key) && m && m.done);
  }
  /* 把存好的副本读出来（一块一块拼成一份）；没有、或者拼出来字节数对不上：返回 null */
  async function blob(key) {
    if (!has(key)) return null;
    try { return await readBlob(st.files.get(key)); } catch (e) { return null; }
  }
  /* 这份副本播放出错：删掉重存；本页内这一首改走网络。
     这台设备连着两次播不了本机副本：多半是这个浏览器不支持这种方式，之后 7 天只用在线播放 */
  function markBad(key) {
    if (!key || !st.ok || st.bad.has(key)) return;
    st.bad.add(key);
    if (++st.badCount >= 2) {
      st.playBroken = true;
      lsSet(NOPLAY_KEY, String(Date.now()));
    }
    invalidate(key);
    wake();
  }
  async function invalidate(key) {
    st.files.delete(key);
    try { await dropKey(key); } catch (e) { /* 忽略 */ }
    emit();
  }
  /* 清单里写了字节数的：和存的时候对不上 = 音频被换过 → 作废重存；
     另外隔一段时间问一次线上文件多大（只取文件头），清单没写字节数的也能发现被换过 */
  async function validateStored() {
    try {
      for (const it of st.list) {
        const m = st.files.get(it.key);
        if (m && it.size && m.size !== it.size) await invalidate(it.key);
      }
      const now = Date.now();
      if (now - (await metaGet("check")) < CHECK_EVERY_MS || now - (await metaGet("try")) < 15 * 60000) return;
      await metaSet("try", now);
      let all = true;
      for (const it of st.list) {
        const m = st.files.get(it.key);
        if (!m || !m.done) continue;
        let size = 0;
        try { size = await headSize(it.url); } catch (e) { all = false; continue; }
        if (size && size !== m.size) await invalidate(it.key);
      }
      if (all) await metaSet("check", now);
    } catch (e) { /* 忽略 */ }
    wake();
  }

  /* ---------- 状态 ---------- */
  function snapshot() {
    let done = 0, bytes = 0, all = 0;
    const per = {};
    for (const it of st.list) {
      const m = st.files.get(it.key);
      if (m && m.done) { done += 1; bytes += m.size; }
      else if (m && m.have > 0) bytes += Math.min(m.have, m.size || Infinity);   /* 存到一半的也算进“已存多少”，进度条才会跟着走 */
      all += (m && m.size) || it.size || 0;
      per[it.key] = m ? { have: m.have, size: m.size, done: !!m.done } : { have: 0, size: it.size || 0, done: false };
    }
    return {
      ok: st.ok, reason: st.reason, blocker: blocker(), net: netKind(),
      total: st.list.length, done, bytes, all, per,
    };
  }
  function emit() {
    if (!st.statusCb) return;
    try { st.statusCb(snapshot()); } catch (e) { /* 忽略 */ }
  }
  function setReason(r) {
    if (st.reason === r) return;
    st.reason = r;
    emit();
  }
  function settle(ms) {
    return new Promise((resolve) => {
      const tm = setTimeout(resolve, ms);
      st.waiters.push(() => { clearTimeout(tm); resolve(); });
    });
  }
  /* 等模块初始化完（最多 2.5 秒）：起播时好知道“手机里有没有存好的副本” */
  async function whenReady() {
    if (st.settled) return;
    await settle(2500);
  }

  /* ---------- 启动 ---------- */
  async function initInner(list, probe) {
    st.probe = probe || null;
    st.list = (Array.isArray(list) ? list : [])
      .map((t) => ({ key: keyOf(t.file), rel: t.file, url: netUrl(t.file), size: +t.size || 0, fails: 0, drops: 0 }))
      .filter((it) => it.key);
    if (!st.list.length) { st.reason = "unsupported"; emit(); return; }
    try {
      const t = +lsGet(NOPLAY_KEY) || 0;
      if (t && Date.now() - t < 7 * 24 * 3600 * 1000) { st.playBroken = true; st.reason = "noplay"; emit(); return; }
    } catch (e) { /* 忽略 */ }
    try {
      if (typeof indexedDB === "undefined" || typeof Blob === "undefined" || !URL.createObjectURL || typeof fetch !== "function") {
        st.reason = "unsupported"; emit(); return;
      }
      st.db = await openDb();
      if (!st.db) { st.reason = "unsupported"; emit(); return; }
      try { st.blobOk = await probeBlob(); } catch (e) { st.blobOk = false; }
      /* 读出已存的清单；不在当前播放列表里的旧文件删掉 */
      const rows = await readAllMeta();
      const known = new Set(st.list.map((it) => it.key));
      for (const r of rows) {
        if (!r || !r.key) continue;
        if (!known.has(r.key)) { try { await dropKey(r.key); } catch (e) { /* 忽略 */ } continue; }
        const m = { key: r.key, size: r.size || 0, have: r.have || 0, n: r.n || 0, done: r.done ? 1 : 0 };
        if (m.done && (!m.size || m.have !== m.size)) m.done = 0; /* 记录说存完了、字节数却对不上：当作没存完 */
        st.files.set(r.key, m);
      }
      st.ok = true;
      emit();
      window.addEventListener("online", wake);
      window.addEventListener("offline", wake);
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") wake(); });
      if (navigator.connection && navigator.connection.addEventListener) {
        navigator.connection.addEventListener("change", () => { wake(); emit(); });
      }
      validateStored();
      wake();
    } catch (e) {
      st.ok = false;
      st.reason = "unsupported";
      emit();
    }
  }
  async function init(list, probe) {
    st.initAt = Date.now();
    st.settled = false;
    try {
      await initInner(list, probe);
    } finally {
      st.settled = true;
      st.waiters.splice(0).forEach((fn) => fn());
    }
  }

  return {
    init,
    whenReady,
    has,
    blob,
    markBad,
    snapshot,
    onStatus(cb) { st.statusCb = typeof cb === "function" ? cb : null; emit(); },
    /* 播放情况变了（换歌、暂停、开始放）：叫醒它，好重新挑先存哪一首 */
    wake,
    /* 诊断用 */
    debug() {
      return {
        ok: st.ok, reason: st.reason, blocker: blocker(), net: netKind(), running: st.running, fails: st.fails, lastErr: st.lastErr || "",
        playBroken: st.playBroken,
        files: Array.from(st.files.values(), (m) => m.key + ":" + m.have + "/" + m.size + (m.done ? "d" : "")),
        bad: Array.from(st.bad),
      };
    },
  };
})();

/* ==========================================================
   视频预下载（本机离线副本）
   ------------------------------------------------------------
   页面打开着的时候，后台把各场次的视频一段一段存到本机（可断点续存）；
   到点播放时，某一段已经存好就直接用本机副本播放（不走网络），没存好的照常走网络。
   任何一步出问题都自动退回原来的网络播放，不影响观看。
   config.json 里 "offline": {"enabled": false} 可整体关闭；"wifiOnly": true 表示只在 Wi-Fi 下存。
   视频放在本站还是放在外部存储都可以：按"文件路径"识别，视频换地方存放不用重新下载。
   ========================================================== */
"use strict";
window.JJQOffline = (function () {
  const DB_NAME = "jjq-offline";
  const MIME = "video/mp4";
  const CHUNK = 1048576;                  /* 每次取 1 MB：中断最多损失这么多，下次从这里接着存 */
  const CHECK_EVERY_MS = 6 * 3600 * 1000; /* 多久核对一次线上文件有没有更换（只取文件头，几乎不耗流量） */
  const RESUME_AHEAD = 40;                /* 正在在线播放时：前台已缓冲够这么多秒，后台才开始/继续存 */
  const PAUSE_AHEAD = 20;                 /* 前台缓冲掉到这么多秒以下，后台暂停让路 */
  const ABORT_AHEAD = 8;                  /* 正在取的一块还没下完时前台缓冲掉到这么低：立即放弃这一块 */
  const STALL_MS = 40000;                 /* 一块数据这么久没有动静：放弃这次，稍后重试 */
  const MAX_URLS = 4;                     /* 同时放在内存里的副本份数（当前段、下一段、待机片头…） */
  const NOPLAY_KEY = "jjq_offline_noplay"; /* 这台设备最近一次"播不了本机副本"的时刻 */
  const HAS_KEY = "jjq_offline_has";     /* 这台设备存过视频：模块还没初始化时也能据此先等一等，争取用上本机副本 */

  const st = {
    enabled: false, ok: false, reason: "", opts: {},
    db: null, blobOk: true,
    files: new Map(),   /* 路径 → {key, size, have, n, done} */
    urls: new Map(),    /* 路径 → 已装载到内存的副本地址 */
    pending: new Map(), /* 路径 → 正在装载的副本 */
    bad: new Set(),     /* 本页内副本播放出过错的段：改走网络 */
    list: [],           /* 要存的文件 [{key, url}]，下一场的排前面 */
    probe: null, statusCb: null,
    running: false, wakeRes: null, fails: 0, persisted: false, lastErr: "",
    initAt: 0, settled: true, settleWaiters: [],
    badCount: 0, playBroken: false, speed: 0, speedN: 0, urlFor: null, nSources: 1, eventCb: null,
    blockedSeen: new Set(),
  };

  /* ---------- 小工具 ---------- */
  function netUrl(rel) { return new URL(rel, location.origin + "/").href; }
  /* 一份视频的"身份"只看路径、不看域名：同一个文件换个地方存放，已存好的副本照样可用 */
  function keyOf(rel) {
    if (!rel) return "";
    try { return new URL(rel, location.origin + "/").pathname.replace(/^\/+/, ""); } catch (e) { return String(rel); }
  }
  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
  function markHas() { try { localStorage.setItem(HAS_KEY, "1"); } catch (e) { /* 忽略 */ } }
  function inUse(url) {
    try {
      return Array.prototype.some.call(document.querySelectorAll("video,audio"), (el) => el.src === url || el.currentSrc === url);
    } catch (e) { return true; }
  }
  function msUntil(slot, now) {
    const p = String(slot.time || "00:00").split(":").map(Number);
    const d = new Date(now);
    let t = new Date(d.getFullYear(), d.getMonth(), d.getDate(), p[0] || 0, p[1] || 0, 0, 0).getTime();
    if (t < now) t += 86400000;
    return t - now;
  }
  /* 系统开了省流量 / 配置要求只在 Wi-Fi 下存：这时不存 */
  function linkReason() {
    const c = navigator.connection || {};
    if (c.saveData) return "saver";
    if (st.opts.wifiOnly && c.type && c.type !== "wifi" && c.type !== "ethernet") return "wifi";
    return "";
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
  function dropKeyIn(db, key) {
    const t = db.transaction(["chunks", "files"], "readwrite");
    t.objectStore("chunks").delete(chunkRange(key));
    t.objectStore("files").delete(key);
    return txDone(t);
  }
  function dropKey(key) { return dropKeyIn(st.db, key); }
  function readChunks(key) {
    return new Promise((res, rej) => {
      const out = [];
      let rq;
      try { rq = st.db.transaction("chunks", "readonly").objectStore("chunks").openCursor(chunkRange(key)); } catch (e) { rej(e); return; }
      rq.onsuccess = () => { const c = rq.result; if (!c) { res(out); return; } out.push(c.value); c.continue(); };
      rq.onerror = () => rej(rq.error || new Error("idb"));
    });
  }
  function readAllMetaIn(db) {
    return new Promise((res, rej) => {
      const out = [];
      let rq;
      try { rq = db.transaction("files", "readonly").objectStore("files").openCursor(); } catch (e) { rej(e); return; }
      rq.onsuccess = () => { const c = rq.result; if (!c) { res(out); return; } out.push(c.value); c.continue(); };
      rq.onerror = () => rej(rq.error || new Error("idb"));
    });
  }
  function readAllMeta() { return readAllMetaIn(st.db); }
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
  /* 一块数据和"已存了多少"的记录写在同一笔事务里：中途断电也不会对不上 */
  async function putChunk(m, i, data) {
    const t = st.db.transaction(["chunks", "files"], "readwrite");
    t.objectStore("chunks").put(st.blobOk ? new Blob([data], { type: MIME }) : data, [m.key, i]);
    t.objectStore("files").put(rec(m));
    await txDone(t);
  }
  /* 个别浏览器的本机存储放不进视频块（Blob）：那就换成原始字节来放 */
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
    return !!(p && p.playing && !p.local && !p.paused && p.ahead < ABORT_AHEAD);
  }
  /* 取第 start 到 end-1 字节。返回 {data, total}；total 是线上文件的总字节数（拿不到时为 0） */
  async function fetchChunk(url, start, end) {
    const ac = new AbortController();
    const watch = setInterval(() => { if (starving()) ac.abort(); }, 1000);
    let timer = 0;
    const touch = () => { clearTimeout(timer); timer = setTimeout(() => ac.abort(), STALL_MS); };
    touch();
    const t0 = Date.now();
    try {
      const res = await fetch(url, {
        headers: { Range: "bytes=" + start + "-" + (end - 1) },
        cache: "no-store", signal: ac.signal, priority: "low", /* 低优先级：给正在播放的视频让路 */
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
      return { data, total: mt ? +mt[1] : 0, ms: Date.now() - t0 };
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
  let holdReason = ""; /* 页面让预存暂时让路的原因（现在只有一种：正在装新版的离线缓存） */
  function waitReason(started) {
    if (typeof navigator.onLine === "boolean" && !navigator.onLine) return "offline";
    if (holdReason) return holdReason;
    const link = linkReason();
    if (link) return link;
    const p = st.probe ? st.probe() : null;
    /* 后台播放器正在联网预载下一段时也让路：那一段马上就要播，比预存要紧 */
    if (p && p.playing && !p.paused && (p.sbBusy || (!p.local && p.ahead < (started ? PAUSE_AHEAD : RESUME_AHEAD)))) return "playing";
    return "";
  }
  async function downloadFile(it) {
    let m = st.files.get(it.key) || { key: it.key, size: 0, have: 0, n: 0, done: 0 };
    let started = false;
    while (st.enabled && st.ok) {
      if (m.size && m.have >= m.size) break;
      const why = waitReason(started);
      if (why) { started = false; setReason(why); await sleep(3000); continue; }
      setReason("");
      /* 先问一下线上文件多大（只取文件头）；线上分段响应里带总长的话，以它为准 */
      if (!m.size && !m.n && !it.noHead) {
        const s = await headSize(it.url).catch(() => 0);
        if (s) m.size = s; else it.noHead = true;
      }
      const start = m.have;
      const end = m.size ? Math.min(m.size, start + CHUNK) : start + CHUNK;
      const h0 = m.have, n0 = m.n;
      try {
        const r = await fetchChunk(it.url, start, end);
        const changed = (r.total && m.size && m.size !== r.total) || (m.size && r.data.length !== end - start);
        if (changed) {
          /* 线上的文件和手里的对不上（被换过）：这份作废，从头重存 */
          it.drops = (it.drops || 0) + 1;
          st.files.delete(it.key);
          try { await dropKey(it.key); } catch (e) { /* 忽略 */ }
          if (it.drops >= 3) it.dead = true; /* 反复对不上：这个文件本页不再存，播放照常走网络 */
          await sleep(3000);
          return "done";
        }
        if (r.total) m.size = r.total;
        m.have += r.data.length; m.n += 1;
        await putChunk(m, n0, r.data);
        st.fails = 0; started = true;
        if (r.ms > 150) { /* 记一下实际下载速度（KB/秒），给后台监控看 */
          const kbps = r.data.length / 1024 / (r.ms / 1000);
          st.speed = st.speedN ? (st.speed * 3 + kbps) / 4 : kbps;
          st.speedN += 1;
        }
        st.files.set(it.key, m);
        if (!m.size && r.data.length < end - start) m.size = m.have; /* 线上不给总长：这块没取满说明已到文件尾 */
      } catch (e) {
        m.have = h0; m.n = n0;
        const name = (e && e.name) || "";
        st.lastErr = name + ": " + String((e && e.message) || e).slice(0, 160); /* 诊断用 */
        if (/quota/i.test(name)) { setReason("space"); return "fatal"; }
        if (name === "AbortError" && starving()) { started = false; continue; } /* 给前台让路，不算失败 */
        /* 这个来源上根本没有这个文件（404、403，比如刚换上去的一段还没传到主存储）：不算失败，马上换下一个来源取；
           换过一次还是 404（哪里都没有这个文件）：就按普通失败往下走，隔一会儿再试 */
        if (/^http 40[34]$/.test(String((e && e.message) || "")) && st.urlFor && st.nSources > 1 && !it.moved) {
          it.moved = 1;
          it.src = (it.src + 1) % st.nSources;
          it.url = st.urlFor(it.rel, it.src);
          it.noHead = false;
          await sleep(300);
          continue;
        }
        st.fails += 1;
        it.fails = (it.fails || 0) + 1;
        /* 这个文件连着 3 次取不到：换一个来源取（比如主存储出问题时改用本站的同一份） */
        if (st.urlFor && st.nSources > 1 && it.fails % 3 === 0) {
          it.src = (it.src + 1) % st.nSources;
          it.url = st.urlFor(it.rel, it.src);
        }
        await sleep(Math.min(4000 * Math.pow(2, Math.min(st.fails, 6)), 180000)); /* 失败了隔一会儿再试，间隔逐次加长 */
      }
    }
    if (!st.enabled || !st.ok) return "fatal";
    m.done = 1;
    markHas();
    st.files.set(it.key, m);
    try { await saveMeta(m); } catch (e) { /* 忽略 */ }
    if (!st.persisted) {
      st.persisted = true;
      /* 请浏览器别在空间紧张时清掉这些视频（是否答应由浏览器决定） */
      try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (e) { /* 忽略 */ }
    }
    emit();
    if (st.eventCb) { try { st.eventCb({ type: "file", key: it.key, src: it.src || 0 }); } catch (e) { /* 忽略 */ } }
    return "done";
  }
  function pickNext() {
    const p = st.probe ? st.probe() : null;
    const cur = p && p.playing && !p.local ? keyOf(p.cur) : "";
    let fallback = null;
    for (const it of st.list) {
      if (it.dead) continue;
      const m = st.files.get(it.key);
      if (m && m.done) continue;
      /* 正在在线播放的那一段先不存（浏览器本来就在下它），先存后面的 */
      if (it.key !== cur) return it;
      if (!fallback) fallback = it;
    }
    return fallback;
  }
  async function loop() {
    if (st.running) return;
    st.running = true;
    try {
      while (st.enabled && st.ok) {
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
    if (st.ok && !st.running) loop();
  }
  function idle() {
    return new Promise((res) => { st.wakeRes = res; setTimeout(wake, 60000); });
  }

  /* ---------- 副本地址（播放进内存里的那几份） ---------- */
  function releaseUrl(key) {
    const u = st.urls.get(key);
    if (!u) return;
    st.urls.delete(key);
    if (!inUse(u)) { try { URL.revokeObjectURL(u); } catch (e) { /* 忽略 */ } }
  }
  function trimUrls() {
    for (const [key, u] of st.urls) {
      if (st.urls.size <= MAX_URLS) break;
      if (inUse(u)) continue;
      st.urls.delete(key);
      try { URL.revokeObjectURL(u); } catch (e) { /* 忽略 */ }
    }
  }
  /* 某段视频该用哪个地址：本机有存好的副本就给副本地址，否则给网络地址。
     读副本最多等 2.5 秒，超时就走网络 —— 绝不因为这件事耽误播放 */
  /* 等模块初始化完（配置文件还在路上、还没轮到初始化时也等），太久就不等了。
     开播后才打开页面的人靠它用上本机副本；超时或出任何问题都照常走网络 */
  async function whenReady() {
    const t0 = Date.now();
    while (!st.initAt && Date.now() - t0 < 3000) await settle(250);
    if (st.initAt && !st.settled) await settle(2500);
  }
  function settle(ms) {
    return new Promise((resolve) => {
      const tm = setTimeout(resolve, ms);
      st.settleWaiters.push(() => { clearTimeout(tm); resolve(); });
    });
  }
  async function sourceFor(rel, netUrlForPlayback) {
    const key = keyOf(rel);
    const net = netUrlForPlayback || netUrl(rel);
    if (st.enabled && !st.settled) await settle(2500);
    if (st.playBroken) return net;
    if (!st.ok || !key || st.bad.has(key)) return net;
    const ready = st.urls.get(key);
    if (ready) return ready;
    const m = st.files.get(key);
    if (!m || !m.done) return net;
    let p = st.pending.get(key);
    if (!p) {
      p = readBlob(m)
        .then((blob) => {
          if (!blob) { invalidate(key); return net; }
          const url = URL.createObjectURL(blob);
          st.urls.set(key, url);
          trimUrls();
          return url;
        })
        .catch(() => net)
        .then((v) => { st.pending.delete(key); return v; });
      st.pending.set(key, p);
    }
    return new Promise((resolve) => {
      let done = false;
      const fin = (v) => { if (!done) { done = true; resolve(v); } };
      setTimeout(() => fin(net), 2500);
      p.then(fin);
    });
  }
  function sourceSync(rel, netUrlForPlayback) {
    const key = keyOf(rel);
    const u = st.ok && !st.playBroken && !st.bad.has(key) ? st.urls.get(key) : "";
    return u || netUrlForPlayback || netUrl(rel);
  }
  /* 这份副本播放出错：删掉重存；本页内这一段改走网络 */
  function markBad(rel) {
    const key = keyOf(rel);
    if (!key || !st.ok || st.bad.has(key)) return;
    st.bad.add(key);
    /* 这台设备上一个页面里连着两次播不了本机副本：多半是这个浏览器不支持这种方式。
       本页不再用副本，并在之后 7 天里整体停用预下载（播放完全回到原来的方式） */
    if (++st.badCount >= 2) {
      st.playBroken = true;
      st.enabled = false;
      try { localStorage.setItem(NOPLAY_KEY, String(Date.now())); } catch (e) { /* 忽略 */ }
    }
    invalidate(key);
    wake();
  }
  async function invalidate(key) {
    st.files.delete(key);
    releaseUrl(key);
    try { await dropKey(key); } catch (e) { /* 忽略 */ }
    emit();
  }
  /* 隔一段时间核对一下：线上文件的大小和存的时候不一样 = 视频被换过 → 作废重存 */
  async function validateStored() {
    try {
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

  /* ---------- 状态文字 ---------- */
  function countDone() {
    let done = 0, bytes = 0;
    for (const it of st.list) {
      const m = st.files.get(it.key);
      if (m && m.done) { done += 1; bytes += m.size; }
    }
    return { done, total: st.list.length, mb: Math.round(bytes / 1048576) };
  }
  function statusText() {
    if (!st.enabled || !st.list.length) return "";
    const n = countDone();
    const done = n.done, mb = n.mb;
    if (!st.ok) return "";
    if (st.reason === "space") return `手机存储空间不足，视频只加载了 ${done}/${st.list.length} 段`;
    if (st.reason === "saver") return `系统开着省流量模式，视频暂不预加载（已加载 ${done}/${st.list.length} 段）`;
    if (st.reason === "wifi") return `非 Wi-Fi 网络下不预加载视频（已加载 ${done}/${st.list.length} 段）`;
    if (done >= st.list.length) return "视频预加载完毕";
    return `视频预加载中：${done}/${st.list.length} 段（${mb} MB）`;
  }
  function emit() {
    if (!st.statusCb) return;
    try { st.statusCb(statusText(), countDone()); } catch (e) { /* 忽略 */ }
  }
  function setReason(r) {
    if (st.reason === r) return;
    st.reason = r;
    emit();
    if ((r === "space" || r === "saver" || r === "wifi") && !st.blockedSeen.has(r)) {
      st.blockedSeen.add(r); /* 每种原因只往外报一次 */
      if (st.eventCb) { try { st.eventCb({ type: "blocked", reason: r }); } catch (e) { /* 忽略 */ } }
    }
  }
  function noteBlocked(reason) {
    st.reason = reason;
    emit();
    if (st.eventCb) { try { st.eventCb({ type: "blocked", reason }); } catch (e) { /* 忽略 */ } }
  }

  /* 这一页不接着往下存（配置里整体关了、或者这台设备这几天暂停预存）：也把现在用不着的旧文件清掉，免得越攒越多。
     只删"不在当前场次里"的；场次表读不到、或者一场都没有时什么都不删（免得配置没读到就把存着的都删了） */
  async function sweepWhenOff(cfg) {
    try {
      if (typeof indexedDB === "undefined") return;
      const slots = (Array.isArray(cfg && cfg.schedule) ? cfg.schedule : []).filter((s) => s && !s.audio && Array.isArray(s.videos));
      const known = new Set();
      for (const s of slots) for (const v of s.videos) { const k = keyOf(v); if (k) known.add(k); }
      if (!known.size) return;
      const db = await openDb();
      if (!db) return;
      const rows = await readAllMetaIn(db);
      for (const r of rows) {
        if (r && r.key && !known.has(r.key)) { try { await dropKeyIn(db, r.key); } catch (e) { /* 忽略 */ } }
      }
      db.close();
    } catch (e) { /* 清不了就算了：不影响任何事 */ }
  }

  /* ---------- 启动 ---------- */
  async function initInner(cfg, probe, urls, n) {
    st.probe = probe || null;
    const o = (cfg && cfg.offline) || {};
    st.opts = o;
    st.urlFor = typeof urls === "function" ? urls : null; /* 把文件路径换算成某个来源的地址 */
    st.nSources = Math.max(1, n || 1);
    if (o.enabled === false) { await sweepWhenOff(cfg); return; } /* 不存新的，但用不着的旧文件照样清 */
    try {
      const t = +localStorage.getItem(NOPLAY_KEY) || 0;
      if (t && Date.now() - t < 7 * 24 * 3600 * 1000) { await sweepWhenOff(cfg); return; } /* 这台设备最近播不了本机副本：7 天内整体不用预下载（旧文件照样清） */
    } catch (e) { /* 忽略 */ }
    st.enabled = true;
    try {
      if (typeof indexedDB === "undefined" || typeof Blob === "undefined" || !URL.createObjectURL || typeof fetch !== "function") {
        noteBlocked("unsupported"); return;
      }
      const now = Date.now();
      const slots = (Array.isArray(cfg && cfg.schedule) ? cfg.schedule : [])
        .filter((s) => s && !s.audio && Array.isArray(s.videos) && s.videos.length)
        .sort((a, b) => msUntil(a, now) - msUntil(b, now));
      const seen = new Set();
      for (const s of slots) {
        for (const v of s.videos) {
          const key = keyOf(v);
          if (!key || seen.has(key)) continue;
          seen.add(key);
          st.list.push({ key, rel: v, url: st.urlFor ? st.urlFor(v, 0) : netUrl(v), src: 0, fails: 0 });
        }
      }
      if (!st.list.length) { st.enabled = false; return; }
      st.db = await openDb();
      if (!st.db) { noteBlocked("unsupported"); return; }
      try { st.blobOk = await probeBlob(); } catch (e) { st.blobOk = false; }
      /* 读出已存的清单；不在当前场次里的旧文件删掉 */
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
      if (countDone().done > 0) markHas();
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

  async function init(cfg, probe, urls, n) {
    st.initAt = Date.now();
    st.settled = false; /* 从这一刻到初始化结束：来问"该用哪个地址"的先等一等（见 settle） */
    try {
      await initInner(cfg, probe, urls, n);
    } finally {
      st.settled = true;
      st.settleWaiters.splice(0).forEach((fn) => fn());
    }
  }

  function srcIdxOf() {
    const out = {};
    for (const it of st.list) out[it.key.split("/").pop()] = it.src || 0;
    return JSON.stringify(out) === "{}" ? "-" : Array.from(new Set(st.list.map((it) => it.src || 0))).join(",");
  }

  return {
    init,
    /* 还在确认"本机有没有存好的副本”（最多算 2.5 秒）：这时页面先别急着联网预载片头 */
    busy() { return st.enabled && !st.settled && Date.now() - st.initAt < 2500; },
    expectLocal() { try { return localStorage.getItem(HAS_KEY) === "1"; } catch (e) { return false; } },
    whenReady,
    sourceFor,
    sourceSync,
    markBad,
    onStatus(cb) { st.statusCb = cb; emit(); },
    onEvent(cb) { st.eventCb = typeof cb === "function" ? cb : null; },
    speedKB() { return st.speedN >= 2 ? Math.round(st.speed) : 0; },
    /* 让预存暂时停一停、把线路让出来（装新版的离线缓存那几秒）；on = false 就接着存。
       正在取的那一块会先取完（最多 1 MB），每 3 秒看一次，所以放开以后几秒内就接着存 */
    hold(on) { holdReason = on ? "update" : ""; },
    /* 诊断用 */
    debug() {
      const tail = (k) => String(k).split("/").pop();
      return {
        ok: st.ok, enabled: st.enabled, reason: st.reason, hold: holdReason, total: st.list.length, fails: st.fails, lastErr: st.lastErr || "", src: srcIdxOf(),
        files: Array.from(st.files.values(), (m) => tail(m.key) + ":" + m.have + "/" + m.size + (m.done ? "d" : "")),
        urls: Array.from(st.urls, ([k, u]) => tail(k) + "=" + u.slice(-6)),
        bad: Array.from(st.bad, tail),
      };
    },
  };
})();

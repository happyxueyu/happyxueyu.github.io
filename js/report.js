/* ==========================================================
   观看情况上报（只上报计数，不含任何个人信息；上报失败不影响播放）
   ------------------------------------------------------------
   用的是和"今日到访人数"同一个免费计数服务。后台页（admin.html）把这些计数汇总成：
   在线人数、各来源使用量、估算流量、首帧时间、下载速度、卡顿/重连/自动切换次数等。
   同一个页面里同一个计数项只报一次（心跳、预存量除外）。
   计数服务按网络限流，实测是"一口气最多 30 次，用完要等约 10 秒才再给 30 次"（同一个
   Wi-Fi 下所有人共用这 30 次）。所以这里把要报的排成队、隔一会儿发一个；被挡住就按
   服务说的等一等再补发，尽量不漏。
   ========================================================== */
"use strict";
window.JJQReport = (function () {
  const NS = "jjq-toolbox-shouyueliang";
  const BASE = "https://abacus.jasoncameron.dev";
  const HEARTBEAT_MS = 120000;
  const GAP_MS = 350; /* 两次上报之间至少隔多久 */
  const UNIT = 2e7; /* 预存量按每 2000 万字节记一次 */
  const sent = new Set();
  const pending = []; /* 排着队还没发出去的：{ key, tries, limited } */
  const units = {}; /* 各来源预存量的零头（字节），攒够一个单位再报 */
  let hbAt = 0;
  let sending = false;
  let pauseUntil = 0; /* 被计数服务挡住时：等到这个时刻再发 */
  let lastAt = 0;
  let corsOk = true; /* 能不能看到服务的回应（看得到才知道有没有被挡） */
  /* 各段视频的字节数：预存量按它折算；后台页折算流量用的是同一张表 */
  const SIZES = {
    "am-i0b": 3247644,
    "am-s00b": 10078677,
    "am-s01b": 11891094,
    "am-s02b": 10206338,
    "am-s03b": 11855421,
    "am-s04b": 10203954,
    "am-s05b": 5417721,
    "am-e3b": 5132983,
    "pm-i0b": 3740021,
    "pm-s00b": 10263334,
    "pm-s01b": 11422618,
    "pm-s02b": 10293900,
    "pm-s03b": 11538351,
    "pm-s04b": 10290675,
    "pm-s05b": 11517672,
    "pm-s06b": 10189296,
    "pm-s07b": 11523216,
    "pm-s08b": 10338252,
    "pm-s09b": 11483137,
    "pm-s10b": 10418195,
    "pm-e4b": 4983282,
    "pf-i0b": 1180411,
    "pf-s00b": 5926916,
    "pf-s01b": 5925241,
    "pf-s02b": 5927608,
    "pf-s03b": 5923418,
    "pf-s04b": 5926995,
    "pf-s05c": 5555156,
    "pf-e0b": 254277
  };

  function pad(n) { return String(n).padStart(2, "0"); }
  function day() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
  function month() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; }
  function minute() { const d = new Date(); return `${pad(d.getHours())}${pad(d.getMinutes())}`; }
  function bucket5() { const d = new Date(); return `${pad(d.getHours())}${pad(Math.floor(d.getMinutes() / 5) * 5)}`; }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function send(key) {
    pending.push({ key, tries: 0, limited: 0 });
    drain();
  }
  function once(key) {
    if (sent.has(key)) return;
    sent.add(key);
    send(key);
  }
  /* 被挡住时服务会说"Try again in 8.9s"：读出来，等那么久 */
  async function retryAfter(r) {
    try {
      const m = /Try again in ([\d.]+)/.exec(await r.text());
      const sec = m ? parseFloat(m[1]) : 10;
      return Math.min(30, Math.max(1, sec || 10));
    } catch (e) {
      return 10;
    }
  }
  async function drain() {
    if (sending) return;
    sending = true;
    try {
      while (pending.length) {
        const wait = Math.max(pauseUntil, lastAt + GAP_MS) - Date.now();
        if (wait > 0) await sleep(wait);
        const item = pending[0];
        let again = false;
        try {
          const r = await fetch(`${BASE}/hit/${NS}/${item.key}`, { mode: corsOk ? "cors" : "no-cors", cache: "no-store", keepalive: true });
          if (corsOk && r.status === 429) {
            item.limited += 1;
            pauseUntil = Date.now() + (await retryAfter(r) + 1) * 1000;
            again = item.limited <= 8; /* 等一等再补发；一直被挡就只好算了 */
          }
        } catch (e) {
          /* 网络断了，或者这个网络下看不到服务的回应：后者改成"只管发" */
          if (corsOk) corsOk = false;
          item.tries += 1;
          again = item.tries <= 1;
        }
        if (again) continue;
        pending.shift();
        lastAt = Date.now();
      }
    } finally {
      sending = false;
    }
  }

  /* 毫秒数 → 档位：0 <1秒 1 <3秒 2 <10秒 3 <30秒 4 更久 */
  function msBucket(ms) { return ms < 1000 ? 0 : ms < 3000 ? 1 : ms < 10000 ? 2 : ms < 30000 ? 3 : 4; }
  /* KB/秒 → 档位：0 <20  1 <50  2 <200  3 <1000  4 更快 */
  function kbBucket(kb) { return kb < 20 ? 0 : kb < 50 ? 1 : kb < 200 ? 2 : kb < 1000 ? 3 : 4; }
  function fileName(key) { return String(key).split("/").pop().replace(/\.[a-z0-9]+$/i, "").replace(/[^A-Za-z0-9_.-]/g, ""); }
  /* 按文件大小分四档记（同一档里各段相差不到 15%），后台页每档读一项就能折算出流量 */
  function sizeClass(name) {
    const b = SIZES[name];
    return b == null ? "a" : b < 4.5e6 ? "d" : b < 7.5e6 ? "c" : b < 1.1e7 ? "a" : "b";
  }

  return {
    /* 诊断用：本页已经报过和还没报出去的计数项 */
    sent() { return Array.from(sent); },
    pending() { return pending.map((p) => p.key); },
    /* 页面被打开（今天来过的设备/次数） */
    page() { try { once(`p-${day()}`); } catch (e) { /* 忽略 */ } },
    /* 老地址（首页停用以后）：first = 这台设备今天头一回来 → <日期>-home（一天只记一次，页面那边看本机的记号）；
       每打开一次页面再记一次 p-<日期>-home。日期由页面按服务器时间算好传进来。和场次的键分开，不会混进场次人数里 */
    oldAddress(day, first) { try { if (!day) return; if (first) send(`${day}-home`); once(`p-${day}-home`); } catch (e) { /* 忽略 */ } },
    joined(slot) { try { if (slot) once(`j-${day()}-${slot}`); } catch (e) { /* 忽略 */ } },
    finished(slot) { try { if (slot) once(`e-${day()}-${slot}`); } catch (e) { /* 忽略 */ } },
    /* 播放中心跳：后台页用"最近几分钟有心跳的次数"估算正在观看的设备数 */
    heartbeat() {
      try {
        const now = Date.now();
        if (now - hbAt < HEARTBEAT_MS - 5000) return;
        hbAt = now;
        send(`h-${day()}-${minute()}`);
      } catch (e) { /* 忽略 */ }
    },
    /* 正在用某个来源播放（每 5 分钟最多记一次）：后台页用来看"最近这段时间大家在走哪条线路" */
    using(source) { try { if (source) once(`s-${day()}-${bucket5()}-${source}`); } catch (e) { /* 忽略 */ } },
    /* 一段视频开始播：source = local（本机副本）| cloud（外部存储）| github（本站）。
       走网络的那一段按大小档位记账，后台页用来估算流量 */
    segment(slot, source, key) {
      try {
        if (!slot || !source) return;
        once(`s-${day()}-${bucket5()}-${source}`);
        once(`sd-${day()}-${source}`);
        if (source === "local") return;
        const c = sizeClass(fileName(key));
        once(`n-${day()}-${c}-${source}`);
        once(`N-${month()}-${c}-${source}`);
      } catch (e) { /* 忽略 */ }
    },
    /* 存好了一段视频（source = cloud | github）：按每 2000 万字节记一次，零头攒着一起算 */
    stored(key, source) {
      try {
        if (!source) return;
        const n = SIZES[fileName(key)];
        if (!n) return;
        units[source] = (units[source] || 0) + n;
        while (units[source] >= UNIT / 2) {
          units[source] -= UNIT;
          send(`w-${day()}-${source}`);
          send(`W-${month()}-${source}`);
        }
      } catch (e) { /* 忽略 */ }
    },
    storedAll() { try { once(`d-${day()}-all`); } catch (e) { /* 忽略 */ } },
    blocked(reason) { try { if (reason) once(`d-${day()}-${reason}`); } catch (e) { /* 忽略 */ } },
    /* 从开播到出第一画面用了多久 */
    firstFrame(ms, fromLocal) {
      try { once(`f-${day()}-${msBucket(ms)}-${fromLocal ? "local" : "net"}`); } catch (e) { /* 忽略 */ }
    },
    speed(kbPerSec) { try { if (kbPerSec > 0) once(`v-${day()}-${kbBucket(kbPerSec)}`); } catch (e) { /* 忽略 */ } },
    /* kind: switch（自动切换来源）| localbad（本机副本出错）| reload（重连）| stall（卡住） */
    event(kind) { try { if (kind) once(`x-${day()}-${kind}`); } catch (e) { /* 忽略 */ } },
  };
})();

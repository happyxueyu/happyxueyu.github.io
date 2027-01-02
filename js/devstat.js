/* ==========================================================
   设备观看记录：给这台设备一个随机编号，定时把"它现在的情况"报给后台的接收程序，
   后台页（admin.html 的"查询统计"）用它列出每台设备的明细。
   ------------------------------------------------------------
   只报设备类型（手机/平板/电脑、系统、浏览器、屏幕、网络类型）和播放情况这些计数，
   不含任何个人信息，也不取位置 —— "大致地区"是接收程序按访问来源判断的。
   2027-01-02 起多带一样：观众自己在播放页上填的昵称（nm，见 js/online.js）——云端用它整理"现在在线名单"。
   没在播（待机）的时候，填了昵称的每 2 分钟报一次（原来 10 分钟），云端 3 分钟收不到就算下线。
   任何一步出问题都不影响播放。
   ========================================================== */
"use strict";
window.JJQDev = (function () {
  const ENDPOINT = "https://1577125717-d9et3wufdr.ap-guangzhou.tencentscf.com/report"; /* 接收程序（腾讯云云函数 jjq-stats 的“函数 URL”）的地址 */
  const VER = "v60";            /* 观众页面的版本号：后台页用它分辨谁是旧版 */
  const ID_KEY = "jjq_dev_id";  /* 这台设备的随机编号 */
  const NICK_KEY = "jjq_nick";  /* 观众填的昵称（js/online.js 存的） */
  const TICK_MS = 30000;        /* 多久看一次"正在不在播" */
  const BEAT_EVERY = 2;         /* 在播时每看两次报一次（约 1 分钟） */
  const IDLE_EVERY = 20;        /* 没在播时每看二十次报一次（约 10 分钟） */
  const IDLE_ONLINE_MS = 90000;  /* 没在播、但填了昵称（要上在线名单）：隔这么久报一次，按真实时间算、不看次数（电脑上页面在后台标签里时，浏览器会把定时器放慢到一分钟一次） */
  const WAIT_MS = 400;          /* 画面停了超过这么久，算一次卡顿 */
  const stub = { probe() { /* 地址没配好：什么都不做 */ } };
  const okUrl = /^https:\/\/[a-z0-9.-]+\.tencentscf\.com\//i.test(ENDPOINT) || /^http:\/\/127\.0\.0\.1:\d+\//.test(ENDPOINT); /* 后一种只在本机测试时用 */
  if (!okUrl || typeof fetch !== "function") return stub;

  /* ---------- 随机编号 ---------- */
  function hex(n) {
    let out = "";
    try {
      const buf = new Uint8Array(n);
      (window.crypto || window.msCrypto).getRandomValues(buf);
      for (let i = 0; i < n; i += 1) out += buf[i].toString(16).padStart(2, "0");
    } catch (e) {
      while (out.length < n * 2) out += Math.floor(Math.random() * 16).toString(16);
    }
    return out;
  }
  let id = "";
  try {
    id = localStorage.getItem(ID_KEY) || "";
    if (!/^[0-9a-f]{16}$/.test(id)) { id = hex(8); localStorage.setItem(ID_KEY, id); }
  } catch (e) { /* 存不了编号：每次打开都算新设备 */ }
  if (!id) id = hex(8);

  /* 昵称：js/online.js 存在 jjq_nick 里的（它已经清洗过、最多 8 个字）；这里只认不是空的。
     先问 online.js（手机存不了东西的时候它记在自己那儿） */
  function nick() {
    try {
      const v = window.JJQOnline && JJQOnline.name ? JJQOnline.name() : localStorage.getItem(NICK_KEY);
      return typeof v === "string" && v.trim() ? v.trim().slice(0, 12) : "";
    } catch (e) { return ""; }
  }

  /* ---------- 设备类型（只看浏览器自己报上来的信息，不做更深的识别） ---------- */
  function deviceInfo() {
    const ua = navigator.userAgent || "";
    const touchMac = /Macintosh/i.test(ua) && navigator.maxTouchPoints > 1;
    const pad = /iPad|Tablet|PlayBook|Silk/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua)) || touchMac;
    const phone = /Mobile|iPhone|iPod|Phone/i.test(ua) || (/Android|HarmonyOS|OpenHarmony/i.test(ua) && !pad);
    let os = "";
    if (/HarmonyOS|OpenHarmony|ArkWeb/i.test(ua)) os = "鸿蒙";
    else if (/Android/i.test(ua)) os = "安卓";
    else if (/iPhone|iPod/i.test(ua)) os = "iOS";
    else if (/iPad/i.test(ua) || touchMac) os = "iPadOS";
    else if (/Windows/i.test(ua)) os = "Windows";
    else if (/Mac OS X/i.test(ua)) os = "macOS";
    else if (/Linux|CrOS/i.test(ua)) os = "Linux";
    let br = "";
    const browsers = [
      [/MicroMessenger/i, "微信"], [/HuaweiBrowser|HBBrowser|HUAWEI/i, "华为浏览器"], [/MiuiBrowser|XiaoMi|MIUI/i, "小米浏览器"],
      [/HeyTapBrowser|OppoBrowser|OPPO/i, "OPPO浏览器"], [/VivoBrowser|vivo/i, "vivo浏览器"], [/SamsungBrowser/i, "三星浏览器"],
      [/QQBrowser/i, "QQ浏览器"], [/UCBrowser/i, "UC浏览器"], [/Quark/i, "夸克"], [/baiduboxapp/i, "百度"],
      [/Weibo/i, "微博"], [/EdgA?\/|Edge/i, "Edge"], [/Opera|OPR/i, "Opera"], [/Firefox|Focus\//i, "Firefox"],
      [/Chrome|CriOS/i, "Chrome"], [/Safari/i, "Safari"],
    ];
    for (const [re, name] of browsers) { if (re.test(ua)) { br = name; break; } }
    const c = navigator.connection || {};
    const net = [c.type || "", c.effectiveType || "", c.saveData ? "省流量" : ""].filter(Boolean).join(" ").slice(0, 16);
    let standalone = false;
    try { standalone = (window.matchMedia && matchMedia("(display-mode: standalone)").matches) || navigator.standalone === true; } catch (e) { /* 忽略 */ }
    return {
      t: pad ? "平板" : phone ? "手机" : "电脑",
      o: os,
      b: br || "其他",
      s: (screen.width || 0) + "x" + (screen.height || 0),
      n: net,
      l: navigator.language || "",
      v: VER,
      m: navigator.deviceMemory ? String(navigator.deviceMemory) : "", /* 内存大概几 GB（浏览器肯给才有） */
      c: navigator.hardwareConcurrency ? String(navigator.hardwareConcurrency) : "", /* 处理器核心数 */
      sa: c.saveData ? "1" : "0",
      st: standalone ? "1" : "0",
    };
  }

  /* ---------- 状态 ---------- */
  const info = deviceInfo();
  const page = hex(3);      /* 本页面的标识：接收程序按它去重 */
  let seq = 0;
  let probeFn = null;       /* 播放器登记进来的"现在什么情况" */
  let ticks = 0;
  let waitStart = 0;        /* 画面开始等的时刻；0 表示没在等 */
  let waitMax = 0;          /* 本页面里最长的一次卡顿（毫秒） */
  let speedSeen = 0;        /* 预加载时量到的下载速度（KB/秒） */
  let firstFrame = null;    /* { ms, src } */
  let started = false;      /* 本页面出过画面 */
  let delta = freshDelta();
  let wasPlaying = false;    /* 上次看的时候在不在播：变了就立刻报一次 */
  let lastSentAt = 0;        /* 上次上报的时刻：两次之间至少隔 10 秒 */
  function freshDelta() { return { dPlay: 0, dStalls: 0, dReloads: 0, dSwitch: 0, dLocalbad: 0, dWaits: 0 }; }

  function probeNow() {
    try { return probeFn ? probeFn() || null : null; } catch (e) { return null; }
  }

  /* 现在的情况：场次、用的哪条线路、预加载到哪一步、速度…… */
  function state(p) {
    let pre = "off", preN = 0, preT = 0, why = "";
    try {
      const d = window.JJQOffline ? JJQOffline.debug() : null;
      if (d) {
        preT = d.total || 0;
        preN = d.files.filter((x) => /d$/.test(x)).length;
        if (!d.enabled) pre = "off";
        else if (!d.ok) pre = "no";
        else if (d.reason) { pre = "blocked"; why = d.reason; }
        else if (preT > 0 && preN >= preT) pre = "done";
        else pre = "part";
        const kb = window.JJQOffline.speedKB();
        if (kb > 0) speedSeen = kb;
      }
    } catch (e) { /* 忽略 */ }
    return {
      ses: p && p.session || "",
      src: p && p.src || "",
      pl: p && p.playing && !p.paused ? "1" : "0",
      pre: pre, preN: preN, preT: preT, why: why,
      spd: Math.round(speedSeen),
      ff: firstFrame ? firstFrame.ms : "",
      ffs: firstFrame ? firstFrame.src : "",
      wmax: waitMax || "",
    };
  }

  /* ---------- 上报（只管发，不等回音；发不出去就算了，不影响播放） ---------- */
  function send(action, force) {
    if (typeof navigator.onLine === "boolean" && !navigator.onLine) return Promise.resolve(null);
    if (!force && Date.now() - lastSentAt < 10000) return Promise.resolve(null);
    const payload = Object.assign({ id: id, pg: page, sq: seq, a: action, info: info, st: state(probeNow()) }, delta);
    const nm = nick();
    if (nm) payload.nm = nm;
    delta = freshDelta();
    seq += 1;
    lastSentAt = Date.now();
    /* 回应交给调用方（改名的时候要看云端认不认：没认就是改的次数用完了）；发不出去回 null */
    try {
      return fetch(ENDPOINT, {
        method: "POST", mode: "cors", cache: "no-store", keepalive: true,
        headers: { "Content-Type": "text/plain; charset=utf-8" }, /* 纯文本：浏览器不会先发"预检"请求；写明 utf-8：QQ 浏览器、UC 这类不写就按 GBK 发，昵称到云端就成了乱码（2027-01-02 晚） */
        body: JSON.stringify(payload),
      }).then((r) => (r && r.ok && r.json ? r.json() : null)).catch(() => null);
    } catch (e) { return Promise.resolve(null); }
  }

  function tick() {
    ticks += 1;
    const p = probeNow();
    const on = !!(p && p.playing && !p.paused);
    if (on && !document.hidden) delta.dPlay += TICK_MS / 1000; /* 看一眼在播：这半分钟算看了 */
    if (on !== wasPlaying) { wasPlaying = on; send(""); } /* 开始播 / 停下来：立刻报一次 */
    /* 在播时每看两次报一次（约 1 分钟）；没在播时 10 分钟报一次就够，填了昵称（要上在线名单）的 2 分钟一次；
       页面在后台又没在播：不报（切走时已经报过） */
    else if (on ? ticks % BEAT_EVERY === 0 : idleDue()) send("");
  }

  /* ---------- 记数：卡住/重连/切换线路/本机副本出错、首帧用时、画面等待 ---------- */
  function hook() {
    const names = { stall: "dStalls", reload: "dReloads", switch: "dSwitch", localbad: "dLocalbad" };
    if (window.JJQReport) {
      const R = window.JJQReport;
      const origEvent = R.event, origFF = R.firstFrame;
      R.event = function (kind) { if (names[kind]) delta[names[kind]] += 1; return origEvent.apply(this, arguments); };
      R.firstFrame = function (ms, fromLocal) {
        firstFrame = { ms: Math.max(0, Math.round(ms)), src: fromLocal ? "local" : "net" };
        started = true; /* 第一次出画面之前的等待不算卡顿 */
        waitStart = 0;
        return origFF.apply(this, arguments);
      };
    }
    ["video", "video2"].forEach((nid) => {
      const el = document.getElementById(nid);
      if (!el) return;
      el.addEventListener("waiting", () => { if (started && !waitStart) waitStart = Date.now(); });
      el.addEventListener("playing", () => {
        if (!waitStart) return;
        const ms = Date.now() - waitStart;
        waitStart = 0;
        if (ms >= WAIT_MS) { delta.dWaits += 1; waitMax = Math.max(waitMax, ms); }
      });
      el.addEventListener("pause", () => { waitStart = 0; });
    });
  }

  /* 没在播时报到的节奏：没填昵称的老规矩（每看二十次、页面在后台不报）；填了昵称的隔 IDLE_ONLINE_MS 报一次，页面在后台也报 */
  function idleDue() {
    if (!nick()) return !document.hidden && ticks % IDLE_EVERY === 0;
    return Date.now() - lastSentAt >= IDLE_ONLINE_MS;
  }
  /* 关掉页面：把还没报的数发出去（尽最大努力），云端据此把它从在线名单里去掉。
     切到后台不算离开（用户 2027-01-02 晚上：电脑上一直开着页面、切到别的窗口就显示下线了）：切走只把数报一次，
     页面在后台还接着报到（电脑上浏览器只是把定时器放慢；手机上切走以后系统会让页面睡着、报不了到，几分钟以后自然算离开）；切回来马上再报一次。
     页面为自己刷新换新版（js/app.js 的 swTryReload 会先记一个 jjq_reloading）：也不报离开，不然别人会看到它“下线了”又“上线了” */
  function leave() {
    let reloading = false;
    try { reloading = sessionStorage.getItem("jjq_reloading") === "1"; } catch (e) { /* 忽略 */ }
    if (seq > 0 || ticks > 0) send(reloading ? "" : "leave", true);
  }
  try { sessionStorage.removeItem("jjq_reloading"); } catch (e) { /* 忽略 */ }
  window.addEventListener("pagehide", leave);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { if (seq > 0 || ticks > 0) send("", true); }
    else if (seq > 0) send("");
  });

  hook();
  send("open");
  setInterval(tick, TICK_MS);
  return {
    /* 播放器用它告诉这里"现在什么情况"：{ playing, paused, session, src } */
    probe(fn) { probeFn = typeof fn === "function" ? fn : null; },
    /* 昵称填好或改了（js/online.js 叫的）：马上报一次，云端那份在线名单下一分钟就换过来。
       回应（{ok, name, changed, left}）交回去：name 是云端最后认的名字（改的次数用完了它就不认新名字） */
    rename() { return send("", true); },
    /* 诊断用 */
    debug() { return { id: id, page: page, seq: seq, nm: nick(), info: info, st: state(probeNow()), delta: delta }; },
    endpoint: ENDPOINT,
  };
})();

/* ==========================================================
   工具箱 — 定时播放（直播式同步版）
   ------------------------------------------------------------
   - 支持两种场次模式（config.json）：
     · 音频+图片：{ audio, scenes:[{t,img}] }  ← 推荐，秒开、可精准同步
     · 视频：     { videos:[...] }（多段连播，兼容保留）
     · 声音＋页面画面（2027-01-02 起的新播放方式）：{ sound: "next/am.mp4", cues: "next/cues/am.json" } —— 一个声音文件从头放到尾，
       画面由 js/sound.js 照对时清单画（进场定位、对时、看门狗、预存、记账都和视频一个做法）；清单最外面写 "soundMode": true 才用这一种，
       不写就还是视频（网址后面加 ?sound=1 / ?sound=0 可以临时指定，手机上试看用）
   - 直播式同步：任何人任意时刻打开，进度 = 当前时间 - 开播时间，与所有人一致；
     播放中持续向统一进度靠拢，但只在"目标位置已经缓冲好"时才往前跳，不为同步而打断播放
   - 配置优先读线上 config.json，失败用内置默认
   ========================================================== */
"use strict";

/* ---------- 内置默认计划（兜底，简版；完整场景表在 config.json） ---------- */
const DEFAULT_SCHEDULE = [
  {
    id: "am", name: "早课", time: "05:30",
    videos: ["test-media/am-i0b.mp4"],
    durationSec: 3738.13,
  },
  {
    id: "pm", name: "晚课", time: "20:00",
    videos: ["test-media/pm-i0b.mp4"],
    durationSec: 7352.8,
  },
];
const DEFAULT_GRACE_MIN = 15; /* 兜底：无时长信息时的最短进场窗口 */
const SESSION_TAIL_SEC = 120; /* 结束后的缓冲窗口 */

let SCHEDULE = DEFAULT_SCHEDULE;
let GRACE_MIN = DEFAULT_GRACE_MIN;

/* ---------- 播放版本（D 版 / F 版）----------
   每一场按“这台设备选的版本”取一套内容：config.json 里场次自己的字段就是默认版本（D 版），
   versions.F 里写 F 版那一套（文件、各段时长、总长）；没写 versions 的场次，两个版本放的一样。
   默认 D 版，选过就记住。页面里一律读 VIEW（按当前版本解析后的场次），不直接读 SCHEDULE。 */
const VERSION_KEY = "jjq_version";
let versionReady = false; /* 配置读到了、这台设备用的是哪一版定下来了。记人数要等这一步：一进来就选着 F 版的要记成 F 用户 */
let VERSIONS = [{ id: "D", name: "D 版" }, { id: "F", name: "F 版" }];
let VERSION_SWITCH = true; /* 要不要 D / F 切换（读清单的时候按 versionSwitch 定） */
let curVersion = "D";
let VIEW = []; /* 按当前版本解析后的场次 */
let countWinStamp = 0; /* 场次 / 版本表每重建一次就加一：记人数的时段（countWindows）跟着重算 */
/* ---------- 新播放方式（声音＋页面画面）的总开关 ----------
   清单里每一场写了 sound（声音文件）和 cues（对时清单），只是“这一场备好了新版”；最外面写 "soundMode": true 才真的按新方式放，
   不写或者 false 就还是视频。网址后面 ?sound=1 / ?sound=0 临时指定（手机上试看用）。后台页上“播放方式”那个开关改的就是这一项 */
let SOUND_MODE = false;
function readSoundMode(cfg) {
  SOUND_MODE = !!(cfg && cfg.soundMode === true);
  const w = new URLSearchParams(location.search).get("sound");
  if (w === "1") SOUND_MODE = true;
  else if (w === "0") SOUND_MODE = false;
}

/* ---------- 在线名单（昵称）的总开关（程序在 js/online.js）----------
   清单最外面写 "online": true 才开：第一次打开先填昵称、不填不播；最下面显示“现在在线”和上线、下线的提示。
   不写或者 false：整块不显示、不拦播放。网址后面 ?online=1 / ?online=0 临时指定（手机上试、或者万一要绕开它的时候用）。
   首页（老地址）那一页没有这一块的标记，照旧。 */
let ONLINE_ON = false;
/* 没填昵称就不播（用户 2027-01-02 定的“如果不填就不能播放”）。只有在线名单开着、而且昵称框真的开着还没填的时候才算“没准备好”；
   在线名单那一块没加载、出了毛病，一律当作准备好 —— 宁可照常能播 */
function nickReady() {
  try { return !window.JJQOnline || JJQOnline.ready(); } catch (e) { return true; }
}

function readVersion(cfg) {
  if (cfg && Array.isArray(cfg.versions) && cfg.versions.length) {
    VERSIONS = cfg.versions.filter((v) => v && v.id).map((v) => ({ id: String(v.id), name: v.name || `${v.id} 版` }));
  }
  /* config.json 里写 "versionSwitch": false：暂时关掉 D / F 切换（2027-01-01 起）——只留默认的那一版（D 版）、人人都放 D 版，
     “播放版本”那一行不显示；F 版的视频、各版时长这些照旧留在清单里，改回 true（或者把这一项删掉）就恢复，以前选过 F 版的设备也跟着恢复。
     本机记着的那一版（jjq_version）不动，只是关着的时候不按它放 */
  VERSION_SWITCH = !(cfg && cfg.versionSwitch === false);
  if (!VERSION_SWITCH) { const keep = (cfg && cfg.defaultVersion) || VERSIONS[0].id; VERSIONS = VERSIONS.filter((v) => v.id === keep); }
  let saved = "";
  try { saved = localStorage.getItem(VERSION_KEY) || ""; } catch (e) { /* 忽略 */ }
  const def = (cfg && cfg.defaultVersion) || VERSIONS[0].id;
  curVersion = VERSIONS.some((v) => v.id === saved) ? saved : (VERSIONS.some((v) => v.id === def) ? def : VERSIONS[0].id);
  versionReady = true;
}
function versionName(id) {
  const v = VERSIONS.find((x) => x.id === id);
  return v ? v.name : id;
}
/* 把“场次 + 版本”变成实际要播的一套：
   videos 照旧是文件表，partDurations 照旧是每段视频本身的长度（秒）；
   rates 是每段的速度（没写就是 1）；wallDur[i] = 第 i 段按速度走完要多少秒（墙上时间）；cum[i] = 第 i 段在本场里的起点（墙上时间）；
   durationSec = 这一场按速度走完的总长（墙上时间） */
function resolveSlot(slot, ver) {
  const alt = slot.versions && slot.versions[ver];
  const src = alt || slot;
  const videos = Array.isArray(src.videos) ? src.videos.slice() : [];
  const durs = Array.isArray(src.partDurations) ? src.partDurations.slice() : null;
  const rates = Array.isArray(src.rates) && durs && src.rates.length >= durs.length ? src.rates.slice(0, durs.length) : null;
  const cum = [];
  const wallDur = [];
  let acc = 0;
  const n = durs ? durs.length : 0;
  for (let i = 0; i < n; i++) {
    const r = rates && rates[i] > 0 ? rates[i] : 1;
    cum.push(acc);
    wallDur.push(durs[i] / r);
    acc += durs[i] / r;
  }
  const out = Object.assign({}, slot, { videos, partDurations: durs, rates, cum, wallDur });
  if (alt) { /* 另一版那套自己带没带静止图的设置 */
    out.stripBg = alt.stripBg;
    out.stripFrom = alt.stripFrom;
    out.stripTo = alt.stripTo;
  }
  out.durationSec = typeof src.durationSec === "number" && src.durationSec > 0 ? src.durationSec : (durs ? acc : slot.durationSec);
  /* 新播放方式：这一场写了 sound（声音文件）、而且总开关开着，就按它放。一个文件从头放到尾、不切段：当成“只有一段”来算
     （每段时长 = 总长、速度 1），进场定位、对时、看门狗这些按“段”写的程序原样能用；条带版式不适用 */
  out.sound = SOUND_MODE && typeof src.sound === "string" && src.sound ? src.sound : "";
  out.cues = typeof src.cues === "string" ? src.cues : "";
  if (out.sound) { out.partDurations = [out.durationSec]; out.rates = [1]; out.cum = [0]; out.wallDur = [out.durationSec]; out.stripBg = ""; }
  return out;
}
function rebuildView() { VIEW = SCHEDULE.map((s) => resolveSlot(s, curVersion)); countWinStamp += 1; }
function rateOf(i) {
  const r = currentSlot && currentSlot.rates;
  return r && r[i] > 0 ? r[i] : 1;
}
/* 交给预存模块的清单：每一场的文件表 = 两版合起来去重（当前版本的排前面，先用到的先存）。
   预存模块只认 videos，这样两版的文件都会存下来，切换版本时本机照样有副本；文件数还是 29 个 */
function offlineConfig(cfg) {
  const schedule = (Array.isArray(cfg.schedule) ? cfg.schedule : []).map((s) => {
    const files = [];
    const seen = new Set();
    const add = (list) => { for (const v of list || []) { if (!seen.has(v)) { seen.add(v); files.push(v); } } };
    const main = resolveSlot(s, curVersion);
    if (main.sound) add([main.sound]);   /* 新播放方式：只存声音文件（早课、晚课各一个），视频不再存 */
    else { add(main.videos); for (const v of VERSIONS) add(resolveSlot(s, v.id).videos); }
    return Object.assign({}, s, { videos: files });
  });
  return Object.assign({}, cfg, { schedule });
}

/* ---------- 元素 ---------- */
const video = document.getElementById("video");
const audioEl = document.getElementById("audio");
const playerWrap = document.getElementById("player-wrap");
const bgSc = document.getElementById("bg-scene");
const bgB = document.getElementById("bg-b");
const stripA = document.getElementById("strip-a");
const stripB = document.getElementById("strip-b");
const glowEl = document.getElementById("glow");
const clockEl = document.getElementById("clock");
const dateEl = document.getElementById("date-line");
const playerState = document.getElementById("player-state");
const sbLabel = document.getElementById("sb-label");
const sbName = document.getElementById("sb-name");
const sbTime = document.getElementById("sb-time");
const sbCountdown = document.getElementById("sb-countdown");
const sbText = document.getElementById("sb-text");
const sbNotice = document.getElementById("sb-notice");
const sbNoticeText = document.getElementById("sb-notice-text");
const sbNoticeEnd = document.getElementById("sb-notice-end");
const endedText = document.getElementById("ended-text");
const slotsEl = document.getElementById("slots");
const unmuteBtn = document.getElementById("unmute-btn");
const wakeHint = document.getElementById("wake-hint");
const bufferingEl = document.getElementById("buffering");
const stripBgEl = document.getElementById("strip-bg");
const stripFreezeCv = document.getElementById("strip-freeze");

/* ---------- 状态 ---------- */
let media = video;                 // 当前承载播放的元素
let playing = false;               // 本页面正在播一场
let liveMode = false;              // 本场是否为直播同步模式
let testMode = false;              // 本场是否为 ?play= 测试播放：不记“已播完”（不然放到点的时候这一场就不播了）、不报“播完”
let sessionStartMs = 0;            // 本场的墙钟开播时刻
let currentSlot = null;
let wakeLock = null;
let queue = [];                    // 视频模式分段列表
let queueIndex = 0;
const prefetched = new Set();
let mediaParts = [];               // 音频模式分段列表（渐进加载）
let partIdx = 0;                   // 音频模式当前段
let partBase = [];                 // 各段累计起始时间（秒）
const partsPrefetched = new Set(); // 已预取的分段（视频/音频模式共用）
let currentSceneKey = "";          // 当前字幕条标识
let frontStrip = stripA;           // 字幕条交叉淡入的前层
let currentBgKey = "";             // 当前背景段标识
let frontBg = bgSc;                // 背景交叉淡入的前层
let soloMode = false;              // 当前背景段是否为整幅场景（片头/结尾，无字幕条）

/* ---------- 媒体地址：本站（GitHub Pages）上的相对路径换成完整地址；外部存储线路见下方 VIDEO_BASE ---------- */
function mediaUrl(rel) {
  return new URL(rel, location.origin + "/").href;
}

/* ---------- 公告（config.json 里的 notices，每一项 { from, to, text, end, stop }）----------
   只在首页（/ 或 /index.html）生效；2027 年起正常播放的页面在 /ok/，那一页永远不理公告。
   没写 stop 的：到了时间就在待机画面上显示（原来那四行“下一场将播放…”换成公告），时间一过自动换回来；
     只是换字，播放、人数统计这些照旧。
   写了 stop 的：从 from 起（不写 to 就一直算）首页不再播放、不再记人数，整个页面只剩这一句（结束画面）。
   时间按本机时钟算（和排场次用的是同一个时钟）；from / to 写成 2026-12-31T05:00 这样的本地时间 */
const NOTICE_PAGE = /^(\/|\/index\.html)$/.test(location.pathname); /* 是不是首页 */
let NOTICES = []; /* 读清单的时候填 */
let isEnded = false; /* 首页停用中：清单里带 stop 的公告正生效 */
function noticeTime(str) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})T(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(str || "").trim());
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0)).getTime() : NaN;
}
/* 这一刻该显示哪一条公告（没有就 null） */
function noticeAt(t) {
  if (!NOTICE_PAGE) return null;
  for (const n of NOTICES) {
    if (!n || typeof n.text !== "string") continue;
    const a = noticeTime(n.from);
    if (!isFinite(a) || t < a) continue;
    if (t < (n.to ? noticeTime(n.to) : Infinity)) return n;
  }
  return null;
}
function endedNow() { const n = noticeAt(Date.now()); return !!(n && n.stop); }
function applyEnded(on) {
  /* 和页面上的状态比，不只和记着的变量比：首页那一段小程序可能已经先把结束画面摆出来了，清单里要是没有停用这一条，这里要把它撤掉 */
  if (on === isEnded && on === document.documentElement.classList.contains("is-ended")) return;
  isEnded = on;
  document.documentElement.classList.toggle("is-ended", on);
  if (!on) return;
  if (playing) finishSession(); /* 正在播的也收掉（正常碰不到：停用的时刻没有场次在播） */
  if (wakeLock) { try { wakeLock.release(); } catch (e) { /* 忽略 */ } } /* 结束画面不用亮着屏 */
  if (window.JJQOffline && JJQOffline.hold) JJQOffline.hold(true); /* 视频预下载也停 */
  endedText.textContent = (noticeAt(Date.now()) || {}).text || "";
}

/* ---------- 视频预下载（本机副本，实现见 js/offline.js） ---------- */
const offlineHint = document.getElementById("offline-hint");
let standbyRel = "";      /* 后台播放器当前预载的是哪一段 */
let offlineStoredReported = false; /* "已全部存好"只上报一次 */
function offlineIsBlob(el) { return !!el && String(el.currentSrc || el.src || "").indexOf("blob:") === 0; }
/* 预下载模块问"前台现在什么情况"时用它回答：正在在线播放且缓冲不多时，后台下载要让路 */
function offlineProbe() {
  return {
    playing: playing && !!(currentSlot && !currentSlot.audio),
    paused: media.paused,
    local: offlineIsBlob(media),
    ahead: bufferAheadOf(media),
    cur: playing && queue.length ? queue[queueIndex] : "",
    /* 后台播放器正在联网预载下一段（还没载完）：带宽先给它 */
    sbBusy: !!standbyEl && standbyEl !== media && !!standbyEl.src && !offlineIsBlob(standbyEl)
      && isFinite(standbyEl.duration) && standbyEl.duration - bufferedTotalSec(standbyEl) > 2,
  };
}
if (window.JJQOffline) {
  let offlineDoneStart = -1; /* 打开页面时已经存好的段数：这次打开才从没存全变成存全，才算"这台设备今天存好了" */
  JJQOffline.onStatus((text, info) => {
    if (offlineHint) {
      offlineHint.textContent = text;
      offlineHint.hidden = !text;
    }
    if (info && info.total > 0) {
      if (offlineDoneStart < 0) offlineDoneStart = info.done;
      if (offlineDoneStart < info.total && info.done >= info.total && !offlineStoredReported) {
        offlineStoredReported = true;
        if (window.JJQReport) JJQReport.storedAll();
      }
    }
  });
  JJQOffline.onEvent((e) => { /* 给后台监控记账用 */
    if (!window.JJQReport) return;
    if (e.type === "file") JJQReport.stored(e.key, sourceName(e.src || 0)); /* 从哪个来源存的，就记到哪个来源的流量上 */
    else if (e.type === "blocked") JJQReport.blocked(e.reason);
  });
}

/* ---------- 视频来源：可以配几个"仓库地址"，按顺序优先，前一个出问题自动换下一个 ----------
   config.json:  "videoBase": ["https://外部存储地址/", ""]
   只有写成"相对路径"的视频（如 test-media/am-1.mp4）会套用这些地址；空串 "" 表示本站（GitHub Pages），
   要放在最后当兜底。图片等其它文件始终用本站的 */
let VIDEO_BASE = [""];
let srcIdx = 0;        /* 当前页面在用第几个来源 */
let emptyReloads = 0;  /* 在线播放时连续几次"一个字节都没收到"的重连 */
let joinStartedAt = 0; /* 这一场开始装载的时刻：用来算"多久出画面" */
let firstFrameReported = false;
const VSRC_KEY = "jjq_vsrc";
function isAppleMobile() {
  return /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}
function sourceName(i) { return VIDEO_BASE[i] ? "cloud" : "github"; }
/* 这一段真的播起来了才给后台记账，而且以"实际在播的地址"为准：中途自动换过线路的话，记换过之后的那条 */
function noteSegmentSrc() {
  const u = media.currentSrc || media.src || "";
  if (!u || u === reportedSrc || !currentSlot || currentSlot.audio || !window.JJQReport) return;
  reportedSrc = u;
  JJQReport.segment(currentSlot.id, offlineIsBlob(media) ? "local" : sourceName(srcIdx), queue[queueIndex] || "");
}
function videoUrl(rel, idx) {
  if (/^https?:\/\//i.test(rel)) return rel;
  const base = VIDEO_BASE[idx == null ? srcIdx : idx] || "";
  return base ? base.replace(/\/+$/, "") + "/" + rel : mediaUrl(rel);
}
function initVideoBase(cfg) {
  const list = (cfg && Array.isArray(cfg.videoBase) && cfg.videoBase.length) ? cfg.videoBase.filter((b) => typeof b === "string") : [""];
  VIDEO_BASE = list.length ? list : [""];
  srcIdx = 0;
  /* 苹果手机自带的浏览器不认外部存储默认地址的视频（会被当成下载）：在线播放直接用本站，预存不受影响 */
  if (isAppleMobile()) srcIdx = VIDEO_BASE.length - 1;
  try {
    const saved = JSON.parse(localStorage.getItem(VSRC_KEY) || "null");
    if (saved && Date.now() - saved.t < 30 * 60000 && saved.i < VIDEO_BASE.length) srcIdx = Math.max(srcIdx, saved.i); /* 半小时内沿用上次换到的来源 */
  } catch (e) { /* 忽略 */ }
}
/* 换到下一个来源（已是最后一个就换不了）。这台设备半小时内打开页面也先用换到的那个 */
function switchSource() {
  if (srcIdx >= VIDEO_BASE.length - 1) return false;
  srcIdx += 1;
  try { localStorage.setItem(VSRC_KEY, JSON.stringify({ i: srcIdx, t: Date.now() })); } catch (e) { /* 忽略 */ }
  showToast("已自动切换到备用线路", "info", 3000);
  if (window.JJQReport) JJQReport.event("switch");
  return true;
}

/* ---------- 卡死/龟速/异常暂停 自愈看门狗（每 2 秒巡检一次） ----------
   判定"卡死"看的是数据而不是固定的秒数：只要数据还在陆续到达（哪怕慢网正在读视频头）
   就不算卡死，不去打断它，避免"越救越卡"。
   ⓪ 新片源还没出过画面时（进场定位、换段加载）：数据还在到就只管等，不按①②重连——
      慢网读视频头时缓冲区是空的，速度看着是 0，其实下载正常；这时重连只会丢掉已读的从头再来，
      网速不够快就永远出不了画面。只有"一个字节都没有"、连续 12 秒没数据、或一直等到上限还没画面才重连
   ① 缓冲耗尽时：一个字节都没收到(起播 6 秒/其余 12 秒)，或下载速度不到播放所需的一半且持续 15 秒
      → 换一条新连接续播；速度够（哪怕慢）就耐心等，不打断
   ② 30 秒内进度不足 5 秒（龟速/反复停顿） → 同上
      （①②这类"因为慢"的重连代价不小：要重新读视频头、重新定位，所以两次之间至少隔 3 分钟）
   ③ 播放会话中却处于暂停态 → 自动续播；数据明明就绪却连续 10 秒播不了 → 给手动按钮 */
let stallTicks = []; /* [{t:墙钟ms, p:播放位置}] 滑动窗口 */
let pauseRescueTried = 0;
let starveStarted = 0; /* 本轮"缓冲耗尽"的起始时刻（ms），0 表示未耗尽 */
let lastDataAt = 0;    /* 前台播放器最近一次收到媒体数据的时刻（ms） */
const STARVE_SILENT_MS = 12000; /* 缓冲耗尽后"完全没有数据"多久，判定这条连接已死 */
const STARVE_SLOW_RATE = 0.5;   /* 下载速度（每秒下到多少秒的视频）低于它，播起来也会一直卡 */
const STARVE_SLOW_MS = 15000;   /* 速度一直这么慢持续多久，就换条连接试试 */
let errRetries = 0;    /* 连续加载出错的次数（恢复播放后清零） */
let joinPending = false;      /* 正在进场定位（还没出第一帧）：此期间同步逻辑不插手 */
let joinOffset = 0;           /* 进场时要落到第几秒（测试播放 ?play=am&t=600）：进场时出错重连，回到这里而不是从头 */
let awaitFrame = false;       /* 前台播放器换了新片源、这一帧还没出过画面：看门狗这期间只看"数据还到不到" */
let pickingSource = false;    /* 正在等预下载模块挑片源：看门狗、同步逻辑、出错处理这期间都不插手 */
let reportedSrc = "";         /* 已经记过账的片源地址：每一段只在真正播起来时记一次 */
const JOIN_MAX_WAIT_MS = 180000; /* 新片源数据一直在到时最多等多久（还没出画面才重连） */
let joinWaitMs = JOIN_MAX_WAIT_MS; /* 实际等待上限：连续超时会逐步放宽，出画面后恢复 */
const SLOW_RELOAD_GAP_MS = 180000; /* 两次"因为慢"的重连之间至少隔这么久 */
let lastSlowReloadAt = 0;     /* 最近一次"因为慢"重连的时刻（ms），0 表示还没发生过 */
let firstByteWaitMs = 6000;   /* 起播时"一个字节都没收到"等多久就换连接；连续失败会逐步放宽 */
let slowSince = 0;             /* 下载速度持续偏慢的起始时刻（ms），0 表示不慢 */
const bufHist = [];            /* 最近十几秒「巡检时刻 → 已缓冲视频秒数」，用来估下载速度 */

/* 让播放器播起来。只有浏览器策略明确拒绝"有声自动播放"(NotAllowedError) 才降级为静音；
   其它失败（换源被中断 AbortError 等）不动声音，交给看门狗下一轮重试 */
function ensurePlaying(el) {
  if (!el || !el.src || el.ended || !el.paused) return;
  const p = el.play();
  if (p && typeof p.catch === "function") {
    p.catch((err) => {
      if (err && err.name === "NotAllowedError" && !el.muted) {
        el.muted = true;
        if (el === media) updateMuteBadge();
        el.play().catch(() => {});
      }
    });
  }
}
/* 播放器里已缓冲的视频总秒数 */
function bufferedTotalSec(el) {
  let tot = 0;
  try { const b = el.buffered; for (let i = 0; i < b.length; i++) tot += b.end(i) - b.start(i); } catch (e) {}
  return tot;
}
setInterval(() => {
  if (!playing) { stallTicks = []; pauseRescueTried = 0; starveStarted = 0; slowSince = 0; return; }
  if (pickingSource) return;
  if (!media.src || media.ended) { stallTicks = []; starveStarted = 0; return; }
  /* ③ 异常暂停：播放会话中不应长时间处于暂停态 */
  if (media.paused) {
    pauseRescueTried += 1;
    if (pauseRescueTried <= 5) { ensurePlaying(media); }
    else if (media.readyState >= 2) { startBtn.hidden = false; } /* 数据已就绪却 10 秒播不了：手动兜底 */
    return;
  }
  pauseRescueTried = 0;
  const now = Date.now();
  /* ① 缓冲耗尽（readyState<3）：按"还有没有数据在到"来计时，而不是固定 10 秒 */
  const starving = media.readyState < 3;
  if (starving) {
    if (!starveStarted) { starveStarted = now; slowSince = 0; bufHist.length = 0; }
    const silentFor = now - Math.max(starveStarted, lastDataAt);
    /* 连视频头都还没收到：多半是这条请求挂了（换一条连接通常立刻就有响应） */
    const nothingYet = media.readyState < 1 && now - lastDataAt > firstByteWaitMs;
    /* ⓪ 新片源还没出过画面：只判断"连接死没死"，不按速度和进度重连（理由见文件上方说明） */
    if (awaitFrame) {
      const waited = now - starveStarted;
      if (nothingYet || silentFor > STARVE_SILENT_MS || waited > joinWaitMs) {
        if (nothingYet) firstByteWaitMs = Math.min(firstByteWaitMs * 2, 24000); /* 连续失败就放宽，避免反复空等 */
        if (waited > joinWaitMs) joinWaitMs = Math.min(joinWaitMs * 2, 600000);
        starveStarted = 0;
        slowSince = 0;
        stallTicks = [];
        if (window.JJQReport) JJQReport.event("stall");
        recoverStall(media.currentTime);
      } else {
        stallTicks = []; /* 等画面期间不计入"30 秒走了多少" */
      }
      return;
    }
    /* 下载速度（每秒下到多少秒的视频），按最近 12 秒的平均值估，免得被一阵一阵的到数据误判；
       不到播放所需的一半、还一直这样 → 这条连接太慢，换一条试试 */
    const bufNow = bufferedTotalSec(media);
    bufHist.push({ t: now, sec: bufNow });
    while (bufHist.length > 1 && now - bufHist[0].t > 12000) bufHist.shift();
    const rate = (bufNow - bufHist[0].sec) / Math.max(1, (now - bufHist[0].t) / 1000);
    if (rate < STARVE_SLOW_RATE) { if (!slowSince) slowSince = now; } else slowSince = 0;
    const slowTooLong = slowSince && now - slowSince > STARVE_SLOW_MS;
    if (nothingYet || silentFor > STARVE_SILENT_MS || slowTooLong) {
      if (nothingYet) firstByteWaitMs = Math.min(firstByteWaitMs * 2, 24000); /* 连续失败就放宽，避免反复空等 */
      if (slowTooLong && !nothingYet && silentFor <= STARVE_SILENT_MS) {
        /* 只是因为慢：重连本身要重新读视频头、重新定位，刚重连过就先踏实播 */
        if (now - lastSlowReloadAt < SLOW_RELOAD_GAP_MS) return;
        lastSlowReloadAt = now;
      }
      starveStarted = 0;
      slowSince = 0;
      stallTicks = [];
      if (window.JJQReport) JJQReport.event("stall");
      recoverStall(media.currentTime);
      return;
    }
  } else {
    starveStarted = 0;
    slowSince = 0;
  }
  /* ② 30 秒只走了不到 5 秒：龟速/反复停顿，换连接 */
  const p = media.currentTime;
  const src = media.currentSrc || media.src || "";
  stallTicks.push({ t: now, p, el: media, src });
  while (stallTicks.length && now - stallTicks[0].t > 30500) stallTicks.shift();
  const first = stallTicks[0];
  /* 只和"同一个播放器、同一个片源"里的位置比：刚换到下一段时位置从头算，拿它跟上一段比会误判成卡住
     （原来每换完一段都会白白重连一次） */
  if (first && first.el === media && first.src === src && now - first.t >= 30000 && p - first.p < 5) {
    stallTicks = [];
    if (now - lastSlowReloadAt < SLOW_RELOAD_GAP_MS) return; /* 刚因为慢重连过：先踏实播 */
    lastSlowReloadAt = now;
    recoverStall(p);
  }
}, 2000);
function recoverStall(t) {
  const wasJoining = joinPending;
  joinPending = true; /* 重新加载并定位期间位置会短暂归零，同步逻辑先不插手 */
  awaitFrame = true;
  /* 进场阶段还没出过画面就重连：要回到的是"当前的直播位置"，而不是卡住的位置（此时还是 0） */
  if (wasJoining && liveMode && currentSlot && currentSlot.partDurations) {
    const loc = locateInQueue((Date.now() - sessionStartMs) / 1000);
    if (loc.idx === queueIndex) t = loc.media; /* 视频里的位置 */
  } else if (wasJoining && !liveMode) t = Math.max(t, joinOffset); /* 测试播放从第几秒开始（不算直播）：回到要开始的地方 */
  /* 中止预滚/待命，避免旧连接残留 */
  prerollOn = false;
  clearInterval(prerollWatchTimer);
  standbyArmedIdx = -1;
  try { standbyEl.pause(); } catch (e) {}
  freezeStripFrame(media); /* 垫住字幕条，重连期间画面完整 */
  /* 原地址重连：只走本站（GitHub），不换线、不带防缓存参数 */
  const rel = queue[queueIndex] || (currentSlot && currentSlot.videos && currentSlot.videos[0]) || "";
  /* 在线播放时连着两次"一个字节都没收到"：多半是这个来源出了问题，换下一个来源 */
  if (!offlineIsBlob(media) && media.readyState < 1 && ++emptyReloads >= 2 && switchSource()) emptyReloads = 0;
  /* 本机副本没出过问题就还用副本，出过问题（或本来就在线播放）就还走网络 */
  const url = window.JJQOffline ? JJQOffline.sourceSync(rel, videoUrl(rel)) : videoUrl(rel);
  if (window.JJQReport) JJQReport.event("reload");
  lastDataAt = Date.now(); /* 重新计时：从这次重连算起，看数据还到不到 */
  starveStarted = 0;
  bufHist.length = 0;
  media.src = url;
  applyRate(media, queueIndex);
  const onMeta = () => {
    media.removeEventListener("loadedmetadata", onMeta);
    try { media.currentTime = Math.min(t, Math.max(0, (isFinite(media.duration) ? media.duration : t) - 0.3)); } catch (e) {}
    ensurePlaying(media);
  };
  media.addEventListener("loadedmetadata", onMeta);
  /* 兜底：重连后仍处于暂停态 → 重置救治计数，交给看门狗继续续播 */
  setTimeout(() => {
    if (playing && media.paused) { pauseRescueTried = 0; ensurePlaying(media); }
  }, 6000);
  /* 之后若仍卡住，由看门狗按"有没有数据 / 下载速度"决定是否再换连接（见上方规则①②） */
}

/* ---------- 时间工具 ---------- */
function slotDate(slot, day) {
  const [h, m] = slot.time.split(":").map(Number);
  const d = day instanceof Date ? day : new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m, 0, 0);
}
function dayKey(day) {
  const d = day instanceof Date ? day : new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function playedKey(slot) { return `jjq_played_${slot.id}_${dayKey()}`; }
function isPlayed(slot) { try { return localStorage.getItem(playedKey(slot)) === "1"; } catch (e) { return false; } }
function markPlayed(slot) { try { localStorage.setItem(playedKey(slot), "1"); } catch (e) { /* 忽略 */ } }
function sessionDurationSec(slot) {
  if (typeof slot.durationSec === "number" && slot.durationSec > 0) return slot.durationSec;
  if (isFinite(media.duration) && media.duration > 0) return media.duration;
  return GRACE_MIN * 60;
}

/* ---------- 直播窗口：返回正在进行的场次与已播秒数 ----------
   两场挨得近时（晚课F 19:59:36 播完，晚课D 20:00 开始）：前一场"播完后的缓冲窗口"还没走完，
   后一场就已经到点。所以先找还在播的场次，找不到才轮到刚播完的那一场 */
function liveSession() {
  const now = Date.now();
  let tail = null;
  for (const slot of VIEW) {
    const start = slotDate(slot).getTime();
    const dur = (slot.durationSec || 0) * 1000 || Infinity;
    if (now < start) continue;
    if (now <= start + dur) return { slot, start, elapsed: (now - start) / 1000 };
    if (!tail && now <= start + dur + SESSION_TAIL_SEC * 1000) tail = { slot, start, elapsed: (now - start) / 1000 };
  }
  return tail;
}

/* ---------- 已结束场次记录（防止直播窗口内反复重播/误显示播放中） ---------- */
const finishedToday = new Set(); /* 运行期记录：本页面已完整看完的场次 */
function finishKey(slot) { return slot.id + "_" + dayKey(); }

/* ---------- 定时检查（直播式：直播时段进场一律加入同步） ---------- */
function checkSchedule() {
  if (playing || isEnded || !nickReady()) return; /* 没填昵称：先不播（填好以后下一次检查就从当前进度接着播） */
  const live = liveSession();
  if (!live) return;
  if (finishedToday.has(finishKey(live.slot))) return; /* 本场已放完，不再重播 */
  const dur = live.slot.durationSec || Infinity;
  if (live.elapsed < dur) {
    startPlay(live.slot, { live: true, seek: live.elapsed });
  }
}

/* ---------- 场景渲染：背景时间轴（片头/主景/结尾）+ 字幕条交叉淡入 ---------- */
function setBgEntry(entry) {
  if (!entry || !entry.img) return;
  const url = mediaUrl(entry.img);
  const key = url + (entry.solo ? "|solo" : "");
  if (key === currentBgKey) return;
  currentBgKey = key;
  soloMode = !!entry.solo;
  /* 背景双图层交叉淡入 */
  const back = frontBg === bgSc ? bgB : bgSc;
  const apply = () => {
    back.src = url;
    back.classList.add("show");
    frontBg.classList.remove("show");
    frontBg = back;
  };
  if (back.complete && back.src === url) { apply(); return; }
  const p = new Image();
  p.onload = apply;
  p.onerror = () => { /* 缺图保持上一张 */ };
  p.src = url;
  /* 整幅场景（片头/结尾）：隐藏字幕条与光芒 */
  if (soloMode) {
    stripA.classList.remove("show");
    stripB.classList.remove("show");
    glowEl.hidden = true;
  } else {
    glowEl.hidden = false;
  }
}
function setStrip(imgPath) {
  if (!imgPath) return;
  const url = mediaUrl(imgPath);
  if (url === currentSceneKey) return;
  currentSceneKey = url;
  const back = frontStrip === stripA ? stripB : stripA;
  const apply = () => {
    back.src = url;
    back.classList.add("show");
    frontStrip.classList.remove("show");
    frontStrip = back;
  };
  if (back.complete && back.src === url) { apply(); return; }
  const probe = new Image();
  probe.onload = apply;
  probe.onerror = () => { /* 缺图保持上一张 */ };
  probe.src = url;
}
function timelinePick(list, t) {
  if (!list || !list.length) return null;
  let hit = list[0];
  for (const s of list) {
    if (s.t <= t) hit = s; else break;
  }
  return hit;
}
function syncBgToTime(t) {
  if (!currentSlot || !currentSlot.bgs) return;
  setBgEntry(timelinePick(currentSlot.bgs, t));
}
function syncSceneToTime(t) {
  if (soloMode) return; /* 整幅场景期间不叠字幕 */
  if (!currentSlot || !currentSlot.scenes) return;
  const hit = timelinePick(currentSlot.scenes, t);
  if (hit) setStrip(hit.strip);
}
function preloadScenes(slot) {
  (slot.bgs || []).forEach((b) => { const i = new Image(); i.src = mediaUrl(b.img); });
  if (!slot.scenes) return;
  slot.scenes.slice(0, 6).forEach((s) => {
    if (s.strip) { const i = new Image(); i.src = mediaUrl(s.strip); }
  });
}
/* 滑动窗口预取：只提前加载接下来的几张字幕条 */
const scenePrefetched = new Set();
function prefetchUpcomingScenes(t) {
  if (!currentSlot || !currentSlot.scenes) return;
  let idx = 0;
  for (let i = 0; i < currentSlot.scenes.length; i++) {
    if (currentSlot.scenes[i].t <= t) idx = i; else break;
  }
  for (let k = idx; k <= idx + 4 && k < currentSlot.scenes.length; k++) {
    const p = currentSlot.scenes[k].strip || currentSlot.scenes[k].full;
    if (!p) continue;
    const url = mediaUrl(p);
    if (!scenePrefetched.has(url)) {
      scenePrefetched.add(url);
      new Image().src = url;
    }
  }
}

/* ---------- 字幕条冻结帧：加载/重连期间用画布垫住下1/3，画面不缺角 ----------
   注意：drawImage 跨域视频会污染画布（画出来是空白且不报错），所以先用
   captureStream 不现实；改为只在同源时绘制，跨域一律跳过（宁缺勿白板） */
function freezeStripFrame(el) {
  if (!stripFreezeCv || !playerWrap.classList.contains("strip-mode")) return;
  try {
    const vw = el.videoWidth, vh = el.videoHeight;
    if (!vw || !vh) return;
    /* 跨域视频：绘制会静默产出空白画布，直接放弃（避免白板盖住字幕） */
    const u = new URL(el.currentSrc || el.src || "");
    if (u.origin !== location.origin) return;
    stripFreezeCv.width = 854; stripFreezeCv.height = 160;
    const ctx = stripFreezeCv.getContext("2d");
    if (vh / vw > 0.21) {
      /* 全画面视频（片头片尾）：截取其下1/3 */
      ctx.drawImage(el, 0, vh * 2 / 3, vw, vh / 3, 0, 0, 854, 160);
    } else {
      /* 已是条带视频：整幅 */
      ctx.drawImage(el, 0, 0, vw, vh, 0, 0, 854, 160);
    }
    /* 防污染兜底：验一下真的画上了（污染画布 getImageData 会抛错） */
    ctx.getImageData(0, 0, 1, 1);
    stripFreezeCv.hidden = false;
  } catch (e) { /* 污染/异常：隐藏画布，宁缺勿白板 */ try { stripFreezeCv.hidden = true; } catch (e2) {} }
}
function clearStripFreeze() { if (stripFreezeCv) stripFreezeCv.hidden = true; }

/* ---------- 条带模式布局：分段落在 strip 区间时，上2/3显示高清静止图 ---------- */
function applyStripLayout() {
  if (!stripBgEl) return;
  const s = currentSlot;
  if (!s || s.sound || !s.stripBg || !playing) {
    playerWrap.classList.remove("strip-mode");
    stripBgEl.hidden = true;
    return;
  }
  const on = queueIndex >= (s.stripFrom || 0) && queueIndex <= (s.stripTo == null ? -1 : s.stripTo);
  if (on) {
    const url = mediaUrl(s.stripBg);
    if (stripBgEl.getAttribute("src") !== url) stripBgEl.src = url;
    stripBgEl.hidden = false;
    playerWrap.classList.add("strip-mode");
  } else {
    playerWrap.classList.remove("strip-mode");
    stripBgEl.hidden = true;
  }
}

/* ---------- 开始一场 ---------- */
async function startPlay(slot, opts = {}) {
  playing = true;
  currentSlot = slot;
  liveMode = !!opts.live;
  testMode = !!opts.test;
  sessionStartMs = opts.live ? slotDate(slot).getTime() : Date.now();
  if (!opts.test) markPlayed(slot);
  joinStartedAt = Date.now();
  firstFrameReported = false;
  reportedSrc = "";
  if (!opts.test && window.JJQReport) JJQReport.joined(slot.id);
  playerState.classList.add("playing");
  playerWrap.classList.add("playing");
  queue = [];
  queueIndex = 0;
  joinPending = false;
  awaitFrame = true; /* 新片源开始装载：出画面之前看门狗只看数据到不到 */

  if (slot.sound) {
    /* —— 新播放方式（声音＋页面画面）：见 startSoundSession —— */
    await startSoundSession(slot, opts);
  } else if (slot.audio) {
    /* —— 音频+图片模式（支持精准同步进场） ——
       关键：把音频文件装进 video 元素播放。手机浏览器（iOS/微信）
       禁止 audio 自动播放，但允许"静音视频"自动播放——视频元素
       在此处仅作为声音载体（CSS 已隐藏），画面由图片层呈现 */
    playerWrap.classList.add("audio-mode");
    playerWrap.classList.add("preload-visual"); /* 加载期静止背景，播放开始后整套动画登场 */
    bgSc.hidden = false;
    bgB.hidden = false;
    stripA.hidden = false;
    stripB.hidden = false;
    glowEl.hidden = false;
    media = video;
    audioEl.pause();
    audioEl.removeAttribute("src");
    /* 渐进分段：首段短（秒开），播放中后台预取后续段 */
    mediaParts = (slot.mediaParts && slot.mediaParts.length) ? slot.mediaParts.slice() : [slot.audio];
    partIdx = 0;
    partBase = [0];
    if (slot.partDurations) {
      for (let i = 0; i < slot.partDurations.length; i++) {
        partBase.push(partBase[i] + slot.partDurations[i]);
      }
    }
    let joinIdx = 0;
    let joinOff = opts.seek || 0;
    if (slot.partDurations) {
      for (let i = 0; i < slot.partDurations.length; i++) {
        if (joinOff < partBase[i + 1]) { joinIdx = i; joinOff -= partBase[i]; break; }
        joinIdx = i + 1;
        joinOff = 0;
      }
      if (joinIdx >= mediaParts.length) { finishSession(); return; }
    }
    partIdx = joinIdx;
    video.src = mediaUrl(mediaParts[partIdx]);
    video.muted = false;
    playerState.textContent = "播放中";
    currentSceneKey = "";
    currentBgKey = "";
    preloadScenes(slot);
    const seekTo = () => {
      if (joinOff > 0 && isFinite(video.duration)) {
        video.currentTime = Math.min(joinOff, Math.max(0, video.duration - 0.5));
      }
      video.removeEventListener("loadedmetadata", seekTo);
    };
    video.addEventListener("loadedmetadata", seekTo);
    const cum0 = partBase[partIdx] + joinOff;
    syncBgToTime(cum0);
    syncSceneToTime(cum0);
    await tryPlay(video);
  } else {
    await startVideoSession(slot, opts);
  }
}

/* 视频模式开场：装好这一场的分段，按进场秒数落到该落的地方。开始播一场走这里，播放中切换版本也走这里 */
async function startVideoSession(slot, opts = {}) {
  stopVideoPlayback(); /* 两个播放器都停下来、作废预滚和待命（切换版本时把上一套清干净） */
  queue = [];
  queueIndex = 0;
  joinPending = false;
  awaitFrame = true; /* 新片源开始装载：出画面之前看门狗只看数据到不到 */
  playerWrap.classList.remove("audio-mode");
  media = video;
  standbyEl = video2;
  setFrontEl(video);
  audioEl.pause();
  video2.pause();
  queue = slot.videos.slice();
  let partIdx = 0;
  let offset = opts.seek || 0; /* 进场时本场已经播了多少秒（墙上时间） */
  if (slot.partDurations) {
    let acc = 0;
    for (let i = 0; i < slot.wallDur.length; i++) {
      if (offset < acc + slot.wallDur[i]) { partIdx = i; offset -= acc; break; }
      acc += slot.wallDur[i];
      partIdx = i + 1;
    }
    if (partIdx >= queue.length) { finishSession(); return; } /* 进场时本场已播完 */
    const r = slot.rates && slot.rates[partIdx] > 0 ? slot.rates[partIdx] : 1;
    offset *= r; /* 墙上时间换算成这一段视频里的位置 */
  }
  queueIndex = partIdx;
  standbyArmedIdx = -1;
  if (slot.stripBg) { const p = new Image(); p.src = mediaUrl(slot.stripBg); }
  applyStripLayout();
  await playCurrentPart(offset);
}
function stopVideoPlayback() {
  prerollOn = false;
  clearInterval(prerollWatchTimer);
  standbyArmedIdx = -1;
  standbyRel = "";
  try { video.pause(); } catch (e) { /* 忽略 */ }
  try { video2.pause(); } catch (e) { /* 忽略 */ }
  clearStripFreeze();
}
/* 新播放方式的文件（对时清单、图片）的地址表：按来源顺序，从现在用的这个来源起，后面的排在后面兜底（js/sound.js 一个一个试） */
function soundCands(rel) {
  const out = [];
  for (let k = srcIdx; k < VIDEO_BASE.length; k++) out.push(videoUrl(rel, k));
  return out;
}
/* 新播放方式开场（声音＋页面画面）：声音文件装进原来的那个视频元素，按进场秒数落到该落的地方（本机有存好的副本就用副本，和视频一个做法）。
   画面交给 js/sound.js：先把这一场的对时清单装好、眼下要用的图读进来（清单很小；首选的来源取不到会换后面的），出画面以后它自己按声音走到第几秒画 */
async function startSoundSession(slot, opts = {}) {
  stopVideoPlayback();
  queue = [slot.sound];
  queueIndex = 0;
  joinPending = false;
  awaitFrame = true;
  playerWrap.classList.remove("audio-mode");
  playerWrap.classList.add("sound-mode");
  media = video;
  standbyEl = video2;
  setFrontEl(video);
  audioEl.pause();
  video2.pause();
  standbyArmedIdx = -1;
  applyStripLayout();
  const bt = bufferingEl.querySelector(".bf-text");
  if (bt) bt.textContent = loadWord() + "加载中…";
  const t = Math.max(0, opts.seek || 0);
  if (window.JJQSound) {
    JJQSound.open({ id: slot.id, sound: slot.sound, cues: slot.cues, root: slot.cues.replace(/[^/]+\/[^/]*$/, "") }, soundCands, video, t).catch(() => {});
  }
  await playCurrentPart(t);
}
function loadWord() { return currentSlot && currentSlot.sound ? "声音" : "视频"; }

const startBtn = document.getElementById("start-btn");
async function tryPlay(el) {
  let refused = false;
  try { await el.play(); } catch (e) { refused = !!(e && e.name === "NotAllowedError"); }
  if (refused && !el.muted) {
    /* 浏览器拒绝"有声自动播放"：先静音把画面走起来，声音交给画面上的"开声音"按钮 */
    el.muted = true;
    if (el === media) updateMuteBadge();
    try { await el.play(); } catch (e) { /* 静音也被拒：交给看门狗和手动按钮 */ }
  }
  /* 关键兜底：play 请求可能长时间挂起（不算失败、不走 catch），
     12 秒后仍未真正开播就给出手动按钮 */
  setTimeout(() => {
    if (playing && media === el && el.paused && startBtn.hidden) {
      startBtn.hidden = false;
      showToast("缓冲较慢，可点击按钮立即开始", "info", 4000);
    }
  }, 12000);
}
startBtn.addEventListener("click", () => {
  startBtn.hidden = true;
  media.muted = false; /* 用户亲手点的：按有声处理 */
  updateMuteBadge();
  ensurePlaying(media);
});

/* ---------- 双播放器无缝接力 ---------- */
const video2 = document.getElementById("video2");
let standbyEl = video2; /* 预载下段的后台播放器 */

/* 第 idx 段按它的速度播（比如晚课1 的六段 1.05）：地址一换，浏览器会把速度重置回 1，
   所以每次装好片源都要再设一遍；速度不是 1 的时候明确要求音调不变 */
function applyRate(el, idx) {
  if (!el) return;
  const r = rateOf(idx);
  if (r !== 1) {
    try { el.preservesPitch = true; } catch (e) { /* 忽略 */ }
    try { el.webkitPreservesPitch = true; } catch (e) { /* 忽略 */ }
  }
  try { if (el.defaultPlaybackRate !== r) el.defaultPlaybackRate = r; } catch (e) { /* 忽略 */ }
  try { if (el.playbackRate !== r) el.playbackRate = r; } catch (e) { /* 忽略 */ }
}

function setFrontEl(el) {
  const other = el === video ? video2 : video;
  el.classList.add("v-front"); el.classList.remove("v-back");
  other.classList.add("v-back"); other.classList.remove("v-front");
}
/* 后台预载下一段：临近段尾（剩余<90s）才开始，避免整段全速下载与前台抢带宽 */
let standbyArmedIdx = -1; /* 已为哪个分段索引预载过待命段 */
/* 当前播放位置之后已缓冲的秒数（当前位置不在任何缓冲区间内时为 0） */
function bufferAheadOf(el) {
  try {
    const b = el.buffered;
    for (let i = 0; i < b.length; i++) {
      if (b.start(i) <= el.currentTime && el.currentTime < b.end(i)) return b.end(i) - el.currentTime;
    }
  } catch (e) {}
  return 0;
}
function loadStandbyNext(force = false) {
  if (!standbyEl || playing === false || !queue.length) return;
  const next = queue[queueIndex + 1];
  if (!next) return;
  if (standbyArmedIdx === queueIndex) return; /* 本段已预载过 */
  if (!force) {
    if (!isFinite(media.duration)) return;
    const remaining = media.duration - media.currentTime;
    if (remaining > 150) return; /* 未到预载窗口：先让前台独占带宽（拥塞线路需要更长预热） */
    /* 带宽让位：前台自己的缓冲还不足 15 秒、且离段尾还远时，先把带宽留给前台；
       缓冲够了（或马上就到段尾）再预载下一段 */
    if (remaining > 30 && bufferAheadOf(media) < 15) return;
  }
  standbyArmedIdx = queueIndex;
  /* 用哪个地址预载是异步决定的（要先看本机有没有存好的副本）：回来时情况变了就不装 */
  const arm = (url) => {
    if (!playing || standbyArmedIdx !== queueIndex || queue[queueIndex + 1] !== next) return;
    /* 管道预热：加载完成后静音播一瞬立即暂停，解码器/音频通道进入热备，
       真正换轨时零冷启动，消除最后几十毫秒顿挫 */
    const warm = () => {
      const wasMuted = standbyEl.muted;
      standbyEl.muted = true;
      standbyEl.play().then(() => {
        standbyEl.pause();
        standbyEl.currentTime = 0;
        standbyEl.muted = wasMuted;
      }).catch(() => { standbyEl.muted = wasMuted; });
    };
    if (standbyEl.src !== url) {
      standbyEl.muted = media.muted;
      standbyEl.volume = media.volume;
      standbyRel = next;
      standbyEl.src = url; /* preload=auto，自动加载首帧待命（本机有副本时是副本地址） */
      standbyEl.addEventListener("canplaythrough", warm, { once: true });
    } else if (standbyEl.ended || standbyEl.currentTime > 0.5 || standbyEl.error) {
      /* 同一个地址这个播放器刚才放过、停在末尾（比如同一段要再放一遍）：归零重新加载，
         不然换轨时它会停在结尾不动，整场卡住 */
      standbyRel = next;
      standbyEl.load();
      standbyEl.addEventListener("canplaythrough", warm, { once: true });
    }
    applyRate(standbyEl, queueIndex + 1); /* 下一段的速度 */
  };
  const net = videoUrl(next);
  if (window.JJQOffline) JJQOffline.sourceFor(next, net).then(arm, () => arm(net));
  else arm(net);
}
/* ---------- 衔接预滚 + 首帧交接 ----------
   新段提前 ~0.4s 静音起播，等它真正"渲染出画面"（requestVideoFrameCallback，
   不支持则 timeupdate 兜底）那一刻才：暂停旧段 → 换层 → 取消静音。
   旧段在此之前持续播不冻结 → 画面零黑帧零停顿；交接误差只剩一帧级抖动 */
let prerollOn = false;
let prerollWatchTimer = 0;
function handoverToStandby() {
  if (!prerollOn) return; /* 防重复交接（ended 冷路径可能已接管） */
  prerollOn = false;
  clearInterval(prerollWatchTimer);
  const old = media;
  const wasMuted = old.muted;
  old.pause();
  media = standbyEl;
  standbyEl = old;
  media.volume = old.volume;
  media.muted = wasMuted;
  setFrontEl(media);
  queueIndex += 1;
  applyRate(media, queueIndex);
  noteSegmentSrc(); /* 预滚交接：新段可能不等出画面事件，这里补记 */
  playerState.textContent = "播放中"; /* 只写“播放中”，不带第几段：牌子小，不挡画面顶上的字 */
  applyStripLayout();
  loadStandbyNext();
}
function maybePreroll() {
  if (prerollOn || (currentSlot && currentSlot.audio)) return;
  if (!queue.length || queueIndex >= queue.length - 1) return;
  if (!isFinite(media.duration) || media.currentTime < media.duration - 1.5) return;
  if (standbyEl.readyState < 3) return; /* 后台未就绪则放弃预滚（走普通换轨） */
  prerollOn = true;
  const fire = () => {
    if (!prerollOn) return;
    applyRate(standbyEl, queueIndex + 1);
    try { standbyEl.currentTime = 0; } catch (e) {}
    standbyEl.volume = media.volume;
    standbyEl.muted = true; /* 静音预启动，交接瞬间才出声 */
    standbyEl.play().catch(() => {});
    let handed = false;
    const hand = () => {
      standbyEl.removeEventListener("timeupdate", hand);
      if (handed || !prerollOn) return;
      handed = true;
      handoverToStandby();
    };
    /* 首选：新段渲染出第 2 帧画面时交接（第1帧可能还在铺管线，第2帧最稳） */
    if (standbyEl.requestVideoFrameCallback) {
      standbyEl.requestVideoFrameCallback(() => standbyEl.requestVideoFrameCallback(hand));
    }
    /* 兜底1：不支持 rVFC 的浏览器用 timeupdate */
    standbyEl.addEventListener("timeupdate", hand);
    /* 兜底2：1.5s 仍未交接（如后台节流）→ 放弃预滚，交给 ended 冷切换 */
    setTimeout(() => {
      if (!handed && prerollOn) {
        prerollOn = false;
        standbyEl.removeEventListener("timeupdate", hand);
        try { standbyEl.pause(); } catch (e) {}
      }
    }, 1500);
  };
  const step = () => {
    if (!prerollOn) return;
    if (!playing || media.paused) { prerollOn = false; try { standbyEl.pause(); } catch (e) {} return; }
    if (media.currentTime >= media.duration - 0.4) { fire(); return; }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
  /* rAF 在后台标签/锁屏会被暂停，加 40ms 轮询兜底，谁先到谁触发 */
  clearInterval(prerollWatchTimer);
  prerollWatchTimer = setInterval(() => {
    if (!prerollOn) { clearInterval(prerollWatchTimer); return; }
    if (!playing || media.paused) {
      clearInterval(prerollWatchTimer);
      prerollOn = false; try { standbyEl.pause(); } catch (e) {}
      return;
    }
    if (media.currentTime >= media.duration - 0.4) { clearInterval(prerollWatchTimer); fire(); }
  }, 40);
}
/* 无缝换轨：切到预载好的后台播放器继续播 */
async function swapToStandby() {
  const old = media;
  media = standbyEl;
  standbyEl = old;
  old.pause();
  media.muted = old.muted;
  media.volume = old.volume;
  setFrontEl(media);
}

async function playCurrentPart(startAt = 0) {
  awaitFrame = true; /* 新片源：出画面之前看门狗只看数据到不到 */
  playerState.textContent = "播放中";
  const rel = queue[queueIndex];
  /* 这台手机存过视频：先等预下载模块确认完本机副本（最多几秒），开播后才打开页面的人片头也能直接用本机副本；
     没存过的全新访客不等，照旧立刻在线播放 */
  if (window.JJQOffline && JJQOffline.expectLocal()) {
    pickingSource = true;
    try { await JJQOffline.whenReady(); } catch (e) { /* 照常走网络 */ }
    pickingSource = false;
    if (!playing || queue[queueIndex] !== rel) return; /* 等待期间场次变了 */
  }
  /* 待机时预载片头就出错了（比如首选来源连不上）：先换个来源 */
  if (media.error && media.error.code !== 1 && !offlineIsBlob(media) && media.src === videoUrl(rel)) switchSource();
  let url = videoUrl(rel);
  /* 本机已存好这一段：用本机副本播放（不走网络）。这一步出任何问题都照常走网络 */
  if (window.JJQOffline) {
    try { url = await JJQOffline.sourceFor(rel, url); } catch (e) { url = videoUrl(rel); }
  }
  if (queue[queueIndex] !== rel) return; /* 等待期间场次已变化 */
  const same = media.src === url;
  if (!same || media.error || media.ended) {
    lastDataAt = Date.now();
    starveStarted = 0;
    bufHist.length = 0;
    media.src = url; /* 已预载则不重载 */
    if (same) media.load(); /* 地址没变、但上一次加载出了错（待机时预载失败）或者已经播到了末尾：强制重新加载 */
  }
  applyRate(media, queueIndex); /* 这一段的速度 */
  joinOffset = startAt > 0 ? startAt : 0;
  if (startAt > 0) {
    joinPending = true; /* 定位完成前 currentTime 还停在 0，不能拿它去算"落后多少" */
    const seekWhenReady = () => {
      let target = startAt;
      /* 落点取"视频头到手那一刻"的直播位置：读视频头花掉的时间不算落后（慢网下能少落后十几秒） */
      if (liveMode && currentSlot && currentSlot.partDurations) {
        const loc = locateInQueue((Date.now() - sessionStartMs) / 1000);
        if (loc.idx === queueIndex) target = loc.media; /* 视频里的位置（已乘上这一段的速度） */
      }
      try { media.currentTime = target; } catch (e) {}
    };
    if (media.readyState >= 1) seekWhenReady(); /* 已预载好的播放器不会再触发 loadedmetadata */
    else media.addEventListener("loadedmetadata", seekWhenReady, { once: true });
  }
  await tryPlay(media);
}

/* ---------- 直播同步：在不打断播放的前提下向统一进度靠拢（每 2 秒看一次） ----------
   统一进度 = 当前时间 - 开播时刻。进度落后通常是"进场/缓冲花掉的时间"造成的。
   · 落后不超过 LIVE_TOLERANCE 秒：不管（几秒的差距属正常）
   · 落后较多：只在"一步就能追进容差之内、且落点后面已缓冲了足够长的画面"时才往前跳——
     跳转不会触发加载、不会卡；缓冲追不上（网速不够）就照常播，不硬跳
   · 落后超过 LIVE_HARD_RESYNC 秒（长时间切后台/锁屏/断网）：直接跳到直播位置（允许等加载）
   · 时钟已过本场结尾而画面还没播完：让视频自然播完，不掐断 */
const LIVE_TOLERANCE = 12;      /* 秒：落后在此以内不做任何调整 */
const LIVE_HARD_RESYNC = 120;   /* 秒：落后超过它就直接跳到直播位置 */
const LIVE_JUMP_MIN_GAIN = 6;   /* 秒：一次前跳至少要缩短这么多，太碎的小跳不做 */
const LIVE_JUMP_RUNWAY = 12;    /* 秒：落点后面至少要有这么多秒已缓冲的画面（跳过去不用再等加载） */

/* 把"本场已播秒数"（墙上时间）换算成第几段的第几秒；
   offset = 这一段里已经过去的墙上时间，media = 换算到这一段视频里的位置（乘上这一段的速度，设 currentTime 用它） */
function locateInQueue(t) {
  const durs = (currentSlot && currentSlot.wallDur) || [];
  let acc = 0;
  for (let i = 0; i < durs.length; i++) {
    if (t < acc + durs[i]) return { idx: i, offset: t - acc, media: (t - acc) * rateOf(i) };
    acc += durs[i];
  }
  return { idx: queue.length, offset: 0, media: 0 };
}
/* 当前画面相对统一进度落后了多少秒（负数 = 跑到了时钟前面） */
function liveBehindSec() {
  if (!currentSlot || !currentSlot.partDurations) return 0;
  const acc = currentSlot.cum[Math.min(queueIndex, currentSlot.cum.length - 1)] || 0; /* 前面各段按速度走完用掉的墙上时间 */
  const pos = acc + (isFinite(media.currentTime) ? media.currentTime : 0) / rateOf(queueIndex);
  return (Date.now() - sessionStartMs) / 1000 - pos;
}
function liveSeekTo(offset) {
  try { media.currentTime = Math.min(offset, Math.max(0, (isFinite(media.duration) ? media.duration : offset) - 0.3)); } catch (e) {}
  starveStarted = 0; /* 这是有意跳转：缓冲耗尽的计时重新开始 */
}
function syncToLive(allowPaused) {
  if (!playing || !liveMode || !currentSlot || currentSlot.audio) return;
  if (!queue.length || !currentSlot.partDurations) return;
  if (prerollOn || pickingSource || joinPending || media.seeking || media.ended) return; /* 正在挑片源/交接/进场定位/跳转/已到段尾：不去插手 */
  if (media.paused && !allowPaused) return;
  const loc = locateInQueue((Date.now() - sessionStartMs) / 1000);
  if (loc.idx >= queue.length) return; /* 时钟已过结尾：让画面自然播完 */
  const behind = liveBehindSec();
  if (behind <= LIVE_TOLERANCE) return;
  if (loc.idx === queueIndex) {
    if (behind > LIVE_HARD_RESYNC) { liveSeekTo(loc.media); return; }
    /* 软追赶：在已缓冲的范围里，找"不超过统一进度、离它最近"的落点。
       只在一步就能追进容差之内、且落点后面已有足够长的缓冲时才跳：
       慢网上缓冲区常常还落在统一进度后面，这时硬跳只会在缓冲区末尾附近反复起跳、
       每次都要重新等数据，画面反而出不来——那就照常播，落后太多了解再按上面的规则直接对齐 */
    let best = null;
    try {
      const b = media.buffered;
      for (let i = 0; i < b.length; i++) {
        const cand = Math.min(loc.media, b.end(i) - LIVE_JUMP_RUNWAY);
        if (cand > b.start(i) && cand > media.currentTime + LIVE_JUMP_MIN_GAIN && (best === null || cand > best)) best = cand;
      }
    } catch (e) {}
    if (best !== null && (loc.media - best) / rateOf(queueIndex) <= LIVE_TOLERANCE) { try { media.currentTime = best; } catch (e) {} }
    return;
  }
  if (loc.idx > queueIndex) {
    /* 统一进度在后面的分段里：落后很多就直接切过去；否则等自然交接，到了新段再按上面的规则追 */
    if (behind > LIVE_HARD_RESYNC) {
      queueIndex = loc.idx;
      applyStripLayout();
      swapToStandby().then(() => { try { media.pause(); } catch (e) {} playCurrentPart(loc.media); loadStandbyNext(); });
    }
  }
  /* 画面跑到时钟前面（设备时间被改等）：不处理 */
}
setInterval(() => syncToLive(false), 2000);

/* ---------- 共用媒体事件（video 与 audio 都挂载） ---------- */
function onMediaEvent(el) {
  el.addEventListener("timeupdate", () => {
    if (media !== el || !isFinite(el.duration) || !el.duration) return;
    setBuffering(false); /* 保险丝：播放真正走动时必定隐藏加载提示 */
    if (currentSlot && currentSlot.audio && media === el) {
      syncBgToTime(el.currentTime);
      syncSceneToTime(el.currentTime);
      prefetchUpcomingScenes(el.currentTime);
    }
    if (playing && media === el && queue.length > 1 && queueIndex < queue.length - 1) {
      /* 临近段尾（剩<90s）才让后台预载下一段：本段时间线内前台独占带宽，
         避免预载全速下载抢带宽导致播放卡顿 */
      loadStandbyNext();
      maybePreroll(); /* 临近段尾时进入预滚监视 */
    }
  });
  el.addEventListener("ended", () => {
    if (media !== el || !playing) return;
    if (!currentSlot.audio && queueIndex < queue.length - 1) {
      advanceToNextPart();
      return;
    }
    finishSession();
  });
  el.addEventListener("volumechange", () => { if (media === el) updateMuteBadge(); });
  el.addEventListener("waiting", () => { if (media === el) setBuffering(true); });
  /* 记录"最近一次收到数据"的时刻：看门狗据此判断连接是死是活（慢网读视频头期间不算卡死） */
  el.addEventListener("progress", () => { if (media === el) lastDataAt = Date.now(); });
  /* 缓冲进度：显示已缓冲秒数，区分"在加载"与"卡死" */
  el.addEventListener("progress", () => {
    if (media !== el || !isFinite(el.duration) || bufferingEl.hidden) return;
    try {
      const b = el.buffered;
      for (let i = 0; i < b.length; i++) {
        if (b.start(i) <= el.currentTime && el.currentTime < b.end(i)) {
          const secs = Math.max(0, Math.floor(b.end(i) - el.currentTime));
          const t = bufferingEl.querySelector(".bf-text");
          if (t) t.textContent = secs > 0 ? `${loadWord()}加载中…（已缓冲 ${secs} 秒）` : `${loadWord()}加载中…`;
          break;
        }
      }
    } catch (e) { /* 忽略 */ }
  });
  el.addEventListener("stalled", () => { if (media === el) setBuffering(true); });
  el.addEventListener("playing", () => {
    if (media !== el) return;
    clearStripFreeze(); /* 新画面真正出图，撤掉冻结帧 */
    /* 真正出画面：待机黄底此刻才淡出。待机时敲一下屏幕的"预授权"（悄悄试播再暂停）也会走到这里，那不算开播，待机屏要留着 */
    if (playing) playerWrap.classList.add("started");
    setBuffering(false);
    startBtn.hidden = true;
    pauseRescueTried = 0; /* 恢复正常播放：重置救治等级 */
    errRetries = 0;
    joinPending = false; /* 进场定位完成，同步逻辑可以开始工作 */
    joinOffset = 0;
    awaitFrame = false;  /* 画面出来了，看门狗恢复正常巡检 */
    joinWaitMs = JOIN_MAX_WAIT_MS;
    firstByteWaitMs = 6000;
    emptyReloads = 0;
    noteSegmentSrc(); /* 出画面了：这一段按实际在播的地址记账 */
    if (joinStartedAt && !firstFrameReported) { /* 第一次出画面：记一下用了多久 */
      firstFrameReported = true;
      if (window.JJQReport) JJQReport.firstFrame(Date.now() - joinStartedAt, offlineIsBlob(el));
    }
    playerWrap.classList.remove("preload-visual"); /* 正式开场：字幕/光芒/推镜一起启动 */
    if (!currentSlot || !currentSlot.audio) loadStandbyNext(); /* 开播即让后台预载下段 */
    if (playing && currentSlot && currentSlot.sound && window.JJQSound) { JJQSound.start(); JJQSound.preload(el.currentTime); } /* 新播放方式：声音在流了，开始画（待机屏这一下淡出，底下就是画面）；其余的图也这时候才读，先让声音 */
  });
  /* 冻结帧保险丝：条带模式下前台视频在走而画布还盖着 → 撤掉 */
  el.addEventListener("timeupdate", () => {
    if (media === el && stripFreezeCv && !stripFreezeCv.hidden && !el.paused && el.currentTime > 0.5) {
      clearStripFreeze();
    }
  });
  el.addEventListener("canplay", () => { if (media === el) setBuffering(false); });
  /* 加载出错（连接被断、服务器报错等）：不等看门狗，直接换连接重连 */
  el.addEventListener("error", () => {
    const code = el.error ? el.error.code : 0;
    if (el !== media) {
      /* 待命播放器预载失败：清掉，稍后重新预载 */
      if (code !== 1) {
        standbyArmedIdx = -1;
        if (offlineIsBlob(el) && window.JJQOffline) { JJQOffline.markBad(standbyRel); if (window.JJQReport) JJQReport.event("localbad"); } /* 本机副本有问题：删掉重存，这段改走网络 */
        else switchSource(); /* 在线预载出错：换个来源再预载 */
        try { el.removeAttribute("src"); el.load(); } catch (e) {}
      }
      return;
    }
    if (!playing || code === 1 || pickingSource) return; /* MEDIA_ERR_ABORTED：我们自己换源造成的，不算错；正在挑片源时旧连接出错的也不管 */
    const fromLocal = offlineIsBlob(el) && !!window.JJQOffline;
    if (fromLocal) { /* 本机副本播放出错：删掉重存，这一段改走网络 */
      JJQOffline.markBad(queue[queueIndex] || "");
      if (window.JJQReport) JJQReport.event("localbad");
    } else {
      emptyReloads = 0;
      switchSource(); /* 在线播放出错（连不上、不支持等）：换个来源 */
    }
    errRetries += 1;
    lastDataAt = Date.now(); /* 这次重连交给这里处理，看门狗先别插手 */
    if (errRetries > 8) { setBuffering(false); startBtn.hidden = false; return; }
    const at = el.currentTime;
    showToast(fromLocal ? "本机视频异常，已改为在线播放" : "网络中断，正在重连续播", "info", 2500);
    setTimeout(() => { if (playing && media === el) recoverStall(at); }, 1500);
  });
}
onMediaEvent(video);
onMediaEvent(video2);
onMediaEvent(audioEl);

/* 冷路径接力：当前段已播完，切到后台播放器播下一段（下一段通常已预载好） */
function advanceToNextPart() {
  if (queueIndex >= queue.length - 1) return;
  queueIndex += 1;
  /* 作废预滚（其回调有 prerollOn 守卫，不会二次交接） */
  prerollOn = false;
  clearInterval(prerollWatchTimer);
  freezeStripFrame(media); /* 冷切换加载期间垫住字幕条 */
  applyStripLayout();
  const old = media;
  media = standbyEl;
  standbyEl = old;
  awaitFrame = media.readyState < 3; /* 下一段还没加载好：出画面前看门狗只看数据到不到 */
  old.pause();
  media.muted = old.muted;
  media.volume = old.volume;
  setFrontEl(media);
  applyRate(media, queueIndex);
  playerState.textContent = "播放中";
  ensurePlaying(media);
  loadStandbyNext();
}

function finishSession() {
  joinPending = false;
  awaitFrame = false;
  prerollOn = false;
  clearInterval(prerollWatchTimer);
  standbyArmedIdx = -1;
  clearStripFreeze();
  if (currentSlot && !testMode) finishedToday.add(finishKey(currentSlot)); /* 测试播放不算：这一页开着放到点，正式那一场照常要播 */
  if (currentSlot && !testMode && window.JJQReport && (Date.now() - sessionStartMs) / 1000 >= sessionDurationSec(currentSlot) - 5) JJQReport.finished(currentSlot.id);
  playing = false;
  liveMode = false;
  currentSlot = null;
  applyStripLayout(); /* 要在记下“已结束”以后再做：这一步才会把条带的静止图收走（不然它会压在待机画面上） */
  currentSceneKey = "";
  media.pause();
  video2.pause();
  try { media.currentTime = 0; } catch (e) { /* 忽略 */ }
  /* 片源清掉：待机的页面上不留装着片子的播放器（见 updateUI 待机那一段：QQ 浏览器、UC 这类浏览器看见了就盖自己的播放条）。下一场开播时照旧重新装 */
  for (const el of [video, video2]) { try { el.removeAttribute("src"); el.load(); } catch (e) { /* 忽略 */ } }
  media.muted = false;
  unmuteBtn.hidden = true;
  startBtn.hidden = true;
  if (window.JJQSound) JJQSound.stop(); /* 新播放方式的画面收掉（待机的页面上不留它） */
  playerWrap.classList.remove("playing", "audio-mode", "sound-mode", "preload-visual", "started");
  stripA.classList.remove("show");
  stripB.classList.remove("show");
  bgSc.classList.remove("show");
  bgB.classList.remove("show");
  bgSc.hidden = true;
  bgB.hidden = true;
  stripA.hidden = true;
  stripB.hidden = true;
  glowEl.hidden = true;
  currentBgKey = "";
  playerState.classList.remove("playing");
  playerState.textContent = "待机";
  showToast("本场播放已结束", "ok");
  updateUI();
  setTimeout(swTryReload, 1500); /* 有新版在等：本场收尾后看一眼，安全的话现在就刷新（下一场快到了就再等） */
}

/* 禁止手动控制入口 */
video.addEventListener("contextmenu", (e) => e.preventDefault());
video2.addEventListener("contextmenu", (e) => e.preventDefault());

function setBuffering(on) {
  if (playing) bufferingEl.hidden = !on;
  else bufferingEl.hidden = true;
}

/* ---------- 静音徽标 ---------- */
let unmuteTimer = null;
function updateMuteBadge() {
  clearTimeout(unmuteTimer);
  if (media.muted) {
    unmuteBtn.hidden = false;
    unmuteBtn.classList.add("muted");
    unmuteBtn.innerHTML = '<span class="mute-ic">🔇</span>开声音';
  } else if (playing) {
    unmuteBtn.hidden = false;
    unmuteBtn.classList.remove("muted");
    unmuteBtn.innerHTML = '<span class="mute-ic">🔊</span>有声';
    unmuteTimer = setTimeout(() => { unmuteBtn.hidden = true; }, 3000);
  } else {
    unmuteBtn.hidden = true;
    unmuteBtn.classList.remove("muted");
  }
}
unmuteBtn.addEventListener("click", () => { media.muted = false; });
video.addEventListener("volumechange", () => { if (standbyEl && media === video) { standbyEl.muted = video.muted; standbyEl.volume = video.volume; } });
video2.addEventListener("volumechange", () => { if (standbyEl && media === video2) { standbyEl.muted = video2.muted; standbyEl.volume = video2.volume; } });

/* ---------- 微信内就绪后补一次播放（兼容已就绪/未就绪两种时序） ---------- */
function wxReady(cb) {
  if (window.WeixinJSBridge) { cb(); return; }
  document.addEventListener("WeixinJSBridgeReady", cb, false);
}
wxReady(() => {
  setTimeout(() => {
    if (playing && media && media.paused && media.src) {
      ensurePlaying(media);
    }
  }, 50);
});

/* ---------- 点击页面任意位置：开声音 / 预授权 ---------- */
let primed = false;
document.addEventListener("click", async () => {
  if (playing && media.muted) {
    media.muted = false;
    return;
  }
  if (!playing && !primed && media.src) {
    primed = true;
    try {
      await media.play();
      media.pause();
      try { media.currentTime = 0; } catch (e) { /* 忽略 */ }
      showToast("已就绪：到点将自动有声播放", "ok", 2000);
    } catch (e) { /* 忽略 */ }
  }
});

/* ---------- 屏幕常亮 ---------- */
async function requestWakeLock() {
  try {
    if ("wakeLock" in navigator) {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => { wakeLock = null; });
      wakeHint.textContent = "已开启屏幕常亮";
    } else {
      wakeHint.textContent = "当前浏览器不支持屏幕常亮，建议手动设置设备不休眠";
    }
  } catch (e) {
    wakeHint.textContent = "屏幕常亮开启失败，建议手动设置设备不休眠";
  }
}
/* 回前台恢复：先把进度对齐到全群统一的时间线（规则见 syncToLive），再续播 */
function resumeAfterBackground() {
  if (!playing || !currentSlot || !media.src) return;
  setTimeout(() => {
    if (!playing || !media.paused || !media.src) return;
    if (!liveMode && media.ended) return; /* 测试模式已自然播完不复活 */
    if (liveMode && (Date.now() - sessionStartMs) / 1000 >= sessionDurationSec(currentSlot)) { finishSession(); return; }
    if (media.ended) {
      /* 在后台时这一段正好播完了：先接到下一段，之后由 syncToLive 对齐进度 */
      if (queueIndex < queue.length - 1) advanceToNextPart();
      else finishSession();
      return;
    }
    syncToLive(true);
    ensurePlaying(media);
    /* 视频模式顺带确认后台预载还在 */
    if (!currentSlot.audio && queue.length > 1) loadStandbyNext();
  }, 200);
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  if (!wakeLock && !isEnded) requestWakeLock(); /* 首页停用以后（结束画面）不用亮着屏 */
  resumeAfterBackground();
  swCheck(false); /* 回到前台：查一下有没有新版（至多 5 分钟一次） */
  swTryReload();
});
/* iOS 从 bfcache 恢复页面时也会暂停视频：pageshow 补救一次 */
window.addEventListener("pageshow", (e) => {
  if (e.persisted) resumeAfterBackground();
  else if (playing && media.src && media.paused && !media.ended) {
    ensurePlaying(media);
  }
});

/* ---------- 场次列表（动态渲染） ---------- */
function renderSlots() {
  slotsEl.innerHTML = "";
  for (const slot of VIEW) {
    const row = document.createElement("div");
    row.className = "slot";
    row.dataset.id = slot.id;
    const time = document.createElement("span");
    time.className = "slot-time";
    time.textContent = slot.time;
    const name = document.createElement("span");
    name.className = "slot-name";
    name.textContent = slot.name;
    const count = document.createElement("span");
    count.className = "slot-count";
    count.textContent = "—";
    const state = document.createElement("span");
    state.className = "slot-state";
    state.textContent = "待播放";
    row.append(time, name, count, state);
    slotsEl.appendChild(row);
  }
}

/* ---------- 播放版本切换键（播放器下面那一行）----------
   默认 D 版，在这台设备上选过就记住。没在播：只更新页面（待机预载的片头跟着换）；
   正在播：马上停掉当前这一套，按新版本从“现在该到的位置”接着播；新版这一场已经播完的就直接回到待机 */
const verBar = document.getElementById("ver-switch");
const verNow = document.getElementById("ver-now");
function renderVersionBar() {
  if (!verBar) return;
  const row = document.getElementById("ver-bar");
  if (row) row.hidden = VERSIONS.length < 2; /* 只有一版（D / F 切换关着）：这一行不显示 */
  verBar.innerHTML = "";
  for (const v of VERSIONS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ver-btn";
    b.dataset.v = v.id;
    b.textContent = v.name;
    b.addEventListener("click", (e) => switchVersion(v.id, e));
    verBar.appendChild(b);
  }
  updateVersionBar();
}
function updateVersionBar() {
  if (!verBar) return;
  for (const b of verBar.children) b.setAttribute("aria-pressed", b.dataset.v === curVersion ? "true" : "false");
  if (verNow) {
    verNow.textContent = "当前 ";
    const b = document.createElement("b");
    b.textContent = versionName(curVersion);
    verNow.appendChild(b);
  }
}
function switchVersion(v, ev) {
  if (ev) ev.stopPropagation(); /* 别让页面“点屏幕开声音”那一层跟着触发 */
  if (v === curVersion || !VERSIONS.some((x) => x.id === v)) return;
  curVersion = v;
  try { localStorage.setItem(VERSION_KEY, v); } catch (e) { /* 忽略 */ }
  countVersionSwitch(); /* 人数：从原来那一版挪到这一版（先记、页面上先变，再去换片源） */
  rebuildView();
  updateVersionBar();
  if (playing && currentSlot) {
    const id = currentSlot.id;
    const elapsed = (Date.now() - sessionStartMs) / 1000;
    const fresh = VIEW.find((s) => s.id === id);
    if (fresh) {
      if (liveMode && elapsed >= fresh.durationSec) {
        finishSession(); /* 新版这一场已经播完了：回到待机 */
        finishedToday.delete(finishKey(fresh)); /* 这不算真看完（是换了版才播完的）：切回原来那一版、这一场还在播，就照常接着放 */
      } else {
        currentSlot = fresh; /* 版式、速度、对进度都按新版这一套算 */
        if (fresh.sound) startSoundSession(fresh, { seek: liveMode ? elapsed : 0 });
        else startVideoSession(fresh, { seek: liveMode ? elapsed : 0 });
      }
    }
  } else {
    /* 没在播：新版里这一场还在播（刚才是按另一版较短的时长算播完的、或者换版时才停的）就接着放 */
    const live = liveSession();
    if (live) { finishedToday.delete(finishKey(live.slot)); checkSchedule(); }
    updateUI();
  }
  showToast(`已切到 ${versionName(v)}`, "info", 2000);
}

/* ---------- 界面刷新 ---------- */
function nextSlotInfo() {
  const now = new Date();
  const t = now.getTime();
  let best = null;
  for (const slot of VIEW) {
    if (isPlayed(slot) && !(playing && currentSlot === slot)) continue;
    const start = slotDate(slot).getTime();
    if (t < start && (!best || start < slotDate(best).getTime())) best = slot;
  }
  if (best) return { slot: best, date: now };
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  best = VIEW[0];
  for (const slot of VIEW) {
    if (slotDate(slot, tomorrow) < slotDate(best, tomorrow)) best = slot;
  }
  return { slot: best, date: tomorrow };
}

function updateUI() {
  const now = new Date();
  clockEl.textContent = now.toTimeString().slice(0, 8);
  dateEl.textContent = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"][now.getDay()]
    + ` · ${now.getFullYear()} 年 ${now.getMonth() + 1} 月 ${now.getDate()} 日`;

  /* 场次列表：两场都显示，每行标出状态；待机时下一场那行高亮。正在播的时候不高亮任何一行（用户 2027-01-02 定的：
     播放中标着“下一场”没有用，排在后面的那一场照常写“待播放”；这一场播完回到待机，再高亮下一场） */
  const upcoming = playing ? null : nextSlotInfo().slot;
  for (const slot of VIEW) {
    const row = slotsEl.querySelector(`.slot[data-id="${slot.id}"]`);
    if (!row) continue;
    const start = slotDate(slot).getTime();
    const inWindow = now.getTime() >= start && now.getTime() <= start + (slot.durationSec || Infinity) * 1000;
    let state = "已播完";
    /* 正在播的这一场最先认（?play= 测试播放不到点也写“播放中”——用户 2027-01-02 下午：测试播放晚课时那一行还写着待播放）；
       本页已经放完的那一场，窗口还没走完也不写“播放中” */
    if (playing && currentSlot === slot) state = "播放中";
    else if (slot === upcoming) state = "下一场";
    else if (now.getTime() < start) state = "待播放";
    else if (inWindow && !finishedToday.has(finishKey(slot))) state = "播放中";
    if (row.dataset.state === state) continue; /* 状态没变就不动页面 */
    row.dataset.state = state;
    row.querySelector(".slot-state").textContent = state;
    row.classList.toggle("slot-next", state === "下一场");
    row.classList.toggle("slot-live", state === "播放中");
    row.classList.toggle("slot-done", state === "已播完");
  }

  /* 待机屏的倒计时：离下一场还有多久（出画面后待机屏隐藏；本场播完回到待机，重新显示下一场） */
  let next = null;
  let isTomorrow = false;
  let ms = 0;
  if (!playing) {
    next = nextSlotInfo();
    isTomorrow = next.date.toDateString() !== now.toDateString();
    ms = slotDate(next.slot, next.date).getTime() - now.getTime();
  }

  /* 待机层与预载 */
  if (!playing) {
    /* 公告：到了时间把原来那四行换成公告（只是换字），时间一过换回来 */
    const nt = noticeAt(Date.now());
    if (nt && !nt.stop) {
      if (sbNotice.hidden) { sbNotice.hidden = false; sbText.hidden = true; }
      if (sbNoticeText.textContent !== nt.text) sbNoticeText.textContent = nt.text;
      if (sbNoticeEnd.textContent !== (nt.end || "")) sbNoticeEnd.textContent = nt.end || "";
      sbNoticeEnd.hidden = !nt.end;
    } else if (!sbNotice.hidden) {
      sbNotice.hidden = true; sbText.hidden = false;
    }
    sbLabel.textContent = isTomorrow ? "明天将播放" : "下一场将播放";
    sbName.textContent = next.slot.name;
    sbTime.textContent = next.slot.time;
    sbCountdown.textContent = `还有 ${formatSpan(ms)}`;
    /* 待机时不再往播放器里装下一场的片头（2027-01-01 起）。原来这里提前把片头装进 video，好让开播那一瞬间就有画面；可是 QQ 浏览器、UC 这类浏览器
       只要看见页面里有一个装着片子的播放器，就往待机画面上盖一层它们自带的播放条（播放键、进度、时间、倍速、投屏……），网页去不掉。
       手机里已经存好片头的（大多数人），开播时装的是本机副本，一下就有画面，不受影响；还没存好的头回来的，开播时现取 */
  }
}

/* 倒计时的说法（待机屏用）："12 小时 05 分 09 秒"；不满一小时只说"分 秒"；不满一分只说秒。
   分和秒都写成两位数：数字变化时文字的宽度不变，位置就不会左右跳（9 秒 → 10 秒） */
function formatSpan(ms) {
  if (ms < 0) ms = 0;
  const s = Math.max(1, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const p2 = (n) => (n < 10 ? "0" : "") + n;
  if (h) return `${h} 小时 ${p2(m)} 分 ${p2(sec)} 秒`;
  if (m) return `${p2(m)} 分 ${p2(sec)} 秒`;
  return `${p2(sec)} 秒`;
}

/* ---------- 主循环 ---------- */
function tick() {
  applyEnded(endedNow()); /* 首页停用：到点当场换成结束画面（页面开着过了零点也一样） */
  if (!playing && !isEnded) checkSchedule();
  updateUI();
  if (isEnded) homeVisitTick(); /* 首页停用中：场次的数不记也不读，只记“老地址今天来过这台设备”（见 homeVisitTick） */
  else counterTick();
  if (++swTick % 5 === 0) swTryReload(); /* 有新版在等：每 5 秒看一次，是不是到了安全的时候 */
}

/* ---------- 一键添加到手机桌面（安卓 beforeinstallprompt；iOS/微信给指引） ----------
   按钮常驻：只要不是从桌面图标（已安装模式）进入就一直显示；
   点它时浏览器支持一键安装（Edge/Chrome）就直接弹安装框，
   不支持（华为/百度/微信/iPhone 等）则弹出对应平台的手动添加指引 */
const installBtn = document.getElementById("install-btn");
let installPromptEvent = null;
const standaloneMode = () => window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
if (!standaloneMode()) installBtn.hidden = false;
window.addEventListener("beforeinstallprompt", (e) => {
  if (standaloneMode()) return; /* 已安装过 */
  e.preventDefault();
  installPromptEvent = e;
});
installBtn.addEventListener("click", async () => {
  if (installPromptEvent) {
    installPromptEvent.prompt();
    const choice = await installPromptEvent.userChoice.catch(() => null);
    installPromptEvent = null;
    if (choice && choice.outcome === "accepted") {
      installBtn.hidden = true;
      showToast("已添加到桌面 🎉", "ok");
    }
    return;
  }
  /* 平台不支持一键安装：给出对应指引 */
  const ua = navigator.userAgent;
  if (/MicroMessenger/i.test(ua)) showToast("微信内请点右上角 ··· → 在浏览器打开，再试一次", "info", 5000);
  else if (/iPhone|iPad|iPod/i.test(ua)) showToast("请点 Safari 底部「分享」按钮 → 添加到主屏幕", "info", 5000);
  else showToast("请用浏览器菜单中的「添加到主屏幕 / 安装应用」", "info", 5000);
});
window.addEventListener("appinstalled", () => { installBtn.hidden = true; });

/* ---------- 刷新按钮 ---------- */
document.getElementById("refresh-btn").addEventListener("click", () => location.reload());

/* ---------- 横屏全屏（真全屏优先，不支持自动伪全屏） ---------- */
const fsBtn = document.getElementById("fs-btn");
const fsOpen = document.getElementById("fs-open");
const fsClose = document.getElementById("fs-close");
const fsExitBtn = document.getElementById("fs-exit");
let fakeFs = false;

function fsActive() { return !!document.fullscreenElement || fakeFs; }
function updateFsUI() {
  const on = fsActive();
  fsOpen.style.display = on ? "none" : "";
  fsClose.style.display = on ? "" : "none";
  fsExitBtn.hidden = !on;
}
async function exitFullscreenMode() {
  if (document.fullscreenElement) {
    try { await document.exitFullscreen(); } catch (e) { /* 忽略 */ }
  }
  fakeFs = false;
  document.body.classList.remove("fs-fake");
  updateFsUI();
}
async function toggleFullscreen() {
  if (fsActive()) { exitFullscreenMode(); return; }
  if (playerWrap.requestFullscreen) {
    try {
      await playerWrap.requestFullscreen();
      if (screen.orientation && screen.orientation.lock) {
        screen.orientation.lock("landscape").catch(() => {});
      }
      return;
    } catch (e) { /* 退回伪全屏 */ }
  }
  fakeFs = true;
  document.body.classList.add("fs-fake");
  updateFsUI();
}
fsBtn.addEventListener("click", toggleFullscreen);
fsExitBtn.addEventListener("click", exitFullscreenMode);
document.addEventListener("fullscreenchange", updateFsUI);

/* ---------- 启动 ---------- */
function initApp() {
  renderSlots();
  renderVersionBar();
  requestWakeLock();
  tick();
  setInterval(tick, 1000);
  /* 测试播放：?play=am|pm 从头播放预览（非同步模式）；?play=am&t=600 从第 600 秒开始（看正文那一段） */
  const q = new URLSearchParams(location.search);
  const want = q.get("play");
  if (want && !isEnded) {
    const slot = VIEW.find((s) => s.id === want);
    if (slot) {
      const t = Math.max(0, parseFloat(q.get("t")) || 0);
      const go = () => {
        showToast(`测试播放：${slot.name}` + (t ? `（从 ${Math.floor(t / 60)} 分 ${Math.floor(t % 60)} 秒开始）` : ""), "info", 2000);
        startPlay(slot, { test: true, seek: t });
      };
      /* 没填昵称：先填，填好的那一下再开始（点“确定”正好是手机允许出声音需要的那一下点击） */
      if (nickReady()) go();
      else if (window.JJQOnline && JJQOnline.whenReady) JJQOnline.whenReady(go);
    } else {
      showToast(`没有找到场次 "${want}"（可用：${VIEW.map((s) => s.id).join(" / ")}）`, "error", 4000);
    }
  }
}

fetch(new Request("/config.json", { cache: "no-store" }))
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error("http " + r.status))))
  .then((cfg) => {
    if (cfg && Array.isArray(cfg.schedule) && cfg.schedule.length) {
      SCHEDULE = cfg.schedule;
      GRACE_MIN = typeof cfg.graceMin === "number" && cfg.graceMin > 0 ? cfg.graceMin : DEFAULT_GRACE_MIN;
      NOTICES = Array.isArray(cfg.notices) ? cfg.notices : []; /* 公告清单（没有这一项就是没有公告） */
      const ce = cfg.countExtra && typeof cfg.countExtra === "object" ? cfg.countExtra : {}; /* 清单里写了才多写：开播前几分钟起、给每场多写几个人 */
      if (isFinite(Number(ce.add)) && Number(ce.add) >= 0) EXTRA_N = Math.floor(Number(ce.add));
      if (isFinite(Number(ce.beforeMin)) && Number(ce.beforeMin) >= 0) EXTRA_BEFORE_MS = Math.floor(Number(ce.beforeMin)) * 60000;
      if (isFinite(Number(cfg.countShowMax)) && Number(cfg.countShowMax) >= 0) COUNT_SHOW_MAX = Math.floor(Number(cfg.countShowMax)); /* 页面上写的数不超过多少才折着写（不写就是 0：不折，实际多少写多少） */
      readVersion(cfg);
      readSoundMode(cfg);
      ONLINE_ON = cfg.online === true;
      const o = new URLSearchParams(location.search).get("online");
      if (o === "1") ONLINE_ON = true;
      else if (o === "0") ONLINE_ON = false;
      rebuildView();
      initVideoBase(cfg);
      if (window.JJQOffline && !endedNow()) JJQOffline.init(offlineConfig(cfg), offlineProbe, videoUrl, VIDEO_BASE.length); /* 视频预下载（config.json 里可整体关闭） */
      /* 盯着清单里的 pageVer（用户 2027-01-02 晚上：“全部登入页面的都直接给他们刷新”）：以后把 config.json 里 pageVer 改一个数，
         所有开着的页面 10 分钟内就自己刷新换新版——按 swSafeNow 的规矩来：正在播、开播前 15 分钟内、昵称框开着的时候不刷，等安全了再刷。
         页面打开 / 刷新以后头 10 分钟不查：GitHub 的缓存要几分钟才换成新清单，查早了刷完拿到的还是旧清单、会来回刷。
         注意只对已经换到这一版（或更新）的页面管用；更老的页面还是靠它们自己每半小时查一次离线缓存程序 */
      let pageVer = Number(cfg.pageVer) || 0;
      setInterval(() => {
        if (document.hidden || swReloaded || swReloadPending || Date.now() - pageLoadedAt < 10 * 60 * 1000) return;
        fetch(new Request("/config.json", { cache: "no-store" }))
          .then((r) => (r.ok ? r.json() : null))
          .then((c) => { if (c && (Number(c.pageVer) || 0) !== pageVer) { pageVer = Number(c.pageVer) || 0; swReloadPending = true; swTryReload(); } })
          .catch(() => {});
      }, 5 * 60 * 1000);
    }
  })
  .catch(() => { /* 离线或缺失：使用默认 */ })
  .finally(() => {
    if (!VIEW.length) { readVersion(null); readSoundMode(null); rebuildView(); }
    /* 在线名单（昵称）：先于启动叫起来 —— 没填昵称的话，下面 initApp 里的定时检查、?play= 都会先等一等 */
    if (window.JJQOnline && JJQOnline.init) { try { JJQOnline.init({ on: ONLINE_ON && !isEnded }); } catch (e) { /* 忽略：当作没有这个功能 */ } }
    initApp();
  });

/* ---------- 分时段访问统计（Abacus 免费计数服务，实时显示） ----------
   每场三个键：总人数（进到这一场时段的设备各记一次）、切到 F 的次数、切回 D 的次数。
   计数服务只会加、不会减，所以“挪”用次数相减来做：F 用户 = 切到 F − 切回 D，D 用户 = 总人数 − F 用户。
   人人都先算在 D；一进来就选着 F 的设备，记总数的同时记一笔“切到 F”。
   这样每人每场只算一次、算在他当前选的版本上，D + F 永远等于总人数。 */
/* 记人数的时段（这会儿进来的人算哪一场的）：早课 04:30 起、晚课2 18:00 起，一直到这一场播完（D / F 两版里较长的那一版播完为准）；
   没写在 COUNT_OPEN 里的场次从前一场播完起算，一直到自己播完。
   2027-01-01 起没有晚课1 了（config.json 里去掉了），只有早课和晚课（20:00，以前的晚课2）两场；pf 留在这里，以后要恢复晚课1 的话它还是从 18:00 起记。
   场次时间、各版总长都取自 config.json（没取到就用内置默认）。一律按 counterNow() 算（见下面“时钟”） */
const COUNT_OPEN = { am: "04:30", pf: "18:00", pm: "18:00" };
let countWinCache = null; /* 算好的某一天的时段：{ stamp, day, list } */
function countWindows(day) {
  const dk = dayKey(day);
  if (countWinCache && countWinCache.stamp === countWinStamp && countWinCache.day === dk) return countWinCache.list;
  const list = [];
  let prevEnd = null;
  for (const s of SCHEDULE) {
    const at = slotDate(s, day).getTime();
    let dur = 0;
    for (const v of VERSIONS) dur = Math.max(dur, resolveSlot(s, v.id).durationSec || 0);
    const end = at + (dur || GRACE_MIN * 60) * 1000;
    const open = COUNT_OPEN[s.id];
    const parts = String(open || "").split(":").map(Number);
    const start = open && Number.isFinite(parts[0])
      ? new Date(day.getFullYear(), day.getMonth(), day.getDate(), parts[0], Number.isFinite(parts[1]) ? parts[1] : 0, 0, 0).getTime()
      : (prevEnd == null ? at - 30 * 60000 : prevEnd);
    list.push({ id: s.id, start, end });
    prevEnd = end;
  }
  countWinCache = { stamp: countWinStamp, day: dk, list };
  return list;
}
/* 看课页面上，场次那一行里写着的总人数（“05:30 早课 12”）：每场只写一个总数，不分 D / F。只是显示；计数服务里、后台页上还是实际的数
   （切到 F、切回 D 的次数照旧记，后台页用）。下面原来那张“早课：x人，其中D用户x人，F用户x人”的表已经取消。
   实际多少人就写多少，只写数字、后面不带“人”（2027-01-01 晚上起；同学希望还是以前的写法）。config.json 里写了 countExtra（add 几个、beforeMin 开播前几分钟）的话，开播前那几分钟起才给这一场多写几个；
   2027-01-01 起不写了（以前固定多写 10 个）。这一场今天还没人来，写“—” */
let EXTRA_N = 0; /* 不多写 */
let EXTRA_BEFORE_MS = 3 * 60000;
/* 这一刻这一场多写几个（EXTRA_N 是 0 就一直是 0；不然到了开播前 EXTRA_BEFORE 分钟就是 EXTRA_N） */
function countExtraNow(sid, now) {
  const s = SCHEDULE.find((x) => x.id === sid);
  if (!s || !EXTRA_N) return 0;
  return now.getTime() >= slotDate(s, now).getTime() - EXTRA_BEFORE_MS ? EXTRA_N : 0;
}
/* 场次那一行里的数怎么写（2027-01-01 晚上起）：实际多少就写多少，只写数字、后面不带“人”（37 人 → “37”）。
   config.json 里写了 countShowMax（大于 0）才折着写（当天白天那一版的样子）：不超过它就照实写；超过了就除以 2 写、后面加一个“*”（37 → “18*”）；
   除以 2 还超过就再除以 2（也就是除以 4）、加两个“*”（67 → “16**”），以此类推（8、16 …），小数一律去掉。只是显示：计数服务里、后台页上、每天保存的记录里都还是实际的数。 */
let COUNT_SHOW_MAX = 0; /* 0 = 不折，实际多少写多少 */
function countShowText(n) {
  let k = 0;
  while (COUNT_SHOW_MAX > 0 && Math.floor(n / Math.pow(2, k)) > COUNT_SHOW_MAX) k += 1;
  return k ? Math.floor(n / Math.pow(2, k)) + "*".repeat(k) : String(n);
}
let countsLoaded = false; /* 各场的数读到过一次了。这以前都写“—”、多写的也算 0（不然刷新页面会先闪一下多写的那几个，过一会儿才出来真的数） */
/* 时钟：记人数按网站服务器的时间算。个别设备的时钟快了 / 慢了 / 时区不对（见过时钟快半个多小时的：晚课1 还在播，就被记到晚课2 里），
   所以打开页面时问一次服务器的时间（本站上的一个小请求，回应头里带着服务器的时间），和本机差 2 分钟以上就按服务器的算；
   问不到、或者 4 秒内没答上来，就照旧按本机时间。只用来记人数和画表，播放还是按本机时间 */
let clockOffsetMs = 0;  /* 服务器时间 − 本机时间 */
let clockReady = false; /* 问过一次了（答没答上来都算）；这以前只读数、不记人，免得按错的时间记到别的场次里 */
function counterNow() { return new Date(Date.now() + clockOffsetMs); }
function askClock() {
  const t0 = Date.now();
  let settled = false;
  const finish = () => { clockReady = true; settled = true; };
  setTimeout(finish, 4000);
  try {
    fetch("/__jjq-time?_=" + t0, { cache: "no-store" }).then((r) => {
      if (settled) return;
      const server = Date.parse(r.headers.get("Date") || "");
      const off = server - (t0 + Date.now()) / 2;
      if (isFinite(server) && Math.abs(off) >= 120000) {
        clockOffsetMs = off;
        renderCounts(); refreshCounts("full"); /* 按对过的时间把三场的数重新读一遍 */
      }
      finish();
    }, () => finish());
  } catch (e) { finish(); }
}
const ABACUS = "https://abacus.jasoncameron.dev";
const ABACUS_NS = "jjq-toolbox-shouyueliang";
const lastCounts = {}; /* 各个键最近一次读到的数：读不到时沿用它，不显示成 0 */
const pendingHits = {}; /* 已经先加在页面上、计数服务那边还没对上的笔数（按键） */
const BASE_VERSION = "D"; /* 人人都先算在这一版；另一版的用户 = 切过去 − 切回来 */
let countEveryMs = 60000; /* 多久读一次：被限流就拉长，最长 5 分钟 */
let countCleanRounds = 0; /* 连着顺当的轮数：够 3 轮才把间隔恢复成 1 分钟 */
let counterLimited = false;
let limitedUntil = 0;    /* 计数服务刚拒过（请求太多）：它说的可以再试的时刻 */
let limitRetryTimer = 0; /* 到点再读一次的定时器 */
let limitRetryKeys = []; /* 被拒的那一轮还没读到的键：到点接着读这些 */
let refreshBusy = false; /* 正在读取 */
let refreshQueued = [];  /* 读取期间又来了请求：读完再把这几个键补读一次 */
let countDay = "";       /* 表上现在是哪一天的数（过了零点先当场变回“—”） */
const FULL_EVERY_MS = 300000; /* 三场的数全部重读一遍：至少隔这么久（平时只读正在播的那一场） */
const pause = (ms) => new Promise((res) => setTimeout(res, ms));

/* 现在处在哪一场的记人数时段里（countWindows 里的那一条）；不在就 null */
function countWindowAt(now) {
  const t = now.getTime();
  for (const w of countWindows(now)) if (t >= w.start && t <= w.end) return w;
  return null;
}
function windowName(w) {
  const s = VIEW.find((x) => x.id === w.id);
  return s ? s.name : w.id;
}
/* 键名：<日期>-<场次> 是总人数；<日期>-<场次>-toF 是切到 F 的次数；<日期>-<场次>-toD 是切回 D 的次数 */
function counterKey(w, day, to) { return `${dayKey(day)}-${w.id}${to ? "-to" + to : ""}`; }
const OTHER_VERSIONS = () => VERSIONS.map((v) => v.id).filter((id) => id !== BASE_VERSION);
/* 某一场的几个键：总人数、切到另一版的次数、切回 D 的次数 */
function counterKeysOf(w, day, switchesOnly) {
  const keys = switchesOnly ? [] : [counterKey(w, day)];
  for (const v of OTHER_VERSIONS()) keys.push(counterKey(w, day, v));
  keys.push(counterKey(w, day, BASE_VERSION));
  return keys;
}
/* 页面上的一个数 = 服务那边最近读到的 + 还没对上的那几笔 */
function countValue(key) { return (lastCounts[key] || 0) + (pendingHits[key] || 0); }
/* 要读哪些键：full = 三场都读（9 个）；live = 正在播的那一场（3 个）；switch = 这一场切换的次数（2 个）；也可以直接给一张键的清单 */
function planKeys(scope) {
  if (Array.isArray(scope)) return scope;
  const day = counterNow();
  const live = countWindowAt(day);
  if (scope === "full") {
    const keys = [];
    for (const w of countWindows(day)) for (const k of counterKeysOf(w, day, false)) keys.push(k);
    return keys;
  }
  return live ? counterKeysOf(live, day, scope === "switch") : [];
}
function unionKeys(a, b) {
  const out = a.slice();
  for (const k of b) if (out.indexOf(k) < 0) out.push(k);
  return out;
}

/* 记一笔：页面上的数当场先加（bumpCount）；没发出去（断网、被限流）过几秒再试，最多 3 次，都不行就把页面上那一笔退回去 */
function counterHit(key, tries) {
  fetch(`${ABACUS}/hit/${ABACUS_NS}/${key}`, { cache: "no-store", keepalive: true })
    .then((r) => { if (!r.ok) throw new Error("http " + r.status); if (tries) setTimeout(() => refreshCounts("live"), 1200); }) /* 重试才发出去的那一笔：发出去后把这一场的数核对一下 */
    .catch(() => {
      const n = tries || 0;
      if (n < 3) setTimeout(() => counterHit(key, n + 1), 5000 * (n + 1));
      else { pendingHits[key] = 0; renderCounts(); }
    });
}
/* 读一个键：404 = 还没人记过（notYet）；429 = 被限流（limited）；读不到时 n 为 null */
async function counterGet(key) {
  try {
    const r = await fetch(`${ABACUS}/get/${ABACUS_NS}/${key}`, { cache: "no-store" });
    if (r.status === 429) {
      counterLimited = true;
      let sec = 10;
      try { const m = /Try again in ([\d.]+)/.exec(await r.text()); if (m) sec = parseFloat(m[1]); } catch (e) { /* 用默认的等待时间 */ }
      limitedUntil = Date.now() + (Math.min(30, Math.max(1, sec || 10)) + 0.5) * 1000;
      return { n: null, notYet: false, limited: true };
    }
    const notYet = !r.ok && r.status === 404;
    const j = r.ok ? await r.json() : null;
    return { n: j && typeof j.value === "number" ? j.value : null, notYet, limited: false };
  } catch (e) { return { n: null, notYet: false, limited: false }; }
}
/* 刚记了一笔：页面上的数当场先加一 */
function bumpCount(key, n) {
  pendingHits[key] = (pendingHits[key] || 0) + n;
  renderCounts();
}

/* 读一遍（scope 见 planKeys）。正在读的时候又来了请求：读完再补一次，不叠着读。
   服务刚拒过：到它说的时刻再读，接着读没读到的键 */
async function refreshCounts(scope) {
  if (!slotsEl) return;
  const keys = planKeys(scope || "full");
  if (!keys.length) return;
  if (Date.now() < limitedUntil) { limitRetryKeys = unionKeys(limitRetryKeys, keys); scheduleLimitRetry(); return; }
  if (refreshBusy) { refreshQueued = unionKeys(refreshQueued, keys); return; }
  refreshBusy = true;
  try {
    counterLimited = false;
    let anyFail = false;
    let gotData = false; /* 这一轮有没有读到一个确定的数（有数、或者确认还没人记过） */
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const r = await counterGet(key);
      if (r.n != null) {
        /* 服务那边已经把先加在页面上的那几笔算进去了：那几笔就算对上了 */
        if (pendingHits[key] && r.n >= (lastCounts[key] || 0) + pendingHits[key]) pendingHits[key] = 0;
        lastCounts[key] = r.n;             /* 读到了：记住 */
        gotData = true;
      } else if (r.notYet) { lastCounts[key] = null; gotData = true; } /* 这个键还没人记过：当场变回“—” */
      else if (!r.limited) anyFail = true; /* 读不到：沿用记住的数 */
      if (r.limited) { limitRetryKeys = unionKeys(limitRetryKeys, keys.slice(i)); break; } /* 被拒了：从这个键起留着到点再读 */
      await pause(150); /* 一个一个读、中间隔一点，免得被计数服务限流 */
    }
    /* 被限流：到服务说的时刻再读一次；间隔也拉长一倍（最长 5 分钟），之后连着 3 轮都顺当才恢复成 1 分钟 */
    if (counterLimited) { countEveryMs = Math.min(300000, countEveryMs * 2); countCleanRounds = 0; scheduleLimitRetry(); }
    else if (!anyFail && ++countCleanRounds >= 3 && countEveryMs !== 60000) countEveryMs = 60000;
    if (gotData) countsLoaded = true; /* 一个数都没读到（被拒、断网）就不算读过：人数那块先不露出来，多显示的数也先不显示 */
    renderCounts();
  } finally {
    refreshBusy = false;
    if (refreshQueued && !counterLimited) { const q = refreshQueued; refreshQueued = []; refreshCounts(q); }
  }
}
function scheduleLimitRetry() {
  if (limitRetryTimer) return;
  limitRetryTimer = setTimeout(() => {
    limitRetryTimer = 0;
    const k = limitRetryKeys;
    limitRetryKeys = [];
    refreshCounts(k);
  }, Math.max(500, limitedUntil - Date.now() + 500) + Math.random() * 2000); /* 多错开 0 ~ 2 秒：同一个网络下的几台手机别挤在同一刻再读 */
}

/* 把每场的数写进场次那一行（不读）：这一场的总人数 + 开播前多写的几个。这一场今天还没人来、也还没到多写的时候，写“—”。
   两场的数还没读到过一次（countsLoaded 为假）时都写“—”、多写的也算 0（刷新页面不会先闪一下别的数）。
   数怎么写见 countShowText：实际多少写多少，只写数字、不带“人”；清单里写了 countShowMax 才折着写（除以 2、4 … 并加 *） */
function renderCounts() {
  const day = counterNow();
  countDay = dayKey(day);
  for (const w of countWindows(day)) {
    const cell = slotsEl.querySelector(`.slot[data-id="${w.id}"] .slot-count`);
    if (!cell) continue;
    const kTotal = counterKey(w, day);
    const extra = countsLoaded ? countExtraNow(w.id, day) : 0;
    let text = "—";
    if (lastCounts[kTotal] != null || pendingHits[kTotal] > 0) text = countShowText(countValue(kTotal) + extra);
    else if (extra) text = countShowText(extra); /* 还没人来、已经到了多写的时候 */
    if (cell.textContent !== text) cell.textContent = text;
    cell.classList.toggle("nodata", text === "—");
  }
}

let lastCountTick = 0;
let lastFullTick = 0;
let lastExtra = null; /* 上一次看的时候各场多写几个：一变（到了开播前那几分钟）就当场重写一遍，不用等下一次读取 */
function counterTick() {
  const now = counterNow();
  const day = dayKey(now);
  if (countDay && day !== countDay) { countDay = day; lastCountTick = 0; countsLoaded = false; renderCounts(); } /* 过了零点：人数先当场变回“—”，下面的读取用新一天的键 */
  const extra = countWindows(now).map((x) => countExtraNow(x.id, now)).join(",");
  if (extra !== lastExtra) renderCounts(); /* 到了开播前那几分钟：多写的那几个当场出现 */
  lastExtra = extra;
  const w = versionReady ? countWindowAt(now) : null; /* 版本还没定下来先不记（定下来后下一秒照常记） */
  /* 服务器的时间还没问过（clockReady）先不记；本机上一场还没放完（比统一进度慢了几拍）而下一场的记人数时段已经到了，也先不记，等放完再记到下一场 */
  if (w && clockReady && !(playing && currentSlot && currentSlot.id !== w.id)) {
    /* 进到时段、本设备还没记过 → 总人数 +1；这时选的不是 D，再记一笔“切到这一版” */
    const flag = "jjq_counted_" + counterKey(w, now);
    let counted = false;
    try { counted = localStorage.getItem(flag) === "1"; } catch (e) { /* 忽略 */ }
    if (!counted) {
      try { localStorage.setItem(flag, "1"); } catch (e) { /* 忽略 */ }
      const keys = []; /* 过一会儿读回来核对的键：只有刚记的这几个 */
      const kTotal = counterKey(w, now);
      counterHit(kTotal);
      bumpCount(kTotal, 1);
      keys.push(kTotal);
      if (curVersion !== BASE_VERSION) { const k = counterKey(w, now, curVersion); counterHit(k); bumpCount(k, 1); keys.push(k); }
      setTimeout(() => refreshCounts(keys), 1500);
    }
  }
  if (Date.now() - lastCountTick > countEveryMs) {
    /* 正在播的时段：每分钟只读这一场的 3 个数，三场的数每 5 分钟全部读一遍；没在播的时段数字不会变，每 5 分钟读一遍 */
    lastCountTick = Date.now();
    const full = !w || Date.now() - lastFullTick >= FULL_EVERY_MS;
    if (full) lastFullTick = Date.now();
    refreshCounts(full ? "full" : "live");
  }
}
/* 首页停用以后（2027-01-01 起）：场次的数一个不记，只记“老地址今天来过这台设备”——单独的键 <日期>-home，一台设备一天只记一次
   （本机存记号 jjq_home_<日期>，和记人数一个做法：先存记号再发）；每次打开页面再记一次打开次数（p-<日期>-home）。
   日期按服务器时间算（问到了才记）。后台页自己读这两个数（实时情况、访问人数里“老地址”那一行），云端接收程序不读。
   同一天里每个页面最多发一次：本机存储用不了（记号存不住）也不会一秒一发 */
let homeDay = ""; /* 这个页面已经为哪一天发过 */
function homeVisitTick() {
  if (!clockReady) return;
  const day = dayKey(counterNow());
  if (day === homeDay) return;
  const flag = "jjq_home_" + day;
  let counted = false;
  try { counted = localStorage.getItem(flag) === "1"; } catch (e) { /* 忽略 */ }
  if (!counted) { try { localStorage.setItem(flag, "1"); } catch (e) { /* 忽略 */ } }
  homeDay = day;
  if (window.JJQReport) JJQReport.oldAddress(day, !counted);
}
/* 切换版本时：正处在某一场的时段里，就记一笔“切到这一版”；页面上的数当场挪过去，1.5 秒后把这一场切换的两个数读回来核对 */
function countVersionSwitch() {
  const now = counterNow();
  const w = countWindowAt(now);
  if (!w) return;
  const key = counterKey(w, now, curVersion);
  counterHit(key);
  bumpCount(key, 1);
  setTimeout(() => refreshCounts("switch"), 1500);
}
askClock();
counterTick();

/* ---------- Toast ---------- */
function showToast(message, type = "info", duration = 2600) {
  let container = document.getElementById("toast-container");
  if (!container) return;
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.classList.add("hide");
    el.addEventListener("animationend", () => el.remove(), { once: true });
  }, duration);
}

/* ---------- 观看情况上报（心跳、下载速度；见 js/report.js，失败不影响播放） ---------- */
if (window.JJQReport) {
  JJQReport.page();
  setInterval(() => {
    if (!playing || media.paused) return;
    JJQReport.heartbeat();
    /* 每 5 分钟记一次"这时在用哪个来源"（一段视频十来分钟，只在开头记会漏掉后面几分钟） */
    if (!currentSlot || !currentSlot.audio) JJQReport.using(offlineIsBlob(media) ? "local" : sourceName(srcIdx));
  }, 30000);
  /* 设备观看记录（js/devstat.js）：告诉它播放器现在的情况 */
  if (window.JJQDev) JJQDev.probe(() => ({ playing: playing, paused: media.paused, session: currentSlot ? currentSlot.id : "", src: offlineIsBlob(media) ? "local" : sourceName(srcIdx) }));
  setInterval(() => { if (window.JJQOffline) JJQReport.speed(JJQOffline.speedKB()); }, 30000);
}

/* ---------- 版本更新（Service Worker，PWA 离线）：开着的页面趁空自己换新版 ----------
   以前只在打开页面那一刻查一次有没有新版：页面一直开着不关，就一直是旧版；播放中遇到新版想等播完再刷新，
   那一处因为写法的毛病从来没能生效。现在的规矩：
   ① 打开页面时查一次，之后每半小时查一次，从别的程序切回来也查（至多 5 分钟一次）；
   ② 发现新版，只在“安全的时候”刷新自己（swSafeNow）：没在播；这个页面打开不到 15 秒不刷；上一回为更新刷新不到 1 分钟不刷（防来回刷）；
      离任何一场开播不到 15 分钟、那一场的时段里和播完 5 分钟以内，都不刷；
   ③ 不安全就先记着，每 15 秒看一次、场次收尾后再看一次，到了安全的时候再刷；
   ④ 头一回来的设备（打开时还没有离线缓存程序管着）不算更新：那一刻页面本来就是刚从线上取的。 */
let swReloadPending = false; /* 有新版在等：到了安全的时候刷新 */
let swReloaded = false;      /* 这个页面已经为更新刷新过一次 */
let swHadController = !!(navigator.serviceWorker && navigator.serviceWorker.controller); /* 打开时已经有离线缓存程序管着 */
let swReg = null;
let swLastCheck = 0;
let swTick = 0;
const pageLoadedAt = Date.now();
const SW_SAFE_GAP_MS = 15 * 60 * 1000; /* 开播前这么久以内不刷新 */
const SW_SAFE_TAIL_MS = 3 * 60 * 1000; /* 播完（连进场缓冲那 2 分钟）以后再等这么久 */
const SW_RELOAD_KEY = "jjq_swreload";  /* sessionStorage 里记着上一回为更新刷新的时刻 */
function swSafeNow() {
  if (playing) return false;
  if (window.JJQOnline && JJQOnline.prompting && JJQOnline.prompting()) return false; /* 正在填昵称：别把人家打的字刷没了 */
  const now = Date.now();
  if (now - pageLoadedAt < 15000) return false;
  try { if (now - (Number(sessionStorage.getItem(SW_RELOAD_KEY)) || 0) < 60000) return false; } catch (e) { /* 用不了 sessionStorage 就不管这条 */ }
  const today = new Date();
  for (const day of [today, new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1)]) {
    for (const slot of VIEW) {
      const start = slotDate(slot, day).getTime();
      const dur = (slot.durationSec || 0) * 1000;
      if (!dur) return false; /* 不知道这一场多长：宁可不刷 */
      if (now >= start - SW_SAFE_GAP_MS && now <= start + dur + SESSION_TAIL_SEC * 1000 + SW_SAFE_TAIL_MS) return false;
    }
  }
  return true;
}
function swTryReload() {
  if (!swReloadPending || swReloaded) return;
  if (!swSafeNow()) return;
  swReloaded = true;
  try { sessionStorage.setItem(SW_RELOAD_KEY, String(Date.now())); sessionStorage.setItem("jjq_reloading", "1"); } catch (e) { /* 忽略 */ } /* jjq_reloading：js/devstat.js 看到它就不报“离开” */
  location.reload();
}
/* 有新版开始装：让后台预存视频先停一停，把线路让给新版的 25 个小文件（视频也从本站取、或者网慢的时候，
   它们会被视频挤住、很久装不完——装不完页面就一直换不成新版）。装完、装不成、或者过了 2 分钟就放开 */
function swWatch(reg) {
  let timer = 0;
  const release = () => { clearTimeout(timer); timer = 0; if (window.JJQOffline && JJQOffline.hold) JJQOffline.hold(false); };
  reg.addEventListener("updatefound", () => {
    const w = reg.installing;
    if (!w) return;
    if (window.JJQOffline && JJQOffline.hold) JJQOffline.hold(true);
    w.addEventListener("statechange", () => { if (w.state !== "installing") release(); });
    clearTimeout(timer);
    timer = setTimeout(release, 120000);
  });
}
function swCheck(force) {
  if (!swReg) return;
  const now = Date.now();
  if (!force && now - swLastCheck < 5 * 60 * 1000) return; /* 至多 5 分钟查一次 */
  swLastCheck = now;
  swReg.update().catch(() => {});
}
window.JJQUpdate = { check: swCheck, safe: swSafeNow, pending: () => swReloadPending }; /* 给检查、诊断用 */
if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js")
      /* 浏览器对缓存脚本的更新检查有节流（不是每次打开都查）；这里每次打开都主动查一次，
         让线上的修复最晚在下一次打开页面时到达已访问过的人 */
      .then((reg) => { swReg = reg; swWatch(reg); swCheck(true); })
      .catch(() => {});
  });
  setInterval(() => swCheck(false), 30 * 60 * 1000); /* 页面一直开着：每半小时查一次 */
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!navigator.serviceWorker.controller) return;
    if (!swHadController) { swHadController = true; return; } /* 头一回来：离线缓存程序刚接管，不算更新 */
    swReloadPending = true;
    swTryReload();
  });
}

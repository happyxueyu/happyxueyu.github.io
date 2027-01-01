/* ==========================================================
   个人音频播放器
   ------------------------------------------------------------
   页面只有四样东西：播放屏（晚课D 的那张金色背景图）、曲名和进度、播放键、播放列表。
   页面顶上和播放页一样是标题、时钟、日期；背景图里有日期牌子的话（样式里没加 no-plate），牌子上的年、月、日、星期、农历按当天实时显示（农历换算数据在下面）。
   想听哪首点哪首；一首放完自动接下一首（列表循环），播放方式还可以切成单曲循环（放完从头再放）或只播放一次（放完就停）；
   记住上次放到哪里，下次打开接着放；锁屏和通知栏上也能控制（手机浏览器支持时）。
   存到手机的音频直接从手机里放（见 js/audio-store.js），没存好的在线播放。
   播放列表在 audio.json 里。一首可以由几个文件一前一后拼成（比如太长的那首分成上下两半）：第一个文件照旧写在 file 里，
   后面的写在 next 里；列表里只占一条，前一个文件放完自动接下一个，进度条、拖动、记住位置、循环都按整首算。
   ========================================================== */
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const STATE_KEY = "jjq_audio_state_v1";
  const DUR_KEY = "jjq_audio_durs_v1";
  /* 播放方式（点那个键依次换）：list 列表循环（放完一首接下一首）/ one 单曲循环（放完从头再放）/ once 只播放一次（放完就停） */
  const LOOP_NAME = { list: "列表循环", one: "单曲循环", once: "只播放一次" };
  const LOOP_NEXT = { list: "one", one: "once", once: "list" };
  const LOOP_TIP = { list: "列表循环：一首放完自动接下一首", one: "单曲循环：这一首放完从头再放", once: "只播放一次：这一首放完就停" };
  /* audio.json 取不到（第一次打开就断网）时用的内置清单 */
  const FALLBACK = [
    { name: "楞严咒大悲咒十小咒心经", file: "audio/01.mp3" },
    { name: "八十八佛大懺悔文", file: "audio/02.mp3" },
    { name: "佛号", file: "audio/03.mp3" },
    { name: "湘佛莲 - 南无阿弥陀佛", file: "audio/04.mp3" },
    { name: "琼英卓玛", file: "audio/05.mp3" },
    { name: "滕师兄在线直播共修72秒32遍", file: "audio/06a.mp3", next: [{ file: "audio/06b.mp3" }] },
  ];

/* 1900–2100 年每个农历年一个数：低 4 位 = 闰几月（0 = 没有）；第 4–15 位 = 正月到十二月是不是大月（30 天）；第 16 位 = 闰月是不是大月。
   基准：农历 1900 年正月初一 = 公历 1900-01-31。数据由两个互相独立的农历库逐月、逐天对过（只有 2057 年八、九月的新月卡在半夜零点，历书之间本来就差一天）*/
const LUNAR = [
  0x04bd8, 0x04ae0, 0x0a570, 0x054d5, 0x0d260, 0x0d950, 0x16554, 0x056a0, 0x09ad0, 0x055d2,
  0x04ae0, 0x0a5b6, 0x0a4d0, 0x0d250, 0x1d255, 0x0b540, 0x0d6a0, 0x0ada2, 0x095b0, 0x14977,
  0x04970, 0x0a4b0, 0x0b4b5, 0x06a50, 0x06d40, 0x1ab54, 0x02b60, 0x09570, 0x052f2, 0x04970,
  0x06566, 0x0d4a0, 0x0ea50, 0x16a95, 0x05ad0, 0x02b60, 0x186e3, 0x092e0, 0x1c8d7, 0x0c950,
  0x0d4a0, 0x1d8a6, 0x0b550, 0x056a0, 0x1a5b4, 0x025d0, 0x092d0, 0x0d2b2, 0x0a950, 0x0b557,
  0x06ca0, 0x0b550, 0x15355, 0x04da0, 0x0a5b0, 0x14573, 0x052b0, 0x0a9a8, 0x0e950, 0x06aa0,
  0x0aea6, 0x0ab50, 0x04b60, 0x0aae4, 0x0a570, 0x05260, 0x0f263, 0x0d950, 0x05b57, 0x056a0,
  0x096d0, 0x04dd5, 0x04ad0, 0x0a4d0, 0x0d4d4, 0x0d250, 0x0d558, 0x0b540, 0x0b6a0, 0x195a6,
  0x095b0, 0x049b0, 0x0a974, 0x0a4b0, 0x0b27a, 0x06a50, 0x06d40, 0x0af46, 0x0ab60, 0x09570,
  0x04af5, 0x04970, 0x064b0, 0x074a3, 0x0ea50, 0x06b58, 0x05ac0, 0x0ab60, 0x096d5, 0x092e0,
  0x0c960, 0x0d954, 0x0d4a0, 0x0da50, 0x07552, 0x056a0, 0x0abb7, 0x025d0, 0x092d0, 0x0cab5,
  0x0a950, 0x0b4a0, 0x0baa4, 0x0ad50, 0x055d9, 0x04ba0, 0x0a5b0, 0x15176, 0x052b0, 0x0a930,
  0x07954, 0x06aa0, 0x0ad50, 0x05b52, 0x04b60, 0x0a6e6, 0x0a4e0, 0x0d260, 0x0ea65, 0x0d530,
  0x05aa0, 0x076a3, 0x096d0, 0x04afb, 0x04ad0, 0x0a4d0, 0x1d0b6, 0x0d250, 0x0d520, 0x0dd45,
  0x0b5a0, 0x056d0, 0x055b2, 0x049b0, 0x0a577, 0x0a4b0, 0x0aa50, 0x1b255, 0x06d20, 0x0ada0,
  0x14b63, 0x09370, 0x049f8, 0x04970, 0x064b0, 0x168a6, 0x0ea50, 0x06b20, 0x1a6c4, 0x0aae0,
  0x092e0, 0x0d2e3, 0x0c960, 0x0d557, 0x0d4a0, 0x0da50, 0x05d55, 0x056a0, 0x0a6d0, 0x055d4,
  0x052d0, 0x0a9b8, 0x0a950, 0x0b4a0, 0x0b6a6, 0x0ad50, 0x055a0, 0x0aba4, 0x0a5b0, 0x052b0,
  0x0b273, 0x06930, 0x07337, 0x06aa0, 0x0ad50, 0x14b55, 0x04b60, 0x0a570, 0x054e4, 0x0d160,
  0x0e968, 0x0d520, 0x0daa0, 0x16aa6, 0x056d0, 0x04ae0, 0x0a9d4, 0x0a2d0, 0x0d150, 0x0f252,
  0x0d520,
];

  const audio = $("audio");
  const seek = $("a-seek");
  const store = window.JJQAudioStore;
  let tracks = [];                  /* [{name, file, key, size, dur, segs: [{file, key, size, dur}]}]。segs 是这首的几个文件，按顺序放（多数只有 1 个） */
  let curSeg = 0;                   /* 现在放到这首的第几段 */
  let segStart = 0;                 /* 这一段从整首的第几秒开始 */
  let durs = readJson(DUR_KEY, {}); /* 放过一次之后量到的真实时长（秒），按文件记 */
  let cur = -1;                     /* 当前是第几首 */
  let usingLocal = false;           /* 当前这首是从手机里的副本放的 */
  let curUrl = "";                  /* 当前用的副本地址（在线播放时为空） */
  let nextInfo = null;              /* 提前备好的下一首副本 {key, url} */
  let nextPrepared = "";            /* 已经为哪一首的哪一段备过“下一个要放的文件” */
  let wantPos = 0;                  /* 换一首之后要落到的位置（等读到时长再跳） */
  let loadToken = 0;                /* 每换一次源加一：迟到的旧回调看到对不上就作罢 */
  let seeking = false;              /* 手指正按着进度条 */
  let wantPlay = false;             /* 现在是不是想要它在放（点过播放、还没暂停） */
  let netFails = 0;                 /* 这一首在线播放连着出错几次 */
  let failing = false;              /* 在线播放正出错、在自动重试：这期间浏览器补发的“暂停”事件是出错带出来的，不算用户暂停 */
  let retryTimer = 0;               /* “隔一会儿再试”的那个定时器 */
  let lastSave = 0;
  let state = loadState();


  /* ---------- 日期：顶上的时钟、日期行；牌子上的年、月、日、星期、农历（按当天实时更新） ---------- */
  const WEEKDAY = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
  const LUNAR_MONTH = ["正", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二"];
  const LUNAR_DAY = ["初一", "初二", "初三", "初四", "初五", "初六", "初七", "初八", "初九", "初十", "十一", "十二", "十三", "十四", "十五",
    "十六", "十七", "十八", "十九", "二十", "廿一", "廿二", "廿三", "廿四", "廿五", "廿六", "廿七", "廿八", "廿九", "三十"];
  function lunarLeapMonth(y) { return LUNAR[y - 1900] & 15; }
  function lunarLeapDays(y) { return lunarLeapMonth(y) ? (LUNAR[y - 1900] & 0x10000 ? 30 : 29) : 0; }
  function lunarMonthDays(y, m) { return LUNAR[y - 1900] & (0x10000 >> m) ? 30 : 29; }
  function lunarYearDays(y) {
    let s = 348;                                              /* 12 个小月 */
    for (let i = 0x8000; i > 0x8; i >>= 1) s += LUNAR[y - 1900] & i ? 1 : 0;   /* 每个大月多 1 天 */
    return s + lunarLeapDays(y);
  }
  /* 公历某一天 → 农历的年、月、日（leap = 闰月）。表以外的日子（1900-01-31 之前、2100 年以后）返回 null */
  function lunarOf(d) {
    let off = Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(1900, 0, 31)) / 86400000);
    if (off < 0) return null;
    let y = 1900;
    while (y <= 2100 && off >= lunarYearDays(y)) { off -= lunarYearDays(y); y += 1; }
    if (y > 2100) return null;
    const leap = lunarLeapMonth(y);
    for (let m = 1; m <= 12; m++) {
      const n = lunarMonthDays(y, m);
      if (off < n) return { y, m, d: off + 1, leap: false };
      off -= n;
      if (m === leap) { const k = lunarLeapDays(y); if (off < k) return { y, m, d: off + 1, leap: true }; off -= k; }
    }
    return null;
  }
  /* 牌子上的日期：年和“几月几日星期几”在右边一列，农历在左边一列（白字金字相间，和原图一样） */
  function renderPlate(now) {
    $("ad-year").textContent = String(now.getFullYear());
    $("ad-m").textContent = String(now.getMonth() + 1);
    $("ad-d").textContent = String(now.getDate());
    const w = WEEKDAY[now.getDay()];
    $("ad-w1").textContent = w[0]; $("ad-w2").textContent = w[1]; $("ad-w3").textContent = w[2];
    const box = $("ad-lunar");
    box.textContent = "";
    const l = lunarOf(now);
    if (!l || l.d > LUNAR_DAY.length) return;
    const chars = [["农", 0], ["历", 0]]
      .concat(Array.from((l.leap ? "闰" : "") + LUNAR_MONTH[l.m - 1], (c) => [c, 1]))
      .concat([["月", 0]])
      .concat(Array.from(LUNAR_DAY[l.d - 1], (c) => [c, 1]));
    const pitch = Math.min(32.2, 255 / Math.max(1, chars.length - 1));   /* 字多了就排密一点，总长不超过 255 */
    chars.forEach((cd, i) => {
      const ts = document.createElementNS("http://www.w3.org/2000/svg", "tspan");
      ts.setAttribute("x", "1661");
      ts.setAttribute("y", (150.5 + i * pitch).toFixed(1));
      if (cd[1]) ts.setAttribute("class", "ad-g");
      ts.textContent = cd[0];
      box.appendChild(ts);
    });
  }
  let plateDay = -1;
  function renderClock() {
    try {
      const now = new Date();
      const c = $("clock"), dl = $("date-line");
      if (c) c.textContent = now.toTimeString().slice(0, 8);
      if (dl) dl.textContent = WEEKDAY[now.getDay()] + " · " + now.getFullYear() + " 年 " + (now.getMonth() + 1) + " 月 " + now.getDate() + " 日";
      const key = now.getFullYear() * 10000 + (now.getMonth() + 1) * 100 + now.getDate();
      if (key !== plateDay) { plateDay = key; renderPlate(now); }   /* 日期变了（过了半夜）才重写牌子 */
    } catch (e) { /* 日期显示不出来不影响播放 */ }
  }
  /* ---------- 小工具 ---------- */
  function readJson(k, d) {
    try { const v = JSON.parse(localStorage.getItem(k) || ""); return v && typeof v === "object" ? v : d; } catch (e) { return d; }
  }
  function writeJson(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* 存不了：下次重记 */ } }
  function loadState() {
    const s = readJson(STATE_KEY, {});
    return {
      i: Number.isInteger(s.i) ? s.i : 0,
      pos: +s.pos || 0,
      loop: LOOP_NAME[s.loop] ? s.loop : "list",
      vol: Number.isFinite(+s.vol) ? Math.min(1, Math.max(0, +s.vol)) : 0.9,
      mute: !!s.mute, col: !!s.col, seen: !!s.seen,
    };
  }
  function saveState() {
    const pos = cur >= 0 && isFinite(audio.currentTime) ? segStart + audio.currentTime : state.pos;   /* 记的是整首里的位置 */
    /* seen = 这台设备真的放过（按过播放）；只是打开过页面不算，不然下次打开会自己试着放 */
    writeJson(STATE_KEY, { i: Math.max(cur, 0), pos, loop: state.loop, vol: state.vol, mute: state.mute, col: state.col, seen: state.seen });
  }
  function keyOf(rel) {
    try { return new URL(rel, location.origin + "/").pathname.replace(/^\/+/, ""); } catch (e) { return String(rel); }
  }
  function netUrl(rel) { return new URL(rel, location.href).href; }
  function fmt(s) {
    s = Math.max(0, Math.floor(+s || 0));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    const p2 = (n) => (n < 10 ? "0" : "") + n;
    return h > 0 ? h + ":" + p2(m) + ":" + p2(x) : m + ":" + p2(x);
  }
  const mb = (b) => Math.round(b / 1048576);
  let toastEl = null, toastTimer = 0;
  function toast(msg, type, duration) {
    const c = $("toast-container");
    if (!c || !msg) return;
    if (toastEl) toastEl.remove();
    toastEl = document.createElement("div");
    toastEl.className = "toast " + (type || "info");
    toastEl.textContent = msg;
    c.appendChild(toastEl);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (!toastEl) return;
      toastEl.classList.add("hide");
      const el = toastEl; toastEl = null;
      el.addEventListener("animationend", () => el.remove(), { once: true });
    }, duration || 3200);
  }

  /* ---------- 播放列表 ---------- */
  async function loadList() {
    let list = null;
    try {
      const r = await fetch("audio.json", { cache: "no-cache" });
      if (r.ok) list = (await r.json()).tracks;
    } catch (e) { /* 用内置的清单 */ }
    if (!Array.isArray(list) || !list.length) list = FALLBACK;
    tracks = list
      .filter((t) => t && t.name && t.file)
      .map((t) => {
        /* 第一个文件照旧写在 file 里；一首太长、分成几段放的，后面的文件写在 next 里（各带 size、dur）。
           列表里只占一条：前一段放完自动接后一段，进度条、拖动、记住位置、循环都按整首算。
           不把几个文件排成一串写在 file 里：万一这台设备上的程序还是旧的（离线缓存先给旧版、后台才更新）、清单已经是新的，
           旧的程序也认得——照旧只放第一个文件，不会出现坏掉的一首 */
        const one = (x) => ({ file: String(x.file), size: +x.size || 0, dur: +x.dur || 0 });
        const segs = [one(t)].concat((Array.isArray(t.next) ? t.next : []).filter((x) => x && x.file).map(one));
        const single = segs.length === 1;
        return {
          name: String(t.name), file: segs[0].file, key: keyOf(segs[0].file),
          size: single ? segs[0].size : 0,
          dur: single ? segs[0].dur : segs.reduce((s, x) => s + x.dur, 0),
          segs: segs.map((sg) => ({ file: sg.file, key: keyOf(sg.file), size: sg.size, dur: sg.dur })),
        };
      });
  }
  function renderList() {
    const ul = $("a-tracks");
    ul.textContent = "";
    tracks.forEach((tr, i) => {
      const li = document.createElement("li");
      li.id = "a-tr-" + i;
      const no = document.createElement("span"); no.className = "a-no"; no.textContent = (i < 9 ? "0" : "") + (i + 1);
      const t = document.createElement("span"); t.className = "a-t"; t.textContent = tr.name;
      const d = document.createElement("span"); d.className = "a-d"; d.id = "a-d-" + i;
      li.append(no, t, d);
      li.addEventListener("click", () => load(i, 0, true));
      ul.appendChild(li);
    });
    renderDurations();
    renderCur();
  }
  /* ---------- 一首由几段拼成（segs）：每一段多长、从整首的第几秒开始、整首的第几秒在哪一段里 ---------- */
  function segDur(tr, k) {
    if (cur >= 0 && tracks[cur] === tr && k === curSeg && isFinite(audio.duration) && audio.duration > 0) return audio.duration;
    const sg = tr.segs[k];
    return (sg && (durs[sg.file] || sg.dur)) || 0;            /* 放过之后用量到的，没放过用清单里写的 */
  }
  function segOffset(tr, k) {
    let o = 0;
    for (let i = 0; i < k; i++) o += segDur(tr, i);
    return o;
  }
  function segIndexAt(tr, pos) {
    let o = 0;
    for (let k = 0; k < tr.segs.length; k++) {
      const d = segDur(tr, k);
      if (k === tr.segs.length - 1 || (d > 0 && pos < o + d)) return k;
      o += d;
    }
    return 0;
  }
  function trackDur(tr) {
    let sum = 0, any = false;
    tr.segs.forEach((sg, k) => { const d = segDur(tr, k); if (d > 0) { sum += d; any = true; } });
    return any ? sum : (tr.dur || 0);
  }
  function renderDurations() {
    tracks.forEach((tr, i) => {
      const el = $("a-d-" + i);
      const d = trackDur(tr);
      if (el) el.textContent = d ? fmt(d) : "–:––";
    });
  }
  /* 整首多长（不是当前这一段多长） */
  function duration() {
    const tr = tracks[cur];
    return tr ? trackDur(tr) : 0;
  }
  /* 量到的时长按“文件”记 */
  function rememberDur() {
    const sg = tracks[cur] && tracks[cur].segs[curSeg];
    const d = audio.duration;
    if (!sg || !isFinite(d) || d <= 0 || Math.abs((durs[sg.file] || 0) - d) < 0.5) return;
    durs[sg.file] = Math.round(d * 100) / 100;
    writeJson(DUR_KEY, durs);
    renderDurations();
  }

  /* ---------- 副本地址的收放 ---------- */
  function releaseUrl(u) {
    if (!u) return;
    /* 过一会儿再收回：换源的那一瞬间旧地址可能还在被用 */
    setTimeout(() => { try { URL.revokeObjectURL(u); } catch (e) { /* 忽略 */ } }, 30000);
  }
  function releaseCur() { if (curUrl) { releaseUrl(curUrl); curUrl = ""; } }
  function releaseNext() { if (nextInfo) { releaseUrl(nextInfo.url); nextInfo = null; } }

  /* ---------- 换一首（pos = 整首里从哪里开始；autoplay = 马上放） ---------- */
  function applyPosLater(exact) {
    const tok = loadToken;
    const apply = () => {
      if (tok !== loadToken) return;
      const p = wantPos;
      wantPos = 0;
      /* 这一段多长 */
      const d = isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (tracks[cur] ? segDur(tracks[cur], curSeg) : 0);
      /* 用户拖过去的（exact）：就落到拖的那个位置，哪怕离末尾不到 2 秒；这一段后面还有下一段的也一样（前一段的末尾不算整首的末尾）；
         接着上次放的、又是整首的最后一段、离末尾不到 2 秒：从头放 */
      const last = !tracks[cur] || curSeg >= tracks[cur].segs.length - 1;
      if (p > 0 && (exact || !d || !last || p < d - 2)) { try { audio.currentTime = p; } catch (e) { /* 还没准备好：从头放 */ } }
    };
    if (audio.readyState >= 1) apply(); else audio.addEventListener("loadedmetadata", apply, { once: true });
  }
  /* pos 是整首里的位置：先算出它在第几段里，再放那一段 */
  async function load(i, pos, autoplay, exact) {
    if (!tracks.length) return;
    if (i < 0) i = tracks.length - 1;
    if (i >= tracks.length) i = 0;
    cur = i;
    const tr = tracks[cur];
    pos = Math.max(0, +pos || 0);
    /* 接着上次放的，而上次已经放到整首的末尾（离末尾不到 2 秒，等于放完了）：从整首的开头放。多段的要在这里改，
       不然会变成从最后一段的开头放 */
    const total0 = trackDur(tr);
    if (!exact && tr.segs.length > 1 && total0 > 0 && pos >= total0 - 2) pos = 0;
    const k = segIndexAt(tr, pos);
    const start = segOffset(tr, k);
    curSeg = k;
    segStart = start;
    const sg = tr.segs[curSeg];
    if (store.wake) store.wake();                            /* 换歌了：上一首如果还等着存，现在可以存了 */
    const tok = ++loadToken;
    wantPos = Math.max(0, (+pos || 0) - segStart);           /* 这一段里从哪里开始 */
    netFails = 0;
    failing = false;
    clearTimeout(retryTimer);
    retryTimer = 0;
    seeking = false;
    /* 先等一下“手机里有没有存好的副本”这个答案（最多 2.5 秒） */
    let url = "", local = false;
    if (nextInfo && nextInfo.key === sg.key) {
      url = nextInfo.url; nextInfo = null; local = true;      /* 已经提前备好的（下一段，或者下一首） */
    } else {
      await store.whenReady();                                 /* 先等“手机里有没有存好的副本”这个答案（最多 2.5 秒） */
      if (tok !== loadToken) return;
      const b = await store.blob(sg.key);
      if (tok !== loadToken) return;                           /* 期间又换了别的：这次作罢 */
      releaseNext();
      releaseCur();
      if (b) { url = URL.createObjectURL(b); local = true; } else url = netUrl(sg.file);
    }
    curUrl = local ? url : "";
    usingLocal = local;
    audio.src = url;
    audio.load();
    applyPosLater(exact);
    renderCur();
    updateSeek();
    setMediaSession();
    if (autoplay) play(); else { wantPlay = false; renderPlay(true); }
  }
  function play() {
    if (cur < 0) return;
    const tr = tracks[cur];
    const sg = tr.segs[curSeg] || tr.segs[0];
    /* 整首放完了（只播放一次、放到头）再点 ▶：从整首的开头放。现在停在最后一段的末尾，直接播只会把这一段再放一遍 */
    if (audio.ended && curSeg > 0) { load(cur, 0, true); return; }
    /* 没放出来过（“连不上”）：播放位置回到上次要放的地方（出错后播放器自己的位置已经清零了） */
    const pos = audio.error ? (wantPos || Math.max(0, state.pos - segStart) || 0) : (audio.currentTime || 0);
    /* 这一段是联网放的、现在停着，而它已经存到手机里了：换成手机里的副本，从停下的地方接着放（后面就不走流量了） */
    if (tr && !usingLocal && !nextInfo && audio.paused && store.has(sg.key)) { load(cur, segStart + pos, true); return; }
    if (store.wake) store.wake();
    wantPlay = true;
    if (audio.error) {
      /* 上一回试了 8 次都没放出来，现在用户又点了 ▶：从头再试 */
      netFails = 0;
      wantPos = pos;
      audio.load();
      applyPosLater();
      startAudio();
      return;
    }
    startAudio();
  }
  function startAudio() {
    audio.preload = "auto";                                   /* 没按播放之前不预取（省流量）；要放了才取 */
    const p = audio.play();
    if (p && p.catch) p.catch((err) => {
      if (err && err.name === "AbortError") return;           /* 被下一次播放顶掉了：不算错 */
      if (audio.error) return;                                /* 源没放出来：error 事件那边在处理（自动重试 / 提示“连不上”） */
      wantPlay = false;
      renderPlay(true);
      if (err && err.name === "NotAllowedError") { $("a-play").classList.add("is-pulse"); toast("点中间的 ▶ 开始播放"); }
      else toast("没能放出来，点 ▶ 再试一次", "error");
    });
  }
  function toggle() { if (cur < 0) return; if (audio.paused || audio.ended) play(); else audio.pause(); }
  /* t 是整首里的位置：落在现在这一段里就直接跳；落在另一段里就换那一段来放 */
  function seekTo(t) {
    if (cur < 0) return;
    const tr = tracks[cur];
    const d = duration();
    if (d) t = Math.min(Math.max(0, d - 0.2), t);
    if (segIndexAt(tr, t) === curSeg) {
      try { audio.currentTime = t - segStart; } catch (e) { /* 还没准备好 */ }
    } else {
      load(cur, t, wantPlay || !audio.paused, true);
    }
    updateSeek();
    pushPosition();
  }
  const seekBy = (sec) => seekTo(segStart + (audio.currentTime || 0) + sec);
  function nextIndex() { return cur + 1 < tracks.length ? cur + 1 : 0; }
  function prev() {
    if (segStart + (audio.currentTime || 0) > 3) seekTo(0); else load(cur - 1, 0, wantPlay || !audio.paused);
  }
  const next = () => load(cur + 1, 0, wantPlay || !audio.paused);

  /* 这一段放完之后接着放的文件：这首还有下一段就是下一段；没有的话——列表循环是下一首的第一段，
     单曲循环是这首的第一段，只播放一次没有下一个 */
  function nextFileKey() {
    const tr = tracks[cur];
    if (!tr) return "";
    if (curSeg < tr.segs.length - 1) return tr.segs[curSeg + 1].key;
    if (state.loop === "once") return "";
    if (state.loop === "one") return tr.segs.length > 1 ? tr.segs[0].key : "";
    return tracks[nextIndex()].segs[0].key;
  }
  /* 快放完时把“下一个要放的文件”的副本先备好（下一段，或者下一首），换的时候不用等 */
  function maybePrepareNext() {
    if (cur < 0) return;
    const d = segDur(tracks[cur], curSeg);
    const mark = cur + ":" + curSeg;
    if (nextPrepared === mark || !d || audio.currentTime < d - 12) return;
    nextPrepared = mark;
    const key = nextFileKey();
    if (!key || !store.has(key)) return;
    const from = cur, fromSeg = curSeg;
    store.blob(key).then((b) => {
      if (!b || cur !== from || curSeg !== fromSeg) return;    /* 期间换歌了：这份不用了 */
      releaseNext();
      nextInfo = { key, url: URL.createObjectURL(b) };
    }).catch(() => {});
  }

  function onEnded() {
    const tr = tracks[cur];
    if (tr && curSeg < tr.segs.length - 1) { load(cur, segStart + segDur(tr, curSeg), true); return; }   /* 这首还有下一段：接着放，不算放完 */
    if (state.loop === "one") { seekTo(0); play(); return; }
    if (state.loop === "once") {
      /* 只播放一次：放完就停。下次打开（或者再点 ▶）从头放 */
      wantPlay = false;
      setPill("播完了", false);
      renderPlay(true);
      saveState();
      return;
    }
    load(nextIndex(), 0, true);
  }
  function onError() {
    if (cur < 0 || !audio.error) return;
    const tr = tracks[cur], seg = curSeg;                  /* 出错的是哪一首的哪一段：过一会儿重试的时候还在这一段才重试 */
    const sg = tr.segs[seg] || tr.segs[0];
    const pos = isFinite(audio.currentTime) && audio.currentTime > 0 ? audio.currentTime : (wantPos || Math.max(0, state.pos - segStart) || 0);
    if (usingLocal) {
      /* 手机里的副本有问题：删掉重存，这一段改走网络，接着刚才的位置放 */
      store.markBad(sg.key);
      usingLocal = false;
      releaseCur();
      failing = true;
      clearTimeout(retryTimer);
      wantPos = pos;
      audio.src = netUrl(sg.file);
      audio.load();
      applyPosLater();
      if (wantPlay || !audio.paused) { wantPlay = true; startAudio(); }
      return;
    }
    /* 在线播放出错：隔一会儿再试，间隔一次比一次长；连着 8 次都不行就停下，等用户点 ▶ 再从头试 */
    failing = true;
    renderPlay(true);
    netFails += 1;
    if (netFails <= 8) {
      setPill("重连中…", true);
      if (netFails === 1) toast("网络不稳，正在重试…");
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => {
        retryTimer = 0;
        if (cur < 0 || tracks[cur] !== tr || curSeg !== seg) return;   /* 期间换歌了、或者换到另一段了：这次作罢 */
        wantPos = pos;
        audio.load();
        applyPosLater();
        startAudio();
      }, Math.min(1500 * netFails, 12000));
    } else {
      wantPlay = false;
      setPill("连不上", false);
      toast("网络连不上，稍后再点 ▶ 试试", "error", 5000);
    }
  }

  /* ---------- 画面 ---------- */
  function setPill(text, wait) {
    const p = $("a-pill");
    if (!text) { p.hidden = true; return; }
    p.hidden = false;
    p.textContent = text;
    p.classList.toggle("is-wait", !!wait);
  }
  function renderPlay(paused) {
    $("a-ic-play").style.display = paused ? "" : "none";
    $("a-ic-pause").style.display = paused ? "none" : "";
    $("a-play").setAttribute("aria-label", paused ? "播放" : "暂停");
    if (!paused) $("a-play").classList.remove("is-pulse");
  }
  function renderCur() {
    if (cur < 0) return;
    $("a-title").textContent = tracks[cur].name;
    tracks.forEach((t, i) => { const li = $("a-tr-" + i); if (li) li.classList.toggle("on", i === cur); });
  }
  function updateSeek() {
    const d = duration();
    const pos = segStart + (audio.currentTime || 0);          /* 整首里的位置 */
    const p = d > 0 ? Math.min(1, pos / d) : 0;
    if (!seeking) {
      seek.value = String(Math.round(p * 1000));
      seek.style.setProperty("--p", (p * 100).toFixed(2) + "%");
      $("a-cur").textContent = fmt(pos);
    }
    $("a-dur").textContent = d > 0 ? fmt(d) : "–:––";
  }

  /* ---------- 预加载的状态：和播放页一样，页面最下面一行小字 ---------- */
  function renderStore(s) {
    const el = $("a-offline-hint");
    if (!el || !tracks.length || !s.total) return;
    $("a-list-sub").textContent = tracks.length + " 首";
    /* 按“首”数（这首的每个文件都存好了才算这一首存好）；存到多少 MB 照旧 */
    const per = s.per || {};
    let done = 0;
    for (const tr of tracks) {
      let all = true;
      for (const sg of tr.segs) if (!(per[sg.key] && per[sg.key].done)) all = false;
      if (all) done += 1;
    }
    const total = tracks.length;
    let t = "";
    if (s.ok) {
      const b = s.blocker;
      if (b === "space") t = "手机存储空间不足，音频只加载了 " + done + "/" + total + " 首";
      else if (b === "saver") t = "系统开着省流量模式，音频暂不预加载（已加载 " + done + "/" + total + " 首）";
      else if (b !== "noplay" && b !== "unsupported" && b !== "paused") {
        if (done >= total) t = "音频预加载完毕";
        else t = "音频预加载中：" + done + "/" + total + " 首（" + mb(s.bytes) + " MB）";   /* MB 数连存到一半的也算，才会一直往前走 */
      }
    }
    el.textContent = t;
    el.hidden = !t;
  }
  /* 正在播放的情况，给预存程序看：在线播放、缓冲很少时它会让路 */
  function probe() {
    let ahead = 0;
    try {
      const b = audio.buffered;
      for (let i = 0; b && i < b.length; i++) {
        if (b.start(i) <= audio.currentTime && b.end(i) >= audio.currentTime) { ahead = b.end(i) - audio.currentTime; break; }
      }
    } catch (e) { /* 忽略 */ }
    const sg = cur >= 0 && tracks[cur] && tracks[cur].segs[curSeg] ? tracks[cur].segs[curSeg] : null;
    return { playing: !audio.paused && !audio.ended, paused: audio.paused, local: usingLocal, ahead, cur: sg ? sg.file : "" };   /* 正在放的是哪一个文件 */
  }

  /* ---------- 锁屏 / 通知栏上的控制和曲目信息 ---------- */
  function setMediaSession() {
    if (!("mediaSession" in navigator) || cur < 0 || typeof MediaMetadata === "undefined") return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: tracks[cur].name, artist: "个人音频播放器", album: "",
        artwork: [{ src: "icons/icon-a-192.png", sizes: "192x192", type: "image/png" }, { src: "icons/icon-a-512.png", sizes: "512x512", type: "image/png" }],
      });
    } catch (e) { /* 不支持就算了 */ }
  }
  function pushPosition() {
    if (!("mediaSession" in navigator) || !navigator.mediaSession.setPositionState) return;
    const d = duration();
    if (!d) return;
    try { navigator.mediaSession.setPositionState({ duration: d, playbackRate: audio.playbackRate || 1, position: Math.min(segStart + (audio.currentTime || 0), d) }); } catch (e) { /* 忽略 */ }
  }
  function setupMediaSession() {
    if (!("mediaSession" in navigator)) return;
    const on = (a, fn) => { try { navigator.mediaSession.setActionHandler(a, fn); } catch (e) { /* 这个动作这台设备不支持 */ } };
    on("play", play);
    on("pause", () => audio.pause());
    on("previoustrack", prev);
    on("nexttrack", next);
    on("seekbackward", () => seekBy(-10));
    on("seekforward", () => seekBy(10));
    on("seekto", (d) => { if (d && Number.isFinite(d.seekTime)) seekTo(d.seekTime); });
    try { on("stop", () => { audio.pause(); seekTo(0); }); } catch (e) { /* 忽略 */ }
  }

  /* ---------- 音量（苹果手机的声音只能用机身上的音量键调：那里不给音量键） ---------- */
  function setupVolume() {
    const wrap = $("a-volwrap"), pop = $("a-vol-pop"), range = $("a-vol-range"), btn = $("a-vol");
    let writable = true;
    try { audio.volume = 0.5; writable = Math.abs(audio.volume - 0.5) < 0.02; } catch (e) { writable = false; }
    if (!writable) { wrap.hidden = true; return; }
    audio.volume = state.vol;
    audio.muted = !!state.mute;
    range.value = String(Math.round(state.vol * 100));
    const render = () => {
      const off = audio.muted || audio.volume === 0;
      $("a-ic-vol").style.display = off ? "none" : "";
      $("a-ic-mute").style.display = off ? "" : "none";
      btn.setAttribute("aria-label", off ? "取消静音" : "静音");
      range.style.setProperty("--p", (off ? 0 : Math.round(audio.volume * 100)) + "%");
    };
    let coarse = false;
    try { coarse = window.matchMedia("(pointer: coarse)").matches; } catch (e) { /* 忽略 */ }
    const show = (on) => { pop.hidden = !on; };
    btn.addEventListener("click", () => {
      if (coarse) { show(pop.hidden); return; }               /* 触屏：点一下弹出音量条 */
      audio.muted = !audio.muted; state.mute = audio.muted; saveState(); render();
    });
    if (!coarse) {
      wrap.addEventListener("mouseenter", () => show(true));
      wrap.addEventListener("mouseleave", () => show(false));
    }
    range.addEventListener("input", () => {
      audio.volume = +range.value / 100;
      audio.muted = audio.volume === 0;
      state.vol = audio.volume; state.mute = audio.muted;
      render();
    });
    range.addEventListener("change", saveState);
    document.addEventListener("pointerdown", (e) => { if (!pop.hidden && !wrap.contains(e.target)) show(false); });
    render();
  }

  /* ---------- 播放方式、列表收起 / 展开 ---------- */
  function applyLoop() {
    const m = state.loop;
    $("a-ic-list").style.display = m === "list" ? "" : "none";
    $("a-ic-one").style.display = m === "one" ? "" : "none";
    $("a-ic-once").style.display = m === "once" ? "" : "none";
    $("a-loop").setAttribute("aria-label", "播放方式：" + LOOP_NAME[m]);
    $("a-loop").classList.toggle("is-on", m !== "list");
  }
  function applyCol() {
    $("a-list").classList.toggle("is-col", state.col);
    $("a-list-toggle").setAttribute("aria-expanded", state.col ? "false" : "true");
  }

  /* ---------- 一键添加到手机桌面（安卓 beforeinstallprompt；iOS/微信给指引） ---------- */
  function setupInstall() {
    const btn = $("install-btn");
    if (!btn) return;
    let evt = null;
    const standalone = () => window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
    if (!standalone()) btn.hidden = false;
    window.addEventListener("beforeinstallprompt", (e) => {
      if (standalone()) return; /* 已安装过 */
      e.preventDefault();
      evt = e;
    });
    btn.addEventListener("click", async () => {
      if (evt) {
        evt.prompt();
        const choice = await evt.userChoice.catch(() => null);
        evt = null;
        if (choice && choice.outcome === "accepted") { btn.hidden = true; toast("已添加到桌面 🎉", "ok"); }
        return;
      }
      const ua = navigator.userAgent;
      if (/MicroMessenger/i.test(ua)) toast("微信内请点右上角 ··· → 在浏览器打开，再试一次", "info", 5000);
      else if (/iPhone|iPad|iPod/i.test(ua)) toast("请点 Safari 底部「分享」按钮 → 添加到主屏幕", "info", 5000);
      else toast("请用浏览器菜单中的「添加到主屏幕 / 安装应用」", "info", 5000);
    });
    window.addEventListener("appinstalled", () => { btn.hidden = true; });
  }

  /* ---------- 会动的背景：页面都起来了再去取（约 300 KB），取到了就淡入、盖在静态图上面 ----------
     取不到、这台设备不认这种图、或者系统设了“减少动态效果”：什么都不变，还是底下那张静态图 */
  function setupAnimBg() {
    const el = $("a-bg-anim"), screen = $("a-screen");
    if (!el || !screen || el.getAttribute("src")) return;
    try { if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return; } catch (e) { /* 查不到就照常 */ }
    const go = () => {
      el.addEventListener("load", () => { if (el.naturalWidth > 0) screen.classList.add("is-anim"); }, { once: true });
      el.addEventListener("error", () => { el.style.display = "none"; }, { once: true });
      el.src = "test-media/audio-bg-anim.webp?v=2";   /* 2027-01-02 换了这版（和测试页 /next/ 同一张）：换个号，离线缓存里存过的旧版不会被拿出来 */
    };
    /* 等 load 之后再过 0.8 秒：先让页面、列表、音频预加载起步 */
    if (document.readyState === "complete") setTimeout(go, 800);
    else window.addEventListener("load", () => setTimeout(go, 800), { once: true });
  }

  /* ---------- 离线缓存：和播放页共用同一个 Service Worker ---------- */
  function setupServiceWorker() {
    if (!("serviceWorker" in navigator) || !/^https?:$/.test(location.protocol)) return;
    const sw = navigator.serviceWorker;
    const had = !!sw.controller; /* 之前来过：已经有缓存程序管着这个页面 */
    window.addEventListener("load", () => {
      sw.register("sw.js")
        .then((reg) => { reg.update().catch(() => {}); }) /* 每次打开都主动查一次更新 */
        .catch(() => {});
    });
    let reloaded = false, pending = false;
    /* 缓存程序换成了新版本：没在放就重新加载一次（用上新页面）；正在放就等暂停了再刷新 */
    sw.addEventListener("controllerchange", () => {
      if (!had || reloaded || !sw.controller) return;
      if (audio.paused && !wantPlay) { reloaded = true; location.reload(); } else pending = true;
    });
    audio.addEventListener("pause", () => { if (pending) { pending = false; location.reload(); } });
  }

  /* ---------- 屏幕常亮：进了这一页就尽量让屏幕一直亮着（手机浏览器支持的话，和播放页一个做法） ----------
     退到后台系统会自动放开；回到前台、点了屏幕、按了播放，再重新开。浏览器不支持、或者系统不让（比如省电模式）：什么都不变 */
  let wakeLock = null, wakeNote = "";
  async function requestWakeLock() {
    try {
      if (!("wakeLock" in navigator)) { wakeNote = "unsupported"; return; }
      if (document.visibilityState !== "visible" || (wakeLock && !wakeLock.released)) return;
      wakeLock = await navigator.wakeLock.request("screen");
      wakeNote = "held";
      wakeLock.addEventListener("release", () => { wakeLock = null; });
    } catch (e) {
      wakeLock = null;
      wakeNote = (e && e.name) || "error";
    }
  }

  /* ---------- 右上角的“⟳ 更新”键：当场换成本站最新的这一页 ----------
     离线缓存的规矩是“先给缓存里的旧版、后台才悄悄更新”，所以每次改完，打开过的手机要第二次打开才是新版。
     点这个键：把这一页自己的几个文件从线上重新取一遍、换掉手机里存的旧版，再重新加载，一次就是新版；
     没联网、网络太慢：提示一句，页面照旧 */
  const UPDATE_FILES = ["audio.html", "audio.json", "css/audio.css", "js/audio-store.js", "js/audio.js", "manifest-audio.json"];
  let updating = false;
  function withTimeout(p, ms) {
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error("timeout")), ms);
      p.then((v) => { clearTimeout(t); res(v); }, (e) => { clearTimeout(t); rej(e); });
    });
  }
  async function updateNow() {
    if (updating) return;
    updating = true;
    toast("正在更新…", "info", 12000);
    const stamp = Date.now();
    const url = (f) => new URL(f, location.href).href;
    try {
      /* 地址后面带一个数：离线缓存里没有这个地址的旧版，只能联网取最新的（顺便绕开浏览器自己的缓存） */
      const fresh = await withTimeout(Promise.all(UPDATE_FILES.map(async (f) => {
        const res = await fetch(url(f) + "?_=" + stamp, { cache: "reload" });
        if (!res.ok) throw new Error(f + " " + res.status);
        return [f, res];
      })), 12000);
      if (window.caches) {
        /* 换掉离线缓存里的旧版：找存着这一页的那个缓存 */
        let cache = null;
        for (const k of await caches.keys()) { const c = await caches.open(k); if (await c.match(url("audio.html"))) { cache = c; break; } }
        if (cache) {
          for (const it of fresh) await cache.put(url(it[0]), it[1]);
          /* 刚才带数的那些地址，缓存程序也各存了一份：清掉 */
          for (const f of UPDATE_FILES) await cache.delete(url(f) + "?_=" + stamp);
        }
      }
      saveState();                                /* 正在放着：记下位置，重新加载之后停在那里 */
      location.reload();
    } catch (e) {
      toast(navigator.onLine ? "网络太慢，没更新成；等一会儿再点一次" : "现在没联网，更新不了；联网后再点", "error", 3500);
    } finally {
      updating = false;
    }
  }

  /* ---------- 事件 ---------- */
  function wire() {
    $("a-play").addEventListener("click", toggle);
    $("a-prev").addEventListener("click", prev);
    $("a-next").addEventListener("click", next);
    $("a-screen").addEventListener("click", toggle);
    $("a-screen").addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } });
    $("a-loop").addEventListener("click", () => { state.loop = LOOP_NEXT[state.loop] || "list"; applyLoop(); saveState(); toast(LOOP_TIP[state.loop], "info", 2200); });
    $("a-list-toggle").addEventListener("click", () => { state.col = !state.col; applyCol(); saveState(); });
    const rb = $("refresh-btn");
    if (rb) rb.addEventListener("click", updateNow);   /* 旧版页面上没有这个键：那就没有 */
    seek.addEventListener("input", () => {
      seeking = true;
      const p = +seek.value / 1000;
      seek.style.setProperty("--p", (p * 100).toFixed(2) + "%");
      $("a-cur").textContent = fmt(duration() * p);
    });
    seek.addEventListener("change", () => { seekTo(duration() * (+seek.value / 1000)); seeking = false; updateSeek(); });

    audio.addEventListener("play", () => { wantPlay = true; state.seen = true; $("a-play").classList.remove("is-pulse"); });
    audio.addEventListener("playing", () => { failing = false; netFails = 0; setPill("播放中", false); renderPlay(false); });
    audio.addEventListener("pause", () => {
      if (failing) return;                 /* 放不出来时浏览器自己补发的“暂停”：不算，重试还在继续 */
      if (audio.ended) {                                                 /* 放到一个文件的末尾了：接下一段、换下一首、还是停下，都由 ended 那边决定，这里不算暂停 */
        if (curSeg >= tracks[cur].segs.length - 1 && state.loop === "once") onEnded();   /* 只播放一次、整首放到头了：显示“播完了”（有的浏览器先报暂停、后报放完） */
        return;
      }
      wantPlay = false; setPill("已暂停", false); renderPlay(true); saveState(); if (store.wake) store.wake();
    });
    audio.addEventListener("waiting", () => { if (wantPlay) setPill("加载中…", true); });
    audio.addEventListener("timeupdate", () => {
      updateSeek();
      const t = Date.now();
      if (t - lastSave > 10000) { lastSave = t; saveState(); pushPosition(); }
      maybePrepareNext();
    });
    audio.addEventListener("durationchange", rememberDur);
    audio.addEventListener("loadedmetadata", () => { rememberDur(); updateSeek(); });
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("error", onError);

    document.addEventListener("keydown", (e) => {
      const tag = e.target && e.target.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "BUTTON" || e.target.isContentEditable) return;
      if (e.key === " " || e.key === "k") { e.preventDefault(); toggle(); }
      else if (e.key === "ArrowRight") { e.preventDefault(); seekBy(10); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); seekBy(-10); }
    });
    const save = () => saveState();
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") save(); });
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") requestWakeLock(); });
    document.addEventListener("pointerdown", () => requestWakeLock(), true);   /* 有的浏览器要人点过一下才给开 */
    window.addEventListener("pagehide", save);
  }

  /* ---------- 启动 ---------- */
  (async () => {
    if (!store) { toast("页面没加载完整，请刷新一次", "error", 8000); return; }
    wire();
    setupVolume();
    setupMediaSession();
    setupInstall();
    setupServiceWorker();
    setupAnimBg();
    requestWakeLock();
    applyLoop();
    applyCol();
    renderPlay(true);
    renderClock();
    setInterval(renderClock, 1000);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") renderClock(); });
    await loadList();
    renderList();
    store.onStatus(renderStore);
    store.init(tracks.reduce((a, tr) => a.concat(tr.segs), []), probe);   /* 预存按文件算：每个文件各存各的 */
    let i = Number.isInteger(state.i) && state.i >= 0 && state.i < tracks.length ? state.i : 0;
    let pos = +state.pos || 0;
    if (Number.isInteger(state.i) && state.i >= tracks.length) {
      /* 以前记的那一首现在没有了（最长的那首从“上、下两条”并回了一条）：放并回来的那一首、位置接着；别的情况从第一首来 */
      if (state.i === 6 && tracks.length === 6 && tracks[5].segs.length === 2) { i = 5; pos += segDur(tracks[5], 0); }
      else { i = 0; pos = 0; }
    }
    /* 以前放过：接着上次的位置放（浏览器不让自动出声，就停在那里等点 ▶）；第一次来、或者只是打开过没放过：停在第一首等用户点 */
    load(i, pos, state.seen);
  })();

  /* 测试和排查用 */
  window.__audio = {
    get cur() { return cur; }, get local() { return usingLocal; },
    wake: () => (wakeLock ? "held" : (wakeNote || "none")),
    state: () => ({ cur, seg: curSeg, nseg: cur >= 0 && tracks[cur] ? tracks[cur].segs.length : 0, g: segStart + (audio.currentTime || 0), gd: duration(),
                    local: usingLocal, paused: audio.paused, ended: audio.ended, t: audio.currentTime, d: audio.duration, rs: audio.readyState, err: audio.error ? audio.error.code : 0,
                    wantPlay, netFails, failing, seen: state.seen, loop: state.loop, preload: audio.preload, ns: audio.networkState, src: (audio.currentSrc || "").slice(0, 40), pill: $("a-pill").hidden ? "" : $("a-pill").textContent }),
    store: () => (store ? store.debug() : null),
    /* 测试用：跳到第 t 秒 */
    seek: (t) => seekTo(t),
    /* 测试用：某一天（年、月、日）的农历 */
    lunar: (y, m, d) => lunarOf(new Date(y, m - 1, d)),
    /* 测试用：会动的背景（取了没有、显示出来没有、图多大） */
    anim: () => { const e = $("a-bg-anim"); return { src: !!e.getAttribute("src"), on: $("a-screen").classList.contains("is-anim"), w: e.naturalWidth, h: e.naturalHeight, shown: getComputedStyle(e).display !== "none" }; },
  };
})();

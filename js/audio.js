/* ==========================================================
   个人音频播放器
   ------------------------------------------------------------
   页面只有四样东西：播放屏（晚课D 的那张金色背景图）、曲名和进度、播放键、播放列表。
   页面顶上和播放页一样是标题、时钟、日期；背景图里有日期牌子的话（样式里没加 no-plate），牌子上的年、月、日、星期、农历按当天实时显示（农历换算数据在下面）。
   想听哪首点哪首；一首放完自动接下一首（列表循环），播放方式还可以切成单曲循环（放完从头再放）或只播放一次（放完就停）；
   记住上次放到哪里，下次打开接着放；锁屏和通知栏上也能控制（手机浏览器支持时）。
   存到手机的音频直接从手机里放（见 js/audio-store.js），没存好的在线播放。
   播放列表在 audio.json 里。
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
    { name: "滕师兄在线直播共修72秒32遍（上）", file: "audio/06a.mp3" },
    { name: "滕师兄在线直播共修72秒32遍（下）", file: "audio/06b.mp3" },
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
  let tracks = [];                  /* [{name, file, key, size, dur}] */
  let durs = readJson(DUR_KEY, {}); /* 放过一次之后量到的真实时长（秒），按文件记 */
  let cur = -1;                     /* 当前是第几首 */
  let usingLocal = false;           /* 当前这首是从手机里的副本放的 */
  let curUrl = "";                  /* 当前用的副本地址（在线播放时为空） */
  let nextInfo = null;              /* 提前备好的下一首副本 {key, url} */
  let nextPrepared = -1;            /* 已经为第几首备过“下一首” */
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
    const pos = cur >= 0 && isFinite(audio.currentTime) ? audio.currentTime : state.pos;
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
      .map((t) => ({ name: String(t.name), file: String(t.file), key: keyOf(t.file), size: +t.size || 0, dur: +t.dur || 0 }));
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
  function renderDurations() {
    tracks.forEach((tr, i) => {
      const el = $("a-d-" + i);
      if (el) el.textContent = durs[tr.file] || tr.dur ? fmt(durs[tr.file] || tr.dur) : "–:––";
    });
  }
  function duration() {
    if (isFinite(audio.duration) && audio.duration > 0) return audio.duration;
    const tr = tracks[cur];
    return tr ? (durs[tr.file] || tr.dur || 0) : 0;
  }
  function rememberDur() {
    const tr = tracks[cur];
    const d = audio.duration;
    if (!tr || !isFinite(d) || d <= 0 || Math.abs((durs[tr.file] || 0) - d) < 0.5) return;
    durs[tr.file] = Math.round(d * 100) / 100;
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

  /* ---------- 换一首（pos = 从哪里开始；autoplay = 马上放） ---------- */
  function applyPosLater() {
    const tok = loadToken;
    const apply = () => {
      if (tok !== loadToken) return;
      const p = wantPos;
      wantPos = 0;
      const d = duration();
      if (p > 0 && (!d || p < d - 2)) { try { audio.currentTime = p; } catch (e) { /* 还没准备好：从头放 */ } }
    };
    if (audio.readyState >= 1) apply(); else audio.addEventListener("loadedmetadata", apply, { once: true });
  }
  async function load(i, pos, autoplay) {
    if (!tracks.length) return;
    if (i < 0) i = tracks.length - 1;
    if (i >= tracks.length) i = 0;
    cur = i;
    const tr = tracks[cur];
    if (store.wake) store.wake();                            /* 换歌了：上一首如果还等着存，现在可以存了 */
    const tok = ++loadToken;
    wantPos = Math.max(0, +pos || 0);
    netFails = 0;
    failing = false;
    clearTimeout(retryTimer);
    retryTimer = 0;
    seeking = false;
    /* 先等一下“手机里有没有存好的副本”这个答案（最多 2.5 秒） */
    let url = "", local = false;
    if (nextInfo && nextInfo.key === tr.key) {
      url = nextInfo.url; nextInfo = null; local = true;      /* 已经提前备好的下一首 */
    } else {
      await store.whenReady();                                 /* 先等“手机里有没有存好的副本”这个答案（最多 2.5 秒） */
      if (tok !== loadToken) return;
      const b = await store.blob(tr.key);
      if (tok !== loadToken) return;                           /* 期间又换了别的：这次作罢 */
      releaseNext();
      releaseCur();
      if (b) { url = URL.createObjectURL(b); local = true; } else url = netUrl(tr.file);
    }
    curUrl = local ? url : "";
    usingLocal = local;
    audio.src = url;
    audio.load();
    applyPosLater();
    renderCur();
    updateSeek();
    setMediaSession();
    if (autoplay) play(); else { wantPlay = false; renderPlay(true); }
  }
  function play() {
    if (cur < 0) return;
    const tr = tracks[cur];
    /* 没放出来过（“连不上”）：播放位置回到上次要放的地方（出错后播放器自己的位置已经清零了） */
    const pos = audio.error ? (wantPos || state.pos || 0) : (audio.currentTime || 0);
    /* 这一首是联网放的、现在停着，而它已经存到手机里了：换成手机里的副本，从停下的地方接着放（后面就不走流量了） */
    if (tr && !usingLocal && !nextInfo && audio.paused && store.has(tr.key)) { load(cur, pos, true); return; }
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
  function seekTo(t) {
    const d = duration();
    if (d) t = Math.min(Math.max(0, d - 0.2), t);
    try { audio.currentTime = t; } catch (e) { /* 还没准备好 */ }
    updateSeek();
    pushPosition();
  }
  const seekBy = (sec) => seekTo((audio.currentTime || 0) + sec);
  function nextIndex() { return cur + 1 < tracks.length ? cur + 1 : 0; }
  function prev() {
    if ((audio.currentTime || 0) > 3) seekTo(0); else load(cur - 1, 0, wantPlay || !audio.paused);
  }
  const next = () => load(cur + 1, 0, wantPlay || !audio.paused);

  /* 快放完时把下一首的副本先备好，换歌时不用等 */
  function maybePrepareNext() {
    const d = duration();
    if (cur < 0 || nextPrepared === cur || !d || audio.currentTime < d - 12) return;
    nextPrepared = cur;
    const tr = tracks[nextIndex()];
    if (!tr || !store.has(tr.key)) return;
    const from = cur;
    store.blob(tr.key).then((b) => {
      if (!b || cur !== from) return;                          /* 期间换歌了：这份不用了 */
      releaseNext();
      nextInfo = { key: tr.key, url: URL.createObjectURL(b) };
    }).catch(() => {});
  }

  function onEnded() {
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
    const tr = tracks[cur];
    const pos = isFinite(audio.currentTime) && audio.currentTime > 0 ? audio.currentTime : (wantPos || state.pos || 0);
    if (usingLocal) {
      /* 手机里的副本有问题：删掉重存，这一首改走网络，接着刚才的位置放 */
      store.markBad(tr.key);
      usingLocal = false;
      releaseCur();
      failing = true;
      clearTimeout(retryTimer);
      wantPos = pos;
      audio.src = netUrl(tr.file);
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
        if (cur < 0 || tracks[cur] !== tr) return;            /* 期间换歌了：这次作罢 */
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
    const p = d > 0 ? Math.min(1, (audio.currentTime || 0) / d) : 0;
    if (!seeking) {
      seek.value = String(Math.round(p * 1000));
      seek.style.setProperty("--p", (p * 100).toFixed(2) + "%");
      $("a-cur").textContent = fmt(audio.currentTime || 0);
    }
    $("a-dur").textContent = d > 0 ? fmt(d) : "–:––";
  }

  /* ---------- 预加载的状态：和播放页一样，页面最下面一行小字 ---------- */
  function renderStore(s) {
    const el = $("a-offline-hint");
    if (!el || !tracks.length || !s.total) return;
    $("a-list-sub").textContent = tracks.length + " 首";
    let t = "";
    if (s.ok) {
      const b = s.blocker;
      if (b === "space") t = "手机存储空间不足，音频只加载了 " + s.done + "/" + s.total + " 首";
      else if (b === "saver") t = "系统开着省流量模式，音频暂不预加载（已加载 " + s.done + "/" + s.total + " 首）";
      else if (b !== "noplay" && b !== "unsupported" && b !== "paused") {
        if (s.done >= s.total) t = "音频预加载完毕";
        else t = "音频预加载中：" + s.done + "/" + s.total + " 首（" + mb(s.bytes) + " MB）";   /* MB 数连存到一半的也算，才会一直往前走 */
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
    return { playing: !audio.paused && !audio.ended, paused: audio.paused, local: usingLocal, ahead, cur: cur >= 0 ? tracks[cur].file : "" };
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
    try { navigator.mediaSession.setPositionState({ duration: d, playbackRate: audio.playbackRate || 1, position: Math.min(audio.currentTime || 0, d) }); } catch (e) { /* 忽略 */ }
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
      el.src = "test-media/audio-bg-anim.webp";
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

  /* ---------- 事件 ---------- */
  function wire() {
    $("a-play").addEventListener("click", toggle);
    $("a-prev").addEventListener("click", prev);
    $("a-next").addEventListener("click", next);
    $("a-screen").addEventListener("click", toggle);
    $("a-screen").addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } });
    $("a-loop").addEventListener("click", () => { state.loop = LOOP_NEXT[state.loop] || "list"; applyLoop(); saveState(); toast(LOOP_TIP[state.loop], "info", 2200); });
    $("a-list-toggle").addEventListener("click", () => { state.col = !state.col; applyCol(); saveState(); });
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
      if (audio.ended && state.loop === "once") { onEnded(); return; }   /* 只播放一次、放到头了：显示“播完了”（有的浏览器先报暂停、后报放完） */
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
    applyLoop();
    applyCol();
    renderPlay(true);
    renderClock();
    setInterval(renderClock, 1000);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") renderClock(); });
    await loadList();
    renderList();
    store.onStatus(renderStore);
    store.init(tracks, probe);
    const i = Number.isInteger(state.i) && state.i >= 0 && state.i < tracks.length ? state.i : 0;
    /* 以前放过：接着上次的位置放（浏览器不让自动出声，就停在那里等点 ▶）；第一次来、或者只是打开过没放过：停在第一首等用户点 */
    load(i, state.pos, state.seen);
  })();

  /* 测试和排查用 */
  window.__audio = {
    get cur() { return cur; }, get local() { return usingLocal; },
    state: () => ({ cur, local: usingLocal, paused: audio.paused, ended: audio.ended, t: audio.currentTime, d: audio.duration, rs: audio.readyState, err: audio.error ? audio.error.code : 0,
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

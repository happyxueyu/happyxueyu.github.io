/* ==========================================================
   新播放方式测试页（/next/）— 程序
   只用声音文件；画面全部由页面画：
     · 片头 / 回向 / 圣号 / 片尾：几张图（字本来就在图里）按时刻交叉淡入淡出
     · 正文那一段：音频页那张会动的图 + 网页写的字幕和数字，照“时间点 + 句子 + 数字”表对时
   不记人数、不上报、不预存、不自动刷新。
   ========================================================== */
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const store = {
    get(k, d) { try { const v = localStorage.getItem("next_" + k); return v === null ? d : v; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem("next_" + k, v); } catch (e) { /* 忽略 */ } },
  };
  const stage = $("stage"), wrap = $("stage-wrap"), bgA = $("bgA"), bgB = $("bgB");
  const sub = $("sub"), num = $("num"), ssub = $("ssub"), snum = $("snum"), carrier = $("carrier");
  const stEl = $("st"), seekEl = $("seek"), startBtn = $("start"), unmuteBtn = $("unmute");
  const V = "v4"; /* 清单、程序、样式、照片换了就改它（手机上好取新的）。v2：2027-01-02 回向 5 张换成荷花实景图、最后一页的莲花换成图标上的花；v3：2027-01-02 回向 8 张的字全部改成直接写的（白边加粗、大小和间隔照原视频）；v4：2027-01-02 回向第 3、4 张换成用户新发的两张 */

  const SESSIONS = {
    am: { name: "早课", cues: "cues/am.json", mp4: "am.mp4", m4a: "" },
    pm: { name: "晚课", cues: "cues/pm.json", mp4: "pm.mp4", m4a: "pm.m4a" },
  };
  const MAIN_BG = "img/main-bg.jpg";       /* 正文背景：音频页那张宽图本身（test-media/audio-bg.jpg 同一份文件拷过来：横向拉宽的菩萨、云海、顶上的字）；地址带号 ?v5（v5：2027-01-02 右下角原来放二维码的那一块（fix_qr3.py）、左下角原来放数字的那一块（fix_left2.py）都和周围的云海融在一起了） */
  const MAIN_ANIM = "img/main-anim.webp";  /* …上面盖的那层会动的：菩萨和云海一个像素不动，光的变化取原动图每一帧的（一亮一暗、顶上不截断、字和像不闪），见 make_anim_bg5.py；地址带号 ?v6（v6：光和原来那版一样、底子换成修过的静态图，make_anim_bg7.py；中间试过一版把光往两边延出去的，用户不要）。都放在 next/img 里好一起传到腾讯云 */
  /* ---------- 文件来源（声音、图片、对时清单）：腾讯云的存储在前（国内快），GitHub（本站）在后兜底，和正式播放页一个做法 ----------
     · 腾讯云上一个文件取不到、或者声音文件 25 秒读不到头 → 这台设备半小时内直接用 GitHub（记在本机 next_cosBadAt）。
     · 苹果设备（iPhone / iPad）只用 GitHub：苹果浏览器把腾讯云默认地址的视频当成下载，正式页也是这样处理的。
     · 网址后面 ?line=gh / ?line=cos 指定只用哪一条；?cos=<地址> 换一个外部存储的根地址（测试用）。 */
  const q0 = new URLSearchParams(location.search);
  const COS_BASE = (q0.get("cos") || "https://jjq-toolbox-video-1577125717.cos.ap-guangzhou.myqcloud.com/next/").replace(/\/?$/, "/");
  const APPLE = /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const COS_WAIT = 25000;   /* 腾讯云读不到头信息最多等这么久（国内线路，再等就是不通） */
  let line = 0;             /* 0 = 腾讯云，1 = GitHub */
  if (q0.get("line") === "gh") line = 1;
  else if (q0.get("line") === "cos") line = 0;
  else if (APPLE) line = 1;
  else line = Date.now() - (parseFloat(store.get("cosBadAt", "0")) || 0) < 30 * 60 * 1000 ? 1 : 0;
  const url = (rel) => (line === 0 ? COS_BASE + rel : rel);   /* rel：相对本页的地址，如 "pm.mp4?v1"、"img/h1.jpg?v1" */
  function cosFailed() {    /* 腾讯云这条路走不通：换成 GitHub（返回有没有换）。以后这一页里所有地址都跟着换 */
    if (line !== 0) return false;
    line = 1;
    store.set("cosBadAt", String(Date.now()));
    return true;
  }
  const FONTS = { noto: "NotoBlack", notobold: "NotoBold" };
  /* 字的样子：orig = 和视频一模一样（从视频里抠出来的透明图，39 句一张、1 ~ 98 的数字一张）；其余 = 用字体写 */
  const MODES = ["orig", "noto", "notobold"];
  let SPR = null, webp = false;

  let cur = null;              /* 现在这一场：{ id, name, cues, lines, w, scenes, main, dur } */
  let ci = -1, si = -1;        /* 现在是第几条（下标）、第几张背景（下标） */
  let shownSi = -2, shownNum = -1, numT = 0;
  let layers = [bgA, bgB], front = 0;
  let playing = false, raf = 0, primed = false, wakeLock = null, autoStarted = false;
  let autoId = "", autoTimer = 0;
  let lastSt = 0, seeking = false, lastTop = 0;
  let carrierType = store.get("carrier", "mp4");
  let fontId = MODES.indexOf(store.get("font", "")) >= 0 ? store.get("font", "") : "orig";
  for (const el of [sub, num]) { el.o = el.querySelector(".o"); el.f = el.querySelector(".f"); }

  const fmt = (t) => { t = Math.max(0, Math.floor(t || 0)); return Math.floor(t / 60) + ":" + ("0" + (t % 60)).slice(-2); };
  const status = (s) => { if (stEl.textContent !== s) stEl.textContent = s; };

  /* ---------- 舞台：16:9 摆满中间那块；--s = 舞台高度 ÷ 480 ---------- */
  function fitStage() {
    const W = wrap.clientWidth, H = wrap.clientHeight;
    let w = W, h = Math.round(W * 9 / 16);
    if (h > H) { h = H; w = Math.round(H * 16 / 9); }
    stage.style.width = w + "px";
    stage.style.height = h + "px";
  }
  new ResizeObserver(() => { stage.style.setProperty("--s", (stage.clientHeight / 480).toFixed(4)); }).observe(stage);
  window.addEventListener("resize", fitStage);
  window.addEventListener("orientationchange", () => setTimeout(fitStage, 300));
  fitStage();

  /* ---------- 字：底下字幕、左下角数字（蓝字白边，白边在外圈：后面垫一层描白的同样的字） ---------- */
  function setText(el, text, targetW) {
    if (el._t === text) return;
    el._t = text;
    if (!text) { el.classList.remove("on"); return; }
    const html = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/•/g, "<i>•</i>");
    el.o.innerHTML = html;
    el.f.innerHTML = html;
    el.classList.add("on");
    /* 宽度照视频里这一句的宽度拉（视频里每一句多宽是量出来的） */
    const nat = el.f.offsetWidth;
    const k = targetW && nat > 0 ? targetW / nat : 1;
    el.style.setProperty("--k", (k < 0.7 ? 0.7 : k > 1.4 ? 1.4 : k).toFixed(3));
  }
  function invalidateText() { sub._t = null; num._t = null; }
  function setFont(id) {
    if (MODES.indexOf(id) < 0) return;
    fontId = id;
    if (FONTS[id]) stage.style.setProperty("--font", '"' + FONTS[id] + '"');
    stage.classList.toggle("orig", id === "orig");
    document.querySelectorAll("[data-font]").forEach((b) => b.classList.toggle("on", b.getAttribute("data-font") === id));
    store.set("font", id);
    invalidateText();
    if (SPR) { ssub._k = null; snum._k = null; }
  }
  /* ---------- 和视频一样的字：透明小图摆在视频里原来的位置 ---------- */
  function webpOk() {
    try { const c = document.createElement("canvas"); return c.toDataURL("image/webp", 0.5).indexOf("data:image/webp") === 0; } catch (e) { return false; }
  }
  function setSprite(el, sheet, idx, op) {
    if (idx < 0 || !sheet) { el.hidden = true; el._k = null; return; }
    if (el._k !== idx) {
      el._k = idx;
      const it = sheet.items[idx];
      const c = (v) => "calc(%d * var(--s) * 1px)".replace("%d", v);
      el.style.left = c(it.x);
      el.style.top = c(it.y);
      el.style.width = c(it.w);
      el.style.height = c(it.h);
      el.style.backgroundImage = 'url("' + url("img/" + sheet.img + (webp ? ".webp" : ".png") + "?" + V) + '")';
      el.style.backgroundSize = c(sheet.W) + " " + c(sheet.H);
      el.style.backgroundPosition = c(-it.sx) + " " + c(-it.sy);
      el.hidden = false;
    }
    el.style.opacity = op;
  }

  /* ---------- 背景：两张交叉淡入淡出 ---------- */
  function applyScene(el, sc, force) {
    if (!force && el._k === sc.img) return;
    el._k = sc.img;
    el.innerHTML = "";
    if (sc.img === "main") {
      el.className = "bg main";
      el.style.backgroundImage = "url(" + url(MAIN_BG + "?v5") + ")";
      const a = document.createElement("img");
      a.className = "anim";
      a.alt = "";
      a.addEventListener("load", () => { if (a.naturalWidth > 0) a.classList.add("on"); }, { once: true });
      a.src = url(MAIN_ANIM + "?v6");
      el.appendChild(a);
    } else {
      el.className = "bg" + (sc.img.indexOf("sky-") === 0 ? " kb" : "");
      el.style.backgroundImage = 'url("' + url("img/" + sc.img + "?" + V) + '")';
    }
  }
  /* 换了线路（腾讯云 → GitHub）以后，已经在画面上的背景和字的小图按新地址重新摆一遍 */
  function refreshImgs() {
    shownSi = -2; ssub._k = null; snum._k = null;
    if (cur) render(carrier.currentTime || 0);
  }
  /* 预读一张图；腾讯云上取不到就换成 GitHub 再取（顺带把这一页里的地址都换过来） */
  function loadImg(rel) {
    const im = new Image();
    if (line === 0) im.onerror = () => { if (cosFailed()) { im.onerror = null; im.src = rel; refreshImgs(); } };
    im.src = url(rel);
    return im;
  }
  function renderScene(t) {
    const sc = cur.scenes[si];
    if (si !== shownSi) {
      front = 1 - front;
      applyScene(layers[front], sc, true);
      applyScene(layers[1 - front], si >= 1 ? cur.scenes[si - 1] : sc, true);
      shownSi = si;
    }
    const f = layers[front], b = layers[1 - front];
    f.style.zIndex = 2;
    b.style.zIndex = 1;
    f.style.opacity = sc.fade > 0 ? Math.min(1, Math.max(0, (t - sc.t) / sc.fade)) : 1;
    b.style.opacity = 1;
  }

  /* ---------- 对时：按这一刻的时间找该显示哪一句、哪张背景 ---------- */
  function render(t) {
    if (!cur) return;
    const cues = cur.cues, scenes = cur.scenes;
    while (ci + 1 < cues.length && cues[ci + 1][0] <= t) ci += 1;
    while (ci >= 0 && cues[ci][0] > t) ci -= 1;
    while (si + 1 < scenes.length && scenes[si + 1].t <= t) si += 1;
    while (si >= 0 && scenes[si].t > t) si -= 1;
    const cue = ci >= 0 ? cues[ci] : null;
    const s = stage.clientHeight / 480;
    /* 数字：每一遍第一句出现时换数字，新数字在 1 秒里慢慢变实（视频里就是这样） */
    const n = cue ? cue[1] : 0;
    if (n !== shownNum) {
      /* 从这一句往回找到这一遍的第一句：数字是从那一下开始淡入的（中途进来、往回拖都对） */
      shownNum = n;
      let j = ci;
      while (j > 0 && cues[j - 1][1] === n && cues[j - 1][2] >= 0) j -= 1;
      numT = j >= 0 ? cues[j][0] : 0;
    }
    /* 正文结束时画面淡到回向那张照片上，字跟着一起淡掉；正文开始之前没有字 */
    const m0 = cur.main[0], m1 = cur.main[1];
    let top = t >= m0 && t < m1 ? 1 : 0;
    if (t >= m1) {
      const nx = scenes[si - 1] && scenes[si - 1].img === "main" ? scenes[si] : null;
      top = nx && nx.fade > 0 ? Math.max(0, 1 - (t - nx.t) / nx.fade) : 0;
    }
    const op = n > 0 ? Math.min(1, Math.max(0, (t - numT) / 1.0)) : 0;
    lastTop = top;
    if (fontId === "orig") {
      setSprite(ssub, SPR ? SPR.lines : null, cue && cue[2] >= 0 && top > 0 ? cue[2] : -1, top);
      setSprite(snum, SPR ? SPR.nums : null, n > 0 && top > 0 ? n - 1 : -1, op * top);
      setText(sub, "", 0);
      setText(num, "", 0);
    } else {
      ssub.hidden = true; snum.hidden = true; ssub._k = null; snum._k = null;
      if (cue && cue[2] >= 0) {
        setText(sub, cur.lines[cue[2]], (cur.w[cue[2]] + 6) * s);
        setText(num, String(cue[1]), 0);
      } else {
        setText(sub, "", 0);
        setText(num, "", 0);
      }
      num.style.opacity = op * top;
      sub.style.opacity = top;
    }
    renderScene(t);
  }

  function loop() {
    if (!playing) return;
    const t = carrier.currentTime || 0;
    render(t);
    if (!seeking) seekEl.value = t;
    const now = Date.now();
    if (now - lastSt > 250) {
      lastSt = now;
      const cue = ci >= 0 ? cur.cues[ci] : null;
      status(cur.name + (autoStarted ? "（模拟到点自动开播）" : "") + " · " + (cue && cue[2] >= 0 ? "第 " + cue[1] + " 遍 · " : "") + fmt(t) + " / " + fmt(cur.dur) +
             (carrier.muted ? " · 静音" : "") + (carrier.paused ? " · 已暂停" : ""));
    }
    raf = requestAnimationFrame(loop);
  }

  /* ---------- 播放控制 ---------- */
  function carrierUrl() {
    const s = SESSIONS[cur.id];
    return url((carrierType === "m4a" && s.m4a) ? s.m4a + "?" + V : s.mp4 + "?" + V);
  }
  function loaded(el, ev, ms) {
    return new Promise((res) => {
      const done = () => { el.removeEventListener(ev, done); clearTimeout(tm); res(); };
      const tm = setTimeout(done, ms || 20000);
      el.addEventListener(ev, done);
    });
  }
  /* 声音文件开头的索引有 1 MB 左右（6 万多个声音帧每个记一笔），要整个读完才能播；网络慢的时候（GitHub Pages 慢的时候每秒只有几 KB）
     要等好一阵，所以最多等 LOAD_MS，等的时候每 5 秒把“已经等了几秒”写出来。读不出来（出错）就不等了。 */
  const LOAD_MS = 300000;
  let loadSeq = 0;   /* 每装一次声音文件加一；按了停止、或者又按了另一个播放，等着的那一遍发现编号变了就作废 */
  function waitMeta(seq, ms) {
    const t0 = Date.now();
    status("声音文件读取中…（网络慢的时候要多等一会儿）");
    const tm = setInterval(() => { if (seq !== loadSeq) { clearInterval(tm); return; } if (carrier.readyState < 1) status("声音文件读取中…已经等了 " + Math.round((Date.now() - t0) / 1000) + " 秒"); }, 5000);
    const end = () => clearInterval(tm);
    return Promise.race([loaded(carrier, "loadedmetadata", ms || LOAD_MS), loaded(carrier, "error", ms || LOAD_MS)]).then(end, end);
  }
  async function loadSession(id, seq) {
    const s = SESSIONS[id];
    const data = await fetchJson(s.cues + "?" + V);
    if (seq !== undefined && seq !== loadSeq) return false;   /* 等清单的时候按了停止、或者按了另一场：这一遍作废 */
    cur = { id, name: s.name, cues: data.cues, lines: data.lines, w: data.w, scenes: data.scenes, main: data.main, dur: data.duration };
    ci = -1; si = -1; shownSi = -2; shownNum = -1;
    invalidateText();
    ssub._k = null; snum._k = null;
    if (!SPR) {
      try { SPR = await fetchJson("cues/sprites.json?" + V); } catch (e) { SPR = null; }
    }
    seekEl.max = Math.round(data.duration);
    seekEl.disabled = false;
    seekEl.value = 0;
    return true;
  }
  /* 取一份清单（json）：先按现在的线路取；腾讯云上取不到（没有这个文件、跨域不通、断网）就换成 GitHub 再取 */
  async function fetchJson(rel) {
    if (line === 0) {
      try {
        const r = await fetch(COS_BASE + rel, { cache: "no-cache" });
        if (!r.ok) throw new Error("HTTP " + r.status);
        return await r.json();
      } catch (e) { if (!cosFailed()) throw e; }
    }
    const r = await fetch(rel, { cache: "no-cache" });
    return await r.json();
  }
  /* 预读图片（每一张背景、字的小图）。放在声音文件的头信息读到以后再做：网络慢的时候先把带宽让给声音文件
     （2027-01-01 晚上量过：23 张图和声音文件一起取，声音文件 125 秒才读到头信息，头 60 秒几乎没动）。
     从 t 所在的那一张背景开始读（一进来跳到正文的话，正文那张先读） */
  function preloadImages(t) {
    if (!cur) return;
    const scenes = cur.scenes;
    let k = scenes.length - 1;
    while (k > 0 && scenes[k].t > t) k -= 1;
    for (let j = 0; j < scenes.length; j++) {
      const sc = scenes[(k + j) % scenes.length];
      if (sc.img === "main") { loadImg(MAIN_BG + "?v5"); loadImg(MAIN_ANIM + "?v6"); } else loadImg("img/" + sc.img + "?" + V);
      if (j === 0) { loadImg("img/lines." + (webp ? "webp" : "png") + "?" + V); loadImg("img/nums." + (webp ? "webp" : "png") + "?" + V); }
    }
  }
  async function tryPlay() {
    let refused = false;
    try { await carrier.play(); } catch (e) { refused = !!(e && e.name === "NotAllowedError"); }
    if (refused && !carrier.muted) {
      /* 浏览器不让有声自动播：先静音走起来，声音交给画面上的“开声音”按钮 */
      carrier.muted = true;
      unmuteBtn.hidden = false;
      try { await carrier.play(); } catch (e) { /* 静音也不让：给手动按钮 */ }
    }
    setTimeout(() => {
      if (playing && carrier.paused && carrier.src && startBtn.hidden) {
        startBtn.hidden = false;
        status("还没开播，可点画面上的按钮");
      }
    }, 12000);
  }
  async function requestWakeLock() {
    try {
      if ("wakeLock" in navigator) {
        wakeLock = await navigator.wakeLock.request("screen");
        wakeLock.addEventListener("release", () => { wakeLock = null; });
      }
    } catch (e) { wakeLock = null; }
  }
  async function start(id, seekTo) {
    const wasAuto = !!autoId;
    stop();
    autoStarted = wasAuto;
    const seq = ++loadSeq;   /* 这一次的编号：以后按了停止、或者按了另一场，编号就变了，这一遍作废 */
    status("正在装" + SESSIONS[id].name + "…");
    let got = false;
    try { got = await loadSession(id, seq); } catch (e) { if (seq === loadSeq) status("清单没取到：" + (e && e.message ? e.message : e)); return; }
    if (!got) return;
    carrier.muted = false;
    unmuteBtn.hidden = true;
    startBtn.hidden = true;
    carrier.src = carrierUrl();
    await waitMeta(seq, line === 0 ? COS_WAIT : LOAD_MS);
    if (seq !== loadSeq) return;   /* 等的时候按了停止、或者按了另一场：这一遍作废 */
    if (!carrier.src || !isFinite(carrier.duration)) {
      if (line === 0 && cosFailed()) return start(id, seekTo);   /* 腾讯云这条路不通（没有这个文件、连不上、25 秒读不到头）：换成 GitHub 再来一遍 */
      status("声音文件没装上（网络问题？）等一会儿再按一次播放"); return;
    }
    preloadImages(seekTo > 0 ? Math.min(seekTo, carrier.duration) : 0);
    if (seekTo > 0) { try { carrier.currentTime = Math.min(seekTo, Math.max(0, carrier.duration - 1)); } catch (e) { /* 忽略 */ } }
    playing = true;
    raf = requestAnimationFrame(loop);
    await tryPlay();
    if (playing && !carrier.paused) requestWakeLock();
    if (wasAuto) status(cur.name + "（模拟到点自动开播）");
  }
  function stop() {
    playing = false;
    autoId = "";
    loadSeq += 1;
    clearTimeout(autoTimer);
    cancelAnimationFrame(raf);
    try { carrier.pause(); } catch (e) { /* 忽略 */ }
    if (carrier.getAttribute("src")) { carrier.removeAttribute("src"); carrier.load(); }
    primed = false;
    carrier.muted = false;
    unmuteBtn.hidden = true;
    startBtn.hidden = true;
    if (wakeLock) { try { wakeLock.release(); } catch (e) { /* 忽略 */ } wakeLock = null; }
    for (const el of [bgA, bgB]) { el.style.opacity = 0; el._k = ""; el.innerHTML = ""; el.style.backgroundImage = ""; }
    for (const el of [sub, num]) { el._t = undefined; el.classList.remove("on"); el.style.opacity = ""; }
    for (const el of [ssub, snum]) { el.hidden = true; el._k = null; }
    seekEl.disabled = true;
    seekEl.value = 0;
    status("未播放");
  }
  function ensurePlaying() { carrier.play().catch(() => { startBtn.hidden = false; }); }

  /* ---------- 声音载体上的事件 ---------- */
  carrier.addEventListener("ended", () => {
    if (!playing) return;
    playing = false;
    cancelAnimationFrame(raf);
    status(cur.name + " 播完了");
    if (wakeLock) { try { wakeLock.release(); } catch (e) { /* 忽略 */ } wakeLock = null; }
  });
  carrier.addEventListener("error", () => {
    if (!playing) return;
    const err = carrier.error;
    status("声音文件出错（" + (err ? "代码 " + err.code : "未知") + "），点“停止”再试一次");
  });
  carrier.addEventListener("stalled", () => { if (playing) status("网络慢，正在缓冲…"); });
  carrier.addEventListener("waiting", () => { if (playing && !carrier.ended) status("缓冲中…"); });

  /* ---------- 点屏幕：授权 / 开声音 / 继续 ---------- */
  document.addEventListener("click", async (e) => {
    if (e.target.closest("button, input, label, a")) return;
    if (playing) {
      if (carrier.paused && !carrier.ended) ensurePlaying();
      return;
    }
    if (!primed && carrier.getAttribute("src")) {
      /* 第一次点：在这一次点击里让播放器出一下声再停（有的浏览器认这一次，之后到点就能自己有声播） */
      primed = true;
      try {
        await carrier.play();
        carrier.pause();
        try { carrier.currentTime = 0; } catch (err) { /* 忽略 */ }
        if (autoId) {
          status("已就绪，3 秒后自动开播…");
          clearTimeout(autoTimer);
          autoTimer = setTimeout(() => { if (!playing && autoId) start(autoId, 0); }, 3000);
        } else {
          status("已就绪");
        }
      } catch (err) { /* 浏览器不让：没什么可做的 */ }
    }
  });
  startBtn.addEventListener("click", () => { startBtn.hidden = true; carrier.muted = false; unmuteBtn.hidden = true; ensurePlaying(); });
  unmuteBtn.addEventListener("click", () => { carrier.muted = false; unmuteBtn.hidden = true; ensurePlaying(); });
  $("b-am").addEventListener("click", () => { autoId = ""; start("am", 0); });
  $("b-pm").addEventListener("click", () => { autoId = ""; start("pm", 0); });
  $("b-stop").addEventListener("click", stop);
  $("b-fs").addEventListener("click", async () => {
    try {
      await stage.requestFullscreen();
      try { await screen.orientation.lock("landscape"); } catch (e) { /* 不支持就算了 */ }
    } catch (e) {
      try { await document.documentElement.requestFullscreen(); } catch (e2) { /* 不支持全屏 */ }
    }
  });
  document.querySelectorAll("[data-font]").forEach((b) => b.addEventListener("click", () => setFont(b.getAttribute("data-font"))));
  document.querySelectorAll("input[name=carrier]").forEach((r) => {
    r.checked = r.value === carrierType;
    r.addEventListener("change", () => {
      carrierType = r.value;
      store.set("carrier", carrierType);
      if (playing) {
        const id = cur.id, t = carrier.currentTime;
        start(id, t);
      }
    });
  });
  let seekDrag = 0;
  seekEl.addEventListener("input", () => {
    seeking = true;
    clearTimeout(seekDrag);
    seekDrag = setTimeout(() => {
      seeking = false;
      if (playing) { try { carrier.currentTime = parseFloat(seekEl.value); } catch (e) { /* 忽略 */ } render(parseFloat(seekEl.value)); }
    }, 120);
  });
  /* 回到前台：接着播、重新亮着屏 */
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (playing && carrier.paused && !carrier.ended) ensurePlaying();
    if (playing && !wakeLock) requestWakeLock();
  });
  window.addEventListener("pageshow", (e) => { if (e.persisted && playing && carrier.paused && !carrier.ended) ensurePlaying(); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { invalidateText(); });

  /* ---------- 开门见山：?play=am&t=600  ?auto=pm  &font=noto  &carrier=m4a ---------- */
  const q = new URLSearchParams(location.search);
  if (q.get("font") && MODES.indexOf(q.get("font")) >= 0) fontId = q.get("font");
  webp = webpOk();
  if (q.get("carrier") === "m4a" || q.get("carrier") === "mp4") { carrierType = q.get("carrier"); store.set("carrier", carrierType); }
  setFont(fontId);
  document.querySelectorAll("input[name=carrier]").forEach((r) => { r.checked = r.value === carrierType; });
  const play = q.get("play"), auto = q.get("auto");
  if (play && SESSIONS[play]) start(play, parseFloat(q.get("t")) || 0);
  else if (auto && SESSIONS[auto]) {
    autoId = auto;
    const seq = ++loadSeq;
    (async () => {
      let got = false;
      try { got = await loadSession(auto, seq); } catch (e) { if (seq === loadSeq) status("清单没取到"); return; }
      if (!got) return;
      carrier.src = carrierUrl();
      await waitMeta(seq, line === 0 ? COS_WAIT : LOAD_MS);
      if (seq !== loadSeq) return;
      if (!carrier.src || !isFinite(carrier.duration)) {
        if (line === 0 && cosFailed()) { carrier.src = carrierUrl(); await waitMeta(seq, LOAD_MS); if (seq !== loadSeq) return; }
        if (!carrier.src || !isFinite(carrier.duration)) { status("声音文件没装上（网络问题？）刷新页面再试"); return; }
      }
      preloadImages(0);
      status("已装好" + cur.name + "：点一下屏幕授权，3 秒后自动开播（模拟到点）");
    })();
  }

  /* 给测试脚本看的 */
  window.__next = {
    get state() {
      return { playing, t: carrier.currentTime, paused: carrier.paused, muted: carrier.muted, src: carrier.currentSrc || carrier.src || "",
               dur: carrier.duration, id: cur ? cur.id : "", cue: ci >= 0 && cur ? cur.cues[ci] : null, si, font: fontId,
               sub: sub._t || "", num: num._t || "", subK: sub.style.getPropertyValue("--k"), status: stEl.textContent,
               ssub: ssub.hidden ? "" : ssub.style.left + "|" + ssub.style.backgroundPosition, snum: snum.hidden ? "" : snum.style.left + "|" + snum.style.opacity, webp,
               line: ci >= 0 && cur ? cur.cues[ci][2] : -2, n: ci >= 0 && cur ? cur.cues[ci][1] : 0, top: lastTop, spr: SPR ? [SPR.lines.items.length, SPR.nums.items.length] : null,
               via: line === 0 ? "cos" : "gh",   /* 文件走的哪条线路：cos = 腾讯云，gh = GitHub */
               scenes: cur ? cur.scenes.length : 0, mainIdx: cur ? cur.scenes.findIndex((x) => x.img === "main") : -1,
               s: stage.clientHeight / 480, auto: autoId, primed, startHidden: startBtn.hidden, unmuteHidden: unmuteBtn.hidden,
               hasSrc: carrier.hasAttribute("src"), autoStarted: autoStarted, numT: numT, sn: shownNum, ci: ci };
    },
    seek(t) { try { carrier.currentTime = t; } catch (e) { /* 忽略 */ } render(t); },
    render,
    /* 把一份清单当成现在这一场（测试用） */
    use(data) {
      cur = { id: data.id, name: SESSIONS[data.id].name, cues: data.cues, lines: data.lines, w: data.w, scenes: data.scenes, main: data.main, dur: data.duration };
      ci = -1; si = -1; shownSi = -2; shownNum = -1;
      invalidateText();
      ssub._k = null; snum._k = null;
      window.__next.data = data;
      return true;
    },
  };
})();

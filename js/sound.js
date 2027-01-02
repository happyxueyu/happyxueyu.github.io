/* ==========================================================
   声音＋页面画面（2027-01-02 起的新播放方式）— 画面这一半
   ------------------------------------------------------------
   一场 = 一个声音文件（装在播放页原来那个视频元素里，还是由 app.js 管：装地址、进场定位、对时、看门狗、预存、记账，和视频一个做法）
        + 这里的画面：照“对时清单”（清单里写好每一刻该是哪张背景、哪一句、数字是几）画。
     · 片头 / 回向 / 圣号 / 片尾：几张图（字本来就在图里）按时刻交叉淡入淡出
     · 正文那一段：音频页那张会动的图 + 和视频一模一样的字（从视频里抠出来的透明小图：39 句一张、1 ~ 98 的数字一张）；
       字的小图取不到就改用字体写（思源黑体），字幕不能没有
   从测试页 /next/ 的程序（next/preview.js）搬过来，去掉了测试用的按钮和进度条。
   文件地址不写死：app.js 每次给一张按优先级排好的地址表（腾讯云在前、GitHub 在后），前一个取不到换下一个。
   app.js 用到的只有三个：open（装这一场的清单）→ start（开始画）→ stop（收掉）；给测试看的是 window.__sound。
   ========================================================== */
window.JJQSound = (function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const wrap = $("player-wrap"), stage = $("snd-stage");
  if (!wrap || !stage) return null;
  const bgA = $("snd-bgA"), bgB = $("snd-bgB"), sub = $("snd-sub"), num = $("snd-num"), ssub = $("snd-ssub"), snum = $("snd-snum");
  const V = "v4"; /* 清单、字的小图、片头回向片尾的照片换了就改它（清单是每次都和线上核对的；图走浏览器缓存，换了要换个号才拿得到新的）。v2：2027-01-02 回向 5 张换成荷花实景图、最后一页的莲花换成图标上的花；v3：2027-01-02 回向 8 张的字全部改成直接写的（make_huixiang3.py：微软雅黑、白边 4、大小和间隔照原视频）；v4：2027-01-02 回向第 3、4 张（蓝蜻蜓、白荷）换成用户新发的两张（花苞、有山的荷花田） */
  const MAIN_BG = "img/main-bg.jpg?v=5";       /* 正文背景：音频页那张宽图本身（横向拉宽的菩萨、云海、顶上的字）。v5：2027-01-02 右下角原来放二维码的那一块（fix_qr3.py）、左下角原来放数字的那一块（fix_left2.py）都和周围的云海融在一起了 */
  const MAIN_ANIM = "img/main-anim.webp?v=6";  /* …上面盖的那层会动的：光的变化取原动图每一帧的，和原来那版一样（make_anim_bg7.py：光照 v5，底子换成修过的静态图；v6 往外延光那版用户不要） */
  const FONTS = { noto: "NotoBlack", notobold: "NotoBold" };
  const MODES = ["orig", "noto", "notobold"];  /* 字的样子：orig = 和视频一模一样（透明小图）；其余 = 用字体写 */

  let cur = null;            /* 这一场：{ id, root, cues, lines, w, scenes, main, dur, via } */
  let root = "";            /* 这一场的文件在网站上的文件夹（如 next/）：图片的地址 = root + 图片自己的相对地址 */
  let cand = null;           /* (相对地址) => [地址…]：按优先级排好的地址表 */
  let carrier = null;        /* 声音载体（播放页的 video 元素）：画面按它走到第几秒来画 */
  let ci = -1, si = -1;      /* 现在是第几条（下标）、第几张背景（下标） */
  let shownSi = -2, shownNum = -1, numT = 0, lastTop = 0, lastT = 0;
  let layers = [bgA, bgB], front = 0;
  let running = false, raf = 0, seq = 0, retryT = 0, info = null;
  let SPR = null, webp = false, pref = 0;   /* pref：上一张图是从地址表里第几个取到的（前一个取不到，后面的图就不先去试它） */
  const okUrl = new Map();   /* 相对地址 → 真正取到过的那个地址 */
  let fontId = "orig";
  for (const el of [sub, num]) { el.o = el.querySelector(".o"); el.f = el.querySelector(".f"); }

  /* ---------- 舞台：16:9 摆在播放器正中（全屏、伪全屏时播放器不是 16:9，也照这个比例摆）；--s = 舞台高度 ÷ 480 ---------- */
  function fitStage() {
    const W = wrap.clientWidth, H = wrap.clientHeight;
    if (!W || !H) return;
    let w = W, h = Math.round(W * 9 / 16);
    if (h > H) { h = H; w = Math.round(H * 16 / 9); }
    stage.style.width = w + "px";
    stage.style.height = h + "px";
    stage.style.left = Math.round((W - w) / 2) + "px";
    stage.style.top = Math.round((H - h) / 2) + "px";
    const s = h / 480;
    if (stage._s !== s) { stage._s = s; stage.style.setProperty("--s", s.toFixed(4)); invalidateText(); }
  }
  if (window.ResizeObserver) new ResizeObserver(fitStage).observe(wrap);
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
      el.style.backgroundImage = 'url("' + imgUrl("img/" + sheet.img + (webp ? ".webp" : ".png") + "?" + V) + '")';
      el.style.backgroundSize = c(sheet.W) + " " + c(sheet.H);
      el.style.backgroundPosition = c(-it.sx) + " " + c(-it.sy);
      el.hidden = false;
    }
    el.style.opacity = op;
  }

  /* ---------- 文件地址：按 app.js 给的地址表取；前一个取不到换下一个，并且以后的图都直接从取得到的那个地址取 ---------- */
  function imgUrl(rel) {
    if (!cand) return "";
    const l = cand(root + rel);
    return okUrl.get(rel) || l[Math.min(pref, l.length - 1)] || "";
  }
  function loadImg(rel) {
    if (!cand) return;
    const list = cand(root + rel);
    if (!list.length) return;
    let i = Math.min(pref, list.length - 1);
    const im = new Image();
    im.onload = () => { okUrl.set(rel, list[i]); };
    im.onerror = () => {
      i += 1;
      if (i >= list.length) return;   /* 哪个地址都取不到：没办法（底下是黑的） */
      okUrl.set(rel, list[i]);
      pref = Math.max(pref, i);
      refresh();
      im.src = list[i];
    };
    im.src = list[i];
  }
  async function fetchJson(rel) {
    const list = cand(rel);
    let err = null;
    for (let i = Math.min(pref, list.length - 1); i < list.length; i++) {
      try {
        const r = await fetch(list[i], { cache: "no-cache" });
        if (!r.ok) throw new Error("HTTP " + r.status);
        return { data: await r.json(), used: i };
      } catch (e) { err = e; }
    }
    throw err || new Error("没有地址");
  }
  /* 换了地址（前一个取不到）：已经在画面上的背景和字的小图按新地址重新摆一遍 */
  function refresh() {
    if (!running) return;
    shownSi = -2; ssub._k = null; snum._k = null;
    if (cur) render(lastT); else degrade();
  }

  /* ---------- 背景：两层交叉淡入淡出 ---------- */
  function applyScene(el, sc, force) {
    if (!force && el._k === sc.img) return;
    el._k = sc.img;
    el.innerHTML = "";
    if (sc.img === "main") {
      el.className = "snd-bg main";
      el.style.backgroundImage = "url(" + imgUrl(MAIN_BG) + ")";
      const a = document.createElement("img");
      a.className = "anim";
      a.alt = "";
      a.addEventListener("load", () => { if (a.naturalWidth > 0) a.classList.add("on"); }, { once: true });
      const list = cand(root + MAIN_ANIM);
      let i = Math.min(pref, list.length - 1);
      a.onerror = () => { i += 1; if (i < list.length) { okUrl.set(MAIN_ANIM, list[i]); a.src = list[i]; } };
      a.src = imgUrl(MAIN_ANIM);
      el.appendChild(a);
    } else {
      el.className = "snd-bg" + (sc.img.indexOf("sky-") === 0 ? " kb" : "");
      el.style.backgroundImage = 'url("' + imgUrl("img/" + sc.img + "?" + V) + '")';
    }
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
    lastT = t;
    const cues = cur.cues, scenes = cur.scenes;
    while (ci + 1 < cues.length && cues[ci + 1][0] <= t) ci += 1;
    while (ci >= 0 && cues[ci][0] > t) ci -= 1;
    while (si + 1 < scenes.length && scenes[si + 1].t <= t) si += 1;
    while (si >= 0 && scenes[si].t > t) si -= 1;
    const cue = ci >= 0 ? cues[ci] : null;
    const s = stage.clientHeight / 480 || stage._s || 1;
    /* 数字：每一遍第一句出现时换数字，新数字在 1 秒里慢慢变实（视频里就是这样） */
    const n = cue ? cue[1] : 0;
    if (n !== shownNum) {
      /* 从这一句往回找到这一遍的第一句：数字是从那一下开始淡入的（中途进来、往回跳都对） */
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
    if (!running || !cur) { raf = 0; return; }
    const t = carrier ? carrier.currentTime || 0 : 0;
    /* 重新装声音文件的那一下（卡住了换连接）：位置会先归零、再跳回原来的地方。归零那一下不画，画面停在原来的地方 */
    if (!(lastT > 3 && t < lastT - 3)) render(t);
    raf = requestAnimationFrame(loop);
  }

  /* ---------- 预读图片。open 的时候先读“眼下就要用的”（进场那一张背景；正文里的话还有正文的图和字的小图）；
     声音文件的头信息读到以后（app.js 调 preload）再读其余的：网络慢的时候先把带宽让给声音文件 ---------- */
  function sceneAt(t) {
    let k = 0;
    for (let i = 0; i < cur.scenes.length; i++) { if (cur.scenes[i].t <= t) k = i; else break; }
    return cur.scenes[k];
  }
  function loadScene(sc) {
    if (sc.img === "main") { loadImg(MAIN_BG); loadImg(MAIN_ANIM); }
    else loadImg("img/" + sc.img + "?" + V);
  }
  function sheets() {
    const ext = webp ? ".webp" : ".png";
    loadImg("img/lines" + ext + "?" + V);
    loadImg("img/nums" + ext + "?" + V);
  }
  function essentials(t) {
    if (!cur) return;
    const sc = sceneAt(t);
    loadScene(sc);
    if (sc.img === "main") sheets();
  }
  function preload(t) {
    if (!cur) return;
    sheets();
    const k = cur.scenes.indexOf(sceneAt(t));
    for (let j = 0; j < cur.scenes.length; j++) loadScene(cur.scenes[(k + j) % cur.scenes.length]);
  }

  /* ---------- 装这一场的清单 ---------- */
  function degrade() {   /* 清单还没取到：画面先把正文那张静态图摆着，别是黑的 */
    if (cur || !cand || !running) return;
    const el = layers[front];
    el.className = "snd-bg main";
    el.innerHTML = "";
    loadImg(MAIN_BG);
    el.style.backgroundImage = "url(" + imgUrl(MAIN_BG) + ")";
    el.style.zIndex = 2;
    el.style.opacity = 1;
  }
  async function loadCues(s) {
    const slot = info.slot;
    try {
      const got = await fetchJson(slot.cues + "?" + V);
      if (s !== seq) return false;
      const d = got.data;
      cur = { id: slot.id, cues: d.cues, lines: d.lines, w: d.w, scenes: d.scenes, main: d.main, dur: d.duration, via: got.used };
      ci = -1; si = -1; shownSi = -2; shownNum = -1;
      invalidateText(); ssub._k = null; snum._k = null;
      clearTimeout(retryT);
      if (!SPR) {
        try { SPR = (await fetchJson(slot.cues.replace(/[^/]*$/, "") + "sprites.json?" + V)).data; } catch (e) { SPR = null; }   /* 和这一场的清单放在同一个文件夹里 */
        if (s !== seq) return false;
        if (!SPR && fontId === "orig") setFont("noto");   /* 字的小图取不到：改用字体写 */
      }
      if (running) { render(carrier ? carrier.currentTime || 0 : 0); if (!raf) loop(); }
      essentials(info.t || 0);   /* 眼下就要用的图先读 */
      return true;
    } catch (e) {
      if (s !== seq) return false;
      /* 清单没取到（哪个地址都不通）：过一会儿再试（3 秒、6 秒、12 秒……最长 60 秒一次）；这期间画面上先把正文那张静态图摆着 */
      info.tries += 1;
      degrade();
      retryT = setTimeout(() => { if (s === seq) loadCues(s); }, Math.min(60000, 3000 * info.tries));
      return false;
    }
  }
  /* slot：{ id, sound, cues, root }；candFn：(相对地址) => [地址…]；el：声音载体；t：进场时本场已经播了多少秒 */
  async function open(slot, candFn, el, t) {
    stop();
    const s = ++seq;
    cand = candFn; carrier = el || carrier;
    root = slot.root || "";
    info = { slot, tries: 0, t: t || 0 };
    return await loadCues(s);
  }
  function start() {
    running = true;
    if (cur) { if (!raf) loop(); }
    else degrade();
  }
  function stop() {
    running = false;
    seq += 1;
    clearTimeout(retryT);
    cancelAnimationFrame(raf);
    raf = 0;
    cur = null; info = null; cand = null; root = "";
    for (const el of layers) { el.style.opacity = 0; el._k = ""; el.innerHTML = ""; el.style.backgroundImage = ""; el.style.zIndex = ""; el.className = "snd-bg"; }
    for (const el of [sub, num]) { el._t = undefined; el.classList.remove("on"); el.style.opacity = ""; }
    for (const el of [ssub, snum]) { el.hidden = true; el._k = null; }
    okUrl.clear();
    pref = 0;
  }

  /* ---------- 开门见山：?font=noto  &font=notobold（测试用：字换成字体写的样子；平时就是和视频一样的小图） ---------- */
  const q = new URLSearchParams(location.search);
  if (q.get("font") && MODES.indexOf(q.get("font")) >= 0) fontId = q.get("font");
  webp = webpOk();
  setFont(fontId);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { invalidateText(); });

  /* 给测试脚本看的 */
  window.__sound = {
    get state() {
      return { ready: !!cur, id: cur ? cur.id : "", via: cur ? cur.via : -1, ci, si, shownSi, n: ci >= 0 && cur ? cur.cues[ci][1] : 0,
               line: ci >= 0 && cur ? cur.cues[ci][2] : -2, font: fontId, running, tries: info ? info.tries : 0, t: Math.round(lastT * 10) / 10, top: lastTop,
               spr: SPR ? [SPR.lines.items.length, SPR.nums.items.length] : null, webp, scenes: cur ? cur.scenes.length : 0,
               bgA: bgA.style.backgroundImage, bgB: bgB.style.backgroundImage, opA: bgA.style.opacity, opB: bgB.style.opacity, front: front, fr: layers[front].style.backgroundImage,
               ssub: ssub.hidden ? "" : ssub.style.left + "|" + ssub.style.backgroundPosition + "|" + ssub.style.opacity,
               snum: snum.hidden ? "" : snum.style.backgroundPosition + "|" + snum.style.opacity,
               sub: sub._t || "", num: num._t || "", s: stage._s || 0, stage: [stage.style.width, stage.style.height], pref };
    },
    render,
  };

  /* 给 app.js 用 */
  return { open, start, stop, preload, essentials, render };
})();

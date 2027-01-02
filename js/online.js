/* ==========================================================
   在线名单（昵称）—— 用户 2027-01-02 定的：
   ① 第一次打开播放页先填昵称，不填不能播；填一次记在这台手机上，以后不再问；最下面一行“我：张三 ✎”点一下能改；
   ② 页面最下面两行：滚动提示“张三、李四 上线了”“王五 下线了”；“● 现在在线 58 人 · 张三、李四…”，点一下展开全部名字；
   ③ “现在在线”和早课、晚课旁边“一共来过多少人”是两回事，分开记，互不影响。音频页不做。
   ④ 一个昵称最多改 3 次（用户 2027-01-02 定的）：改了几次这里记一个数（jjq_nick_chg），改满了“✎”就没了；
      云端那边也记着同一笔账（以云端为准，清了手机缓存也绕不过）：云端不认的新名字，这里改回去。
   ------------------------------------------------------------
   做法：昵称存在这台手机上（jjq_nick），js/devstat.js 每次上报都带着它；云端接收程序（jjq-stats）每分钟整理一份名单，
   这里每分钟 GET /online 取一次（页面在后台就停，回来马上取），和上一次比出谁上线、谁下线。
   “下线”= 云端 3 分钟没收到它的上报。锁屏听着的人，手机会让页面睡着、不再上报，就会显示成下线——这是手机系统的规矩，改不了。
   任何一步出问题都不影响播放：这一块出毛病，就当作没有这个功能（只有昵称框真的开着、还没填的时候才不播）。
   config.json 里 online: false（或者页面里没有这一块的标记）：整块不显示、不拦播放。
   ========================================================== */
"use strict";
window.JJQOnline = (function () {
  const FALLBACK_API = "https://1577125717-d9et3wufdr.ap-guangzhou.tencentscf.com"; /* 接收程序的地址（和 devstat.js 上报的是同一个函数） */
  const NICK_KEY = "jjq_nick";   /* 昵称存在这台手机上的键名 */
  const NICK_MAX = 8;            /* 昵称最多几个字 */
  const CHG_KEY = "jjq_nick_chg"; /* 这个昵称已经改过几次（记在这台手机上；云端也记着） */
  const MAX_CHANGES = 3;          /* 最多能改几次 */
  const POLL_MS = 30000;         /* 多久取一次名单（用户 2027-01-02 晚上选的 30 秒：走进 / 离开要第一时间看到） */
  const STALE_MS = 240000;       /* 名单是这么久以前整理的：写“—”（云端没人的时候 2 分钟也会重写一次） */
  const SHOW_MS = 4000;          /* 每条上线/下线提示停多久 */
  const DROP_MS = 180000;        /* 攒了这么久还没显示的提示就不要了（开播前一下来很多人，不追旧账） */
  const GAP_MS = 150000;         /* 上一次取名单隔了这么久（页面在后台待过）：只记底数，不提示 */

  let enabled = false;           /* 这个页面有没有开着在线名单 */
  let memName = "";              /* 手机存不了东西时，昵称先记在这儿（这次打开还能用） */
  let api = FALLBACK_API;
  let bar = null, ticker = null, meBtn = null, nameEl = null, countBtn = null, nEl = null, namesEl = null, listEl = null;
  let dlg = null, input = null, errEl = null, okBtn = null, titleEl = null, textEl = null;
  let dialogOpen = false;
  let prev = null;               /* 上一次取到的名单：设备 → 昵称 */
  let lastOk = 0;                /* 上一次取到名单的时刻 */
  let skew = null;               /* 这台手机的时间和云端差多少（毫秒） */
  let polls = 0, fails = 0, busy = false, pollTimer = 0, tickTimer = 0, myId = "";
  let queue = [];                /* 等着显示的提示：{ kind: join|leave, names, at } */
  let showing = null;            /* 正在显示的那一条：{ until } */
  let lastN = null, lastNames = [], lastT = 0;   /* 上一次名单上的人数、名字、名单整理的时刻 */
  const waiters = [];            /* 等昵称填好再做的事 */

  function $(id) { return document.getElementById(id); }
  function visible() { return !document.hidden; }

  /* 昵称的规矩：只留普通文字（看不见的零宽字符、控制字符当成空白），连着的空白合成一个空格，两头去掉，最多 NICK_MAX 个字 */
  function cleanNick(v) {
    if (typeof v !== "string") return "";
    let text = "";
    for (const ch of v) text += (ch >= " " && ch !== "\x7f" && ch !== "\u200b" && ch !== "\ufeff") ? ch : " ";
    text = text.replace(/\s+/g, " ").trim();
    return Array.from(text).slice(0, NICK_MAX).join("");
  }
  function name() {
    if (memName) return memName;
    try { return cleanNick(localStorage.getItem(NICK_KEY)); } catch (e) { return ""; }
  }
  function saveName(v) {
    memName = v;
    try { localStorage.setItem(NICK_KEY, v); } catch (e) { /* 存不了：这次打开还能用 */ }
  }
  function changes() { try { return Math.max(0, Number(localStorage.getItem(CHG_KEY)) || 0); } catch (e) { return 0; } }
  function saveChanges(n) { try { localStorage.setItem(CHG_KEY, String(n)); } catch (e) { /* 忽略 */ } }
  function canChange() { return changes() < MAX_CHANGES; }
  function toast(text) { try { if (typeof window.showToast === "function") showToast(text, "info", 3500); } catch (e) { /* 忽略 */ } }

  /* 没填昵称就不播：只有在线名单开着、昵称框真的开着没填的时候才是“没准备好”。这一块出毛病一律当作准备好（宁可能播） */
  function ready() { try { return !enabled || !!name(); } catch (e) { return true; } }
  function prompting() { return dialogOpen; }
  function whenReady(fn) {
    if (ready()) { try { fn(); } catch (e) { /* 忽略 */ } return; }
    waiters.push(fn);
  }
  function runWaiters() { const w = waiters.splice(0); w.forEach((fn) => { try { fn(); } catch (e) { /* 忽略 */ } }); }

  /* ---------- 页面最下面那两行 ---------- */
  function renderMe() {
    if (nameEl) nameEl.textContent = name() || "—";
    if (meBtn) { /* 改满 3 次：“✎”就没了，点一下告诉他为什么 */
      meBtn.classList.toggle("no-edit", !canChange());
      meBtn.title = canChange() ? "改昵称（还能改 " + (MAX_CHANGES - changes()) + " 次）" : "昵称最多改 " + MAX_CHANGES + " 次，已经改满了";
    }
  }
  function renderCount() {
    if (!nEl) return;
    const stale = skew === null ? false : (lastOk === 0) || (Date.now() - skew - lastT * 1000 > STALE_MS);
    nEl.textContent = stale || lastN === null ? "—" : String(lastN);
    if (namesEl) namesEl.textContent = (!stale && lastNames.length) ? " · " + lastNames.slice(0, 3).join("、") + (lastNames.length > 3 ? "…" : "") : "";
    if (listEl && !listEl.hidden) renderList();
  }
  function renderList() {
    if (!listEl) return;
    const stale = skew !== null && ((lastOk === 0) || (Date.now() - skew - lastT * 1000 > STALE_MS));
    const head = stale || lastN === null ? "现在在线：—" : "现在在线 " + lastN + " 人";
    const body = (stale || !lastNames.length) ? "" : lastNames.map((n) => (n === name() && lastNames.filter((x) => x === n).length === 1 ? n + "（我）" : n)).join("、");
    listEl.textContent = "";
    const h = document.createElement("div"); h.className = "obl-head"; h.textContent = head;
    listEl.appendChild(h);
    if (body) { const b = document.createElement("div"); b.className = "obl-names"; b.textContent = body; listEl.appendChild(b); }
  }
  function toggleList() {
    if (!listEl) return;
    listEl.hidden = !listEl.hidden;
    if (!listEl.hidden) { renderList(); try { listEl.scrollIntoView({ block: "nearest" }); } catch (e) { /* 忽略 */ } }
  }

  /* ---------- 上线 / 下线提示 ---------- */
  function push(kind, names) { queue.push({ kind: kind, names: names.slice(0, 50), at: Date.now() }); }
  function lineText(e) {
    const more = e.names.length > 3 ? " 等 " + e.names.length + " 人" : "";
    return e.names.slice(0, 3).join("、") + more + (e.kind === "join" ? " 上线了" : " 下线了");
  }
  function tickerTick() {
    if (!ticker) return;
    const now = Date.now();
    if (showing && now >= showing.until) { ticker.textContent = ""; ticker.className = ""; showing = null; }
    if (!showing && queue.length) {
      while (queue.length && now - queue[0].at > DROP_MS) queue.shift();
      if (queue.length) {
        const e = queue.shift();
        ticker.textContent = lineText(e);
        ticker.className = e.kind;
        showing = { until: now + (queue.length >= 6 ? SHOW_MS / 2 : SHOW_MS) };
      }
    }
  }

  /* ---------- 取名单、和上一次比 ---------- */
  function apply(j, serverNow) {
    const cur = new Map();
    if (Array.isArray(j.u)) for (const it of j.u) if (Array.isArray(it) && it.length >= 2) cur.set(String(it[0]), String(it[1]));
    const names = Array.from(cur.values());
    if (serverNow) skew = Date.now() - serverNow * 1000;
    else if (typeof j.t === "number" && j.t > 0 && skew === null) skew = Date.now() - j.t * 1000;
    const now = Date.now();
    if (prev && now - lastOk <= GAP_MS) {
      const joins = [], leaves = [];
      for (const [id, nm] of cur) if (!prev.has(id)) joins.push(nm);
      for (const [id, nm] of prev) if (!cur.has(id)) leaves.push(nm);
      if (joins.length) push("join", joins);
      if (leaves.length) push("leave", leaves);
    }
    prev = cur;
    lastOk = now;
    lastT = typeof j.t === "number" ? j.t : 0;
    lastN = names.length;
    lastNames = names;
    renderCount();
  }
  function schedule(ms) { clearTimeout(pollTimer); pollTimer = setTimeout(poll, ms); }
  function poll() {
    if (!enabled) return;
    if (busy || !visible() || !name()) { schedule(POLL_MS); return; }
    busy = true;
    polls += 1;
    let ctl = null;
    try { if (typeof AbortController === "function") { ctl = new AbortController(); } } catch (e) { ctl = null; }
    const to = setTimeout(() => { if (ctl) try { ctl.abort(); } catch (e) { /* 忽略 */ } }, 8000);
    const done = () => { clearTimeout(to); busy = false; schedule(Math.min(POLL_MS * Math.pow(2, fails), 300000)); };
    try {
      fetch(api + "/online", { cache: "no-store", signal: ctl ? ctl.signal : undefined })
        .then((r) => {
          const d = r.headers && r.headers.get ? Date.parse(r.headers.get("Date") || "") : NaN;
          return r.ok ? r.json().then((j) => ({ j: j, now: isFinite(d) ? d / 1000 : 0 })) : Promise.reject(new Error("http " + r.status));
        })
        .then((x) => { fails = 0; apply(x.j, x.now); done(); })
        .catch(() => { fails += 1; done(); });
    } catch (e) { fails += 1; done(); }
  }

  /* ---------- 昵称框 ---------- */
  function showDialog(edit) {
    if (!dlg) return;
    dialogOpen = true;
    if (titleEl) titleEl.textContent = edit ? "改个名字" : "欢迎";
    if (textEl) textEl.textContent = edit ? ("换个昵称，马上生效。最多能改 " + MAX_CHANGES + " 次，还能改 " + (MAX_CHANGES - changes()) + " 次。") : "请写下你的昵称（不用真名），让大家看到你。只填这一次，下次打开不用再填。";
    if (input) { input.value = edit ? name() : ""; if (edit) try { input.focus(); } catch (e) { /* 忽略 */ } }
    if (errEl) errEl.textContent = "";
    dlg.hidden = false;
  }
  function hideDialog() { dialogOpen = false; if (dlg) dlg.hidden = true; try { if (input && input.blur) input.blur(); } catch (e) { /* 忽略 */ } }
  function submit() {
    const v = input ? cleanNick(input.value) : "";
    if (!v) { if (errEl) errEl.textContent = "请先写下昵称"; return; }
    const before = name();
    const changed = v !== before;
    saveName(v);
    hideDialog();
    renderMe();
    runWaiters();
    /* 先把名字报上去，报完（云端已经把名单换成新名字）再去取名单：自己页面上“现在在线”里立刻就是新名字（用户 2027-01-02 晚上） */
    const refresh = () => { if (enabled) { clearTimeout(pollTimer); poll(); } };
    if (enabled) { clearTimeout(pollTimer); schedule(POLL_MS); }
    if (!changed || !window.JJQDev || !JJQDev.rename) { refresh(); return; }
    let p = null;
    try { p = JJQDev.rename(); } catch (e) { p = null; }
    if (!before) { if (p && typeof p.then === "function") p.then(refresh, refresh); else refresh(); return; }  /* 第一次填名字：报上去就行，不算改 */
    /* 改名：报上去，看云端认不认（它记着改过几次） */
    if (!p || typeof p.then !== "function") { saveChanges(changes() + 1); toast("昵称已改为 " + v); refresh(); return; }
    p.then((j) => {
      refresh();
      if (j && j.ok && typeof j.name === "string" && j.name && j.name !== v) { /* 云端不认（改的次数用完了）：改回去 */
        saveName(j.name); saveChanges(MAX_CHANGES); renderMe(); toast("昵称最多只能改 " + MAX_CHANGES + " 次，已经改满了，还是叫 " + j.name);
        return;
      }
      if (j && j.ok && typeof j.left === "number") saveChanges(Math.max(0, MAX_CHANGES - j.left));
      else saveChanges(changes() + 1);
      renderMe();
      toast("昵称已改为 " + v + (canChange() ? "，还能改 " + (MAX_CHANGES - changes()) + " 次" : "，以后不能再改了"));
    });
  }

  /* 量一下最下面那行说明和这两行各多高，写进样式变量：这两行就贴在说明的上面，页面底部也多留出这两行的高度 */
  function measure() {
    try {
      const note = document.getElementById("note");
      document.documentElement.style.setProperty("--ob-note", (note ? Math.ceil(note.getBoundingClientRect().height) : 0) + "px");
      document.documentElement.style.setProperty("--ob-h", (bar ? Math.ceil(bar.getBoundingClientRect().height) : 0) + "px");
    } catch (e) { /* 忽略 */ }
  }

  /* ---------- 启动（js/app.js 读完清单以后叫） ---------- */
  function init(opts) {
    try {
      bar = $("online-bar"); dlg = $("nick-dialog");
      if (!bar || !dlg || !opts || !opts.on) { enabled = false; if (bar) bar.hidden = true; if (dlg) dlg.hidden = true; return; }
      enabled = true;
      ticker = $("ob-ticker"); meBtn = $("ob-me"); nameEl = $("ob-name"); countBtn = $("ob-count"); nEl = $("ob-n");
      namesEl = $("ob-names"); listEl = $("ob-list");
      input = $("nd-input"); errEl = $("nd-err"); okBtn = $("nd-ok"); titleEl = $("nd-title"); textEl = $("nd-text");
      try { if (window.JJQDev && JJQDev.endpoint) api = String(JJQDev.endpoint).replace(/\/report$/, ""); } catch (e) { /* 用上面的默认地址 */ }
      try { if (window.JJQDev && JJQDev.debug) myId = String(JJQDev.debug().id || "").slice(0, 6); } catch (e) { myId = ""; }
      document.body.classList.add("has-online");
      bar.hidden = false;
      measure();
      window.addEventListener("resize", measure);
      window.addEventListener("orientationchange", () => setTimeout(measure, 300));
      renderMe();
      renderCount();
      if (meBtn) meBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!canChange()) { toast("昵称最多只能改 " + MAX_CHANGES + " 次，已经改满了"); return; }
        showDialog(true);
      });
      if (countBtn) countBtn.addEventListener("click", (e) => { e.stopPropagation(); toggleList(); });
      if (listEl) listEl.addEventListener("click", (e) => { e.stopPropagation(); toggleList(); });
      if (okBtn) okBtn.addEventListener("click", (e) => { e.stopPropagation(); submit(); });
      if (input) {
        input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } }, false);
        input.addEventListener("click", (e) => e.stopPropagation());
      }
      ["click", "touchstart", "touchend", "pointerdown"].forEach((ev) => dlg.addEventListener(ev, (e) => e.stopPropagation(), false));
      document.addEventListener("visibilitychange", () => { if (!enabled) return; if (document.hidden) clearTimeout(pollTimer); else { clearTimeout(pollTimer); poll(); } });
      tickTimer = setInterval(tickerTick, 500);
      if (name()) poll();
      else showDialog(false);
    } catch (e) {
      enabled = false; dialogOpen = false;
      try { if (bar) bar.hidden = true; if (dlg) dlg.hidden = true; } catch (e2) { /* 忽略 */ }
    }
  }

  return {
    init: init,
    ready: ready,
    prompting: prompting,
    whenReady: whenReady,
    name: name,
    /* 诊断、测试用（本机测试不想等一分钟，可以直接叫 poll / apply） */
    _poll: poll,
    _apply: apply,
    debug() {
      return { enabled: enabled, name: name(), prompting: dialogOpen, changes: changes(), canChange: canChange(), noEdit: meBtn ? meBtn.classList.contains("no-edit") : null, n: lastN, names: lastNames.slice(0, 5), queue: queue.length, showing: showing ? 1 : 0,
        ticker: ticker ? ticker.textContent : "", polls: polls, fails: fails, listOpen: listEl ? !listEl.hidden : false, myId: myId, api: api };
    },
  };
})();

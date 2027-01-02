/* ==========================================================
   工具箱 · 后台（admin.html）
   ------------------------------------------------------------
   标签页"实时情况"：把观众页面上报的计数汇总出来（上报见 js/report.js）。只读，不影响观众播放。
   标签页"查询统计"：把"每天的访问人数"和"终端明细"按天存进这台电脑的浏览器数据库（IndexedDB），
   在存好的数据上按条件搜索、统计、导出表格。
   ------------------------------------------------------------
   数据说明：
   · 数字都来自免费计数服务，是"计数折算"出来的估算值，不是 GitHub 或腾讯云的官方数字。
   · 计数服务按网络限流（实测：请求一个接一个地发，累计 30 次就被拒，要停满 10 秒才重新给额度）。
     所以把要读的项排队、几个一起发，一批最多 26 次、发完歇 10 秒；万一还是被挡住就按服务说的等一等再补读。
     读不到的项沿用上次读到的数字，不掉成 0。
   · 计数服务的数字 6 个月没人读会消失，所以过去的每一天读过一遍就存进浏览器数据库，以后不再依赖它。
   · 终端明细存在腾讯云的接收程序里（每台设备每天一份，按天保留，读取要管理口令），这里按天拉下来也存一份。
   ========================================================== */
"use strict";
(function () {
  const $ = (id) => document.getElementById(id);
  if (!$("tab-live") || !$("tab-query")) return;
  if (window.JJQ_LOCKED === true) return; /* 后台页还锁着（没登录）：什么都不读 */

  /* ---------- 常量 ---------- */
  const NS = "jjq-toolbox-shouyueliang";
  const BASE = "https://abacus.jasoncameron.dev";
  /* 视频按大小分四档记（每档取平均字节数，同档内相差不到 15%；c 档含晚课F 的六个 10 分钟段）；
     预存量按每 2000 万字节记一次。须与 js/report.js 一致 */
  const CLASSES = [["d", 3493833], ["c", 5631204], ["a", 10253625], ["b", 11604501]];
  /* 每天有哪几场：读 config.json 的，读不到时用默认 */
  const DEFAULT_SESSIONS = [
    { id: "am", name: "早课", time: "05:30", durationSec: 3738 },
    { id: "pf", name: "晚课1", time: "19:00", durationSec: 3569.62 },
    { id: "pm", name: "晚课", time: "20:00", durationSec: 7353 },
  ];
  const allSessions = () => (cfg && Array.isArray(cfg.schedule) && cfg.schedule.length ? cfg.schedule : DEFAULT_SESSIONS);
  const sessions = () => allSessions().filter((s) => s && s.id).map((s) => ({ id: s.id, name: s.name || s.id }));
  /* 播放计划里已经取消的场次（2027-01-01 起没有晚课1 了；晚课2 改名“晚课”，场次编号没变，以前记录里的晚课2 也跟着叫晚课）：以前的记录里还有晚课1，名字照旧写得出来，有数据的日子照旧列出来 */
  const OLD_SESSIONS = [{ id: "pf", name: "晚课1" }];
  const oldSessions = () => OLD_SESSIONS.filter((o) => !sessions().some((s) => s.id === o.id));
  const sesName = (id) => { const s = sessions().find((x) => x.id === id); return s ? s.name : ((oldSessions().find((x) => x.id === id) || {}).name || "—"); };
  const UNIT = 2e7;
  const LIMIT_GB = 100; /* GitHub Pages 每月流量的软限制 */
  const CLOUD_YUAN_PER_GB = 0.5; /* 腾讯云的外网下行流量单价 */
  const SOURCES = [["local", "本机副本", "#5cb85c"], ["cloud", "腾讯云", "#f0ad4e"], ["github", "本站（GitHub）", "#5bc0de"]];
  const BLOCKED = [["space", "空间不足"], ["saver", "省流量模式"], ["wifi", "非 Wi-Fi"], ["unsupported", "浏览器不支持"]];
  const EVENTS = [
    ["switch", "自动切换来源", "前面的线路出问题、换了下一个"],
    ["localbad", "本机副本出错", "出错后已自动改走网络"],
    ["reload", "重连", "网络中断或一直没数据时重连"],
    ["stall", "卡住", "缓冲耗尽超过 12 秒"],
  ];
  const FF = ["<1 秒", "1–3 秒", "3–10 秒", "10–30 秒", ">30 秒"];
  const SPEED = ["<20 KB/秒", "20–50 KB/秒", "50–200 KB/秒", "200–1000 KB/秒", ">1000 KB/秒"];
  const NOW_MS = 20000;      /* 现在的情况：读完一轮歇多久 */
  const DAY_MS = 120000;     /* 今日汇总 */
  const LINE_MS = 60000;     /* 在线人数变化（只重读最近两格，其余用缓存） */
  const TRAFFIC_MS = 300000; /* 流量 */
  const DEV_MS = 60000;      /* 终端明细 */
  const DAILY_MS = 120000;   /* 访问人数（只补存缺的日子） */
  const FULL_EVERY = 2;      /* 到访、今日事件：隔一轮读一遍（约 40 秒一次） */
  const SLOW_EVERY = 6;      /* 变化慢的项（今日用过各线路的设备、存好完整视频、预存受阻）：每 6 轮读一遍 */
  const FIRST_DAY = "2026-12-15"; /* 访问人数最早从这一天开始有记录 */
  const FIRST_VER_DAY = "2026-12-27"; /* 播放页的“D 版 / F 版”切换从这一天开始有；之前的日子人人都是 D 用户 */
  /* 老地址（首页停用以后还来打开首页的设备）：首页从 FIRST_HOME_DAY 起为它记两个数——<日期>-home（到访：一台设备一天只记一次）、
     p-<日期>-home（打开次数）。和场次的数分开，不算进场次的合计里。云端程序不读这两个数：后台页自己读、只存在本机（和“其中 D / F 用户”两项一样的做法） */
  const HOME = { id: "home", name: "老地址（首页）" };
  const FIRST_HOME_DAY = "2027-01-01"; /* 首页 2027-01-01 起停用；这一项是当天晚上发布的，发布以后打开过的也补读 */
  const homeKeys = (day) => [`${day}-${HOME.id}`, `p-${day}-${HOME.id}`];
  const MAX_LIST = 3000;     /* 列表最多画这么多行（导出的表格里始终是全部） */

  /* ---------- 时间工具 ---------- */
  const pad = (n) => String(n).padStart(2, "0");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const dkey = (t) => `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
  const hm = (t) => `${pad(t.getHours())}:${pad(t.getMinutes())}`;
  const hmsNow = () => new Date().toTimeString().slice(0, 8);
  const ago = (ms) => new Date(Date.now() - ms);
  const hbKey = (ms) => { const t = ago(ms); return `h-${dkey(t)}-${pad(t.getHours())}${pad(t.getMinutes())}`; };
  const b5Of = (t) => `${pad(t.getHours())}${pad(Math.floor(t.getMinutes() / 5) * 5)}`;
  const srcKey = (t) => `s-${dkey(t)}-${b5Of(t)}`;
  const dayStart = (day) => { const [y, m, d] = String(day).split("-").map(Number); return new Date(y, m - 1, d); };
  const addDays = (day, n) => dkey(new Date(dayStart(day).getTime() + n * 86400000));
  function eachDay(from, to) {
    const out = [];
    if (!from || !to || to < from) return out;
    for (let i = 0, d = from; i < 730 && d <= to; i++) { out.push(d); d = addDays(d, 1); }
    return out;
  }
  const weekday = (day) => "星期" + ["日", "一", "二", "三", "四", "五", "六"][dayStart(day).getDay()];
  /* 这一场在 t 这一刻：还没到 / 进行中 / 已播完 */
  function sessionState(s, t) {
    const [h, m] = String((s && s.time) || "0:0").split(":").map(Number);
    const start = new Date(t.getFullYear(), t.getMonth(), t.getDate(), h || 0, m || 0).getTime();
    return t.getTime() < start ? "later" : t.getTime() <= start + (Number((s && s.durationSec) || 7200)) * 1000 ? "live" : "done";
  }

  /* ---------- 排队读取 ---------- */
  const queue = []; /* { key, resolve, low, tries, limited }；low = 可以排在后面的项 */
  let running = 0;
  let pauseUntil = 0; /* 被计数服务挡住时：等到这个时刻再读 */
  const stat = { done: 0, failed: 0, limited: 0, err: "" }; /* 诊断用：window.__st */
  window.__st = stat;
  const CONCURRENCY = 6;
  /* 主动限速。计数服务的规矩（实测，和它说明里写的不一样）：只要请求一个接一个地发（两次之间不到 10 秒），
     累计满 30 次就拒绝，要等最后一次请求之后停满 10 秒，才重新给 30 次 —— 所以"匀速发"迟早会撞上，
     正确的发法是：发一批、歇 10 秒、再发一批。一批最多发 PACE_MAX 次（留几次数给同一个 Wi-Fi 下别的页面，
     比如站长自己的播放页）。万一还是被挡住：按服务说的等一等，并把每批的上限降到 PACE_MIN，一分钟没事再调回 */
  const PACE_MAX = 26, PACE_MIN = 12;
  const IDLE_MS = 10300; /* 歇够这么久，服务才重新给额度 */
  let pace = PACE_MAX;
  let lastLimitedAt = 0;
  let burstLeft = PACE_MAX; /* 这一批还能发几次 */
  let lastDoneAt = 0;       /* 上一次请求回来的时刻 */
  async function paced() {
    for (;;) {
      if (Date.now() - lastLimitedAt > 60000 && pace < PACE_MAX) pace = PACE_MAX;
      if (burstLeft <= 0 && Date.now() >= lastDoneAt + IDLE_MS) burstLeft = pace; /* 歇够了：开始新的一批 */
      const wait = Math.max(pauseUntil, burstLeft > 0 ? 0 : lastDoneAt + IDLE_MS) - Date.now();
      if (wait <= 0) break;
      await sleep(Math.min(wait, 3000));
    }
    burstLeft -= 1;
  }
  function get(key, low) {
    return new Promise((resolve) => { queue.push({ key, resolve, low: !!low, tries: 0, limited: 0 }); kick(); });
  }
  const getAll = (keys, low) => Promise.all(keys.map((k) => get(k, low))); /* 每项读不到时为 null */
  function take() {
    let i = queue.findIndex((q) => !q.low);
    if (i < 0) i = 0;
    return queue.splice(i, 1)[0];
  }
  /* 读一项 → 数字；还没人报过的项回 0；被挡住回 "limit"；其它读不到回 null */
  async function readOnce(key) {
    const ac = new AbortController();
    const tm = setTimeout(() => ac.abort(), 12000); /* 计数服务不回应就放弃，绝不卡住 */
    try {
      const r = await fetch(`${BASE}/get/${NS}/${key}`, { cache: "no-store", signal: ac.signal });
      if (r.status === 404) return 0;
      if (r.status === 429) {
        stat.limited += 1;
        burstLeft = 0;
        pace = Math.max(PACE_MIN, pace - 6);
        lastLimitedAt = Date.now();
        let sec = 10;
        try {
          const m = /Try again in ([\d.]+)/.exec(await r.text());
          if (m) sec = parseFloat(m[1]);
        } catch (e) { /* 用默认的等待时间 */ }
        pauseUntil = Date.now() + (Math.min(30, Math.max(1, sec || 10)) + 1) * 1000;
        return "limit";
      }
      const j = await r.json();
      return r.ok && j && typeof j.value === "number" ? j.value : null;
    } finally {
      clearTimeout(tm);
    }
  }
  const lastGood = {}; /* 每一项最近一次读到的数字：这次没读到就沿用它，不再掉成 0 */
  let readSeq = 0;      /* 读过的总次数：用来判断某一项这次是不是"沿用旧数字" */
  const staleSeq = {};  /* 每一项最近一次"没读到、沿用了旧数字"是在第几次 */
  function renderReadStat() {
    const n = $("st-readstat");
    if (n) n.textContent = `已读 ${stat.done} 项 · 没读到 ${stat.failed} 项` + (stat.limited ? ` · 被限流 ${stat.limited} 次` : "");
  }
  async function worker() {
    running += 1;
    try {
      while (queue.length) {
        const wait = pauseUntil - Date.now();
        if (wait > 0) await sleep(wait);
        if (!queue.length) break;
        const item = take();
        let v;
        try { await paced(); v = await readOnce(item.key); } catch (e) { v = null; }
        if (v !== "limit") lastDoneAt = Date.now(); /* 被挡住的那一次服务那边不记时间，不算 */
        if (v === "limit" && item.limited < 6) { item.limited += 1; queue.unshift(item); continue; } /* 到点了再读，不算失败 */
        if (v === null && item.tries < 2) { item.tries += 1; await sleep(2000 * item.tries); queue.unshift(item); continue; } /* 偶尔读不到：等一下再读 */
        readSeq += 1;
        stat.done += 1;
        if (typeof v !== "number") stat.failed += 1;
        if (typeof v === "number") lastGood[item.key] = v;
        else if (lastGood[item.key] != null) staleSeq[item.key] = readSeq; /* 以前读到过：沿用那次的数字 */
        renderReadStat();
        item.resolve(typeof v === "number" ? v : lastGood[item.key] != null ? lastGood[item.key] : null);
      }
    } catch (e) {
      stat.err = String(e && e.stack || e).slice(0, 300);
    } finally {
      running -= 1;
      if (queue.length) kick();
    }
  }
  function kick() { while (running < CONCURRENCY && queue.length) worker(); }
  /* 汇总一组读取结果；有一项读不到就整体算读不到 */
  const total = async (pending) => {
    const vals = await pending;
    return vals.some((v) => v === null) ? null : vals.reduce((a, b) => a + b, 0);
  };
  let alarm = null; /* 正在歇着的那一轮：页面从后台切回来时提前叫醒 */
  const nap = (ms) => new Promise((r) => {
    const t = setTimeout(() => { alarm = null; r(); }, ms);
    alarm = () => { clearTimeout(t); alarm = null; r(); };
  });
  document.addEventListener("visibilitychange", () => { if (!document.hidden && alarm) alarm(); });
  async function loop(ms, fn) {
    for (;;) {
      if (!document.hidden) {
        try {
          await fn();
        } catch (e) {
          stat.err = errText(e); /* 出错不影响下一轮 */
          await sleep(5000);
        }
      }
      await nap(ms);
    }
  }

  /* ---------- 画界面的工具 ---------- */
  const el = (tag, text, cls) => {
    const n = document.createElement(tag);
    if (text != null) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  };
  const errText = (e) => String(e && e.stack || e).slice(0, 300);
  const na = (v) => (v == null ? "—" : String(v));
  const or0 = (v) => v || 0;
  const sum = (arr) => arr.reduce((a, v) => a + or0(v), 0);
  const num = (v) => (typeof v === "number" && !Number.isNaN(v) ? v : null);
  const fmtInt = (n) => Number(n || 0).toLocaleString("en-US");
  const pct = (x) => Math.round(x * 100) + "%";
  const fmtGB = (bytes) => (bytes / 1e9).toFixed(bytes >= 1e10 ? 1 : 2) + " GB";
  const byId = (vals, list) => { const o = {}; list.forEach((s, i) => { o[s.id != null ? s.id : s[0]] = vals[i]; }); return o; };
  /* 某一场的 [D 用户, F 用户]：人人都先算在 D，后来切到哪版就算哪版。计数服务只会加，所以用次数相减来“挪”：
     F 用户 = 切到 F 的次数 − 切回 D 的次数（夹在 0 和总人数之间），D 用户 = 总人数 − F 用户。三项里有一项没读到就是 [null, null] */
  const verSplit = (total, toF, toD) => {
    if (total == null || toF == null || toD == null) return [null, null];
    const f = Math.max(0, Math.min(total, toF - toD));
    return [total - f, f];
  };
  const verKeys = (day, ses) => [...ses.map((x) => `${day}-${x.id}-toF`), ...ses.map((x) => `${day}-${x.id}-toD`)];
  /* 六个数读出来的一组：没读到的不放进去（留着原来存的），六个都读到才算读全（verOk） */
  const verPart = (v, ses) => {
    const part = { toF: byId(v.slice(0, ses.length), ses), toD: byId(v.slice(ses.length), ses), verOk: v.every((x) => typeof x === "number") };
    ["toF", "toD"].forEach((f) => { Object.keys(part[f]).forEach((k) => { if (part[f][k] == null) delete part[f][k]; }); });
    return part;
  };
  /* 老地址的两个数读出来的一组：没读到的不放进去（留着原来存的），两个都读到才算读全（homeOk） */
  const homePart = (v) => ({ home: typeof v[0] === "number" ? v[0] : null, homeOpens: typeof v[1] === "number" ? v[1] : null, homeOk: v.every((x) => typeof x === "number") });
  const status = (id, text) => { const n = $(id); if (n) n.textContent = text; };
  function h3(parent, text) { parent.appendChild(el("div", text, "h3")); }
  function note(parent, text) { parent.appendChild(el("div", text, "note")); }
  /* 一排卡片：items = [标题, 大字, 小字, 颜色] */
  function cards(parent, items) {
    const box = el("div", null, "cards");
    items.forEach(([label, value, extra, color]) => {
      const c = el("div", null, "card");
      c.appendChild(el("div", label, "k"));
      const v = el("div", value, "v");
      if (color) v.style.color = color;
      c.appendChild(v);
      if (extra) c.appendChild(el("div", extra, "x"));
      box.appendChild(c);
    });
    parent.appendChild(box);
    return box;
  }
  /* 迷你卡片：items = [标题, 大字, 小字] */
  function minis(parent, items) {
    items.forEach(([label, value, extra]) => {
      const c = el("div", null, "mini");
      c.appendChild(el("div", label, "k"));
      c.appendChild(el("div", value, "v"));
      if (extra) c.appendChild(el("div", extra, "x"));
      parent.appendChild(c);
    });
  }
  /* 表格：第一列左对齐，其余右对齐（left = 这几列也是文字，要左对齐）；单元格里可以放节点（比如横条） */
  function table(parent, head, rows, left) {
    const wrap = el("div", null, "table-wrap");
    const tb = el("table", null, "stat-table");
    const thead = el("thead"), tr = el("tr");
    head.forEach((h, i) => tr.appendChild(el("th", h, i && !(left && left.includes(i)) ? "num" : "")));
    thead.appendChild(tr);
    const tbody = el("tbody");
    rows.forEach((r) => {
      const tdr = el("tr");
      r.forEach((c, i) => {
        const td = el("td", null, i && !(left && left.includes(i)) ? "num" : "");
        if (c != null && typeof c === "object" && c.tagName) td.appendChild(c); else td.textContent = c == null ? "" : String(c);
        tdr.appendChild(td);
      });
      tbody.appendChild(tdr);
    });
    tb.append(thead, tbody);
    wrap.appendChild(tb);
    parent.appendChild(wrap);
    return tb;
  }
  function track(parts, scale) {
    const t = el("div", null, "bar-track");
    parts.forEach(([n, color]) => {
      if (!(n > 0)) return;
      const sp = el("span");
      sp.style.width = Math.min(100, (n / Math.max(1, scale)) * 100).toFixed(1) + "%";
      sp.style.background = color;
      t.appendChild(sp);
    });
    return t;
  }
  function inBar(frac, color) {
    const w = el("span", null, "in-bar");
    w.appendChild(track([[Math.max(0, frac), color]], 1));
    return w;
  }
  function barLine(parent, label, parts, scale, text) {
    const line = el("div", null, "bar-line");
    line.appendChild(el("span", label, "lb"));
    line.appendChild(track(parts, scale));
    line.appendChild(el("span", text, "num"));
    parent.appendChild(line);
  }
  const dur = (sec) => {
    const n = Math.round(Number(sec) || 0);
    const h = Math.floor(n / 3600), m = Math.floor((n % 3600) / 60);
    return h ? h + " 小时 " + m + " 分" : m ? m + " 分钟" : n ? n + " 秒" : "—";
  };
  const hms = (ts) => {
    if (!ts) return "—";
    const t = new Date(ts * 1000);
    return pad(t.getHours()) + ":" + pad(t.getMinutes()) + ":" + pad(t.getSeconds());
  };

  /* ---------- 标签页 ---------- */
  const TAB_KEY = "jjq_admin_tab"; /* 记住上次看的是哪个标签页 */
  function showTab(name, push) {
    document.querySelectorAll("#tabs .tab").forEach((b) => b.classList.toggle("is-on", b.dataset.tab === name));
    $("tab-live").hidden = name !== "live";
    $("tab-query").hidden = name !== "query";
    try { localStorage.setItem(TAB_KEY, name); } catch (e) { /* 忽略 */ }
    if (push && history.replaceState) history.replaceState(null, "", name === "query" ? "#query" : location.pathname + location.search);
    if (name === "query") runQuery();
  }
  $("tabs").addEventListener("click", (e) => { const b = e.target.closest(".tab"); if (b) showTab(b.dataset.tab, true); });
  window.addEventListener("hashchange", () => {
    if (location.hash === "#query") showTab("query", false);
    else if (!$("tab-query").hidden) showTab("live", false);
  });

  /* ---------- 当前配置 ---------- */
  let cfg = null;
  async function loadConfig() {
    try {
      const r = await fetch("config.json", { cache: "no-store" });
      if (r.ok) cfg = await r.json();
    } catch (e) { /* 读不到就保留上一次的 */ }
    const box = $("now-config");
    if (!cfg) { box.textContent = "当前配置：读取失败（显示的是上一次的结果）"; return; }
    const bases = Array.isArray(cfg.videoBase) && cfg.videoBase.length ? cfg.videoBase : [""];
    const name = (b) => (b ? "腾讯云 " + b.replace(/^https?:\/\//, "").replace(/\/+$/, "") : "本站（GitHub）");
    box.textContent = `当前配置：视频来源 ${bases.map((b, i) => `${i + 1}. ${name(b)}`).join(" → ")}（前面的出问题会自动换下一个）；视频预下载（存到观众手机里）：${!cfg.offline || cfg.offline.enabled !== false ? "已开启" : "已关闭"}${cfg.offline && cfg.offline.wifiOnly ? "（仅 Wi-Fi）" : ""}；在线名单（昵称）：${cfg.online === true ? "开" : "关"}`;
    fillSessions();
  }

  /* ==========================================================
     标签页一：实时情况
     ========================================================== */
  let nowRound = 0;
  const keep = {}; /* 上一轮读到的、变化慢的项 */
  async function loadNow() {
    const t = new Date();
    const d = dkey(t);
    const ses = sessions();
    const full = nowRound % FULL_EVERY === 0;   /* 到访、事件：隔一轮读一次 */
    const slow = nowRound % SLOW_EVERY === 0;
    const first = nowRound === 0;
    nowRound += 1;
    if (!first && dailyBusy && nowRound % 3 !== 0) return; /* 正在补存很多天的访问人数：实时这一块改成每 3 轮读一次，把额度让给补存 */
    if (first) status("now-status", "读取中…");
    const cur5 = new Date(Math.floor(t.getTime() / 300000) * 300000); /* 当前 5 分钟格的起点 */
    const prev5 = new Date(cur5.getTime() - 5 * 60000);
    /* 第一批：正在看（6 项，每轮）；到访、事件（13 项，隔一轮）；老地址（2 项，隔一轮） */
    const [hb, visitsN, joinedN, endedN, eventsN, toFN, toDN, homeN] = await Promise.all([
      total(getAll([1, 2, 3, 4, 5, 6].map((i) => hbKey(i * 60000)))),
      full ? getAll(ses.map((s) => `${d}-${s.id}`)) : keep.visits,
      full ? getAll(ses.map((s) => `j-${d}-${s.id}`)) : keep.joined,
      full ? getAll(ses.map((s) => `e-${d}-${s.id}`)) : keep.ended,
      full ? getAll(EVENTS.map(([k]) => `x-${d}-${k}`)) : keep.events,
      full ? getAll(ses.map((s) => `${d}-${s.id}-toF`)) : keep.toF, /* 切到 F 版的次数 */
      full ? getAll(ses.map((s) => `${d}-${s.id}-toD`)) : keep.toD, /* 切回 D 版的次数 */
      full ? getAll(homeKeys(d)) : keep.home, /* 老地址：今天到访的设备数、打开次数 */
    ]);
    const visits = full ? visitsN : keep.visits, joined = full ? joinedN : keep.joined, ended = full ? endedN : keep.ended, events = full ? eventsN : keep.events;
    const toF = full ? toFN : keep.toF, toD = full ? toDN : keep.toD;
    if (full) keep.home = homeN;
    const home = keep.home || [null, null];
    keep.visits = visits; keep.joined = joined; keep.ended = ended; keep.events = events; keep.toF = toF; keep.toD = toD;
    $("now-watching").textContent = hb === null ? "—" : String(Math.max(0, Math.round(hb / 3)));
    const vbox = $("now-visits");
    vbox.textContent = "";
    const vs = ses.map((_, i) => verSplit(visits[i], toF[i], toD[i]));
    table(vbox, ["今日", ...ses.map((s) => s.name + (sessionState(allSessions().find((x) => x.id === s.id), t) === "live" ? "（进行中）" : ""))], [
      ["打开过页面", ...visits.map(na)],
      ["其中 D 用户", ...vs.map((x) => na(x[0]))],
      ["其中 F 用户", ...vs.map((x) => na(x[1]))],
      ["加入播放（台）", ...joined.map(na)],
      ["播完（台）", ...ended.map(na)],
    ]);
    /* 老地址：首页停用以后还来打开首页的设备（不算在上面各场里） */
    vbox.appendChild(el("div", `${HOME.name}：今天打开过 ${na(home[0])} 台（打开 ${na(home[1])} 次）`, "note home-line"));
    const ebox = $("now-events");
    ebox.textContent = "";
    minis(ebox, EVENTS.map(([, label, extra], i) => [label, na(events[i]), extra]));
    /* 第二批：各线路在看台数（6 项，每轮都读）；变化慢的项每 6 轮读一遍（8 项） */
    const a = await Promise.all(SOURCES.map(([s]) => get(`${srcKey(prev5)}-${s}`)));
    const b = await Promise.all(SOURCES.map(([s]) => get(`${srcKey(cur5)}-${s}`)));
    if (slow || keep.srcDay == null) {
      [keep.srcDay, keep.storedAll, keep.blocked] = await Promise.all([
        getAll(SOURCES.map(([s]) => `sd-${d}-${s}`)),
        get(`d-${d}-all`),
        getAll(BLOCKED.map(([k]) => `d-${d}-${k}`)),
      ]);
    }
    const sbox = $("now-sources");
    sbox.textContent = "";
    table(sbox, ["线路", "上一个 5 分钟", "本 5 分钟", "今日设备"], [
      ...SOURCES.map(([, label], i) => [label, na(a[i]), na(b[i]), na(keep.srcDay[i])]),
    ]);
    const fbox = $("now-foot");
    fbox.textContent = "";
    fbox.appendChild(el("span", `今天存好完整视频的设备：${na(keep.storedAll)} 台`));
    fbox.appendChild(el("span", "预存受阻：" + BLOCKED.map(([, label], i) => `${label} ${na(keep.blocked[i])}`).join("，")));
    status("now-status", "更新于 " + hmsNow());
    status("st-updated", "更新于 " + hmsNow());
    /* 今天这一份存进数据库（查询统计用） */
    await putDaily(d, {
      visits: byId(visits, ses), joined: byId(joined, ses), ended: byId(ended, ses),
      toF: byId(toF, ses), toD: byId(toD, ses),
      events: byId(events, EVENTS), srcDay: byId(keep.srcDay, SOURCES),
      storedAll: keep.storedAll, blocked: byId(keep.blocked, BLOCKED),
      final: false, verOk: false, empty: !sum(visits) && !sum(joined) && !sum(ended) && [...visits, ...joined, ...ended].every((v) => typeof v === "number"),
      /* 老地址那两个数隔一轮才读：这一轮读到了才写 */
      ...(full ? { home: home[0], homeOpens: home[1], homeOk: home.every((x) => typeof x === "number") } : {}),
    });
    if (apiKey) renderSavedLine(); /* 今天这份刚存好："已保存"那一行马上更新（数里就多了今天） */
  }

  /* ---------- 今日汇总 ---------- */
  async function loadDay() {
    const d = dkey(new Date());
    const [ffLocal, ffNet, speed] = await Promise.all([
      getAll([0, 1, 2, 3, 4].map((i) => `f-${d}-${i}-local`), true),
      getAll([0, 1, 2, 3, 4].map((i) => `f-${d}-${i}-net`), true),
      getAll([0, 1, 2, 3, 4].map((i) => `v-${d}-${i}`), true),
    ]);
    const missing = [...ffLocal, ...ffNet, ...speed].filter((v) => v === null).length;
    const box = $("st-day");
    box.textContent = "";
    const ffTotal = FF.map((_, i) => or0(ffLocal[i]) + or0(ffNet[i]));
    h3(box, "首帧时间（开播到出画面）");
    table(box, ["用时", "本机副本", "走网络", "合计", "占比"], FF.map((label, i) => [label, na(ffLocal[i]), na(ffNet[i]),
      ffLocal[i] === null && ffNet[i] === null ? "—" : String(ffTotal[i]),
      inBar(ffTotal[i] / Math.max(1, ...ffTotal), i < 2 ? "#5cb85c" : i < 4 ? "#f0ad4e" : "#d9534f")]));
    note(box, `其中走网络出画面 ${sum(ffNet)} 次、用本机副本出画面 ${sum(ffLocal)} 次。`);
    h3(box, "预加载视频时的下载速度");
    table(box, ["速度", "设备次数", "占比"], SPEED.map((label, i) => [label, na(speed[i]),
      inBar(or0(speed[i]) / Math.max(1, ...speed.map(or0)), i < 2 ? "#d9534f" : i < 3 ? "#f0ad4e" : "#5cb85c")]));
    if (missing) note(box, `有 ${missing} 项暂时没读到（按 0 计），稍后自动重读。`);
    status("day-status", "更新于 " + hmsNow());
  }

  /* ---------- 在线人数随时间的变化 ---------- */
  const tlCache = new Map(); /* 已经过去的 5 分钟格：数字不会再变，读一次就够 */
  async function loadTimeline() {
    const now = new Date();
    const list = [];
    const seen = new Set();
    allSessions().filter((s) => s && s.time).forEach((s) => {
      const p = String(s.time).split(":").map(Number);
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), p[0] || 0, p[1] || 0, 0, 0);
      if (start > now) return; /* 今天的这一场还没到点 */
      const end = new Date(start.getTime() + ((Number(s.durationSec) || 7200) + 600) * 1000); /* 到结束后 10 分钟 */
      /* 从开播前 5 分钟那一格开始，一格一格排到现在 */
      for (let t = Math.floor((start.getTime() - 300000) / 300000) * 300000; t <= now.getTime() && t <= end.getTime(); t += 300000) {
        if (!seen.has(t)) { seen.add(t); list.push(t); }
      }
    });
    const old = (t) => now.getTime() - t >= 10 * 60000; /* 这一格已经过去 5 分钟以上：数字定型了 */
    const todo = list.filter((t) => !(old(t) && tlCache.has(t)));
    const got = new Map();
    const keysOf = (t) => SOURCES.map(([s]) => `${srcKey(new Date(t))}-${s}`);
    const seqBefore = readSeq;
    (await Promise.all(todo.map((t) => getAll(keysOf(t), true)))).forEach((v, i) => {
      got.set(todo[i], v);
      /* 定型的格子记下来就不重读了；这次没读到、只是沿用了旧数字的，先不记，下一轮再读 */
      const fresh = v.every((x) => x !== null) && keysOf(todo[i]).every((k) => !(staleSeq[k] > seqBefore));
      if (old(todo[i]) && fresh) tlCache.set(todo[i], v);
    });
    const val = (t) => tlCache.get(t) || got.get(t) || [null, null, null];
    const curKey = Math.floor(now.getTime() / 300000) * 300000;
    const mx = Math.max(1, ...list.map((t) => sum(val(t))));
    const rows = [];
    list.forEach((t) => {
      const v = val(t);
      const tot = sum(v);
      if (!tot && t !== curKey && t !== curKey - 300000) return; /* 没人看、又不是最近两格：不列 */
      const bar = el("div", null, "tl-bar");
      SOURCES.forEach(([, , color], i) => {
        if (v[i] > 0) { const sp = el("span"); sp.style.width = (v[i] / mx) * 100 + "%"; sp.style.background = color; bar.appendChild(sp); }
      });
      rows.push([hm(new Date(t)) + "–" + hm(new Date(t + 300000)) + (t === curKey ? "（进行中）" : ""), na(v[0]), na(v[1]), na(v[2]), String(tot), bar]);
    });
    const box = $("st-timeline");
    box.textContent = "";
    if (!rows.length) {
      note(box, "今天还没有数据。");
    } else {
      const wrap = el("div", null, "table-scroll");
      box.appendChild(wrap);
      table(wrap, ["时间", "本机副本", "腾讯云", "本站（GitHub）", "合计（估）", "占比"], rows);
    }
    status("timeline-status", rows.length + " 格 · 更新于 " + hmsNow());
    if (rows.length) note(box, "每一格 = 这 5 分钟里正在播放的设备台数（估），按它当时用的线路分。还没换到新版的观众只在换段的那一刻被记到，会偏少。");
  }

  /* ---------- 流量使用情况 ---------- */
  async function loadTraffic() {
    const now = new Date();
    const d = dkey(now), m = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
    const [wD, wM, pDayC, pDayG, pMonC, pMonG] = await Promise.all([
      getAll(["cloud", "github"].map((s) => `w-${d}-${s}`), true),
      getAll(["cloud", "github"].map((s) => `W-${m}-${s}`), true),
      getAll(CLASSES.map(([c]) => `n-${d}-${c}-cloud`), true),
      getAll(CLASSES.map(([c]) => `n-${d}-${c}-github`), true),
      getAll(CLASSES.map(([c]) => `N-${m}-${c}-cloud`), true),
      getAll(CLASSES.map(([c]) => `N-${m}-${c}-github`), true),
    ]);
    const groups = [wD, wM, pDayC, pDayG, pMonC, pMonG];
    const missing = groups.reduce((a, g) => a + g.filter((v) => v === null).length, 0); /* 没读到的项按 0 计 */
    const playBytes = (vals) => vals.reduce((a, v, i) => a + or0(v) * CLASSES[i][1], 0); /* 在线播放：次数 × 档位大小 */
    const unitBytes = (v) => or0(v) * UNIT; /* 预加载：单位数 × 2000 万字节 */
    const dlDayC = unitBytes(wD[0]), dlDayG = unitBytes(wD[1]), plDayC = playBytes(pDayC), plDayG = playBytes(pDayG);
    const dlMonC = unitBytes(wM[0]), dlMonG = unitBytes(wM[1]), plMonC = playBytes(pMonC), plMonG = playBytes(pMonG);
    const cloudMon = dlMonC + plMonC, ghMon = dlMonG + plMonG;
    const box = $("st-traffic");
    box.textContent = "";
    cards(box, [
      ["今日视频流量（估）", fmtGB(dlDayC + dlDayG + plDayC + plDayG), "全部来源合计"],
      ["本月视频流量（估）", fmtGB(cloudMon + ghMon), "全部来源合计"],
      ["本月走腾讯云的（估）", fmtGB(cloudMon), `流量费约 ¥${((cloudMon / 1e9) * CLOUD_YUAN_PER_GB).toFixed(1)}（按每 GB ${CLOUD_YUAN_PER_GB} 元）`],
      ["本月走 GitHub 的（估）", fmtGB(ghMon), `软限制 ${LIMIT_GB} GB，已占 ${(ghMon / (LIMIT_GB * 1e9) * 100).toFixed(1)}%`,
        ghMon > LIMIT_GB * 0.9e9 ? "#d9534f" : ghMon > LIMIT_GB * 0.7e9 ? "#f0ad4e" : ""],
    ]);
    barLine(box, "本月 GitHub 流量与软限制", [[ghMon, "#5bc0de"], [Math.max(0, LIMIT_GB * 1e9 - ghMon), "#e5e5e5"]], LIMIT_GB * 1e9, `${fmtGB(ghMon)} / ${LIMIT_GB} GB`);
    table(box, ["流量（估）", "预加载 · 腾讯云", "预加载 · 本站", "在线播放 · 腾讯云", "在线播放 · 本站", "合计"], [
      ["今日", fmtGB(dlDayC), fmtGB(dlDayG), fmtGB(plDayC), fmtGB(plDayG), fmtGB(dlDayC + dlDayG + plDayC + plDayG)],
      ["本月", fmtGB(dlMonC), fmtGB(dlMonG), fmtGB(plMonC), fmtGB(plMonG), fmtGB(cloudMon + ghMon)],
    ]);
    note(box, "按“次数 × 文件大小”折算（预加载按每 2000 万字节记一次），不含页面本身（每次打开约 0.1 MB）。这是网站自己的记账，不是腾讯云或 GitHub 的官方数字。"
      + (missing ? `（有 ${missing} 项暂时没读到，数字可能偏小，稍后自动重读）` : ""));
    status("traffic-status", "更新于 " + hmsNow());
  }

  /* ==========================================================
     本地数据库（IndexedDB）：按天存"访问人数"和"终端明细"
     ========================================================== */
  const store = (() => {
    let db = null;
    let opening = null;
    const mem = new Map(); /* 打不开数据库时退回到内存（关掉页面就没了） */
    const open = () => {
      if (opening) return opening;
      opening = new Promise((res) => {
        try {
          const q = indexedDB.open("jjq-admin", 1);
          q.onupgradeneeded = () => { if (!q.result.objectStoreNames.contains("days")) q.result.createObjectStore("days", { keyPath: "k" }); };
          q.onsuccess = () => { db = q.result; res(true); };
          q.onerror = () => res(false);
          q.onblocked = () => res(false);
        } catch (e) { res(false); }
      });
      return opening;
    };
    const req = (mode, fn) => open().then((ok) => new Promise((res) => {
      if (!ok) { res(null); return; }
      try {
        const t = db.transaction("days", mode);
        const r = fn(t.objectStore("days"));
        let out = null;
        if (r) { r.onsuccess = () => { out = r.result; }; r.onerror = () => { out = null; }; }
        t.oncomplete = () => res(out);
        t.onerror = () => res(null);
        t.onabort = () => res(null);
      } catch (e) { res(null); }
    }));
    return {
      async get(k) {
        const out = await req("readonly", (s) => s.get(k));
        return out == null ? (mem.get(k) || null) : out;
      },
      async put(rec) {
        mem.set(rec.k, rec);
        await req("readwrite", (s) => s.put(rec));
      },
      async all() {
        const out = await req("readonly", (s) => s.getAll());
        const merged = Array.isArray(out) ? out.slice() : [];
        const seen = new Set(merged.map((r) => r.k));
        mem.forEach((r, k) => { if (!seen.has(k)) merged.push(r); });
        return merged;
      },
    };
  })();
  const dailyRecs = new Map(); /* 访问人数：day → 记录 */
  const devRecs = new Map();   /* 终端明细：day → { at, rows, now } */
  let lastSync = 0;
  let dailyBusy = false;
  let devBusy = false;
  let loadedResolve = null;
  const loaded = new Promise((r) => { loadedResolve = r; }); /* 本机数据库里存过的记录都读进来了（补存要等这一步，不然不知道哪些日子已经存过） */

  /* 存（或更新）某一天的访问人数；这次没读到的项保留上次的 */
  async function putDaily(day, part) {
    const old = dailyRecs.get(day) || {};
    const rec = { day, at: Date.now(), visits: {}, joined: {}, ended: {}, toF: {}, toD: {}, events: {}, srcDay: {}, blocked: {}, storedAll: null, pageOpens: null, home: null, homeOpens: null, final: false, empty: false, verOk: false, homeOk: false };
    ["visits", "joined", "ended", "toF", "toD", "events", "srcDay", "blocked"].forEach((f) => { rec[f] = Object.assign({}, old[f] || {}, part[f] || {}); });
    ["storedAll", "pageOpens", "home", "homeOpens"].forEach((f) => { if (part[f] != null) rec[f] = part[f]; else if (old[f] != null) rec[f] = old[f]; });
    ["final", "empty", "verOk", "homeOk"].forEach((f) => { rec[f] = part[f] != null ? !!part[f] : !!old[f]; });
    rec.at = Date.now();
    dailyRecs.set(day, rec);
    await store.put(Object.assign({ k: "v:" + day }, rec));
    return rec;
  }
  /* 核心三项（每场：到访 / 加入播放 / 播完）是不是都读到了 */
  const complete = (rec) => sessions().every((s) => [rec.visits, rec.joined, rec.ended].every((o) => typeof o[s.id] === "number"));
  const coreZero = (rec) => ![rec.visits, rec.joined, rec.ended].some((o) => Object.values(o).some((v) => v > 0));

  const filledRec = (rec) => ["visits", "joined", "ended", "events", "srcDay", "blocked"].reduce((a, f) => a + Object.values(rec[f] || {}).filter((v) => typeof v === "number").length, 0)
    + (typeof rec.storedAll === "number" ? 1 : 0) + (typeof rec.pageOpens === "number" ? 1 : 0);
  /* 云端的记录要不要替换本机的：定型的优先；一样定型（或一样没定型）时，只有项数更多才替换 */
  const betterRec = (rec, old) => !old || (rec.final !== !!old.final ? !!rec.final : filledRec(rec) > filledRec(old));
  const numMap = (o) => {
    const out = {};
    if (o && typeof o === "object") Object.keys(o).slice(0, 12).forEach((k) => { const v = o[k]; if (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 1e9) out[k] = v; });
    return out;
  };
  let cloudOk = false; /* 云端的"访问人数"接口这次用上了没有 */
  const cloudSet = new Set(); /* 云端已经存好的日子 */
  /* 云端取回的记录并进本机；返回换了几条 */
  async function mergeCloud(list) {
    let n = 0;
    for (const r of Array.isArray(list) ? list : []) {
      if (!r || typeof r.day !== "string" || !/^\d{4}-\d\d-\d\d$/.test(r.day)) continue;
      const old = dailyRecs.get(r.day);
      const rec = { k: "v:" + r.day, day: r.day, at: Date.now(), visits: numMap(r.visits), joined: numMap(r.joined), ended: numMap(r.ended), events: numMap(r.events), srcDay: numMap(r.srcDay), blocked: numMap(r.blocked),
        /* 其中 D / F 用户、老地址那两个数云端程序不存：留着本机原来那几项 */
        toF: Object.assign({}, (old && old.toF) || {}, numMap(r.toF)), toD: Object.assign({}, (old && old.toD) || {}, numMap(r.toD)), verOk: !!(old && old.verOk),
        home: old && typeof old.home === "number" ? old.home : null, homeOpens: old && typeof old.homeOpens === "number" ? old.homeOpens : null, homeOk: !!(old && old.homeOk),
        storedAll: typeof r.storedAll === "number" ? r.storedAll : null, pageOpens: typeof r.pageOpens === "number" ? r.pageOpens : null, final: !!r.final, empty: !!r.empty };
      if (!betterRec(rec, old)) continue;
      dailyRecs.set(r.day, rec);
      await store.put(rec);
      n += 1;
    }
      return n;
  }

  /* 老地址的两个数（云端程序不读）：from 到 to 这些日子里已经存定（或有数据）而这两项还没读的，在本机补读一遍（一轮最多 3 天，每天 2 个键）。返回有没有改动 */
  async function backfillHome(from, to) {
    let changed = false;
    const homeDays = eachDay(from, to).filter((day) => { const r = dailyRecs.get(day); return r && !r.empty && !r.homeOk; }).reverse().slice(0, 3);
    for (const day of homeDays) {
      const v = await getAll(homeKeys(day), true);
      const rec = dailyRecs.get(day);
      const rec2 = await putDaily(day, homePart(v));
      if (JSON.stringify(rec) !== JSON.stringify(rec2)) changed = true;
      await sleep(60);
    }
    return changed;
  }

  /* 补存访问人数。先看云端：一次请求就能取回一段日子（换电脑、清了浏览器数据也丢不了）；
     本机已经存好的日子传上去；还缺的日子让云端自己去读（不占这个网络的次数）；
     云端这条路走不通（没填口令、连不上、还是旧版）才在本机一项一项读 */
  async function syncDaily() {
    if (dailyBusy) return;
    dailyBusy = true;
    let changed = false;
    try {
      await loaded;
      const now = new Date();
      const today = dkey(now);
      const yesterday = addDays(today, -1);
      /* 零点半以后"昨天"才算定型；之前的读数还会变，先不存 */
      if (yesterday < FIRST_DAY || dayStart(today).getTime() + 30 * 60000 > now.getTime()) { lastSync = Date.now(); return; }
      const settled = (day) => { const r = dailyRecs.get(day); return !!(r && (r.final || r.empty)); };
      cloudOk = false;
      let useLocal = true; /* 剩下的日子要不要在本机直接读 */
      if (apiOk && apiKey) {
        const r = await api("/visits?from=" + FIRST_DAY + "&to=" + yesterday);
        if (r.ok && r.j && Array.isArray(r.j.days)) {
          cloudOk = true;
          cloudSet.clear();
          r.j.days.forEach((x) => { if (x && x.final && !x.empty) cloudSet.add(x.day); }); /* 只数有数据的日子，和前面"访问人数 N 天"一个数法 */
          if (await mergeCloud(r.j.days)) changed = true;
          /* 本机已经存好、云端还没有（或没存全）的日子：传上去 */
          const up = [];
          for (const [day, rec] of dailyRecs) {
            if (day < FIRST_DAY || day > yesterday || (!rec.final && !rec.empty)) continue;
            const c = r.j.days.find((x) => x && x.day === day);
            if (c && (c.final || c.empty)) continue;
            up.push({ day, visits: rec.visits, joined: rec.joined, ended: rec.ended, events: rec.events, srcDay: rec.srcDay, blocked: rec.blocked,
              storedAll: rec.storedAll, pageOpens: rec.pageOpens, final: !!rec.final, empty: !!rec.empty });
          }
          for (let i = 0; i < up.length && cloudOk; i += 60) {
            const s = await apiPost("/visits/save", { days: up.slice(i, i + 60) });
            if (s.ok) up.slice(i, i + 60).forEach((rec) => { if (!rec.empty) cloudSet.add(rec.day); });
            else cloudOk = false;
          }
          if (cloudOk) {
            useLocal = false;
            let missing = eachDay(FIRST_DAY, yesterday).filter((day) => !settled(day));
            /* 让云端自己去读：一次读两天（计数服务限次），读完把记录一并带回 */
            for (let i = 0; i < 8 && missing.length; i += 1) {
              const s = await api("/visits/sync?days=2&ses=" + encodeURIComponent(sessions().map((s2) => s2.id).join(",")));
              if (!s.ok || s.status === 401 || (s.j && s.j.ok === false)) { useLocal = true; break; }
              (s.j.days || []).forEach((x) => { if (x && x.final && !x.empty) cloudSet.add(x.day); });
              if (await mergeCloud(s.j.days)) changed = true;
              const left = missing.filter((day) => !settled(day));
              if (left.length >= missing.length) break; /* 没有进展：别在这儿干等，下一轮再看 */
              missing = left;
            }
          }
        }
      }
      if (useLocal) {
        const ses = sessions();
        const n = ses.length;
        for (const day of eachDay(FIRST_DAY, yesterday).reverse()) {
          if (settled(day)) continue; /* 存好（或确认过没数据）的日子不再读 */
          const keys = [
            ...ses.map((s) => `${day}-${s.id}`),        /* 到访 */
            ...ses.map((s) => `${day}-${s.id}-toF`),    /* 其中切到 F 版的次数 */
            ...ses.map((s) => `${day}-${s.id}-toD`),    /* 切回 D 版的次数 */
            ...ses.map((s) => `j-${day}-${s.id}`),      /* 加入播放 */
            ...ses.map((s) => `e-${day}-${s.id}`),      /* 播完 */
            ...EVENTS.map(([k]) => `x-${day}-${k}`),
            ...SOURCES.map(([s]) => `sd-${day}-${s}`),
            `d-${day}-all`,
            ...BLOCKED.map(([k]) => `d-${day}-${k}`),
            `p-${day}`,
          ];
          const v = await getAll(keys, true);
          const part = {
            visits: byId(v.slice(0, n), ses),
            joined: byId(v.slice(3 * n, 4 * n), ses),
            ended: byId(v.slice(4 * n, 5 * n), ses),
            events: byId(v.slice(5 * n, 5 * n + EVENTS.length), EVENTS),
            srcDay: byId(v.slice(5 * n + EVENTS.length, 5 * n + EVENTS.length + SOURCES.length), SOURCES),
            storedAll: v[5 * n + EVENTS.length + SOURCES.length],
            blocked: byId(v.slice(5 * n + EVENTS.length + SOURCES.length + 1, 5 * n + EVENTS.length + SOURCES.length + 1 + BLOCKED.length), BLOCKED),
            pageOpens: v[keys.length - 1],
          };
          Object.assign(part, verPart(v.slice(n, 3 * n), ses));
          part.complete = complete(part);
          part.empty = part.complete && coreZero(part);
          part.final = part.complete;
          const rec = dailyRecs.get(day);
          const rec2 = await putDaily(day, part);
          if (!rec || JSON.stringify(rec) !== JSON.stringify(rec2)) changed = true;
          await sleep(60);
        }
      }
      /* 其中 D / F 用户的两个键云端程序不读：从有版本切换这一天起、已经存定（或有数据）而这两项还没读全的日子，在本机补读一遍 */
      const verDays = eachDay(FIRST_VER_DAY, yesterday).filter((day) => { const r = dailyRecs.get(day); return r && !r.empty && !r.verOk; }).reverse().slice(0, 3);
      for (const day of verDays) {
        const ses = sessions();
        const v = await getAll(verKeys(day, ses), true);
        const rec = dailyRecs.get(day);
        const rec2 = await putDaily(day, verPart(v, ses));
        if (JSON.stringify(rec) !== JSON.stringify(rec2)) changed = true;
        await sleep(60);
      }
      /* 老地址的两个数云端程序也不读：开始记老地址这一天起、已经存定（或有数据）而这两项还没读的日子，在本机补读一遍 */
      if (await backfillHome(FIRST_HOME_DAY, yesterday)) changed = true;
      lastSync = Date.now();
    } finally {
      dailyBusy = false;
      renderSavedLine();
      if (changed) queueQuery();
    }
  }

  /* ---------- 终端明细（每台设备一行）：数据来自腾讯云的接收程序，要管理口令 ---------- */
  const API = "https://1577125717-d9et3wufdr.ap-guangzhou.tencentscf.com"; /* 接收程序（腾讯云云函数 jjq-stats 的“函数 URL”）的地址 */
  const KEY_STORE = "jjq_stats_key";
  const apiOk = /^https:\/\/[a-z0-9.-]+\.tencentscf\.com$/.test(API);
  let apiKey = "";
  let keyMsg = "";
  try { apiKey = localStorage.getItem(KEY_STORE) || ""; } catch (e) { /* 忽略 */ }
  const readJson = async (r) => { let j = null; try { j = await r.json(); } catch (e) { /* 回的不是数据 */ } return { status: r.status, ok: !!(j && j.ok), j }; };
  /* 带口令读一个接口；连不上时回 ok: false，不抛错 */
  async function api(path) {
    try { return await readJson(await fetch(API + path + (path.indexOf("?") >= 0 ? "&" : "?") + "k=" + encodeURIComponent(apiKey), { cache: "no-store" })); } catch (e) { return { status: 0, ok: false, j: null }; }
  }
  /* 带口令上传（内容当纯文本发，浏览器不会先发"预检"请求） */
  async function apiPost(path, obj) {
    try {
      return await readJson(await fetch(API + path + (path.indexOf("?") >= 0 ? "&" : "?") + "k=" + encodeURIComponent(apiKey),
        { method: "POST", cache: "no-store", headers: { "Content-Type": "text/plain; charset=utf-8" }, body: JSON.stringify(obj) })); /* 写明 utf-8：带中文的内容（拉黑名单）在有的浏览器里才不会按 GBK 发 */;
    } catch (e) { return { status: 0, ok: false, j: null }; }
  }
  /* 把终端明细按天拉下来存进数据库：过去的日子存过就不再拉，今天的一天更新一次 */
  async function syncDevices() {
    if (devBusy || !apiOk || !apiKey) { renderSavedLine(); return; }
    devBusy = true;
    let changed = false;
    try {
      await loaded;
      const days = await api("/days");
      if (days.status === 401) {
        apiKey = "";
        try { localStorage.removeItem(KEY_STORE); } catch (e) { /* 忽略 */ }
        keyMsg = "口令不对，请重新填写。";
        return;
      }
      if (!days.ok || !Array.isArray(days.j.days)) return;
      keyMsg = "";
      const today = dkey(new Date());
      for (const day of days.j.days.slice().reverse()) { /* 从最近的一天往前 */
        const rec = devRecs.get(day);
        /* 过去的日子：存过一次就不再拉。只有"当天还没过完时存下的"要再拉一次，不然晚上那几场会缺 */
        if (day !== today && rec && rec.at >= dayStart(addDays(day, 1)).getTime()) continue;
        const res = await api("/list?day=" + encodeURIComponent(day));
        if (!res.ok) continue;
        const rows = Array.isArray(res.j.rows) ? res.j.rows : [];
        const data = { k: "d:" + day, day, at: Date.now(), rows, now: res.j.now };
        await store.put(data);
        devRecs.set(day, data);
        changed = true;
      }
    } finally {
      devBusy = false;
      renderSavedLine();
      if (changed) { fillFilters(); queueQuery(); }
    }
  }

  function renderSavedLine() {
    const box = $("q-saved");
    box.textContent = "";
    if (!apiOk) { box.appendChild(el("span", "接收程序还没建好，建好后这里会显示每台设备的明细。")); return; }
    const vDays = Array.from(dailyRecs.values()).filter((r) => !r.empty).map((r) => r.day).sort();
    const dDays = Array.from(devRecs.keys()).sort();
    const busy = dailyBusy || devBusy;
    box.appendChild(el("span", `已保存：访问人数 ${vDays.length} 天${vDays.length ? "（" + vDays[0] + " 起" + (cloudOk && cloudSet.size ? "，云端 " + cloudSet.size + " 天" : "") + "）" : ""} · 终端明细 ${dDays.length} 天${dDays.length ? "（" + dDays[0] + " 起）" : ""} · 上次补存 ${lastSync ? new Date(lastSync).toTimeString().slice(0, 5) : "—"}`));
    const btn = el("button", busy ? "正在补存…" : "补存缺少的日子", "btn btn-mini");
    btn.disabled = busy;
    btn.addEventListener("click", () => { syncDaily(); syncDevices(); });
    box.appendChild(btn);
    if (!apiKey) {
      box.appendChild(el("span", "终端明细需要管理口令（建接收程序时设置的那个），在这台电脑上只需填一次："));
      const inp = el("input");
      inp.type = "password";
      inp.placeholder = "管理口令";
      inp.autocomplete = "off";
      const save = el("button", "保存口令", "btn btn-mini");
      const msg = el("span", keyMsg);
      const go = async () => {
        apiKey = inp.value.trim();
        try { if (apiKey) localStorage.setItem(KEY_STORE, apiKey); } catch (e) { /* 忽略 */ }
        keyMsg = "";
        renderSavedLine();
        await syncDevices();
      };
      save.addEventListener("click", go);
      inp.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
      box.append(inp, save, msg);
    } else if (keyMsg) {
      box.appendChild(el("span", keyMsg));
    }
  }

  /* ---------- 现在在线（昵称）：接收程序每分钟整理一份名单（GET /online，不用口令）；拉黑 / 解除要管理口令 ----------
     名单 {ok, t, n, u: [[设备编号前 6 位, 昵称], …]}；拉黑清单 {ids, names, words}（按设备、按昵称、按词），整份换掉 */
  const ONLINE_MS = 60000;
  const online = { u: [], t: 0, at: 0, err: "", blk: null, blkErr: "", busy: false, calls: 0, rounds: 0 };
  async function fetchOnline() {
    const ac = new AbortController();
    const tm = setTimeout(() => ac.abort(), 8000); /* 接收程序不回应就放弃，绝不卡住 */
    try {
      const j = await (await fetch(API + "/online", { cache: "no-store", signal: ac.signal })).json();
      if (!j || j.ok !== true || !Array.isArray(j.u)) throw new Error("bad");
      online.u = j.u.filter((x) => Array.isArray(x) && typeof x[1] === "string").map((x) => [String(x[0] || ""), x[1]]);
      online.t = Number(j.t) || 0;
      online.at = Date.now();
      online.err = "";
    } catch (e) {
      online.err = "取不到名单（接收程序没回应）";
    } finally { clearTimeout(tm); }
    online.calls += 1;
  }
  const cleanBlock = (j) => {
    const arr = (v) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : []);
    const ids = arr(j && j.ids).map((x) => x.toLowerCase()).filter((x) => /^[0-9a-f]{6}$/.test(x));
    return { ids: Array.from(new Set(ids)), names: Array.from(new Set(arr(j && j.names))), words: Array.from(new Set(arr(j && j.words))) };
  };
  async function fetchBlock() {
    if (!apiKey) { online.blk = null; return; }
    const res = await api("/online/block");
    if (res.status === 401) { online.blkErr = "口令不对：拉黑没做，到“查询统计”那页重新填一次口令"; return; }
    if (!res.ok) { online.blkErr = online.blk ? "" : "拉黑清单没读到（接收程序没回应）"; return; }
    online.blk = cleanBlock(res.j);
    online.blkErr = "";
  }
  /* 整份换掉拉黑清单（页面上的 ✕ / 解除 / 加词都走这里）；成功以后马上重读一次名单 */
  async function setBlock(next) {
    if (online.busy) return;
    online.busy = true;
    renderOnline();
    const res = await apiPost("/online/block", next);
    online.busy = false;
    if (!res.ok) { online.blkErr = res.status === 401 ? "口令不对：没存上" : "没存上（接收程序没回应），稍后再试"; renderOnline(); return; }
    online.blk = cleanBlock(res.j);
    online.blkErr = "";
    await fetchOnline();
    renderOnline();
  }
  const inBlock = (id, name) => {
    const b = online.blk;
    if (!b) return false;
    return (id && b.ids.includes(id)) || b.names.includes(name) || b.words.some((w) => w && name.includes(w));
  };
  function unblockBtn(key, fn, title) {
    const u = el("button", key + "（解除）", "btn btn-mini ol-un");
    u.type = "button";
    u.title = "解除 " + title;
    u.dataset.key = key;
    u.disabled = online.busy;
    u.addEventListener("click", fn);
    return u;
  }
  function renderOnline() {
    const box = $("now-online"), foot = $("online-foot");
    if (!box || !foot) return;
    box.textContent = "";
    foot.textContent = "";
    if (!apiOk) { box.appendChild(el("span", "接收程序还没建好。", "muted")); status("online-status", ""); return; }
    if (!online.at && !online.err) { status("online-status", "读取中…"); return; }
    const b = online.blk;
    const shown = online.err ? [] : online.u.filter(([id, name]) => !inBlock(id, name));
    status("online-status", online.err ? online.err : "更新于 " + new Date(online.at).toTimeString().slice(0, 8) + "（每分钟一次）");
    if (online.err) {
      box.appendChild(el("span", online.err, "muted"));
    } else {
      const n = el("span", "现在 " + shown.length + " 人", "ol-n");
      if (online.u.length !== shown.length) n.textContent += "（另有 " + (online.u.length - shown.length) + " 人已被拉黑，或名字带屏蔽词）";
      box.appendChild(n);
      if (!shown.length) box.appendChild(el("span", "一个人都没有（没到上课的时候很正常）。", "muted"));
      shown.forEach(([id, name]) => {
        const chip = el("span", null, "ol-chip");
        chip.appendChild(el("span", name));
        if (apiKey && b) {
          const x = el("button", "✕", "ol-x");
          x.type = "button";
          x.title = "拉黑“" + name + "”：名单里不再显示这个人";
          x.dataset.name = name;
          x.disabled = online.busy || b.names.includes(name) || (id && b.ids.includes(id));
          x.addEventListener("click", () => { setBlock({ ids: b.ids, names: b.names.concat([name]), words: b.words }); });
          chip.appendChild(x);
        }
        box.appendChild(chip);
      });
    }
    if (apiKey && b) {
      foot.appendChild(el("span", "已拉黑："));
      if (!b.names.length && !b.ids.length && !b.words.length) foot.appendChild(el("span", "没有", "muted"));
      b.names.forEach((name) => foot.appendChild(unblockBtn(name, () => setBlock({ ids: b.ids, names: b.names.filter((x) => x !== name), words: b.words }), "昵称“" + name + "”")));
      b.ids.forEach((id) => foot.appendChild(unblockBtn(id, () => setBlock({ ids: b.ids.filter((x) => x !== id), names: b.names, words: b.words }), "设备 " + id)));
      b.words.forEach((w) => foot.appendChild(unblockBtn(w, () => setBlock({ ids: b.ids, names: b.names, words: b.words.filter((x) => x !== w) }), "词“" + w + "”")));
      const word = el("input");
      word.id = "ol-word";
      word.type = "text";
      word.placeholder = "加一个屏蔽词";
      word.maxLength = 12;
      word.autocomplete = "off";
      const add = el("button", "加词", "btn btn-mini");
      add.id = "ol-word-add";
      add.type = "button";
      add.disabled = online.busy;
      const go = () => { const w = word.value.trim(); if (!w) return; word.value = ""; setBlock({ ids: b.ids, names: b.names, words: b.words.concat([w]) }); };
      add.addEventListener("click", go);
      word.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
      foot.append(el("span", "屏蔽词（名字里带它的，名单里显示成“同学”）："), word, add);
    } else if (apiKey) {
      foot.appendChild(el("span", online.blkErr || "拉黑清单：读取中…", online.blkErr ? "err-text" : "muted"));
    } else {
      foot.appendChild(el("span", "要拉黑谁：先到“查询统计”那页填一次管理口令，这里名字旁边才有 ✕。", "muted"));
    }
    if (online.blkErr && apiKey && b) foot.appendChild(el("span", online.blkErr, "err-text"));
    window.__jqOnline = { n: shown.length, names: shown.map((x) => x[1]), t: online.t, err: online.err, calls: online.calls, block: b ? JSON.parse(JSON.stringify(b)) : null, busy: online.busy, blkErr: online.blkErr };
  }
  async function loadOnline() {
    if (!$("now-online")) return;
    online.rounds += 1;
    await fetchOnline();
    if (apiKey && (!online.blk || online.rounds % 5 === 1)) await fetchBlock(); /* 清单每 5 轮重读一次（在别的电脑上改过也看得到） */
    renderOnline();
  }
  window.__jqOnlineLoad = loadOnline; /* 测试用：马上读一轮（window.__jq 在后面才建，这里不能碰它） */

  /* ==========================================================
     标签页二：查询统计
     ========================================================== */
  const q = {
    kind: "daily", from: "", to: "", ses: "",
    f: { t: "", o: "", b: "", n: "", pre: "", v: "", kw: "" },
    sort: { key: 0, dir: -1 }, /* 默认按日期从新到旧 */
  };
  const KIND_NAME = { daily: "访问人数", devices: "终端明细", sessions: "每场终端明细" }; /* 三种查看方式的名字（标题、导出的文件名都用它） */
  let qTimer = 0;
  window.__jq = { last: null, csv: "" }; /* 诊断 / 测试用 */
  const queueQuery = () => { clearTimeout(qTimer); qTimer = setTimeout(() => { if (!$("tab-query").hidden) runQuery(); }, 800); };
  window.__jq.backfillHome = (from, to) => backfillHome(from, to).then((c) => { if (c) queueQuery(); return c; }); /* 测试用：给一段日子补读老地址的两个数 */

  function fillSessions() {
    const sel = $("q-ses");
    const list = sessions().concat(oldSessions()); /* 计划里已经取消、以前的记录里还有的场次也列出来，好按它筛 */
    const ids = list.map((s) => s.id);
    if (Array.from(sel.options).slice(1).map((o) => o.value).join() === ids.join()) return;
    const cur = q.ses;
    sel.textContent = "";
    const all = el("option", "全部");
    all.value = "";
    sel.appendChild(all);
    list.forEach((s) => { const o = el("option", s.name); o.value = s.id; sel.appendChild(o); });
    sel.value = ids.includes(cur) ? cur : "";
    q.ses = sel.value;
  }
  /* 终端明细的筛选项（终端类型 / 系统 / 浏览器 / 网络 / 页面版本）：从已保存的数据里列出来 */
  function fillFilters() {
    ["t", "o", "b", "n", "v"].forEach((f) => {
      const sel = $("q-f-" + f);
      const cnt = new Map();
      devRecs.forEach((rec) => (rec.rows || []).forEach((r) => { if (r[f]) cnt.set(r[f], (cnt.get(r[f]) || 0) + 1); }));
      const opts = Array.from(cnt.entries()).sort((a, b) => b[1] - a[1] || (a[0] > b[0] ? 1 : -1)).map((x) => x[0]);
      if (Array.from(sel.options).slice(1).map((o) => o.value).join("\n") === opts.join("\n")) return;
      const cur = q.f[f];
      sel.textContent = "";
      const all = el("option", "全部");
      all.value = "";
      sel.appendChild(all);
      opts.forEach((v) => { const o = el("option", v); o.value = v; sel.appendChild(o); });
      sel.value = opts.includes(cur) ? cur : "";
      q.f[f] = sel.value;
    });
  }
  function preset(p) {
    const today = dkey(new Date());
    const t = dayStart(today);
    let from = addDays(today, -6), to = today;
    if (p === "today") from = to = today;
    else if (p === "yesterday") from = to = addDays(today, -1);
    else if (p === "month") from = dkey(new Date(t.getFullYear(), t.getMonth(), 1));
    else if (p === "lastmonth") { from = dkey(new Date(t.getFullYear(), t.getMonth() - 1, 1)); to = dkey(new Date(t.getFullYear(), t.getMonth(), 0)); }
    else if (p === "all") from = FIRST_DAY;
    $("q-from").value = from;
    $("q-to").value = to;
    q.from = from;
    q.to = to;
    document.querySelectorAll("#q-presets button").forEach((b) => b.classList.toggle("is-on", b.dataset.p === p));
    runQuery();
  }
  /* 可排序的列表：cols = [{ t: 表头, raw: r => 排序用的值, cell: r => 显示的文字 }] */
  /* 画出列表并处理点表头排序。numbered = 最前面加一列"序号"（按当前排法的行号，只用于看，不进导出的表格） */
  function sortList(parent, cols, rows, sort, onSort, numbered) {
    const { key, dir } = sort;
    const col = cols[key];
    const empty = (v) => v == null || v === "" || (typeof v === "number" && Number.isNaN(v));
    const data = col ? rows.slice().sort((x, y) => {
      const a = col.raw(x), b = col.raw(y);
      if (empty(a) && empty(b)) return 0;
      if (empty(a)) return 1; /* 空值永远排最后 */
      if (empty(b)) return -1;
      return (a > b ? 1 : a < b ? -1 : 0) * dir;
    }) : rows;
    /* fit = 整张表都露出来：宽度不够时文字折行，不留左右滚动的条 */
    const wrap = el("div", null, "table-scroll fit");
    const tb = el("table", null, "stat-table");
    const thead = el("thead"), tr = el("tr");
    if (numbered) tr.appendChild(el("th", "序号", "num rownum"));
    cols.forEach((c, i) => {
      const th = el("th", c.t, (i ? "num " : "") + "sortable" + (c.nw ? " nw" : "") + (i === key ? (dir > 0 ? " sorted-asc" : " sorted-desc") : ""));
      th.addEventListener("click", () => onSort({ key: i, dir: i === key ? -dir : (textCol(c) ? 1 : -1) }));
      tr.appendChild(th);
    });
    thead.appendChild(tr);
    const tbody = el("tbody");
    data.slice(0, MAX_LIST).forEach((r, n) => {
      const tdr = el("tr");
      if (numbered) tdr.appendChild(el("td", String(n + 1), "num rownum"));
      cols.forEach((c, i) => { const td = el("td", null, (i ? "num" : "") + (c.nw ? " nw" : "")); td.textContent = c.view ? c.view(r) : c.cell(r); tdr.appendChild(td); });
      tbody.appendChild(tdr);
    });
    tb.append(thead, tbody);
    wrap.appendChild(tb);
    parent.appendChild(wrap);
    if (data.length > MAX_LIST) note(parent, `只显示前 ${MAX_LIST} 条；导出的表格里有全部 ${data.length} 条。`);
    return data;
    /* 这一列是文字还是数字：文字的第一次点按从小到大（A→Z），数字的从大到小 */
    function textCol(c) {
      const probe = rows.map(c.raw).find((v) => !empty(v));
      return typeof probe === "string";
    }
  }
  /* 分布小表：数一数每个名字各有多少台（条），画成横条 */
  /* cls：加在盒子上的样式类。“dist-all”给“按地区”用——占满一整行、分两栏，所有地区都摊开（以前只列前 10 个）；
     “dist-wide”给“按浏览器”“按网络”用——占两格，名字和数字都放得下；“dist-days”给“按天”用——日子多的时候可以在里面上下滚 */
  function dist(parent, title, items, keyFn, top, byKeyOrder, cls) {
    const cnt = new Map();
    items.forEach((x) => { const k = keyFn(x) || "未知"; cnt.set(k, (cnt.get(k) || 0) + 1); });
    const list = Array.from(cnt.entries()).sort((a, b) => (byKeyOrder ? (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0) : b[1] - a[1]));
    const shown = top ? list.slice(0, top) : list;
    const total = items.length;
    const box = el("div", null, "dist" + (cls ? " " + cls : ""));
    box.appendChild(el("div", title + (total ? " · " + total : ""), "t"));
    const mx = Math.max(1, ...shown.map((x) => x[1]));
    shown.forEach(([k, n]) => {
      const line = el("div", null, "bar-line");
      line.appendChild(el("span", k, "lb"));
      line.appendChild(track([[n, "#4a90e2"]], mx));
      line.appendChild(el("span", n + "（" + pct(n / total) + "）", "num"));
      box.appendChild(line);
    });
    if (!shown.length) box.appendChild(el("div", "没有数据", "note"));
    if (list.length > shown.length) box.appendChild(el("div", "… 另有 " + (list.length - shown.length) + " 项", "note"));
    parent.appendChild(box);
  }
  const toCsv = (cols, rows) => {
    const esc = (v) => { const s = v == null ? "" : String(v); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const lines = [cols.map((c) => esc(c.t)).join(",")];
    rows.forEach((r) => lines.push(cols.map((c) => esc(c.cell(r))).join(",")));
    return "\ufeff" + lines.join("\r\n"); /* 带 BOM：用 Excel 打开中文不乱码 */
  };
  function download(name, text) {
    const u = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
    const a = el("a");
    a.href = u;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(u); a.remove(); }, 2000);
  }

  const SRC = { local: "本机副本", cloud: "腾讯云在线", github: "本站在线" };
  const WHY = Object.fromEntries ? Object.fromEntries(BLOCKED) : BLOCKED.reduce((o, [k, v]) => { o[k] = v; return o; }, {});
  const devType = (r) => r.t + (r.o || r.b ? "（" + [r.o, r.b].filter(Boolean).join(" · ") + "）" : "");
  const devRegion = (r) => ([r.p, r.ci].filter(Boolean).join(" ") || "未知") + (r.i ? " " + r.i : "");
  /* 列表里显示用的短地名：去掉"省""市"这些后缀（导出的表格里还是全称） */
  const shortPlace = (s) => String(s || "").replace(/(壮族|回族|维吾尔)?自治区$/, "").replace(/^([\u4e00-\u9fa5]{2})[\u4e00-\u9fa5]族自治州$/, "$1").replace(/[省市]$/, "");
  const devRegionShort = (r) => ([shortPlace(r.p), shortPlace(r.ci)].filter(Boolean).join(" ") || "未知") + (r.i ? " " + r.i : "");
  const preText = (r) => r.pre === "done" ? "已完成" : r.pre === "part" ? "未完成 " + r.preN + "/" + r.preT : r.pre === "blocked" ? "受阻（" + (WHY[r.why] || r.why || "?") + "）" : r.pre === "off" ? "未开启" : r.v ? "不可用" : "旧版页面";
  const preGroup = (r) => (r.pre === "done" || r.pre === "part" || r.pre === "blocked" || r.pre === "off" ? r.pre : "other");
  const ffVal = (r) => (r.ff !== "" && r.ff != null && Number(r.ff) > 0 ? Number(r.ff) : null);
  /* 终端明细列表的列：原来那 17 列（去掉只在单天内才有意义的"序号"），前面多一列日期。
     nw = 这一列不折行（日期、时间、数字）；没标的列宽度不够时可以折成两行 */
  const devCols = (now) => [
    { t: "日期", raw: (r) => r.day, cell: (r) => r.day, nw: true },
    { t: "昵称", raw: (r) => r.name || "", cell: (r) => r.name || "—", nw: true }, /* 观众在播放页上填的昵称（2027-01-02 起；云端记录里带着 name） */
    { t: "终端类型", raw: devType, cell: devType },
    { t: "地区", raw: devRegion, cell: devRegion, view: devRegionShort },
    { t: "登入时间", raw: (r) => r.first, cell: (r) => hms(r.first), nw: true },
    { t: "登出时间", raw: (r) => (now - r.last <= 150 ? Infinity : r.last), cell: (r) => (now - r.last <= 150 ? "在线中" : hms(r.last)), nw: true },
    { t: "预存", raw: (r) => preText(r), cell: preText },
    { t: "观看时长", raw: (r) => Number(r.play) || 0, cell: (r) => dur(r.play), nw: true },
    { t: "速度", raw: (r) => Number(r.spd) || 0, cell: (r) => (Number(r.spd) > 0 ? r.spd + " KB/秒" : "—"), nw: true },
    { t: "播放源", raw: (r) => ((r.pl === "1" || ffVal(r) != null) && SRC[r.src] ? SRC[r.src] : ""), cell: (r) => ((r.pl === "1" || ffVal(r) != null) ? (SRC[r.src] || "—") : "—") + (r.pl === "1" ? " · 正在播放" : "") },
    { t: "场次", raw: (r) => r.ses || "", cell: (r) => (r.ses ? sesName(r.ses) : "—") },
    { t: "首帧用时", raw: ffVal, cell: (r) => (ffVal(r) != null ? (ffVal(r) / 1000).toFixed(1) + " 秒" + (r.ffs ? (r.ffs === "local" ? "（本机副本）" : "（走网络）") : "") : "—") },
    { t: "卡顿 / 重连", raw: (r) => (Number(r.waits) || 0) + (Number(r.reloads) || 0), cell: (r) => r.waits + " 次 / " + r.reloads + " 次" + (r.stalls ? "（卡住 " + r.stalls + "）" : "") },
    { t: "网络", raw: (r) => r.n || "", cell: (r) => r.n || "—" },
    { t: "屏幕", raw: (r) => r.s || "", cell: (r) => r.s || "—", nw: true },
    { t: "打开", raw: (r) => Number(r.opens) || 0, cell: (r) => r.opens + " 次", nw: true },
    { t: "版本", raw: (r) => r.v || "", cell: (r) => r.v || "旧版", nw: true },
    { t: "加桌面", raw: (r) => (r.st === "1" ? 1 : 0), cell: (r) => (r.st === "1" ? "是" : "否"), nw: true },
  ];

  function runQuery() {
    const today = dkey(new Date());
    const from = q.from || addDays(today, -6), to = q.to || today;
    const days = eachDay(from, to);
    $("q-scope").textContent = `${from} 至 ${to}（共 ${days.length} 天）· ${KIND_NAME[q.kind] || "终端明细"}`;
    const stats = $("q-stats"), list = $("q-list");
    stats.textContent = "";
    list.textContent = "";
    qCols = [];
    qSorted = [];
    window.__jq.last = { kind: q.kind, from, to };
    if (q.kind === "daily") queryDaily(days, stats, list);
    else if (q.kind === "sessions") querySessions(days, stats, list);
    else queryDevices(days, stats, list);
  }
  let qCols = [];   /* 当前列表的列（导出用） */
  let qSorted = []; /* 当前列表排好序的全部行（导出用） */

  function queryDaily(days, stats, list) {
    const rows = days.map((d) => dailyRecs.get(d)).filter((r) => r && !r.empty).map((r) => ({ day: r.day, v: r.visits || {}, j: r.joined || {}, e: r.ended || {}, f: r.toF || {}, d: r.toD || {}, h: num(r.home), ho: num(r.homeOpens) }));
    /* 计划里已经取消的场次（比如晚课1）：这段时间的记录里有它的数、或者就是按它筛的，才列出来 */
    const old = oldSessions().filter((o) => q.ses === o.id || rows.some((r) => [r.v, r.j, r.e].some((m) => or0(m[o.id]) > 0)));
    const all = sessions().concat(old);
    const ses = q.ses ? all.filter((s) => s.id === q.ses) : all;
    const add = (f) => rows.reduce((a, r) => a + ses.reduce((b, s) => b + or0(f(r)[s.id]), 0), 0);
    /* 某场在一段时间里的 [D 用户, F 用户]：这天在有版本切换之前 = 人人都是 D；之后的日子两项没读全就是 null（不拿一部分冒充全部） */
    const verSum = (sid) => {
      let d = 0, f = 0;
      for (const r of rows) {
        const x = r.day < FIRST_VER_DAY ? [or0(r.v[sid]), 0] : verSplit(num(r.v[sid]), num(r.f[sid]), num(r.d[sid]));
        if (!x || x[0] == null) return null;
        d += x[0]; f += x[1];
      }
      return [d, f];
    };
    const tv = add((r) => r.v), tj = add((r) => r.j), te = add((r) => r.e);
    let maxDay = null, maxV = -1;
    rows.forEach((r) => { const n = ses.reduce((b, s) => b + or0(r.v[s.id]), 0); if (n > maxV) { maxV = n; maxDay = r.day; } });
    cards(stats, [
      ["有数据的天数", rows.length + " 天"],
      ["到访合计", fmtInt(tv) + " 人次", "每台设备每场记一次"],
      ["加入播放合计", fmtInt(tj) + " 人次"],
      ["播完合计", fmtInt(te) + " 人次", tj ? "播完率 " + pct(te / tj) : ""],
      ["日均到访", rows.length ? (tv / rows.length).toFixed(1) : "—", "按有数据的天数平均"],
      ["到访最多的一天", maxDay || "—", maxDay ? weekday(maxDay) + " · " + fmtInt(maxV) + " 人次" : ""],
    ]);
    if (!q.ses && all.length > 1) {
      h3(stats, "按场次");
      const t = all.map((s) => {
        const v = rows.reduce((a, r) => a + or0(r.v[s.id]), 0), j = rows.reduce((a, r) => a + or0(r.j[s.id]), 0), e = rows.reduce((a, r) => a + or0(r.e[s.id]), 0);
        const x = verSum(s.id);
        return [s.name, fmtInt(v), x ? fmtInt(x[0]) : "—", x ? fmtInt(x[1]) : "—", fmtInt(j), fmtInt(e), j ? pct(e / j) : "—"];
      });
      const td = all.reduce((a, s) => { const x = verSum(s.id); return x == null ? null : a + x[0]; }, 0), tf = all.reduce((a, s) => { const x = verSum(s.id); return x == null ? null : a + x[1]; }, 0);
      /* 老地址：只有“到访”一个数（这段日子里有数的那几天加起来），不是场次、不进合计 */
      const hv = rows.reduce((a, r) => a + or0(r.h), 0), hn = rows.filter((r) => r.h != null).length;
      table(stats, ["场次", "到访", "其中 D 用户", "其中 F 用户", "加入播放", "播完", "播完率"], t.concat([
        ["合计", fmtInt(tv), td == null ? "—" : fmtInt(td), tf == null ? "—" : fmtInt(tf), fmtInt(tj), fmtInt(te), tj ? pct(te / tj) : "—"],
        [HOME.name, hn ? fmtInt(hv) : "—", "—", "—", "—", "—", "—"],
      ]));
    }
    const cols = [
      { t: "日期", raw: (r) => r.day, cell: (r) => r.day },
      { t: "星期", raw: (r) => weekday(r.day), cell: (r) => weekday(r.day) },
      ...ses.flatMap((s) => [
        { t: s.name + " 到访", raw: (r) => num(r.v[s.id]), cell: (r) => na(r.v[s.id]) },
        { t: s.name + " 加入播放", raw: (r) => num(r.j[s.id]), cell: (r) => na(r.j[s.id]) },
        { t: s.name + " 播完", raw: (r) => num(r.e[s.id]), cell: (r) => na(r.e[s.id]) },
      ]),
      { t: "当日到访", raw: (r) => all.reduce((a, s) => a + or0(r.v[s.id]), 0), cell: (r) => String(all.reduce((a, s) => a + or0(r.v[s.id]), 0)) },
      { t: "当日加入播放", raw: (r) => all.reduce((a, s) => a + or0(r.j[s.id]), 0), cell: (r) => String(all.reduce((a, s) => a + or0(r.j[s.id]), 0)) },
      { t: "当日播完", raw: (r) => all.reduce((a, s) => a + or0(r.e[s.id]), 0), cell: (r) => String(all.reduce((a, s) => a + or0(r.e[s.id]), 0)) },
      /* 老地址（首页停用以后还来打开首页的设备）：不算在“当日到访”里 */
      { t: HOME.name + " 到访", raw: (r) => r.h, cell: (r) => na(r.h) },
      { t: HOME.name + " 打开", raw: (r) => r.ho, cell: (r) => na(r.ho) },
    ];
    qCols = cols;
    $("q-count").textContent = `共 ${rows.length} 天`;
    qSorted = sortList(list, cols, rows, q.sort, (s) => { q.sort = s; runQuery(); });
    window.__jq.last.rows = qSorted;
    if (!rows.length) note(list, "这个时间段里还没有保存下来的访问人数" + (dailyBusy ? "（正在读取，稍等一会儿）" : "（可以点下面的“补存缺少的日子”）") + "。");
  }

  /* 终端明细的筛选条件。skipSes = 不看"场次"那一条（每场终端明细是按记录里的场次分行的，不走这里） */
  /* 这一条记录里有没有这一场：新存法（记录里有 ss）看 ss——这一天里待过的每一场都在里面；老存法只有 r.ses（这一天最后一场）。
     以前只看 r.ses：一场放完以后设备再上报，场次一栏就是空的，按场次筛出来的只剩“最后一次上报正好在播”的那几台
     （12-29 早课 133 台在看，筛早课只出来 27 台） */
  function inSession(r, sid) {
    const ss = ssOf(r);
    return Object.keys(ss).length ? !!ss[sid] : r.ses === sid;
  }
  function matchDev(r, skipSes) {
    if (!skipSes && q.ses && !inSession(r, q.ses)) return false;
    const f = q.f;
    if ((f.t && r.t !== f.t) || (f.o && r.o !== f.o) || (f.b && r.b !== f.b) || (f.n && r.n !== f.n) || (f.v && r.v !== f.v)) return false;
    if (f.pre && preGroup(r) !== f.pre) return false;
    const kw = f.kw.trim().toLowerCase();
    if (kw && ![r.p, r.ci, r.i, r.t, r.o, r.b, r.s, r.n, r.v, r.name].join(" ").toLowerCase().includes(kw)) return false; /* 关键字也能搜昵称 */
    return true;
  }

  function queryDevices(days, stats, list) {
    const now = Math.floor(Date.now() / 1000);
    const rows = [];
    days.forEach((d) => {
      const rec = devRecs.get(d);
      if (!rec || !rec.rows) return;
      rec.rows.forEach((r) => { if (matchDev(r)) rows.push(Object.assign({ day: d }, r)); });
    });
    /* 按设备去重：同一台跨天只算一台，属性取最近一天的 */
    const byDev = new Map();
    rows.forEach((r) => {
      let m = byDev.get(r.id);
      if (!m) { m = { id: r.id, watched: false, preDone: false, desk: false, latest: r }; byDev.set(r.id, m); }
      if (Number(r.play) > 0 || ffVal(r) != null) m.watched = true;
      if (r.pre === "done") m.preDone = true;
      if (r.st === "1") m.desk = true;
      if (r.last > m.latest.last) m.latest = r;
    });
    const devs = Array.from(byDev.values());
    const nDev = devs.length;
    const nWatch = devs.filter((m) => m.watched).length;
    const nPre = devs.filter((m) => m.preDone).length;
    const nDesk = devs.filter((m) => m.desk).length;
    const ffs = rows.map(ffVal).filter((x) => x != null);
    const playSec = rows.reduce((a, r) => a + (Number(r.play) || 0), 0);
    cards(stats, [
      ["设备数", fmtInt(nDev) + " 台", "按设备编号去重，同一台跨天只算一台"],
      ["记录条数", fmtInt(rows.length) + " 条", "每台设备每天一条"],
      ["看过播放的设备", fmtInt(nWatch) + " 台", nDev ? "占 " + pct(nWatch / nDev) : ""],
      ["完成预加载的设备", fmtInt(nPre) + " 台", nDev ? "占 " + pct(nPre / nDev) : ""],
      ["加到桌面的设备", fmtInt(nDesk) + " 台", nDev ? "占 " + pct(nDesk / nDev) : ""],
      ["平均首帧用时", ffs.length ? (ffs.reduce((a, b) => a + b, 0) / ffs.length / 1000).toFixed(1) + " 秒" : "—", ffs.length ? ffs.length + " 次出画面" : ""],
      ["累计观看时长", dur(playSec), nWatch ? "看过播放的设备平均每台 " + dur(playSec / nWatch) : ""],
    ]);
    h3(stats, "分布（台数按设备去重；“按天”是每天有多少条记录；“按地区”所有地区都列出来）");
    const grid = el("div", null, "dist-grid");
    stats.appendChild(grid);
    dist(grid, "按天", rows, (r) => r.day, 0, true, "dist-days");
    const latest = devs.map((m) => m.latest); /* 每台设备取最近一天的记录 */
    dist(grid, "按终端类型", latest, (r) => r.t);
    dist(grid, "按系统", latest, (r) => r.o);
    dist(grid, "按浏览器", latest, (r) => r.b, 0, false, "dist-wide");
    dist(grid, "按网络", latest, (r) => r.n, 0, false, "dist-wide");
    dist(grid, "按地区", latest, (r) => r.p, 0, false, "dist-all"); /* 所有地区都列出来 */
    /* 按场次：一台设备待过一场就算一次（选了场次就只算这一场） */
    dist(grid, "按场次（一台一场算一次）", sessionPairs(latest).filter((x) => !q.ses || x.sid === q.ses), (x) => (x.sid ? sesName(x.sid) : "—"));
    dist(grid, "按页面版本", latest, (r) => r.v);
    const cols = devCols(now);
    qCols = cols;
    $("q-count").textContent = `共 ${fmtInt(rows.length)} 条 · ${fmtInt(nDev)} 台`;
    qSorted = sortList(list, cols, rows, q.sort, (s) => { q.sort = s; runQuery(); }, true);
    window.__jq.last.rows = qSorted;
    if (!rows.length) note(list, "这个时间段里没有符合条件的终端明细" + (apiKey ? "" : "（先在下面填管理口令）") + "。");
  }

  /* ---------- 每场的终端明细：一台设备在一场里一行 ---------- */
  /* 这一场这一天几点放完：按播放计划算（开始时刻 + 时长）。计划里算不出来的场次，按这一天里最后一次"正在播放"的时刻算 */
  function sessionEnds(day, rec) {
    const out = {};
    const base = dayStart(day).getTime() / 1000;
    allSessions().forEach((s) => {
      const m = /^\s*(\d{1,2}):(\d{2})/.exec(String((s && s.time) || ""));
      const len = Number(s && s.durationSec);
      if (!s || !s.id || !m || !(len > 0)) return;
      out[s.id] = base + (+m[1]) * 3600 + (+m[2]) * 60 + len;
    });
    const last = {};
    (rec.rows || []).forEach((r) => { Object.entries(ssOf(r)).forEach(([sid, o]) => { if (!out[sid] && Number(o.lp) > (last[sid] || 0)) last[sid] = Number(o.lp); }); });
    Object.entries(last).forEach(([sid, t]) => { if (t) out[sid] = t + 95; });
    return out;
  }
  const ssOf = (r) => (r && r.ss && typeof r.ss === "object" ? r.ss : {});
  /* 这些设备的记录里各有哪几场：一台设备一场算一次（新存法这一天待过的每一场都算；老存法只有最后一场；一场都没有的记成“—”） */
  function sessionPairs(recs) {
    const out = [];
    recs.forEach((r) => {
      const keys = Object.keys(ssOf(r));
      (keys.length ? keys : [r.ses || ""]).forEach((sid) => out.push({ id: r.id, sid }));
    });
    return out;
  }
  /* 场次的名字：播放计划里有的用名字；计划里已经没有的（比如以前放过的场次）就直接写编号 */
  const sesLabel = (sid) => (sessions().some((s) => s.id === sid) || oldSessions().some((o) => o.id === sid) ? sesName(sid) : sid);
  const DEV_KEYS = ["id", "name", "first", "last", "t", "o", "b", "p", "ci", "i", "n", "s", "v", "st", "pre", "preN", "preT", "why", "spd"]; /* name：观众填的昵称 */
  /* 一场里的一行 = 哪一天、哪一场、这场里的情况（几点进来、看了多久……），再加上这台设备的属性（类型、地区、预存……） */
  function sessionRows(days, now) {
    const out = [];
    days.forEach((day) => {
      const rec = devRecs.get(day);
      if (!rec || !rec.rows) return;
      const ends = sessionEnds(day, rec);
      rec.rows.forEach((r) => {
        if (!matchDev(r, true)) return;
        const dev = {};
        DEV_KEYS.forEach((k) => { if (r[k] != null) dev[k] = r[k]; });
        const keys = Object.keys(ssOf(r));
        if (!keys.length) {
          /* 老存法的记录：一整天合在一起、只记了最后一场。照旧列一行，标明是合并的；没看过也没记场次的就不列了 */
          if (!r.ses && !(Number(r.play) > 0) && ffVal(r) == null) return;
          out.push(Object.assign({ day, sid: r.ses || "", legacy: true, f: r.first, l: r.last, play: Number(r.play) || 0,
            j: Number(r.play) > 0 || ffVal(r) != null ? 1 : 0, lp: 0, waits: r.waits, reloads: r.reloads, stalls: r.stalls,
            src: r.src || "", ff: r.ff || "", ffs: r.ffs || "", end: ends[r.ses] || 0 }, dev));
          return;
        }
        keys.forEach((sid) => {
          const o = ssOf(r)[sid] || {};
          out.push(Object.assign({ day, sid, legacy: false, f: o.f, l: o.l, play: o.play, j: o.j, lp: o.lp, waits: o.waits, reloads: o.reloads, stalls: o.stalls,
            src: o.src || "", ff: o.ff || "", ffs: o.ffs || "", end: ends[sid] || 0 }, dev));
        });
      });
    });
    const order = sessions().map((s) => s.id);
    /* 计划里已经取消的场次（比如晚课1）排在头两场中间（以前它就在早课和晚课2 之间） */
    const rank = (sid) => { const i = order.indexOf(sid); if (i >= 0) return i; return OLD_SESSIONS.some((o) => o.id === sid) ? 0.5 : 99; };
    return out.sort((x, y) => (x.day < y.day ? 1 : x.day > y.day ? -1 : 0) || rank(x.sid) - rank(y.sid) || (x.f || 0) - (y.f || 0));
  }
  /* 这一台在这一场的结果。上报约一分钟一次，所以"还在看"的界线是两三分钟 */
  function sesResult(x, now) {
    if (x.legacy) return "—";
    const end = x.end || 0;
    const live = !!end && now < end + 100; /* 这一场还没放完（或刚放完一两分钟，最后的上报还在路上） */
    if (!x.j) return live && now - x.l < 150 ? "在线（没在播）" : "没播起来";
    if (!end) return "看过";
    if (x.lp >= end - 95) return "看到最后";
    if (live && now - x.lp < 150) return "在看";
    return "中途离开";
  }
  const sesCols = (now) => [
    { t: "日期", raw: (x) => x.day, cell: (x) => x.day, nw: true },
    { t: "场次", raw: (x) => x.sid, cell: (x) => (x.legacy ? (x.sid ? sesLabel(x.sid) + "（整天合并）" : "（整天合并）") : sesLabel(x.sid)), nw: true },
    { t: "昵称", raw: (x) => x.name || "", cell: (x) => x.name || "—", nw: true },
    { t: "终端类型", raw: devType, cell: devType },
    { t: "地区", raw: devRegion, cell: devRegion, view: devRegionShort },
    { t: "进入时间", raw: (x) => x.f, cell: (x) => hms(x.f), nw: true },
    { t: "最后在线", raw: (x) => (now - x.l <= 150 ? Infinity : x.l), cell: (x) => (now - x.l <= 150 ? "在线中" : hms(x.l)), nw: true },
    { t: "观看时长", raw: (x) => Number(x.play) || 0, cell: (x) => dur(x.play), nw: true },
    { t: "结果", raw: (x) => sesResult(x, now), cell: (x) => sesResult(x, now), nw: true },
    { t: "首帧用时", raw: ffVal, cell: (x) => (ffVal(x) != null ? (ffVal(x) / 1000).toFixed(1) + " 秒" + (x.ffs ? (x.ffs === "local" ? "（本机副本）" : "（走网络）") : "") : "—"), nw: true },
    { t: "卡顿 / 重连", raw: (x) => (Number(x.waits) || 0) + (Number(x.reloads) || 0), cell: (x) => (Number(x.waits) || 0) + " 次 / " + (Number(x.reloads) || 0) + " 次" + (x.stalls ? "（卡住 " + x.stalls + "）" : ""), nw: true },
    { t: "播放源", raw: (x) => (x.j && SRC[x.src] ? SRC[x.src] : ""), cell: (x) => (x.j ? SRC[x.src] || "—" : "—") },
    { t: "预存", raw: (x) => preText(x), cell: (x) => preText(x) },
    { t: "网络", raw: (x) => x.n || "", cell: (x) => x.n || "—" },
    { t: "屏幕", raw: (x) => x.s || "", cell: (x) => x.s || "—", nw: true },
    { t: "版本", raw: (x) => x.v || "", cell: (x) => x.v || "旧版", nw: true },
    { t: "加桌面", raw: (x) => (x.st === "1" ? 1 : 0), cell: (x) => (x.st === "1" ? "是" : "否"), nw: true },
  ];
  function querySessions(days, stats, list) {
    const now = Math.floor(Date.now() / 1000);
    const all = sessionRows(days, now);
    const results = all.map((x) => sesResult(x, now));
    /* 每一场的概况（不受"场次"筛选影响）：点一行就只看这一场的名单 */
    const groups = new Map();
    all.forEach((x) => { const k = x.day + "|" + x.sid; if (!groups.has(k)) groups.set(k, { day: x.day, sid: x.sid, xs: [] }); groups.get(k).xs.push(x); });
    const g = Array.from(groups.values());
    const legacyN = all.filter((x) => x.legacy).length;
    cards(stats, [
      ["场次", fmtInt(g.length) + " 场", "这段时间里有记录的"],
      ["设备（去重）", fmtInt(new Set(all.map((x) => x.id)).size) + " 台", "同一台跨天、跨场只算一台"],
      ["看到最后", fmtInt(results.filter((r) => r === "看到最后").length) + " 台次", "一场一台算一次"],
      ["没播起来", fmtInt(results.filter((r) => r === "没播起来").length) + " 台次", "开着页面在场次里，但一直没播"],
    ]);
    h3(stats, "每一场的概况" + (legacyN ? "（写“合并”的那几场还是老存法：一整天合在一起、只记了最后一场，那几场的名单看不全。点一行就只看这一场的名单）" : "（点一行就只看这一场的名单）"));
    const trows = g.map((k) => {
      const n = k.xs.length, played = k.xs.filter((x) => x.j).length, fin = k.xs.filter((x) => sesResult(x, now) === "看到最后").length;
      const ffs = k.xs.map(ffVal).filter((v) => v != null);
      const play = k.xs.reduce((a, x) => a + (Number(x.play) || 0), 0);
      const probs = k.xs.reduce((a, x) => a + (Number(x.waits) || 0) + (Number(x.reloads) || 0), 0);
      const lg = k.xs.filter((x) => x.legacy).length;
      return [k.day + " " + weekday(k.day), (k.sid ? sesLabel(k.sid) : "（没记场次）") + (lg ? "（含合并 " + lg + " 条）" : ""), String(n), String(played), String(fin), String(n - played),
        played ? dur(play / played) : "—", ffs.length ? (ffs.reduce((a, b) => a + b, 0) / ffs.length / 1000).toFixed(1) + " 秒" : "—", String(probs)];
    });
    const tb = table(stats, ["日期", "场次", "设备", "播起来的", "看到最后", "没播起来", "平均观看", "平均首帧", "卡顿 / 重连"], trows, [1]);
    Array.from(tb.tBodies[0].rows).forEach((tr, i) => {
      tr.title = "点这一行：只看这一场的名单";
      tr.style.cursor = "pointer";
      tr.addEventListener("click", () => {
        const k = g[i];
        $("q-from").value = k.day;
        $("q-from").dispatchEvent(new Event("change"));
        $("q-to").value = k.day;
        $("q-to").dispatchEvent(new Event("change"));
        if (k.sid) { $("q-ses").value = k.sid; q.ses = k.sid; }
        runQuery();
        try { $("q-list").scrollIntoView({ behavior: "smooth", block: "start" }); } catch (e) { /* 忽略 */ }
      });
    });
    const rows = all.filter((x) => !q.ses || x.sid === q.ses);
    /* 分布：这段时间里（选了场次就只算这一场）的设备。同一台跨天只算一台：名单按日子从新到旧排好了，取第一次出现的那一行 */
    h3(stats, "分布" + (q.ses ? "（只看 " + sesName(q.ses) + "）" : "") + "（台数按设备去重；“按地区”所有地区都列出来）");
    const grid = el("div", null, "dist-grid");
    stats.appendChild(grid);
    const uniq = [];
    const seen = new Set();
    rows.forEach((x) => { if (!seen.has(x.id)) { seen.add(x.id); uniq.push(x); } });
    dist(grid, "按终端类型", uniq, (x) => x.t);
    dist(grid, "按系统", uniq, (x) => x.o);
    dist(grid, "按浏览器", uniq, (x) => x.b, 0, false, "dist-wide");
    dist(grid, "按网络", uniq, (x) => x.n, 0, false, "dist-wide");
    dist(grid, "按地区", uniq, (x) => x.p, 0, false, "dist-all");
    const cols = sesCols(now);
    qCols = cols;
    $("q-count").textContent = `共 ${fmtInt(rows.length)} 条 · ${fmtInt(new Set(rows.map((x) => x.id)).size)} 台`;
    qSorted = sortList(list, cols, rows, q.sort, (s) => { q.sort = s; runQuery(); }, true);
    window.__jq.last.rows = qSorted;
    if (!rows.length) note(list, "这个时间段、这个场次里没有符合条件的记录" + (apiKey ? "" : "（终端明细要先在下面填管理口令）") + "。分场次的记录是从接收程序升级那天才开始有的，之前的日子还是整天的合并记录。");
  }

  /* ---------- 查询统计的事件 ---------- */
  $("q-kind").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || b.dataset.v === q.kind) return;
    q.kind = b.dataset.v;
    document.querySelectorAll("#q-kind button").forEach((x) => x.classList.toggle("is-on", x.dataset.v === q.kind));
    $("q-dev-filters").hidden = q.kind === "daily"; /* 终端明细和每场终端明细都有这一排筛选 */
    q.sort = { key: 0, dir: -1 };
    runQuery();
  });
  [["q-from", "from"], ["q-to", "to"]].forEach(([id, f]) => $(id).addEventListener("change", (e) => {
    q[f] = e.target.value;
    if (q.from && q.to && q.to < q.from) { if (f === "from") q.to = q.from; else q.from = q.to; $("q-from").value = q.from; $("q-to").value = q.to; }
    document.querySelectorAll("#q-presets button").forEach((b) => b.classList.remove("is-on"));
    runQuery();
  }));
  $("q-presets").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) preset(b.dataset.p); });
  $("q-ses").addEventListener("change", (e) => { q.ses = e.target.value; runQuery(); });
  [["q-f-t", "t"], ["q-f-o", "o"], ["q-f-b", "b"], ["q-f-n", "n"], ["q-f-pre", "pre"], ["q-f-v", "v"]].forEach(([id, f]) => $(id).addEventListener("change", (e) => { q.f[f] = e.target.value; runQuery(); }));
  $("q-f-kw").addEventListener("input", () => { q.f.kw = $("q-f-kw").value; queueQuery(); });
  $("q-f-kw").addEventListener("keydown", (e) => { if (e.key === "Enter") runQuery(); });
  $("q-run").addEventListener("click", runQuery);
  $("q-export").addEventListener("click", () => {
    if (!qCols.length || !qSorted.length) { showToastSafe("先选好条件，有了结果再导出"); return; }
    const name = `jjq-${KIND_NAME[q.kind] || "终端明细"}_${q.from}_至_${q.to}.csv`;
    const text = toCsv(qCols, qSorted);
    window.__jq.csv = text;
    download(name, text);
    showToastSafe(`已导出 ${qSorted.length} 行`);
  });
  const showToastSafe = (msg) => { if (typeof showToast === "function") showToast(msg, "ok", 2500); };

  /* ---------- 启动 ---------- */
  (async () => {
    preset("7"); /* 默认看最近 7 天 */
    let all = [];
    try { all = await store.all(); } catch (e) { /* 本机数据库读不出来：当作没存过，下面的补存会重新拉 */ }
    all.forEach((rec) => {
      if (!rec || !rec.day) return;
      if (String(rec.k).slice(0, 2) === "v:") dailyRecs.set(rec.day, rec);
      else devRecs.set(rec.day, rec);
    });
    loadedResolve();
    renderSavedLine();
    fillFilters();
    runQuery();
    let start = "";
    try { start = localStorage.getItem(TAB_KEY) || ""; } catch (e) { /* 忽略 */ }
    showTab(location.hash === "#query" || start === "query" ? "query" : "live", true); /* 网址也跟着标签页走 */
  })();
  loadConfig();
  loop(NOW_MS, loadNow);
  loop(DEV_MS, syncDevices);
  setTimeout(() => loop(TRAFFIC_MS, loadTraffic), 1000);
  setTimeout(() => loop(DAY_MS, loadDay), 2000);
  setTimeout(() => loop(DAILY_MS, syncDaily), 3000);
  setTimeout(() => loop(LINE_MS, loadTimeline), 6000);
  setTimeout(() => loop(ONLINE_MS, loadOnline), 9000);
  setTimeout(() => loop(3600000, loadConfig), 3600000);
})();

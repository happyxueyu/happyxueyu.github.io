/* ==========================================================
   观看统计页（admin1.html）：把观众页面已经在上报的计数汇总成
   "当前情况、在线人数随时间的变化、今日汇总、流量使用情况"。只读，不影响观众播放。
   ------------------------------------------------------------
   数据来自免费计数服务，都是"计数折算"出来的估算值，不是 GitHub 或外部存储的官方数字。
   计数服务按网络限流（实测：一口气最多 30 次，用完要等约 10 秒才再给 30 次），所以这里
   把要读的项排队、几个一起发，并且主动限速（10 秒内最多 20 次），不占满同一个网络的额度；
   万一被挡住就整队等到点再补读。"当前情况"排在最前，变化慢的部分排在后面。
   ========================================================== */
"use strict";
(function () {
  const nowBox = document.getElementById("st-now");
  if (!nowBox) return;
  const NS = "jjq-toolbox-shouyueliang";
  const BASE = "https://abacus.jasoncameron.dev";
  /* 视频按大小分四档记（每档取平均字节数，同档内相差不到 15%；c 档含晚课-F 的六个 10 分钟段）；
     预存量按每 2000 万字节记一次。须与 js/report.js 一致 */
  const CLASSES = [["d", 3493833], ["c", 5631204], ["a", 10253625], ["b", 11604501]];
  /* 每天有哪几场：读 config.json 的，读不到时用默认 */
  const DEFAULT_SESSIONS = [
    { id: "am", name: "早课-D", time: "05:30", durationSec: 3738 },
    { id: "pf", name: "晚课-F", time: "19:00", durationSec: 3571 },
    { id: "pm", name: "晚课-D", time: "20:00", durationSec: 7353 },
  ];
  const allSessions = () => (cfg && Array.isArray(cfg.schedule) && cfg.schedule.length ? cfg.schedule : DEFAULT_SESSIONS);
  const sessions = () => allSessions().filter((s) => s && s.id).map((s) => ({ id: s.id, name: s.name || s.id }));
  const sesName = (id) => { const s = sessions().find((x) => x.id === id); return s ? s.name : "—"; };
  const UNIT = 2e7;
  const LIMIT_GB = 100; /* GitHub Pages 每月流量的软限制 */
  const CLOUD_YUAN_PER_GB = 0.5; /* 外部存储的外网下行流量单价 */
  const SOURCES = [["local", "本机副本", "#5cb85c"], ["cloud", "外部存储（腾讯云）", "#f0ad4e"], ["github", "本站（GitHub）", "#5bc0de"]];
  const BLOCKED = ["空间不足", "省流量模式", "非 Wi-Fi", "浏览器不支持"];
  const FF = ["<1 秒", "1–3 秒", "3–10 秒", "10–30 秒", ">30 秒"];
  const SPEED = ["<20 KB/秒", "20–50 KB/秒", "50–200 KB/秒", "200–1000 KB/秒", ">1000 KB/秒"];
  const NOW_MS = 20000;      /* 当前情况：读完一轮歇多久 */
  const DAY_MS = 120000;     /* 今日汇总 */
  const LINE_MS = 60000;     /* 在线人数变化（只重读最近两格，其余用缓存） */
  const TRAFFIC_MS = 300000; /* 流量 */
  const pad = (n) => String(n).padStart(2, "0");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const dkey = (t) => `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
  const ago = (ms) => new Date(Date.now() - ms);
  const hbKey = (ms) => { const t = ago(ms); return `h-${dkey(t)}-${pad(t.getHours())}${pad(t.getMinutes())}`; };
  const b5Of = (t) => `${pad(t.getHours())}${pad(Math.floor(t.getMinutes() / 5) * 5)}`;
  const srcKey = (t) => `s-${dkey(t)}-${b5Of(t)}`;
  const hm = (t) => `${pad(t.getHours())}:${pad(t.getMinutes())}`;

  /* ---------- 排队读取 ---------- */
  const queue = []; /* { key, resolve, low, tries, limited }；low = 可以排在后面的项 */
  let running = 0;
  let pauseUntil = 0; /* 被计数服务挡住时：等到这个时刻再读 */
  const stat = { done: 0, failed: 0, limited: 0, err: "" }; /* 诊断用：window.__st */
  window.__st = stat;
  const CONCURRENCY = 6;
  /* 主动限速：10 秒内最多发 20 次，不把"同一个网络 10 秒约 30 次"的额度占满 ——
     同一个 Wi-Fi 下别人的页面（比如站长自己的播放页）还要靠这个额度读人数 */
  const stamps = [];
  async function paced() {
    for (;;) {
      const now = Date.now();
      while (stamps.length && now - stamps[0] > 10000) stamps.shift();
      if (stamps.length < 20) break;
      await sleep(10000 - (now - stamps[0]) + 200);
    }
    stamps.push(Date.now());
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
        if (v === "limit" && item.limited < 6) { item.limited += 1; queue.unshift(item); continue; } /* 到点了再读，不算失败 */
        if (v === null && item.tries < 2) { item.tries += 1; await sleep(2000 * item.tries); queue.unshift(item); continue; } /* 偶尔读不到：等一下再读 */
        readSeq += 1;
        stat.done += 1;
        if (typeof v !== "number") stat.failed += 1;
        if (typeof v === "number") lastGood[item.key] = v;
        else if (lastGood[item.key] != null) staleSeq[item.key] = readSeq; /* 以前读到过：沿用那次的数字 */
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

  /* ---------- 画界面 ---------- */
  const el = (tag, text, style) => {
    const n = document.createElement(tag);
    if (text != null) n.textContent = text;
    if (style) n.setAttribute("style", style);
    return n;
  };
  function cards(parent, items) {
    const box = el("div", null, "display:flex;flex-wrap:wrap;gap:10px;margin:6px 0 10px;");
    items.forEach(([label, value, extra, color]) => {
      const c = el("div", null, "flex:1 1 150px;min-width:140px;padding:10px 12px;border:1px solid var(--border);border-radius:8px;");
      c.appendChild(el("div", label, "font-size:12px;opacity:.7;"));
      c.appendChild(el("div", value, "font-size:22px;font-weight:600;line-height:1.25;" + (color ? "color:" + color : "")));
      if (extra) c.appendChild(el("div", extra, "font-size:12px;opacity:.75;"));
      box.appendChild(c);
    });
    parent.appendChild(box);
  }
  const TD = "padding:5px 8px;border-bottom:1px solid var(--border);white-space:nowrap;";
  function table(parent, head, rows) {
    const wrap = el("div", null, "overflow-x:auto;");
    const tb = el("table", null, "width:100%;border-collapse:collapse;font-size:14px;");
    const hr = el("tr");
    head.forEach((h, i) => hr.appendChild(el("th", h, TD + "color:var(--muted);font-weight:500;text-align:" + (i ? "right" : "left") + ";")));
    tb.appendChild(hr);
    rows.forEach((r) => {
      const tr = el("tr");
      r.forEach((c, i) => {
        const td = el("td", null, TD + "text-align:" + (i ? "right" : "left") + ";");
        if (c != null && typeof c === "object" && c.tagName) td.appendChild(c); else td.textContent = c == null ? "" : String(c);
        tr.appendChild(td);
      });
      tb.appendChild(tr);
    });
    wrap.appendChild(tb);
    parent.appendChild(wrap);
  }
  const h3 = (parent, text) => parent.appendChild(el("h3", text, "font-size:15px;margin:10px 0 4px;"));
  const note = (parent, text) => parent.appendChild(el("div", text, "font-size:12px;opacity:.75;margin:4px 0;"));
  const fmtGB = (bytes) => (bytes / 1e9).toFixed(bytes >= 1e10 ? 1 : 2) + " GB";
  const na = (v) => (v == null ? "—" : String(v));
  const or0 = (v) => v || 0;
  const sum = (arr) => arr.reduce((a, v) => a + or0(v), 0);
  const errText = (e) => String(e && e.stack || e).slice(0, 300);

  let cfg = null;
  async function loadConfig() {
    try {
      const r = await fetch("config.json", { cache: "no-store" });
      if (r.ok) cfg = await r.json();
    } catch (e) { /* 读不到就保留上一次的 */ }
  }

  /* ---------- 当前情况（一轮 22 项） ---------- */
  async function loadNow() {
    const t = new Date();
    const d = dkey(t);
    const cur5 = new Date(Math.floor(t.getTime() / 300000) * 300000); /* 当前 5 分钟格的起点 */
    const prev5 = new Date(cur5.getTime() - 5 * 60000);
    const prev = SOURCES.map(([s]) => get(`${srcKey(prev5)}-${s}`));
    const cur = SOURCES.map(([s]) => get(`${srcKey(cur5)}-${s}`));
    const ses = sessions();
    const [hb, visits, joined, ended, events] = await Promise.all([
      total(getAll([1, 2, 3, 4, 5, 6].map((i) => hbKey(i * 60000)))),
      getAll(ses.map((s) => `${d}-${s.id}`)),
      getAll(ses.map((s) => `j-${d}-${s.id}`)),
      getAll(ses.map((s) => `e-${d}-${s.id}`)),
      getAll(["switch", "localbad", "reload", "stall"].map((k) => `x-${d}-${k}`)),
    ]);
    const a = await Promise.all(prev);
    const b = await Promise.all(cur);
    const box = nowBox;
    box.textContent = "";
    cards(box, [
      ["正在观看（估）", hb === null ? "—" : String(Math.max(0, Math.round(hb / 3))), "按最近 6 分钟的播放心跳折算"],
      ["上一个 5 分钟在看（估）", String(sum(a)), hm(prev5) + "–" + hm(cur5)],
      ["本 5 分钟在看（估）", String(sum(b)), hm(cur5) + " 起，还在累加"],
      ["今日自动切换来源", na(events[0]), "前面的线路出问题、换了下一个"],
      ["今日本机副本出错", na(events[1]), "出错后已自动改走网络"],
      ["今日重连", na(events[2]), "网络中断或一直没数据时重连"],
      ["今日卡住", na(events[3]), "缓冲耗尽超过 12 秒"],
    ]);
    table(box, ["各线路在看台数（估）", "上一个 5 分钟", "本 5 分钟（进行中）"], SOURCES.map(([s, label], i) => [label, na(a[i]), na(b[i])]));
    table(box, ["今日", ...ses.map((s) => s.name)], [
      ["打开过页面", ...visits.map(na)],
      ["加入播放（台）", ...joined.map(na)],
      ["播完（台）", ...ended.map(na)],
    ]);
    document.getElementById("st-updated").textContent = "更新于 " + new Date().toTimeString().slice(0, 8);
  }

  /* ---------- 今日汇总 ---------- */
  async function loadDay() {
    const d = dkey(new Date());
    const [storedAll, blocked, srcDay, ffLocal, ffNet, speed] = await Promise.all([
      get(`d-${d}-all`),
      getAll(["space", "saver", "wifi", "unsupported"].map((k) => `d-${d}-${k}`)),
      getAll(SOURCES.map(([s]) => `sd-${d}-${s}`)),
      getAll([0, 1, 2, 3, 4].map((i) => `f-${d}-${i}-local`)),
      getAll([0, 1, 2, 3, 4].map((i) => `f-${d}-${i}-net`)),
      getAll([0, 1, 2, 3, 4].map((i) => `v-${d}-${i}`)),
    ]);
    const box = document.getElementById("st-day");
    box.textContent = "";
    cards(box, [
      ["今天存好完整视频的设备", na(storedAll), "这次打开页面把视频从没存全存到全的次数"],
      ["今天用过本机副本的设备", na(srcDay[0]), "每台设备每场记一次"],
      ["今天走过外部存储的设备", na(srcDay[1]), "每台设备每场记一次"],
      ["今天走过本站的设备", na(srcDay[2]), "每台设备每场记一次"],
    ]);
    h3(box, "首帧时间（开播到出画面）");
    table(box, ["用时", "本机副本", "走网络", "合计"], FF.map((label, i) => [label, na(ffLocal[i]), na(ffNet[i]),
      ffLocal[i] === null && ffNet[i] === null ? "—" : String(or0(ffLocal[i]) + or0(ffNet[i]))]));
    h3(box, "预加载视频时的下载速度");
    table(box, ["速度", "设备次数"], SPEED.map((label, i) => [label, na(speed[i])]));
    h3(box, "预加载受阻的原因");
    table(box, ["原因", "设备次数"], BLOCKED.map((label, i) => [label, na(blocked[i])]));
  }

  /* ---------- 在线人数随时间的变化 ---------- */
  const tlCache = new Map(); /* 已经过去的 5 分钟格：数字不会再变，读一次就够 */
  async function loadTimeline() {
    const now = new Date();
    const slots = allSessions()
      .filter((s) => s && s.time);
    const list = [];
    const seen = new Set();
    slots.forEach((s) => {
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
      /* 定型的格子记下来说不定就不重读了：这次没读到、只是沿用了旧数字的，先不记，下一轮再读 */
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
      const bar = el("div", null, "display:flex;gap:2px;width:150px;height:10px;border-radius:5px;overflow:hidden;background:rgba(127,127,127,.2);");
      SOURCES.forEach(([, , color], i) => { if (v[i] > 0) bar.appendChild(el("span", null, `width:${(v[i] / mx) * 100}%;background:${color};`)); });
      rows.push([hm(new Date(t)) + "–" + hm(new Date(t + 300000)) + (t === curKey ? "（进行中）" : ""), na(v[0]), na(v[1]), na(v[2]), String(tot), bar]);
    });
    const box = document.getElementById("st-timeline");
    box.textContent = "";
    if (!rows.length) { note(box, "今天还没有数据。"); return; }
    table(box, ["时间", "本机副本", "外部存储", "本站", "合计（估）", "占比"], rows);
    note(box, "每一格 = 这 5 分钟里正在播放的设备台数（估），按它当时用的线路分。还没换到新版的观众只在换段的那一刻被记到，会偏少。");
  }

  /* ---------- 流量使用情况 ---------- */
  async function loadTraffic() {
    const d = dkey(new Date());
    const m = `${new Date().getFullYear()}-${pad(new Date().getMonth() + 1)}`;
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
    const box = document.getElementById("st-traffic");
    box.textContent = "";
    cards(box, [
      ["今日视频流量（估）", fmtGB(dlDayC + dlDayG + plDayC + plDayG), "全部来源合计"],
      ["本月视频流量（估）", fmtGB(cloudMon + ghMon), "全部来源合计"],
      ["本月走腾讯云的（估）", fmtGB(cloudMon), `流量费约 ¥${((cloudMon / 1e9) * CLOUD_YUAN_PER_GB).toFixed(1)}（按每 GB ${CLOUD_YUAN_PER_GB} 元）`],
      ["本月走 GitHub 的（估）", fmtGB(ghMon), `软限制 ${LIMIT_GB} GB，已占 ${(ghMon / (LIMIT_GB * 1e9) * 100).toFixed(1)}%`,
        ghMon > LIMIT_GB * 0.9e9 ? "#d9534f" : ghMon > LIMIT_GB * 0.7e9 ? "#f0ad4e" : ""],
    ]);
    table(box, ["流量（估）", "预加载 · 腾讯云", "预加载 · 本站", "在线播放 · 腾讯云", "在线播放 · 本站", "合计"], [
      ["今日", fmtGB(dlDayC), fmtGB(dlDayG), fmtGB(plDayC), fmtGB(plDayG), fmtGB(dlDayC + dlDayG + plDayC + plDayG)],
      ["本月", fmtGB(dlMonC), fmtGB(dlMonG), fmtGB(plMonC), fmtGB(plMonG), fmtGB(cloudMon + ghMon)],
    ]);
    note(box, "按“次数 × 文件大小”折算（预加载按每 2000 万字节记一次），不含页面本身（每次打开约 0.1 MB）。这是网站自己的记账，不是腾讯云或 GitHub 的官方数字。"
      + (missing ? `（有 ${missing} 项暂时没读到，数字可能偏小，稍后自动重读）` : ""));
  }

  /* ---------- 循环：页面在后台时歇着，切回来接着读 ---------- */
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
  /* ---------- 终端明细（每台设备一行）：数据来自接收程序，要管理口令 ---------- */
  const API = "https://1577125717-d9et3wufdr.ap-guangzhou.tencentscf.com"; /* 接收程序（腾讯云云函数 jjq-stats 的“函数 URL”）的地址 */
  const KEY_STORE = "jjq_stats_key";
  const SRC = { local: "本机副本", cloud: "腾讯云在线", github: "本站在线" };
  const WHY = { space: "空间不足", saver: "省流量模式", wifi: "非 Wi-Fi", unsupported: "浏览器不支持" };
  const apiOk = /^https:\/\/[a-z0-9.-]+\.tencentscf\.com$/.test(API) || /^http:\/\/127\.0\.0\.1:\d+$/.test(API);
  let apiKey = "";
  try { apiKey = localStorage.getItem(KEY_STORE) || ""; } catch (e) { /* 忽略 */ }
  let devDay = "";
  let devSort = "first"; /* first = 按登入时间从早到晚；last = 按最近活动从新到旧 */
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
  const devCols = [
    ["序号", (r, i, n) => String(devSort === "first" ? i + 1 : n - i)],
    ["终端类型", (r) => r.t + (r.o || r.b ? "（" + [r.o, r.b].filter(Boolean).join(" · ") + "）" : "")],
    ["终端所属地区", (r) => ([r.p, r.ci].filter(Boolean).join(" ") || "未知") + (r.i ? " " + r.i : "")],
    ["登入时间", (r) => hms(r.first)],
    ["登出时间", (r, i, n, now) => (now - r.last <= 150 ? "在线中" : hms(r.last))],
    ["是否完成预存", (r) => r.pre === "done" ? "已完成" : r.pre === "part" ? "未完成 " + r.preN + "/" + r.preT : r.pre === "blocked" ? "受阻（" + (WHY[r.why] || r.why) + "）" : r.pre === "off" ? "未开启" : r.v ? "不可用" : "旧版页面"],
    ["观看时长", (r) => dur(r.play)],
    ["速度", (r) => (Number(r.spd) > 0 ? r.spd + " KB/秒" : "—") + (r.n ? "（" + r.n + "）" : "")],
    ["当前所用播放源", (r) => (r.pl === "1" || (r.ff !== "" && r.ff != null) ? SRC[r.src] || "—" : "—") + (r.pl === "1" ? " · 正在播放" : "")], /* 还没出过画面又没在播的：不算用过哪条线路 */
    ["场次", (r) => (r.ses ? sesName(r.ses) : "—")],
    ["首帧用时", (r) => (r.ff !== "" && r.ff != null ? (r.ff / 1000).toFixed(1) + " 秒" + (r.ffs ? (r.ffs === "local" ? "（本机副本）" : "（走网络）") : "") : "—")],
    ["卡顿 / 重连", (r) => r.waits + " 次 / " + r.reloads + " 次" + (r.stalls ? "（卡住 " + r.stalls + "）" : "")],
    ["网络", (r) => r.n || "—"],
    ["屏幕", (r) => r.s || "—"],
    ["今天打开", (r) => r.opens + " 次"],
    ["页面版本", (r) => r.v || "旧版"],
    ["加到桌面", (r) => (r.st === "1" ? "是" : "否")],
  ];
  async function api(path) {
    const r = await fetch(API + path + (path.indexOf("?") >= 0 ? "&" : "?") + "k=" + encodeURIComponent(apiKey), { cache: "no-store" });
    let j = null;
    try { j = await r.json(); } catch (e) { /* 回的不是数据 */ }
    return { status: r.status, ok: !!(j && j.ok), j: j };
  }
  async function loadDevices() {
    const box = document.getElementById("st-devices");
    const keyBox = document.getElementById("st-dev-key");
    if (!apiOk) { box.textContent = "接收程序还没建好，建好后这里会显示每台设备的明细。"; keyBox.hidden = true; return; }
    if (!apiKey) { keyBox.hidden = false; box.textContent = "填上管理口令后显示明细。"; return; }
    keyBox.hidden = true;
    if (!devDay) devDay = dkey(new Date());
    const sel = document.getElementById("st-dev-day");
    const days = await api("/days");
    if (days.ok && Array.isArray(days.j.days) && days.j.days.join() !== Array.from(sel.options).map((o) => o.value).join()) {
      sel.textContent = "";
      days.j.days.forEach((d) => { const o = el("option", d, "color:#000;background:#fff;"); o.value = d; sel.appendChild(o); });
    }
    if (!Array.from(sel.options).some((o) => o.value === devDay)) { const o = el("option", devDay, "color:#000;background:#fff;"); o.value = devDay; sel.appendChild(o); }
    sel.value = devDay;
    const res = await api("/list?day=" + encodeURIComponent(devDay));
    if (res.status === 401) {
      apiKey = "";
      try { localStorage.removeItem(KEY_STORE); } catch (e) { /* 忽略 */ }
      document.getElementById("st-dev-key-msg").textContent = "口令不对，请重新填写。";
      return;
    }
    if (!res.ok) { box.textContent = "暂时读不到明细（HTTP " + res.status + (res.j && res.j.error ? "，" + res.j.error : "") + "），稍后自动重试。"; return; }
    document.getElementById("st-dev-key-msg").textContent = "";
    const now = res.j.now || Math.floor(Date.now() / 1000);
    const rows = res.j.rows.slice().sort((x, y) => (devSort === "first" ? x.first - y.first : y.last - x.last));
    const online = rows.filter((r) => now - r.last <= 150).length;
    const done = rows.filter((r) => r.pre === "done").length;
    document.getElementById("st-dev-sum").textContent = "共 " + rows.length + " 台，在线 " + online + " 台，已完成预加载 " + done + " 台；更新于 " + new Date().toTimeString().slice(0, 8);
    box.textContent = "";
    if (!rows.length) { note(box, "这一天还没有记录。"); return; }
    table(box, devCols.map((c) => c[0]), rows.map((r, i) => devCols.map((c) => c[1](r, i, rows.length, now))));
    note(box, "“登出时间”是这台设备最后一次上报的时间：正在播放时约 1 分钟报一次，只是开着页面没在播时约 10 分钟报一次（可能差 10 分钟左右）。“在线中”表示最近两分半钟内有上报。“速度”是预加载视频时量到的下载速度，视频已经存好的设备不再下载，所以显示 —。“地区”是按访问来源估的，手机流量常常只能准到省份，也可能显示成运营商登记的城市。");
  }
  document.getElementById("st-dev-key-save").addEventListener("click", () => {
    apiKey = (document.getElementById("st-dev-key-input").value || "").trim();
    try { if (apiKey) localStorage.setItem(KEY_STORE, apiKey); } catch (e) { /* 忽略 */ }
    loadDevices().catch(() => {});
  });
  document.getElementById("st-dev-key-input").addEventListener("keydown", (e) => { if (e.key === "Enter") document.getElementById("st-dev-key-save").click(); });
  document.getElementById("st-dev-day").addEventListener("change", (e) => { devDay = e.target.value; loadDevices().catch(() => {}); });
  document.getElementById("st-dev-sort").addEventListener("click", (e) => {
    devSort = devSort === "first" ? "last" : "first";
    e.target.textContent = devSort === "first" ? "排序：按登入时间" : "排序：按最近活动";
    loadDevices().catch(() => {});
  });

  loadConfig();
  loop(NOW_MS, loadNow);
  loop(60000, loadDevices);
  loop(DAY_MS, loadDay);
  loop(LINE_MS, loadTimeline);
  loop(TRAFFIC_MS, loadTraffic);
  loop(3600000, loadConfig);
})();

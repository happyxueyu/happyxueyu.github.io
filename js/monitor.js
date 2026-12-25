/* ==========================================================
   后台页的"实时监控"：把观众页面上报的计数汇总出来（上报见 js/report.js）
   ------------------------------------------------------------
   数据来自免费计数服务，都是"计数折算"出来的估算值，不是 GitHub 的官方流量数字
   （GitHub 不提供 Pages 流量读数）。
   计数服务按网络限流，实测是"一口气最多 30 次，用完要等约 10 秒才再给 30 次"。所以这里
   把要读的项排队、几个一起发，被挡住就整队等到点再补读。"实时情况"一轮 20 项、约半分钟
   一轮；首帧/速度分布和流量估算排在后面、每 5 分钟读一轮，不耽误实时部分。
   ========================================================== */
"use strict";
(function () {
  const root = document.getElementById("monitor");
  if (!root) return;
  const NS = "jjq-toolbox-shouyueliang";
  const BASE = "https://abacus.jasoncameron.dev";
  /* 视频按大小分四档记（每档取平均字节数，同档内相差不到 15%；c 档含晚课-F 的六个 10 分钟段）；
     预存量按每 2000 万字节记一次。须与 js/report.js 一致 */
  const CLASSES = [["d", 3493833], ["c", 5631204], ["a", 10253625], ["b", 11604501]];
  /* 每天有哪几场：读 config.json 的，读不到时用默认 */
  const DEFAULT_SESSIONS = [{ id: "am", name: "早课-D" }, { id: "pf", name: "晚课-F" }, { id: "pm", name: "晚课-D" }];
  const sessions = () => ((cfg && Array.isArray(cfg.schedule) && cfg.schedule.length ? cfg.schedule : DEFAULT_SESSIONS)
    .filter((s) => s && s.id).map((s) => ({ id: s.id, name: s.name || s.id })));
  const UNIT = 2e7;
  const LIVE_MS = 20000; /* 实时部分：读完一轮歇多久 */
  const SLOW_MS = 300000; /* 分布和流量：多久读一轮 */
  const LIMIT_GB = 100; /* GitHub Pages 每月流量的软限制 */
  const CLOUD_YUAN_PER_GB = 0.5; /* 外部存储的外网下行流量单价 */
  const SOURCES = [["local", "本机副本", "#5cb85c"], ["cloud", "外部存储", "#f0ad4e"], ["github", "GitHub", "#5bc0de"]];
  const NET = ["cloud", "github"];
  const BLOCKED = ["空间不足", "省流量模式", "非 Wi-Fi", "浏览器不支持"];
  const pad = (n) => String(n).padStart(2, "0");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const dkey = (t) => `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
  const day = () => dkey(new Date());
  const month = () => { const t = new Date(); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}`; };
  const ago = (ms) => new Date(Date.now() - ms);
  const hbKey = (ms) => { const t = ago(ms); return `h-${dkey(t)}-${pad(t.getHours())}${pad(t.getMinutes())}`; };
  /* 上一个 + 当前 5 分钟 = "近 10 分钟"（只看当前 5 分钟的话，刚跨过整 5 分钟时数字会接近 0） */
  const srcKey = (ms) => { const t = ago(ms); return `s-${dkey(t)}-${pad(t.getHours())}${pad(Math.floor(t.getMinutes() / 5) * 5)}`; };

  /* ---------- 排队读取 ---------- */
  const queue = []; /* { key, resolve, low, tries, limited }；low = 可以排在后面的项 */
  let running = 0;
  let pauseUntil = 0; /* 被计数服务挡住时：等到这个时刻再读 */
  const stat = { done: 0, failed: 0, limited: 0, round: 0, err: "" }; /* 诊断用：window.__mon */
  window.__mon = stat;
  const CONCURRENCY = 6;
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
        try { v = await readOnce(item.key); } catch (e) { v = null; }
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
  const CARD = "flex:1 1 180px;min-width:160px;padding:10px 12px;border:1px solid #ddd;border-radius:8px;";
  const H3 = "font-size:15px;margin:8px 0 4px;";
  const SMALL = "font-size:12px;opacity:.75;";
  function row(parent, items) {
    const box = el("div", null, "display:flex;flex-wrap:wrap;gap:10px;margin:6px 0 10px;");
    items.forEach(([label, value, extra, color]) => {
      const c = el("div", null, CARD);
      c.appendChild(el("div", label, "font-size:12px;opacity:.7;"));
      c.appendChild(el("div", value, "font-size:22px;font-weight:600;line-height:1.25;" + (color ? "color:" + color : "")));
      if (extra) c.appendChild(el("div", extra, "font-size:12px;opacity:.75;"));
      box.appendChild(c);
    });
    parent.appendChild(box);
  }
  function bar(parent, parts, scale, note, fmt) {
    const wrap = el("div", null, "margin:4px 0 10px;");
    const track = el("div", null, "height:14px;border-radius:7px;overflow:hidden;background:#eee;display:flex;");
    parts.forEach(([, n, color]) => {
      if (n > 0) track.appendChild(el("span", null, `width:${Math.min(100, (n / Math.max(1, scale)) * 100).toFixed(1)}%;background:${color};`));
    });
    wrap.appendChild(track);
    wrap.appendChild(el("div", parts.map(([label, n]) => `${label} ${fmt ? fmt(n) : n}`).join(" · "), "font-size:13px;margin-top:4px;"));
    if (note) wrap.appendChild(el("div", note, SMALL));
    parent.appendChild(wrap);
  }
  function hist(parent, title, labels, values, colors) {
    parent.appendChild(el("h3", title, H3));
    const max = Math.max(1, ...values);
    values.forEach((v, i) => {
      const line = el("div", null, "display:flex;align-items:center;gap:8px;font-size:13px;margin:2px 0;");
      line.appendChild(el("span", labels[i], "width:140px;flex:none;"));
      line.appendChild(el("span", null, `height:10px;border-radius:5px;background:${(colors && colors[i]) || "#4a90e2"};width:${(v / max) * 45}%;min-width:${v > 0 ? 6 : 0}px;`));
      line.appendChild(el("span", String(v), "opacity:.8;"));
      parent.appendChild(line);
    });
  }
  const fmtGB = (bytes) => (bytes / 1e9).toFixed(bytes >= 1e10 ? 1 : 2) + " GB";
  const na = (v) => (v == null ? "—" : String(v));
  const or0 = (v) => v || 0;
  const errText = (e) => String(e && e.stack || e).slice(0, 300);

  /* ---------- 当前配置 ---------- */
  let cfg = null;
  async function loadConfig() {
    try {
      const r = await fetch("config.json", { cache: "no-store" });
      if (r.ok) cfg = await r.json();
    } catch (e) { /* 读不到就保留上一次的 */ }
    const box = document.getElementById("mon-config");
    box.textContent = "";
    if (!cfg) { box.appendChild(el("div", "配置读取失败（显示的是上一次的结果）", "font-size:13px;")); return; }
    const bases = Array.isArray(cfg.videoBase) && cfg.videoBase.length ? cfg.videoBase : [""];
    const name = (b) => (b ? "外部存储 " + b.replace(/^https?:\/\//, "").replace(/\/+$/, "") : "GitHub（本站）");
    box.appendChild(el("div", `视频来源顺序：${bases.map((b, i) => `${i + 1}. ${name(b)}`).join("　→　")}；前面的出问题会自动换下一个`, "font-size:13px;margin:2px 0;"));
    const off = !cfg.offline || cfg.offline.enabled !== false;
    box.appendChild(el("div", `视频预下载（存到观众手机里）：${off ? "已开启" : "已关闭"}${off && cfg.offline && cfg.offline.wifiOnly ? "（仅 Wi-Fi）" : ""}`, "font-size:13px;margin:2px 0;"));
  }

  /* ---------- 实时情况（每轮 20 项；每 3 轮把变化慢的项也读一遍） ---------- */
  let lastDay = "";
  const keep = {}; /* 上一轮读到的、变化慢的项 */
  const freshKeep = () => ({ ended: sessions().map(() => null), srcDay: [null, null, null], storedAll: null, blocked: [null, null, null, null] });
  async function loadLive() {
    const d = day();
    const ses = sessions();
    if (d !== lastDay) { lastDay = d; stat.round = 0; Object.assign(keep, freshKeep()); } /* 过了零点：换一天重新算 */
    const full = stat.round % 3 === 0;
    stat.round += 1;
    const srcKeys = [srcKey(5 * 60000), srcKey(0)];
    const [hb, visits, joined, ended, srcNow, srcDay, events, storedAll, blocked] = await Promise.all([
      total(getAll([1, 2, 3, 4, 5, 6].map((i) => hbKey(i * 60000)))),
      getAll(ses.map((s) => `${d}-${s.id}`)),
      getAll(ses.map((s) => `j-${d}-${s.id}`)),
      full ? getAll(ses.map((s) => `e-${d}-${s.id}`)) : keep.ended,
      Promise.all(SOURCES.map(([s]) => total(getAll(srcKeys.map((k) => `${k}-${s}`))))),
      full ? getAll(SOURCES.map(([s]) => `sd-${d}-${s}`)) : keep.srcDay,
      getAll(["switch", "localbad", "reload", "stall"].map((k) => `x-${d}-${k}`)),
      full ? get(`d-${d}-all`) : keep.storedAll,
      full ? getAll(["space", "saver", "wifi", "unsupported"].map((k) => `d-${d}-${k}`)) : keep.blocked,
    ]);
    if (full) { keep.ended = ended; keep.srcDay = srcDay; keep.storedAll = storedAll; keep.blocked = blocked; }
    const box = document.getElementById("mon-live");
    box.textContent = "";
    row(box, [
      ["正在观看（估）· 近 6 分钟", hb === null ? "—" : String(Math.max(0, Math.round(hb / 3))), "按每台设备每 2 分钟一次心跳折算"],
      ...ses.map((s, i) => [`今日到访 · ${s.name}`, na(visits[i]), "加入播放 " + na(joined[i]) + " 台，播完 " + na(ended[i]) + " 台"]),
      ["今天存好完整视频的设备", na(storedAll), "预存受阻：" + blocked.map((v, i) => `${BLOCKED[i]} ${na(v)}`).join("，")],
    ]);
    box.appendChild(el("h3", "视频来源使用量（每台设备每 5 分钟内用过哪种来源，就记一次）", H3));
    bar(box, SOURCES.map(([s, label, color], i) => [label + " · 近 10 分钟", or0(srcNow[i]), color]), or0(srcNow[0]) + or0(srcNow[1]) + or0(srcNow[2]));
    bar(box, SOURCES.map(([s, label, color], i) => [label + " · 今日", or0(srcDay[i]), color]), or0(srcDay[0]) + or0(srcDay[1]) + or0(srcDay[2]), "本机副本越多，走网络的越少，也越快越稳。");
    row(box, [
      ["今日自动切换来源", na(events[0]), "前面的来源出问题、换了下一个"],
      ["今日本机副本出错", na(events[1]), "出错后已自动改走网络"],
      ["今日重连", na(events[2]), "网络中断或一直没数据时重连"],
      ["今日卡住", na(events[3]), "缓冲耗尽超过 12 秒"],
    ]);
  }

  /* ---------- 速度分布 + 流量估算（排在后面读，每 5 分钟一轮） ---------- */
  async function loadSlow() {
    const d = day(), m = month();
    const [ffLocal, ffNet, speed, pDayC, pDayG, pMonC, pMonG, wDay, wMon] = await Promise.all([
      getAll([0, 1, 2, 3, 4].map((b) => `f-${d}-${b}-local`), true),
      getAll([0, 1, 2, 3, 4].map((b) => `f-${d}-${b}-net`), true),
      getAll([0, 1, 2, 3, 4].map((b) => `v-${d}-${b}`), true),
      getAll(CLASSES.map(([c]) => `n-${d}-${c}-cloud`), true),
      getAll(CLASSES.map(([c]) => `n-${d}-${c}-github`), true),
      getAll(CLASSES.map(([c]) => `N-${m}-${c}-cloud`), true),
      getAll(CLASSES.map(([c]) => `N-${m}-${c}-github`), true),
      getAll(NET.map((s) => `w-${d}-${s}`), true),
      getAll(NET.map((s) => `W-${m}-${s}`), true),
    ]);
    const groups = [ffLocal, ffNet, speed, pDayC, pDayG, pMonC, pMonG, wDay, wMon];
    const missing = groups.reduce((a, g) => a + g.filter((v) => v === null).length, 0); /* 没读到的项按 0 计 */

    const sbox = document.getElementById("mon-speed");
    sbox.textContent = "";
    hist(sbox, "首帧时间（开播到出画面）", ["<1 秒", "1–3 秒", "3–10 秒", "10–30 秒", ">30 秒"], [0, 1, 2, 3, 4].map((i) => or0(ffNet[i]) + or0(ffLocal[i])), ["#5cb85c", "#5cb85c", "#f0ad4e", "#f0ad4e", "#d9534f"]);
    sbox.appendChild(el("div", `其中走网络出画面 ${ffNet.reduce((a, v) => a + or0(v), 0)} 次、用本机副本出画面 ${ffLocal.reduce((a, v) => a + or0(v), 0)} 次。`, SMALL));
    hist(sbox, "预存视频时的下载速度", ["<20 KB/秒", "20–50 KB/秒", "50–200 KB/秒", "200–1000 KB/秒", ">1000 KB/秒"], speed.map(or0), ["#d9534f", "#f0ad4e", "#5bc0de", "#5cb85c", "#5cb85c"]);
    if (missing) sbox.appendChild(el("div", `有 ${missing} 项暂时没读到（按 0 计），稍后自动重读。`, SMALL));

    const playBytes = (vals) => vals.reduce((a, v, i) => a + or0(v) * CLASSES[i][1], 0); /* 在线播放：次数 × 档位大小 */
    const dlBytes = (vals) => or0(vals[0]) * UNIT + or0(vals[1]) * UNIT; /* 预存下载：单位数 × 2000 万字节 */
    const cloudDay = playBytes(pDayC) + or0(wDay[0]) * UNIT;
    const ghDay = playBytes(pDayG) + or0(wDay[1]) * UNIT;
    const cloudMon = playBytes(pMonC) + or0(wMon[0]) * UNIT;
    const ghMon = playBytes(pMonG) + or0(wMon[1]) * UNIT;
    const tbox = document.getElementById("mon-traffic");
    tbox.textContent = "";
    row(tbox, [
      ["今日视频流量（估）", fmtGB(cloudDay + ghDay), `外部存储 ${fmtGB(cloudDay)}，GitHub ${fmtGB(ghDay)}`],
      ["本月视频流量（估）", fmtGB(cloudMon + ghMon), `外部存储 ${fmtGB(cloudMon)}，GitHub ${fmtGB(ghMon)}`],
      ["本月走 GitHub 的（估）", fmtGB(ghMon), `软限制 ${LIMIT_GB} GB，已占 ${(ghMon / (LIMIT_GB * 1e9) * 100).toFixed(1)}%`,
        ghMon > LIMIT_GB * 0.9e9 ? "#d9534f" : ghMon > LIMIT_GB * 0.7e9 ? "#f0ad4e" : ""],
      ["本月走外部存储的（估）", fmtGB(cloudMon), `流量费约 ¥${((cloudMon / 1e9) * CLOUD_YUAN_PER_GB).toFixed(1)}（按每 GB ${CLOUD_YUAN_PER_GB} 元）`],
    ]);
    tbox.appendChild(el("div", "本月 GitHub 流量与软限制", "font-size:13px;margin:4px 0;"));
    bar(tbox, [["已用（估）", ghMon, "#5bc0de"], ["剩余", Math.max(0, LIMIT_GB * 1e9 - ghMon), "#e5e5e5"]], LIMIT_GB * 1e9, null, fmtGB);
    bar(tbox, [
      ["今日 GitHub 在线播放", playBytes(pDayG), "#5bc0de"],
      ["今日外部存储在线播放", playBytes(pDayC), "#f0ad4e"],
      ["今日预存下载", dlBytes(wDay), "#5cb85c"],
    ], Math.max(1, cloudDay + ghDay),
    "按“次数 × 文件大小”折算（预存按每 2000 万字节记一次），不含页面本身（每次打开约 0.1 MB）。这是网站自己的记账，不是 GitHub 或外部存储的官方数字。"
    + (missing ? `（有 ${missing} 项暂时没读到，数字可能偏小，稍后自动重读）` : ""), fmtGB);
  }

  /* ---------- 循环：页面在后台时歇着，切回来接着读 ---------- */
  async function liveLoop() {
    for (;;) {
      if (!document.hidden) {
        try {
          await loadConfig();
          await loadLive();
          document.getElementById("mon-updated").textContent = "更新于 " + new Date().toTimeString().slice(0, 8);
        } catch (e) {
          stat.err = errText(e); /* 出错不影响下一轮 */
        }
      }
      await nap(LIVE_MS);
    }
  }
  async function slowLoop() {
    for (;;) {
      if (!document.hidden) {
        try {
          await loadSlow();
        } catch (e) {
          stat.err = errText(e); /* 出错不影响下一轮 */
        }
      }
      await nap(SLOW_MS);
    }
  }

  ["mon-config", "mon-live", "mon-speed", "mon-traffic"].forEach((id) => {
    const n = el("div");
    n.id = id;
    root.appendChild(n);
  });
  root.insertBefore(el("h3", "当前配置", H3), document.getElementById("mon-config"));
  root.insertBefore(el("h3", "实时情况", H3), document.getElementById("mon-live"));
  root.insertBefore(el("h3", "速度", H3), document.getElementById("mon-speed"));
  root.insertBefore(el("h3", "流量估算", H3), document.getElementById("mon-traffic"));
  ["mon-speed", "mon-traffic"].forEach((id) => document.getElementById(id).appendChild(el("div", "读取中…（计数服务限流，约半分钟）", "font-size:13px;")));
  liveLoop(); /* 实时部分先读；分布和流量排在它后面 */
  slowLoop();
})();

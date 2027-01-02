/* ==========================================================
   个人工具箱（测试）— Service Worker
   文档与代码（html/js/css/json）：缓存优先秒开 + 后台静默更新（stale-while-revalidate，更新下一次打开可见）
   config.json：网络优先（最多等 2 秒），取不到才用缓存
   图片与图标：缓存优先（离线可用）
   视频 / 音频文件不经过这里：由页面自己的预存（js/offline.js、js/audio-store.js）管，交给浏览器直接取
   ========================================================== */
"use strict";

const CACHE = "jjq-toolbox-v95";
const PRECACHE = [
  "./",
  "./index.html",
  "./admin.html",
  "./manifest.json",
  "./icons/lotus-192.png",
  "./icons/lotus-512.png",
  "./icons/lotus-flat-192.png",   /* 待机画面上的小莲花（只有花、透明底，2027-01-02） */
  "./css/style.css",
  "./css/admin.css",
  "./js/app.js",
  "./js/offline.js",
  "./js/report.js",
  "./js/devstat.js",
  "./js/stats.js",
  "./js/admin.js",
  /* 个人音频播放器（audio.html）：页面、清单、样式、程序、图标、背景图；音频文件本身不在这里 */
  "./audio.html",
  "./manifest-audio.json",
  "./audio.json",
  "./css/audio.css",
  "./js/audio-store.js",
  "./js/audio.js",
  "./icons/icon-a-192.png",
  "./icons/icon-a-512.png",
  "./icons/icon-am-192.png",
  "./icons/icon-am-512.png",
  "./test-media/audio-bg.jpg",
  /* 正常播放的页面（2027-01-01 起用 /ok/ 这个地址）：页面和它自己的清单 */
  "./ok/",
  "./ok/index.html",
  "./ok/manifest.json",
  /* 新播放方式（声音＋页面画面，2027-01-02 起）：画面那半个程序，和三份对时清单（声音文件、图片不在这里：声音由页面自己预存，图片用到才存） */
  "./js/sound.js",
  "./next/cues/am.json",
  "./next/cues/pm.json",
  "./next/cues/sprites.json",
];

/* 取一项：直接从线上取（cache: "reload"，不走浏览器自己的缓存）。取不到（断网、被拒）隔 1.5 秒再试，最多 3 次 */
function fetchFresh(url, tries) {
  return fetch(url, { cache: "reload" }).then((r) => {
    if (!r.ok) throw new Error(url + " http " + r.status);
    return r;
  }).catch((e) => {
    if (tries < 2) return new Promise((res) => setTimeout(res, 1500)).then(() => fetchFresh(url, tries + 1));
    throw e;
  });
}
/* 装新版：清单里的每一项都要从线上取新的。不走浏览器自己的缓存，是因为手机 10 分钟内打开过页面时，
   浏览器缓存里还是旧文件（GitHub Pages 给的是 10 分钟有效期），照缓存装进去、页面刷新完还是旧的。
   有一项 3 次都取不到：这一版就不装（装了一半的删掉），离线缓存程序还是原来那版，下一次检查更新再试 */
self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => Promise.all(PRECACHE.map((u) => fetchFresh(u, 0).then((r) => c.put(u, r)))))
      .catch((err) => caches.delete(CACHE).then(() => { throw err; }))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/* 文档/代码类：缓存优先秒开 + 后台静默更新（stale-while-revalidate）
   原来是网络优先：线路拥堵时会让页面挂住几十秒白屏 */
function staleWhileRevalidate(request) {
  return caches.match(request).then((hit) => {
    const bg = fetch(request).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(request, copy));
      }
      return res;
    }).catch(() => null);
    return hit || bg || Response.error();
  });
}

/* 网络优先，但最多等 2 秒：GitHub 很慢或连不上时先用缓存里那一份（页面照常马上启动）；
   线上的新配置取到了仍写进缓存，下一次打开页面就生效。没有缓存（第一次来访）才老老实实等网络 */
const NET_FIRST_WAIT_MS = 2000;
function networkFirst(request) {
  return caches.match(request).then((hit) => {
    const net = fetch(request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(request, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => null);
    if (!hit) return net.then((res) => res || Response.error());
    return new Promise((resolve) => {
      let done = false;
      const fin = (r) => { if (!done) { done = true; resolve(r); } };
      setTimeout(() => fin(hit), NET_FIRST_WAIT_MS); /* 网络太慢：不耽误页面启动 */
      net.then((res) => fin(res || hit));
    });
  });
}
/* 大文件（视频/图片）：缓存优先 */
function cacheFirst(request) {
  return caches.match(request, { ignoreSearch: true }).then((hit) => {
    if (hit) return hit;
    return fetch(request).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(request, copy));
      }
      return res;
    });
  });
}

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  /* 视频/音频的分段（Range）请求不经过这里，交给浏览器直接取：
     经 Service Worker 中转的范围请求会间歇性出现"有响应头却不出数据"的卡死，
     而且分段响应(206)本来也无法写入缓存，中转没有任何好处 */
  if (e.request.headers.has("range")) return;

  /* 音频播放器的音频文件（audio/ 目录）也不经过这里：它们由页面自己预存到本机（js/audio-store.js），
     这里再存一份既占地方又多余 */
  if (/^\/audio\//.test(url.pathname)) return;

  const isDocLike =
    e.request.mode === "navigate" ||
    /\.(html|js|css|json)$/.test(url.pathname) ||
    url.pathname === "./" || url.pathname === "/";

  /* /ok（不带斜杠）按 /ok/ 算：线上会自动跳到 /ok/，离线时没有这一次跳转，直接拿缓存里的 /ok/ 那一页 */
  const req = url.pathname === "/ok" ? url.origin + "/ok/" : e.request;

  if (isDocLike) {
    /* config.json 是总开关（场次、预下载开关、公告都在里面）：永远先取线上最新的，取不到才用缓存 */
    e.respondWith(/\/config\.json$/.test(url.pathname) ? networkFirst(req) : staleWhileRevalidate(req));
  } else {
    e.respondWith(cacheFirst(req).catch(() => {
      if (e.request.mode === "navigate") return caches.match(/^\/ok(\/|$)/.test(url.pathname) ? "./ok/index.html" : "./index.html");
      return Response.error();
    }));
  }
});


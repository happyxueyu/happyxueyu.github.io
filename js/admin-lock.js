/* ==========================================================
   后台页的登录锁
   ------------------------------------------------------------
   这个网站是纯静态的，所以这把锁装在浏览器里：打开页面先对密码，对了才把内容放出来。
   它能挡住误入的人、搜索引擎和随手点进来的人；但网站的代码在公开仓库里，懂技术、专门去翻代码的人
   还是绕得过去。真正的钥匙（管理口令、GitHub 凭证）都不在页面里，绕过登录也看不到终端明细、改不了播放计划。

   页面里存的不是密码本身，而是密码经 PBKDF2（加盐、60 万轮）算出来的校验值 —— 从校验值反推密码，实际上做不到。
   要换密码：改下面的 KEY_ID、SALT、HASH 三个值再发布（旧设备的登录状态会一起作废）。

   admin.html 的 <html> 一开始带着 locked（内容全部藏着），这里认出有效的登录状态才把它摘掉；
   认不出就留着，并显示登录框。登录成功后页面重新加载一次，后面的程序（stats.js / admin.js）才开始工作。
   ========================================================== */
(() => {
  "use strict";
  const KEY_ID = "p1";     /* 换密码时换一个名字：旧的登录状态全部作废 */
  const SALT = "HotyZkz58F0VcHUAEvxObg==";         /* base64 */
  const ITER = 600000;           /* 轮数 */
  const HASH = "yqH3VA9V7KA+GxiB3w6t96ezMsscKB0Sw01H5xFx67E=";         /* base64：密码的校验值 */
  const STORE = "jjq_admin_login";
  const STAY_DAYS = 30;            /* 勾选"保持登录"时，在这台设备上管这么多天 */

  const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function session() {
    for (const st of [localStorage, sessionStorage]) {
      try {
        const s = JSON.parse(st.getItem(STORE) || "null");
        if (s && s.k === KEY_ID && s.exp > Date.now()) return s;
      } catch (e) { /* 存不了或读不出：当作没登录 */ }
    }
    return null;
  }

  const valid = !!session();
  window.JJQ_LOCKED = !valid; /* 后面的程序看这个：锁着就不加载 */
  if (valid) {
    document.documentElement.classList.remove("locked");
  }

  async function derive(pass) {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveBits"]);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", salt: b64(SALT), iterations: ITER, hash: "SHA-256" }, key, 256));
  }

  function wire() {
    const form = document.getElementById("lock-form");
    const out = document.getElementById("btn-logout");
    if (!valid && form) {
      const input = document.getElementById("lock-pass");
      const stay = document.getElementById("lock-stay");
      const btn = document.getElementById("lock-go");
      const msg = document.getElementById("lock-msg");
      let busy = false;
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (busy) return;
        busy = true;
        btn.disabled = true;
        msg.textContent = "正在核对…";
        const pass = input.value.trim();
        try {
          if (!window.crypto || !crypto.subtle) throw new Error("no-webcrypto");
          let ok = false;
          try {
            const d = await derive(pass), h = b64(HASH);
            ok = d.length === h.length && d.every((x, i) => x === h[i]);
          } catch (err) { ok = false; }
          if (ok) {
            const rec = { k: KEY_ID, exp: Date.now() + (stay.checked ? STAY_DAYS * 86400000 : 12 * 3600000) };
            try { (stay.checked ? localStorage : sessionStorage).setItem(STORE, JSON.stringify(rec)); } catch (e2) { /* 存不住：下次还要再登录 */ }
            msg.textContent = "已登录，正在进入…";
            setTimeout(() => location.reload(), 200);
            return;
          }
          msg.textContent = "密码不对，请重新输入。";
          input.value = "";
          input.focus();
          await sleep(800); /* 输错了一次要等一下才能再试 */
        } catch (err) {
          msg.textContent = "这个页面要用 https 方式打开才能登录。";
        }
        busy = false;
        btn.disabled = false;
      });
      setTimeout(() => input && input.focus(), 50);
    }
    if (valid && out) {
      out.hidden = false;
      out.addEventListener("click", () => {
        try { localStorage.removeItem(STORE); sessionStorage.removeItem(STORE); } catch (e) { /* 忽略 */ }
        location.reload();
      });
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wire);
  else wire();
})();

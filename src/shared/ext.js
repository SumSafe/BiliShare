/**
 * 跨浏览器扩展 API 适配层。
 *
 * Chrome / Edge 只有 chrome.*；Firefox / Safari 同时提供 browser.* 与 chrome.*，
 * 但两者的 chrome.* 只是「回调风格」的别名，不返回 Promise，
 * 而 browser.* 才是 Promise 版（Firefox 明确不保证 chrome.* 会返回 Promise，不能依赖）。
 *
 * 因此统一按下面的方式取用：
 *   const hasBrowser = !!globalThis.browser?.runtime;
 *   const api = hasBrowser ? globalThis.browser : globalThis.chrome;
 * 有 browser.* 时直接用它的 Promise API；
 * 没有时退回 chrome.* 并用回调包一层 Promise。
 *
 * 说明：本文件是**经典脚本**（不是 ES module），这样同一份文件能被
 *   · Chrome 的 Service Worker（importScripts）
 *   · Firefox / Safari 的事件页（background.scripts）
 *   · 内容脚本（content_scripts.js）
 * 三种加载方式共用。
 */
(() => {
  const hasBrowser =
    typeof globalThis.browser !== 'undefined' && !!globalThis.browser?.runtime;
  const api = hasBrowser ? globalThis.browser : globalThis.chrome;

  /**
   * 把扩展 API 调用统一成 Promise。
   *
   * @param {(api: any, cb?: (result: any) => void) => any} fn
   *   传入回调形态时用 chrome.*，不传时用 browser.* 的 Promise 形态。
   */
  function call(fn) {
    if (hasBrowser) return fn(api);
    return new Promise((resolve, reject) => {
      try {
        fn(api, (result) => {
          const err = api.runtime?.lastError;
          if (err) reject(new Error(err.message || String(err)));
          else resolve(result);
        });
      } catch (e) {
        reject(e);
      }
    });
  }

  const ext = {
    /** 当前用的是 browser.*（Promise）还是 chrome.*（回调） */
    hasBrowser,
    api,
    runtime: {
      sendMessage: (message) =>
        call((a, cb) => (cb ? a.runtime.sendMessage(message, cb) : a.runtime.sendMessage(message))),
      /**
       * 扩展内部资源的绝对地址。
       *
       * 用于把自家脚本当 web-accessible resource 注入页面
       * （评论区数据桥就是这么跑的 —— 页面 CSP 允许 chrome-extension:// 源，
       *  但不允许内联脚本）。
       */
      getURL: (path) => api.runtime.getURL(path),
    },
    /**
     * 扩展本地存储（storage.local）。
     *
     * MV3 的 Service Worker 随时可能被回收，localStorage 之类的页面存储不可靠；
     * 需要跨会话保留的数据（最近联系人的分享记录）必须放在这里。
     * storage.local 不参与账号同步，也不会跟着浏览器配置漫游，符合「本机记录」的语义。
     */
    storage: {
      local: {
        get: (keys) =>
          call((a, cb) => (cb ? a.storage.local.get(keys, cb) : a.storage.local.get(keys))),
        set: (items) =>
          call((a, cb) => (cb ? a.storage.local.set(items, cb) : a.storage.local.set(items))),
        remove: (keys) =>
          call((a, cb) => (cb ? a.storage.local.remove(keys, cb) : a.storage.local.remove(keys))),
      },
    },
  };

  globalThis.__BSF_EXT = ext;
})();

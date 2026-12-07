/**
 * 后台 Service Worker / 事件页。
 *
 * 职责：在内容脚本直连失败（例如浏览器扩展上下文被 CORS 拦截）时，
 *      作为同源代理转发请求 —— 扩展后台发起的请求同样携带 B 站 Cookie。
 *
 * 安全约束：
 *   1. 只允许代理 api.bilibili.com / api.vc.bilibili.com 两个域名下的白名单接口；
 *   2. 其余一律拒绝（避免把后台变成开放代理）。
 *
 * ── 跨浏览器说明 ──────────────────────────────────────
 * 本文件刻意写成**经典脚本**（没有 import / export），
 * 因为 Firefox 与 Safari 的 MV3 事件页不支持 module service worker
 * （Safari 的 converter 会直接拒绝 "type": "module"）。
 * 本文件自己解析扩展 API（不依赖 ext.js），因此无需 importScripts。
 */

/** browser.*（Promise，Firefox/Safari）优先，退回 chrome.*（回调，Chrome） */
const EXT =
  (typeof globalThis.browser !== 'undefined' && globalThis.browser?.runtime
    ? globalThis.browser
    : globalThis.chrome) || null;

const BILIBILI_API_PREFIX = 'https://api.bilibili.com/';
const BILIBILI_VC_PREFIX = 'https://api.vc.bilibili.com/';

/**
 * 允许代理的接口白名单（前缀匹配）。
 *
 * 与 src/content/api.js 里实际发出的请求一一对应：
 *   /x/web-interface/nav            登录态 / WBI 密钥
 *   /x/web-interface/view           视频信息（卡片）
 *   /x/v2/reply/main               评论正文（分享评论的引用框）
 *   /x/v2/reply/detail             评论详情
 *   /x/relation/followings         关注列表
 *   /x/relation/followings/search  好友搜索
 *   /x/polymer/pc-electron/v1/user/cards  用户卡片（互关 / 好友分组）
 *   /x/dynamic/feed/create/dyn     转发到动态
 *   /web_im/v1/web_im/send_msg     发送私信
 */
const ALLOWED_PATHS = [
  '/x/web-interface/nav',
  '/x/web-interface/view',
  '/x/v2/reply/main',
  '/x/v2/reply/detail',
  '/x/relation/followings',
  '/x/relation/followings/search',
  '/x/polymer/pc-electron/v1/user/cards',
  '/x/dynamic/feed/create/dyn',
  '/web_im/v1/web_im/send_msg',
];

function isAllowedUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;

  const isApi = url.href.startsWith(BILIBILI_API_PREFIX) || url.href.startsWith(BILIBILI_VC_PREFIX);
  if (!isApi) return false;

  return ALLOWED_PATHS.some((p) => url.pathname.startsWith(p));
}

EXT.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== 'bsf-fetch') return;

  const { url, method = 'GET', headers = {}, body = null } = message;

  if (!isAllowedUrl(url)) {
    sendResponse({ ok: false, error: '该请求地址不在允许的白名单内' });
    return true;
  }

  (async () => {
    try {
      const init = {
        method,
        credentials: 'include',
        headers: { Accept: 'application/json', ...headers },
      };
      if (body) {
        init.body = body;
        init.headers['Content-Type'] = init.headers['Content-Type'] || 'application/x-www-form-urlencoded';
      }
      const res = await fetch(url, init);
      const text = await res.text();
      sendResponse({ ok: true, status: res.status, text });
    } catch (e) {
      sendResponse({ ok: false, error: String(e && e.message ? e.message : e) });
    }
  })();

  return true; // 异步响应
});

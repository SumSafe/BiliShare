/**
 * 面板通用 DOM 工具。
 *
 * 这些函数被各个 UI 模块共用，抽出来是为了让每个模块只关心「画什么」，
 * 不必各自重复一遍转义、拼 DOM、头像 URL 的处理。
 */
(() => {
  /**
   * 从 HTML 字符串创建元素（只取第一个元素）。
   *
   * 用 <template> 而不是 innerHTML 直接赋值，是为了不触发脚本执行，
   * 也不用担心未转义的内容逃逸出标签。
   */
  const h = (html) => {
    const t = document.createElement('template');
    t.innerHTML = html.trim();
    return t.content.firstElementChild;
  };

  /**
   * HTML 文本转义 —— 所有用户数据（昵称等）都必须过这一道。
   *
   * 用字符码构造实体，避免源码里出现裸的 & 序列
   * （不同编辑器 / 工具链对 & 的处理不一致，写死实体容易被二次转义）。
   */
  const ESCAPES = {
    38: '&#38;', // &
    60: '&#60;', // <
    62: '&#62;', // >
    34: '&#34;', // "
    39: '&#39;', // '
  };

  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c.charCodeAt(0)]);

  /**
   * 头像 URL。
   *
   * 统一加 @112x112 让 B 站 CDN 出一张刚好够用的图，
   * 省流量也避免大图缩放糊掉。
   */
  const avatarUrl = (u) => {
    if (!u || !u.face) return '';
    const base = window.__BSF_API?.httpsUrl?.(u.face) || u.face;
    return base + '@112x112';
  };

  /** 防抖 */
  const debounce = (fn, wait) => {
    let t;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), wait);
    };
  };

  /** sleep */
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /** 从地址栏取 BV 号 */
  const getBvid = () => {
    const m = location.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/);
    return m ? m[1] : '';
  };

  window.__BSF_DOM = { h, esc, avatarUrl, debounce, sleep, getBvid };
})();

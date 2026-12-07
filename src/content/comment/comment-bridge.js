/**
 * 评论区数据桥（内容脚本这一侧）。
 *
 * ── 为什么需要它 ────────────────────────────────────────
 * 新版 B 站评论区是一个 Web Component（<bili-comments>），
 * 一条评论的 id（rpid / oid / root）**不在 DOM 里**，
 * 而是挂在组件实例的属性上：<bili-comment-renderer>.data。
 *
 * 而内容脚本跑在**隔离世界**里，与页面主世界互相看不见对方的 JS 属性：
 * 主世界挂在 DOM 元素上的 expando，隔离世界读到的是 undefined（已实测）。
 * 所以内容脚本直接 `renderer.data` 永远是空的。
 *
 * ── 绕法 ────────────────────────────────────────────────
 * 内容脚本把一段**外部脚本**（bridge-main.js）注入页面：
 *   · 外部脚本在**主世界**执行，因此能读到组件属性；
 *   · 它把读到的数据写成 **data 属性**；
 *   · DOM 是两个世界共享的，于是内容脚本就拿到了这些属性。
 *
 * 必须是**外部脚本**，不能用内联：
 *   B 站页面的 CSP 明确禁止内联脚本（script-src 不含 'unsafe-inline'），
 *   实测会报 "Executing inline script violates ... Content Security Policy"；
 *   但站点允许 chrome-extension:// 源，所以 web-accessible resource 走得通。
 *
 * 安全边界（与本扩展其它部分一致）：
 *   · 只读评论区组件自己的数据，不碰 Cookie、不读页面其它信息；
 *   · 不发任何网络请求；
 *   · 页面若连 chrome-extension:// 源也不放行，桥接会静默失效 ——
 *     菜单里不会出现「分享评论」，功能整体降级而不是报错。
 */
(() => {
  const EXT = window.__BSF_EXT;

  /** 主世界里那份脚本（web-accessible resource） */
  const BRIDGE_PATH = 'src/content/comment/bridge-main.js';

  /**
   * 向主世界请求给某条评论打标时用的事件名。
   *
   * 与 bridge-main.js 里的常量必须一致。
   */
  const ANNOTATE_EVENT = 'bsf:annotate';

  /** 桥是否可用（主世界跑过一次） */
  function bridgeReady() {
    return document.documentElement.hasAttribute('data-bsf-comment-bridge');
  }

  /** 正在加载中（避免重复注入同一个脚本） */
  let injecting = false;

  /**
   * 注入桥接脚本。
   *
   * 外部脚本是异步加载的，所以这里只负责「发起注入」，
   * 是否真的跑起来了由 bridgeReady() 判断（读共享 DOM 上的标记）。
   *
   * @returns {boolean} 发起注入时桥是否已经在位
   */
  function ensureBridge() {
    if (bridgeReady()) return true;
    if (injecting) return false;
    injecting = true;
    try {
      const url = EXT?.runtime?.getURL?.(BRIDGE_PATH);
      if (!url) return false;
      const s = document.createElement('script');
      s.src = url;
      s.async = false;
      (document.head || document.documentElement).appendChild(s);
      // 脚本加载完就摘掉标签（执行已经发生）
      s.addEventListener('load', () => {
        injecting = false;
        s.remove();
      });
      s.addEventListener('error', () => {
        injecting = false;
        s.remove();
        console.warn('[BiliShare] 评论区桥接脚本被页面拒绝，功能不可用');
      });
    } catch (e) {
      injecting = false;
      console.warn('[BiliShare] 评论区桥接注入失败：', e);
    }
    return false;
  }

  /**
   * 请主世界给这条评论打标 —— **同步**。
   *
   * 为什么必须是「拉」而不是等主世界主动推：
   *   评论区每一层都是独立的影子树，MutationObserver 不跨影子边界；
   *   而 lit 又是异步渲染的 —— 评论本体渲染出来时，
   *   挂在 `bili-comments.shadowRoot` 上的观察器根本看不见它。
   *   于是「后加载的评论永远没有标记」。
   *
   * 派发事件是同步的：主世界在捕获阶段把 data 属性写好，
   * 等 dispatchEvent 返回，这边就能直接读到 —— 天然没有竞态。
   *
   * @param {Element} el 评论组件
   * @returns {boolean} 是否已经拿到数据
   */
  function requestAnnotate(el) {
    if (!el || el.nodeType !== 1) return false;
    try {
      el.dispatchEvent(
        new CustomEvent(ANNOTATE_EVENT, { bubbles: true, composed: true })
      );
    } catch (e) {
      return false;
    }
    return !!el.getAttribute('data-bsf-rpid');
  }

  /**
   * 读一条评论的数据（来自桥写下的 data 属性）。
   *
   * 属性不在就当场向主世界要一次（同步），
   * 这样新加载的评论、楼中楼回复都能立刻读到。
   *
   * @param {Element} el <bili-comment-renderer> / <bili-comment-reply-renderer>
   * @returns {object|null} 没有桥接数据时返回 null
   */
  function readComment(el) {
    if (!el || !el.getAttribute) return null;

    let rpid = el.getAttribute('data-bsf-rpid');

    if (!rpid) {
      // 桥还没跑起来 → 先把它注进去（异步），这次只能放弃
      if (!bridgeReady()) {
        ensureBridge();
        return null;
      }
      // 桥在位 → 同步要一次
      requestAnnotate(el);
      rpid = el.getAttribute('data-bsf-rpid');
    }

    if (!rpid) return null;

    return {
      rpid: String(rpid),
      oid: String(el.getAttribute('data-bsf-oid') || ''),
      /** 根评论 id；根评论自己就是根 */
      root: String(el.getAttribute('data-bsf-root') || '0'),
      parent: String(el.getAttribute('data-bsf-parent') || '0'),
      type: String(el.getAttribute('data-bsf-type') || '1'),
      text: String(el.getAttribute('data-bsf-text') || ''),
      hasImage: el.getAttribute('data-bsf-img') === '1',
      /** 根评论还是楼中楼回复 */
      kind: el.getAttribute('data-bsf-kind') === 'reply' ? 'reply' : 'root',
      author: {
        mid: String(el.getAttribute('data-bsf-mid') || ''),
        name: String(el.getAttribute('data-bsf-author') || ''),
      },
    };
  }

  window.__BSF_COMMENT_BRIDGE = { ensureBridge, bridgeReady, readComment, requestAnnotate };
})();

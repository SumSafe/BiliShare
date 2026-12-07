/**
 * 往评论的「更多」菜单里加一项「分享评论」。
 *
 * ── 为什么要挂在站点的菜单里 ─────────────────────────────
 * 评论的「更多」(#more) 是用户唯一会去点的地方，
 * 菜单本身就是站点的原生组件（<bili-comment-menu>），
 * 我们只是往它的 <ul id="options"> 里插一个 <li>：
 *   · 样式完全由站点自己的 CSS 决定 —— 和「复制评论链接」长得一模一样；
 *   · 不用自己再造一个悬浮菜单，也就不会出现两套风格；
 *   · 菜单项的权限判断（能不能举报、能不能拉黑）仍由站点掌控。
 *
 * ── 事件为什么走 document 委托 ───────────────────────────
 * 评论区的每个「更多」按钮都是站点新建的节点，
 * 直接给节点绑事件，节点被 Vue/lit 重建后监听器就没了；
 * 而且它们都在 Shadow DOM 里，事件 target 会被重定向到宿主。
 * 所以统一在 document 上捕获阶段监听，靠 event.composedPath()
 * 找回真正的内部节点（composedPath 不会被重定向）。
 */
(() => {
  const detect = window.__BSF_COMMENT_DETECT;
  const toast = window.__BSF_TOAST;

  /** 菜单项上的标记（用于去重与样式定位） */
  const ITEM_FLAG = 'data-bsf-share-comment';

  /** 已挂上观察器的菜单（WeakSet：菜单被重建后自动失效） */
  const watched = new WeakSet();

  /** 已经处理过的评论组件（WeakSet：只装一次菜单项） */
  const attached = new WeakSet();

  /** 菜单 → 它属于哪条评论 */
  const rendererByMenu = new WeakMap();

  /** 点击「分享评论」时的回调（由 comment-index.js 注入） */
  let onShare = null;

  /**
   * 菜单里加一项「分享评论」。
   *
   * @param {Element} menu <bili-comment-menu>
   * @param {Element} renderer 这条评论（根评论或楼中楼回复）
   * @returns {boolean} 是否成功插入
   */
  function ensureItem(menu, renderer) {
    const root = menu?.shadowRoot;
    if (!root) return false;
    const ul = root.querySelector('ul#options');
    if (!ul) return false;

    if (ul.querySelector(`[${ITEM_FLAG}]`)) return true;

    const li = document.createElement('li');
    li.setAttribute(ITEM_FLAG, '1');
    li.textContent = '分享评论';
    li.addEventListener('click', onItemClick);

    // 放在「复制评论链接」后面 —— 两个跟「链接」有关的动作挨在一起
    const copyItem = Array.from(ul.children).find(
      (li2) => (li2.textContent || '').includes('复制评论链接')
    );
    if (copyItem && copyItem.nextSibling) {
      ul.insertBefore(li, copyItem.nextSibling);
    } else {
      ul.appendChild(li);
    }
    return true;
  }

  /** 点击「分享评论」 */
  async function onItemClick(e) {
    // 别让站点的菜单处理这次点击（它可能把菜单当成一次普通操作）
    e.preventDefault();
    e.stopPropagation();

    const li = e.currentTarget;
    const menu = li?.getRootNode?.()?.host || null;
    const renderer = menu ? rendererByMenu.get(menu) : null;
    if (!renderer) return;

    // 读数据（主世界桥接是同步打标的，这里通常立刻就有）
    let comment = detect.readComment(renderer);
    if (!comment) {
      // 桥接脚本可能还在加载（外部脚本是异步的）—— 等它一下
      comment = await waitForComment(renderer, 1200);
    }
    if (!comment) {
      // 拿不到数据 —— 明确告诉用户，别让人对着没反应的按钮发呆
      console.warn('[BiliShare] 读不到这条评论的数据，评论分享不可用');
      toast?.error?.('读不到这条评论的信息，暂时无法分享');
      return;
    }

    onShare?.(comment, renderer, menu);
  }

  /** 等桥接把数据写上来 */
  function waitForComment(renderer, timeout) {
    return new Promise((resolve) => {
      const t0 = Date.now();
      const tick = () => {
        const c = detect.readComment(renderer);
        if (c) {
          resolve(c);
          return;
        }
        if (Date.now() - t0 > timeout) {
          resolve(null);
          return;
        }
        setTimeout(tick, 50);
      };
      tick();
    });
  }

  /**
   * 盯着菜单：站点渲染菜单项时把我们的项补进去。
   *
   * 菜单内容是站点用 lit 渲染的，每次打开都会重建 <ul> 的子节点，
   * 所以不能只插一次 —— 观察 <ul> 的变化，缺了就补。
   */
  function watchMenu(menu, renderer) {
    if (!menu) return;

    const root = menu.shadowRoot;
    if (!root) {
      // 自定义元素还没升级出影子树（lit 异步）—— 排一轮重试。
      // ⚠️ 这里**不能**先把 menu 记进 watched：
      // 一旦记上，后面的 watchMenu 会因为 `watched.has(menu)` 直接返回，
      // 重试链就断了，菜单项永远装不上。
      if (!watched.has(menu)) {
        watched.add(menu);
        setTimeout(() => {
          watched.delete(menu);
          watchMenu(menu, renderer);
        }, 200);
      }
      return;
    }

    if (watched.has(menu)) return;
    watched.add(menu);
    rendererByMenu.set(menu, renderer);

    const observer = new MutationObserver(() => {
      ensureItem(menu, renderer);
    });
    observer.observe(root, { childList: true, subtree: true });
    ensureItem(menu, renderer);
  }

  /**
   * 给一条评论装上「分享评论」菜单项。
   *
   * 主动做（而不是等用户点「更多」才补）有两个好处：
   *   ① 菜单一打开就能看到，不用等；
   *   ② 站点的遮罩层 / 事件拦截挡得住点击时，菜单项依然在。
   *
   * @param {Element} renderer 评论组件
   * @returns {boolean} false = 还没准备好（组件还没渲染出「更多」按钮），稍后重试
   */
  function attachToRenderer(renderer) {
    if (!renderer) return true;

    const menu = detect.menuOf(renderer);
    if (!menu) {
      // 「更多」按钮还没渲染出来 —— 返回 false 让上层稍后重试
      return false;
    }
    if (attached.has(renderer)) return true;
    attached.add(renderer);
    watchMenu(menu, renderer);
    return true;
  }

  /**
   * document 级捕获监听：用户点了某条评论的「更多」。
   *
   * 这是兜底路径 —— 正常情况下菜单项已经主动装好了，
   * 这里再补一刀，保证任何情况下点开菜单都有「分享评论」。
   */
  function onDocClick(e) {
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [e.target];
    const more = path.find((n) => n && n.nodeType === 1 && n.id === 'more');
    if (!more) return;

    const renderer = detect.rendererOf(more);
    if (!renderer) return;
    const menu = detect.menuOf(renderer);
    if (!menu) return;

    // 顺手把主世界桥接打进去（评论数据在那头，注入是同步的）
    window.__BSF_COMMENT_BRIDGE?.ensureBridge?.();

    watchMenu(menu, renderer);
  }

  /**
   * 用户在评论区里点了什么 → 顺手把**这一层楼**里的评论都装上菜单项。
   *
   * 为什么要有这一步：
   *   楼中楼是「点开才渲染」的，它挂在
   *   bili-comment-replies-renderer 自己的影子树里 ——
   *   靠观察器层层下潜容易漏（评论多的时候代价也高）。
   *   而用户点开楼中楼的那一刻，我们正好知道是哪一层楼：
   *   **点哪儿扫哪儿**，范围小、代价低、也不会漏。
   */
  function onDocPointerDown(e) {
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [e.target];
    const thread = path.find(
      (n) => n && n.nodeType === 1 && n.tagName?.toLowerCase() === 'bili-comment-thread-renderer'
    );
    if (!thread) return;

    const root = thread.shadowRoot;
    if (!root) return;
    // 根评论和楼中楼回复都要扫（两类组件，detect.RENDERERS 里列全了）
    // 走统一的派发口子：菜单项和操作栏的分享按钮会被一起装上
    for (const tag of detect.RENDERERS || []) {
      for (const el of detect.deepQueryAll(root, tag)) {
        if (detect.notifyRenderer) detect.notifyRenderer(el);
        else attachToRenderer(el);
      }
    }
  }

  /**
   * 启动。
   *
   * @param {(comment:object, renderer:Element, menu:Element)=>void} handler 点击「分享评论」后的回调
   */
  function start(handler) {
    onShare = handler;
    document.addEventListener('click', onDocClick, true);
    document.addEventListener('pointerdown', onDocPointerDown, true);

    // 主动发现新评论（含加载更多、展开楼中楼）→ 立刻装上菜单项
    detect.watchRenderers?.(attachToRenderer);
  }

  window.__BSF_COMMENT_MENU = { start, ensureItem, watchMenu, attachToRenderer, ITEM_FLAG };
})();

/**
 * 在评论的操作栏（bili-comment-action-buttons-renderer）里加一个「分享」按钮。
 *
 * ── 为什么要单独做一个按钮 ───────────────────────────────
 * 「更多」菜单里的「分享评论」藏得太深：要先点「更多」，再找菜单项，
 * 而且站点在某些状态下（未登录 / 权限不足）会把「更多」按钮整个 display:none，
 * 分享入口就跟着一起消失了。操作栏是每条评论都有的固定位置，
 * 放一个分享图标上去，一眼就能看见，也不受「更多」是否可见的影响。
 *
 * ── 操作栏的真实结构（实测自真实视频页）─────────────────
 *   bili-comment-action-buttons-renderer（display:flex，字色 --text3）
 *     └ #shadow-root
 *        ├ div#pubdate  发布时间
 *        ├ div#like     点赞
 *        ├ div#dislike  点踩
 *        ├ div#reply    回复
 *        └ div#more     更多（margin-left:auto，被推到最右）
 *
 * 我们插在 #reply 与 #more 之间：
 *   · 紧挨着「回复」，符合「对这条评论做点什么」的动线；
 *   · #more 的 margin-left:auto 仍在，不会破坏它贴右的布局。
 *
 * ── 样式为什么要塞进影子树 ───────────────────────────────
 * 页面的 CSS **不穿透** Shadow DOM，style.css 里的规则管不到这里。
 * 站点的样式是 constructable stylesheet（shadowRoot.adoptedStyleSheets），
 * 所以这里优先往 adoptedStyleSheets 追加一张表（不产生 DOM 节点，
 * 也不会被 lit 的重渲染冲掉）；不支持时退化成往影子树里塞 <style>。
 *
 * 全部用站点自己的 CSS 变量（--text3 / --brand_blue），
 * 深色模式、主题色切换时会自动跟着变，不用自己判断主题。
 */
(() => {
  const detect = window.__BSF_COMMENT_DETECT;
  const toast = window.__BSF_TOAST;

  /** 按钮容器上的标记（去重 / 定位 / 面板对齐箭头都用它） */
  const FLAG = 'data-bsf-share-btn';
  /** 注入样式表上的标记 */
  const STYLE_FLAG = 'data-bsf-share-style';

  /** 分享图标：方框 + 指向右上的箭头，16×16 线性图标 */
  const ICON =
    '<svg viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">' +
    '<path d="M9.4 2.6h4v4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<path d="m13.2 2.8-5.5 5.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>' +
    '<path d="M12.2 9.3v3.3a1.4 1.4 0 0 1-1.4 1.4H3.4A1.4 1.4 0 0 1 2 12.6V5.2a1.4 1.4 0 0 1 1.4-1.4h3.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>' +
    '</svg>';

  /**
   * 影子树里的样式。
   *
   * 尺寸刻意对齐站点的 #more（24×24 的可点区域 + 16×16 的图标），
   * 间距沿用站点 `:host > :not(:first-child) { margin-left: 20px }` 的 20px。
   */
  const CSS = `
.bsf-share-comment {
  margin-left: 20px;
  width: 24px;
  height: 24px;
  position: relative;
  display: flex;
  align-items: center;
}
.bsf-share-comment > button {
  padding: 0;
  border: none;
  outline: none;
  background: transparent;
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  color: var(--text3, #9499a0);
  transition: color 0.15s ease;
}
.bsf-share-comment > button:hover {
  color: var(--brand_blue, #00aeec);
}
.bsf-share-comment svg {
  width: 16px;
  height: 16px;
  display: block;
}
`;

  /** 已挂上观察器的操作栏（WeakSet：操作栏被重建后自动失效） */
  const watched = new WeakSet();

  /** 按钮 → 它属于哪条评论 */
  const rendererByBtn = new WeakMap();

  /** 影子树 → 我们注入的那张样式表（用于判断是否需要补回） */
  const sheetByRoot = new WeakMap();

  /** 点击「分享」时的回调（由 comment-index.js 注入） */
  let onShare = null;

  // ------------------------------------------------------------ 样式

  /**
   * 往影子树里装样式。
   *
   * 优先 constructable stylesheet：它不在 DOM 里，lit 重渲染时不会被清掉。
   * 老浏览器（不支持 replaceSync / adoptedStyleSheets）退化成 <style> 节点。
   *
   * @param {ShadowRoot} root
   */
  function ensureStyle(root) {
    // ① 之前已经注入过 constructable stylesheet
    const known = sheetByRoot.get(root);
    if (known) {
      try {
        if (!root.adoptedStyleSheets.includes(known)) {
          // 站点把 adoptedStyleSheets 整体换掉了 → 补回我们那张
          root.adoptedStyleSheets = [...root.adoptedStyleSheets, known];
        }
      } catch (_) {
        /* 换不回去就算了，样式丢了不影响功能 */
      }
      return;
    }

    // ② 已经用 <style> 兜底过
    if (root.querySelector(`style[${STYLE_FLAG}]`)) return;

    // ③ 站点自己已经把样式放进 adoptedStyleSheets 了 → 我们追加一张
    if (Array.isArray(root.adoptedStyleSheets) && typeof CSSStyleSheet === 'function') {
      try {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(CSS);
        // 放在最后 → 同优先级下我们的规则覆盖站点的
        root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
        sheetByRoot.set(root, sheet);
        return;
      } catch (_) {
        /* 走下面的 <style> 兜底 */
      }
    }

    const style = document.createElement('style');
    style.setAttribute(STYLE_FLAG, '1');
    style.textContent = CSS;
    root.appendChild(style);
  }

  // ------------------------------------------------------------ 按钮

  /**
   * 保证这条评论的操作栏里有分享按钮。
   *
   * @param {Element} bar <bili-comment-action-buttons-renderer>
   * @param {Element} renderer 这条评论（根评论或楼中楼回复）
   * @returns {boolean} 是否就绪
   */
  function ensureButton(bar, renderer) {
    const root = bar?.shadowRoot;
    if (!root) return false;

    ensureStyle(root);

    let holder = root.querySelector(`[${FLAG}]`);
    if (!holder) {
      holder = document.createElement('div');
      holder.className = 'bsf-share-comment';
      holder.setAttribute(FLAG, '1');
      holder.innerHTML =
        `<button type="button" title="分享这条评论" aria-label="分享这条评论">${ICON}</button>`;
    }

    // 插在「更多」前面：紧挨「回复」，又不影响 #more 贴右。
    // 站点重渲染可能挪动节点顺序 —— 位置不对就搬回去，已经对就不动。
    const more = root.querySelector('#more');
    if (more?.parentNode && holder.nextElementSibling !== more) {
      more.parentNode.insertBefore(holder, more);
    } else if (!holder.isConnected) {
      root.appendChild(holder);
    }

    const btn = holder.querySelector('button');
    if (btn && !rendererByBtn.has(btn)) {
      rendererByBtn.set(btn, renderer);
      btn.addEventListener('click', onButtonClick);
    }
    return true;
  }

  /** 点击分享按钮：与菜单里的「分享评论」走完全同一条路 */
  async function onButtonClick(e) {
    // 别让站点把这次点击当成操作栏上的动作（比如「回复」/ 折叠菜单）
    e.preventDefault();
    e.stopPropagation();

    const btn = e.currentTarget;
    const renderer = rendererByBtn.get(btn);
    if (!renderer) return;

    // 读数据（主世界桥接是同步打标的，这里通常立刻就有）
    let comment = detect.readComment(renderer);
    if (!comment) {
      // 桥接脚本可能还在加载（外部脚本是异步的）—— 等它一下
      comment = await waitForComment(renderer, 1200);
    }
    if (!comment) {
      console.warn('[BiliShare] 读不到这条评论的数据，评论分享不可用');
      toast?.error?.('读不到这条评论的信息，暂时无法分享');
      return;
    }

    // 把按钮本身传出去 → 浮层的小箭头正好指向它
    onShare?.(comment, renderer, btn);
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

  // ------------------------------------------------------------ 装配

  /**
   * 盯着操作栏：站点重渲染把它清空时，把按钮补回去。
   *
   * 操作栏的内容是 lit 管的，整块重渲染会丢掉我们插进去的节点；
   * 按钮本身也可能被站点换掉（比如重新渲染时重新生成 innerHTML）。
   *
   * @param {Element} bar
   * @param {Element} renderer
   */
  function watchBar(bar, renderer) {
    const root = bar?.shadowRoot;
    if (!root) return;
    if (watched.has(bar)) return;
    watched.add(bar);

    const observer = new MutationObserver(() => {
      ensureButton(bar, renderer);
    });
    observer.observe(root, { childList: true, subtree: true });
  }

  /**
   * 给一条评论装上分享按钮。
   *
   * 这个方法会被反复调用（观察器 + 每秒一次的兜底扫描），所以必须幂等：
   * 按钮在就什么都不做，被站点重渲染冲掉了就补回去。
   *
   * @param {Element} renderer 评论组件
   * @returns {boolean} false = 操作栏还没渲染出来，稍后重试
   */
  function attachToRenderer(renderer) {
    if (!renderer) return true;

    const bar = detect.actionBarOf?.(renderer);
    if (!bar) return false;
    // 自定义元素还没升级出影子树（lit 异步渲染）—— 稍后重试
    const root = bar.shadowRoot;
    if (!root) return false;
    // 影子树里还什么都没有 → 站点还没渲染，等下一轮（否则按钮会闪一下）
    if (!root.querySelector('#more') && !root.querySelector('#reply') && !root.childElementCount) {
      return false;
    }

    watchBar(bar, renderer);
    return ensureButton(bar, renderer);
  }

  /**
   * 启动。
   *
   * @param {(comment:object, renderer:Element, button:Element)=>void} handler
   *   点击分享按钮后的回调（与菜单项同一个回调）
   */
  function start(handler) {
    onShare = handler;
    // 主动发现新评论（含加载更多、展开楼中楼）→ 立刻装上按钮
    detect.watchRenderers?.(attachToRenderer);
  }

  window.__BSF_COMMENT_SHARE_BTN = { start, attachToRenderer, ensureButton, FLAG };
})();

/**
 * 评论分享浮层。
 *
 * ── 为什么是「自己的浮层」，而不是复用原生那个 ───────────────
 * 原生分享浮层是 Popper 定位的，锚点是视频工具栏上的「分享」按钮。
 * 用户在评论区点「分享评论」时，那个按钮多半在视口之外 ——
 * 沿用原生浮层会把面板放到屏幕外，用户根本看不见。
 * 所以这里另起一个**固定定位**的浮层，锚点换成评论本身。
 *
 * ── 但面板是同一块 ────────────────────────────────────
 * 浮层里放的就是面板本身（.bsf-slot 页签栏 + .bsf-body 主体）：
 * 需要时把这两个节点**搬进**浮层，用完再搬回原生下拉。
 * 搬节点而不是新建一份，是为了保住面板里的全部状态 ——
 * 已经选好的好友、已经写了一半的评价、搜索框里的关键词，全都不丢。
 *
 * 视觉上与原生浮层保持一致：同样的宽度（514px）、圆角、描边、阴影、
 * 官方 CSS 令牌（详见 style.css 里的 .bsf-cmt-pop）。
 */
(() => {
  const detect = window.__BSF_COMMENT_DETECT;
  const panel = window.__BSF_PANEL;
  const toast = window.__BSF_TOAST;
  const { h, esc, getBvid } = window.__BSF_DOM;
  const ICONS = window.__BSF_ICONS;
  const api = window.__BSF_API;
  const { hooks } = window.__BSF_STATE;

  const SHELL_CLASS = 'bsf-cmt-pop';
  /** 浮层与视口边缘的最小留白 */
  const VIEW_MARGIN = 12;
  /** 面板最大高度（与原生浮层一致，避免超宽屏上拉得过高） */
  const MAX_PANEL_H = 620;
  /** 头像宽度 + 间距：让浮层与评论正文左对齐 */
  const AVATAR_OFFSET = 48;
  /** 楼中楼回复的正文左缩进（站点样式里 #expander padding-left:80 + #body padding-left:34） */
  const REPLY_OFFSET = 114;

  /** 浮层容器 */
  let shell = null;
  /** 浮层里真正可见的盒子 */
  let shellBox = null;
  /** 浮层尺寸变化时重新摆位 */
  let shellObserver = null;
  /** 面板节点（页签栏 / 主体） */
  let slotEl = null;
  let bodyEl = null;
  /** 面板原本所在的原生下拉（关闭时搬回去） */
  let dropdownEl = null;
  /** 锚点：当前分享的那条评论 */
  let anchorEl = null;
  /** 箭头指向的那个按钮（用户实际点的：操作栏的分享图标 / 「更多」） */
  let arrowEl = null;

  let opened = false;
  let posFrame = 0;

  // ------------------------------------------------------------ 浮层外壳

  function ensureShell() {
    if (shell) return shell;
    shell = h(`
      <div class="${SHELL_CLASS}" role="dialog" aria-label="分享评论">
        <div class="${SHELL_CLASS}__arrow"></div>
        <div class="${SHELL_CLASS}__box"></div>
      </div>
    `);
    document.body.appendChild(shell);
    shellBox = shell.querySelector(`.${SHELL_CLASS}__box`);

    /*
     * 浮层高度会变（好友列表加载完、搜索结果出来……），
     * 高度一变就得重新摆位 —— 否则底边会掉到视口外，
     * 「发送」按钮点不到。这正是原生浮层那边 layout.js 干的事，
     * 这里用 ResizeObserver 做同一件事。
     */
    if (typeof ResizeObserver === 'function') {
      shellObserver = new ResizeObserver(() => {
        if (opened) schedulePlace();
      });
      shellObserver.observe(shellBox);
    }
    return shell;
  }

  /** 面板节点搬进 / 搬回原生下拉 */
  function movePanelInto(in_) {
    if (!slotEl || !bodyEl) return;
    const box = shell?.querySelector(`.${SHELL_CLASS}__box`);
    if (in_) {
      if (!box) return;
      if (bodyEl.parentElement === box) return;
      box.appendChild(slotEl);
      box.appendChild(bodyEl);
    } else {
      if (!dropdownEl) return;
      if (bodyEl.parentElement === dropdownEl) return;
      dropdownEl.insertBefore(slotEl, dropdownEl.firstChild);
      dropdownEl.insertBefore(bodyEl, slotEl.nextSibling);
    }
  }

  // ------------------------------------------------------------ 上下文条

  /**
   * 顶部上下文条：说清楚「现在分享的是哪条评论」。
   *
   * 平时这一块是页签栏；评论模式下换成上下文条，
   * 高度与结构对齐页签栏，视觉上不突兀。
   */
  function renderHead(comment) {
    if (!slotEl) return;
    slotEl.querySelector('.bsf-share-head')?.remove();

    const quote =
      api?.buildQuoteText?.(comment.text, comment.hasImage) || '（这条评论没有文字）';
    const author = comment.author?.name
      ? `<span class="bsf-share-head__author">${esc(comment.author.name)}</span>`
      : '';

    const head = h(`
      <div class="bsf-share-head">
        <div class="bsf-share-head__top">
          <span class="bsf-share-head__icon">${ICONS.comment}</span>
          <span class="bsf-share-head__title">分享评论</span>
          ${author}
        </div>
        <div class="bsf-share-head__text">${esc(quote)}</div>
      </div>
    `);

    slotEl.appendChild(head);
    slotEl.classList.add('bsf-slot--comment');

    // 摘要两行封顶 —— 量断行要在插入 DOM 之后做
    // （Chrome 130+ 的 line-clamp 只画不裁，溢出行会画到框外）
    const clamp = window.__BSF_CLAMP;
    if (clamp) clamp.clampWhenReady(head.querySelector('.bsf-share-head__text'), 2);
  }

  // ------------------------------------------------------------ 定位

  /**
   * 评论正文相对评论块的左缩进 —— 浮层靠它与正文左对齐。
   *
   * 根评论与楼中楼的缩进不一样（根评论 48，楼中楼 114），
   * 而站点样式随时可能变，所以这里**实测**而不是写死：
   * 量一下正文容器 div#main 相对评论块左边界的距离。
   *
   * @param {Element} renderer 评论块
   * @returns {number}
   */
  function contentOffsetOf(renderer) {
    const fallback = detect.isReply?.(renderer) ? REPLY_OFFSET : AVATAR_OFFSET;
    try {
      const main = renderer?.shadowRoot?.querySelector('div#main');
      if (!main) return fallback;
      const box = renderer.getBoundingClientRect();
      const inner = main.getBoundingClientRect();
      const off = Math.round(inner.left - box.left);
      // 量出来不合理就别用，退回经验值
      if (off > 0 && off < 400) return off;
    } catch (_) {
      /* 量不到就用兜底 */
    }
    return fallback;
  }

  /** 按视口实测摆位（对齐 layout.js 的思路：不许超出视口） */
  function place() {
    if (!shell || !anchorEl) return;

    const rect = anchorEl.getBoundingClientRect();
    if (!rect.width && !rect.height) return;

    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    const w = shell.offsetWidth || 514;
    const hgt = shell.offsetHeight || 420;

    // 水平：与评论正文左对齐，再夹进视口
    let left = rect.left + contentOffsetOf(anchorEl);
    left = Math.max(VIEW_MARGIN, Math.min(left, vw - w - VIEW_MARGIN));

    // 垂直：优先放在评论下方；下方不够就放上方
    const spaceBelow = vh - rect.bottom - VIEW_MARGIN;
    const spaceAbove = rect.top - VIEW_MARGIN;
    let top;
    let above = false;
    if (spaceBelow >= Math.min(hgt, 320) || spaceBelow >= spaceAbove) {
      top = rect.bottom + 8;
    } else {
      above = true;
      top = rect.top - 8 - hgt;
    }
    top = Math.max(VIEW_MARGIN, Math.min(top, vh - hgt - VIEW_MARGIN));

    shell.style.left = `${Math.round(left)}px`;
    shell.style.top = `${Math.round(top)}px`;
    shell.classList.toggle('is-above', above);

    // 小箭头对准用户点的那个按钮
    const more = (arrowEl && arrowEl.isConnected ? arrowEl : null) || detect.moreButtonOf(anchorEl);
    if (more) {
      const mr = more.getBoundingClientRect();
      const x = Math.max(18, Math.min(mr.left + mr.width / 2 - left - 6, w - 30));
      shell.style.setProperty('--bsf-cmt-arrow-x', `${Math.round(x)}px`);
    }
  }

  /** 滚动 / 缩放时重新摆位（合帧，别抖） */
  function schedulePlace() {
    if (posFrame) return;
    posFrame = requestAnimationFrame(() => {
      posFrame = 0;
      place();
    });
  }

  // ------------------------------------------------------------ 开关

  /**
   * 打开评论分享浮层。
   *
   * @param {object} comment 读到的评论数据
   * @param {Element} renderer 评论节点（锚点）
   * @param {Element} [sourceEl] 用户点的那个按钮（浮层箭头指向它）
   */
  function open(comment, renderer, sourceEl) {
    if (!slotEl || !bodyEl) return;

    const bvid = getBvid();
    const link = detect.buildLink(comment, bvid);
    if (!link) {
      toast?.error?.('没有识别出这条评论，暂时无法分享');
      return;
    }

    anchorEl = renderer;
    arrowEl = sourceEl || null;
    ensureShell();
    movePanelInto(true);

    // 面板切到「评论模式」：分享的是评论链接，评价照常附带
    panel.setShareTarget?.({ kind: 'comment', link, comment });

    renderHead(comment);

    // 高度预算：整块浮层不能高过一屏（页签栏/上下文条不参与收缩）
    const vh = document.documentElement.clientHeight;
    const headH = slotEl.offsetHeight || 0;
    const maxBody = Math.max(240, Math.min(MAX_PANEL_H, vh - VIEW_MARGIN * 2 - headH));
    bodyEl.style.setProperty('--bsf-panel-max-height', `${Math.round(maxBody)}px`);

    shell.classList.add('is-open');
    opened = true;

    // 原生那个浮层先别冒出来（用户还在评论区，锚点在视口外）
    hooks.suspendNative?.(true);

    // 好友数据可能还没拉过（用户没悬停过视频的分享按钮）
    panel.loadData?.();

    place();
  }

  /** 收起浮层，把面板搬回原生下拉 */
  function close() {
    if (!opened) return;
    opened = false;
    arrowEl = null;

    movePanelInto(false);

    // 高度预算交还给 layout.js（它按原生触发器的位置重算）
    bodyEl?.style.removeProperty('--bsf-panel-max-height');

    slotEl?.querySelector('.bsf-share-head')?.remove();
    slotEl?.classList.remove('bsf-slot--comment');

    panel.setShareTarget?.(null);

    shell?.classList.remove('is-open');
    hooks.suspendNative?.(false);

    // 我们拦下了这次点击（stopPropagation），站点以为菜单里什么都没发生，
    // 菜单会留在屏幕上 —— 补一次「点了外面」，让它自己收起来。
    setTimeout(() => {
      try {
        document.body.dispatchEvent(
          new MouseEvent('click', { bubbles: true, cancelable: true, view: window })
        );
      } catch (_) {
        /* 忽略 */
      }
    }, 0);
  }

  function isOpen() {
    return opened;
  }

  // ------------------------------------------------------------ 关闭条件

  /** 点浮层外面 → 收起（pointerdown 而不是 click：避免和开启动作打架） */
  function onPointerDown(e) {
    if (!opened) return;
    if (shell?.contains(e.target)) return;
    close();
  }

  /** Esc → 收起 */
  function onKeyDown(e) {
    if (!opened) return;
    if (e.key !== 'Escape' && e.keyCode !== 27) return;
    e.stopPropagation();
    close();
  }

  /** 页面滚动 → 跟着锚点走 */
  function onScroll() {
    if (!opened) return;
    schedulePlace();
  }

  // ------------------------------------------------------------ 装配

  /**
   * 登记面板节点（index.js 在注入面板时调用）。
   *
   * @param {object} o
   * @param {HTMLElement} o.slot 页签栏
   * @param {HTMLElement} o.body 面板主体
   * @param {HTMLElement} o.dropdown 原生下拉（关闭时把面板搬回这里）
   */
  function attach({ slot, body, dropdown }) {
    slotEl = slot;
    bodyEl = body;
    dropdownEl = dropdown;
    // 面板被重建（Vue 重渲染）时，如果浮层正开着，把新节点搬进来
    if (opened) {
      ensureShell();
      movePanelInto(true);
      place();
    }
  }

  function start() {
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onScroll, { passive: true, capture: true });
    window.addEventListener('resize', onScroll, { passive: true });
  }

  window.__BSF_COMMENT_PANEL = { attach, start, open, close, isOpen };
})();

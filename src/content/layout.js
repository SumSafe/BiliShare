/**
 * 面板高度分配器。
 *
 * ── 为什么需要它 ──────────────────────────────────────
 * 原生浮层是 position:absolute（由 Popper 定位）、overflow:hidden，
 * 高度完全由内容决定。我们的面板叠加了
 *   页签栏 + 搜索框 + 最近联系人 + 好友网格 + 转发按钮 + 评价发送栏
 * 之后，总高会超过一屏 —— 底部的「发送」按钮直接掉到视口外，
 * 而浮层又是 overflow:hidden，超出的部分被裁掉，滚轮也用不上。
 *
 * 实测：视口 900px 时面板总高 809px，浮层顶边在 236px，
 * 底边落到 1045px —— 屏幕外 145px，「发送」按钮点不到。
 *
 * ── 做法（对齐 Element Plus / Ant Design 的自适应高度套路）───────
 *   1) 量出原生浮层在视口中的位置，算出「展开方向上」的可用高度；
 *   2) 量出固定控件（页签栏、原生渠道行）的高度，从可用高度里扣掉；
 *   3) 剩下的高度写进 CSS 变量，由 flex 布局分给唯一的滚动区；
 *   4) 固定块 flex:0 0 auto 不参与收缩，滚动区 flex:1 1 auto + min-height:0，
 *      这是 flex 里唯一能让子项正确收缩的写法（min-height:0 必需）。
 *
 * ── 还有一个坑：Popper 不会因为内容变高而重新定位 ──────────
 * 原生浮层是 Vant 的 VanPopover，底层是 Popper.js v1：
 *   · base placement 是 bottom，flip 的行为是 ['top','bottom']，
 *     即「放得下就摆到按钮上方」；
 *   · Popper 只在 scroll / resize 时重算位置。
 * 我们把好友列表塞进浮层后高度暴涨，Popper 并不知道，
 * 于是它仍按旧位置摆放，浮层从按钮上方一直长到按钮下方，
 * **把「分享」按钮整个盖住** —— 用户想点按钮收起面板时，点到的却是浮层。
 *
 * 实测（1440×900，浮层 753px 高）：
 *   按钮在 y=772；Popper 首算时浮层高 763px，'top' 摆放要越过视口顶边 3px，
 *   于是翻到 'bottom'，浮层落在 132..885，正好压住按钮。
 *
 * 所以这里做两件事：
 *   · 高度预算按「按钮上方的空间」来算，并留出原生间距与呼吸位；
 *   · 高度变化后主动让 Popper 重算位置（VanPopover 上的 popperJS.update()），
 *     摆不理想时再自动收紧一档重来。
 */
(() => {
  const VIEWPORT_GAP = 12;   // 浮层与视口边缘的最小留白
  const NATIVE_GAP = 12;     // 原生浮层与按钮之间的距离（Popper offset，实测 12）
  const TRIGGER_GAP = 10;    // 浮层与触发器之间额外留的呼吸位
  const MIN_PANEL = 240;     // 面板最小高度（再小就没法用了）
  const MAX_PANEL = 620;     // 面板最大高度（避免超宽屏上拉得过高）
  const EPS = 1;             // 变化不足 1px 不重排，避免抖动
  const MAX_FIT_ROUNDS = 4;  // 自校正最多重试几轮

  /**
   * @param {object} o
   * @param {() => HTMLElement} o.getReference 触发器
   * @param {() => HTMLElement} o.getPopover   原生浮层容器
   * @param {() => HTMLElement} o.getDropdown 面板根（.video-share-dropdown）
   * @param {() => HTMLElement} o.getBody     我们的面板容器（.bsf-body）
   * @param {() => HTMLElement} o.getScroll   唯一的滚动区
   * @param {() => boolean} [o.isActive]      高度分配是否该生效
   *   分享评论时面板被搬到评论浮层里，原生浮层的高度预算就不再适用 ——
   *   这时由评论浮层自己算高度，这里让开。
   */
  function createLayoutManager(o) {
    const getReference = o.getReference;
    const getPopover = o.getPopover;
    const getDropdown = o.getDropdown;
    const getBody = o.getBody;
    const getScroll = o.getScroll;
    const isActive = o.isActive || (() => true);

    let lastPanelMax = 0;
    let lastScrollMax = 0;
    /** 原生浮层与触发器的实际间距（从摆放结果反推，站点改版后自动校正） */
    let measuredOffset = NATIVE_GAP;
    /** 自校正：浮层仍压住触发器时额外收紧的高度 */
    let shrink = 0;
    /** 上一次自校正时触发器的位置，用于判断页面布局是否变了 */
    let lastRefTop = 0;

    let scheduled = false;
    let repositionTimer = 0;
    let fitTimer = 0;
    let observer = null;
    let attached = false;

    /** 视口可用高度（用 clientHeight，排除滚动条占位） */
    function viewportHeight() {
      return (
        document.documentElement.clientHeight ||
        window.innerHeight ||
        0
      );
    }

    /** 浮层容器比面板多出来的一圈（内边距 / 边框），换算高度预算时要扣掉 */
    function popoverChrome(popover, dropdown) {
      if (!popover || !dropdown) return 0;
      const ph = popover.getBoundingClientRect().height;
      const dh = dropdown.getBoundingClientRect().height;
      return Math.max(0, Math.round(ph - dh));
    }

    /**
     * 从当前的摆放结果反推原生间距。
     * Popper 摆成 'top' 时，间距 = 触发器顶边 - 浮层底边；
     * 摆成 'bottom' 时，间距 = 浮层顶边 - 触发器底边。
     */
    function calibrateOffset(popover, reference) {
      const placement = popover?.getAttribute?.('x-placement');
      if (placement !== 'top' && placement !== 'bottom') return;
      const r = reference.getBoundingClientRect();
      const p = popover.getBoundingClientRect();
      const gap =
        placement === 'top' ? r.top - p.bottom : p.top - r.bottom;
      if (gap >= 0 && gap < 40) measuredOffset = Math.round(gap);
    }

    /**
     * 算出整块浮层可以占用的高度。
     *
     * 高度预算必须以**触发器的位置**为基准，而不是浮层当前的位置：
     *   · 按钮上方空间 = refRect.top - 原生间距 - 呼吸位 - 浮层外框
     *   · 按钮下方空间 = 视口底边 - refRect.bottom - 原生间距 - 呼吸位 - 浮层外框
     *
     * 优先用按钮上方的空间：这样浮层不会盖住「分享」按钮本身，
     * 用户随时能点到它来收起面板。放不下时改用下方空间。
     */
    function availableHeight(reference, popover, dropdown) {
      const vh = viewportHeight();
      if (!reference) return Math.min(MAX_PANEL, vh - VIEWPORT_GAP * 2);

      const refRect = reference.getBoundingClientRect();
      const chrome = popoverChrome(popover, dropdown);
      const gap = measuredOffset + TRIGGER_GAP + chrome;

      const above = refRect.top - gap;
      const below = vh - refRect.bottom - gap;

      if (above >= MIN_PANEL) return above;
      if (below >= MIN_PANEL) return below;
      return Math.max(above, below);
    }

    /** 量出固定控件高度：页签栏 + 原生渠道行（在 .bsf-body 之外） */
    function fixedHeight(dropdown) {
      if (!dropdown) return 0;
      let sum = 0;
      const slot = dropdown.querySelector('.bsf-slot');
      const bottom = dropdown.querySelector('.dropdown-bottom');
      const top = dropdown.querySelector('.dropdown-top');
      if (slot) sum += slot.getBoundingClientRect().height;
      if (bottom && getComputedStyle(bottom).display !== 'none') {
        sum += bottom.getBoundingClientRect().height;
      }
      // 「链接与二维码」页签下原生预览区是可见的，也要计入
      if (top && getComputedStyle(top).display !== 'none') {
        sum += top.getBoundingClientRect().height;
      }
      return sum;
    }

    /** 量出滚动区之外的固定控件高度：搜索框 + 转发按钮 + 评价发送栏 */
    function innerFixedHeight(body) {
      if (!body) return 0;
      const root = body.querySelector('.bsf-root');
      if (!root) return 0;
      let sum = 0;
      for (const sel of ['.bsf-search', '.bsf-repost', '.bsf-footer']) {
        const el = root.querySelector(sel);
        if (!el) continue;
        if (el.hidden || getComputedStyle(el).display === 'none') continue;
        sum += el.getBoundingClientRect().height;
      }
      return sum;
    }

    /**
     * 找到浮层背后的 Popper 实例。
     *
     * 原生浮层是 Vant 的 VanPopover，组件实例上挂着 `popperJS`
     * （Popper.js v1 实例），它有公开的 update() 方法，
     * 可以在内容尺寸变化后让它重新摆放一次。
     * 这里按属性名去找，不写死组件名，避免 B 站升级后失效。
     */
    function findPopperInstance(popover) {
      let vm = popover?.__vue__;
      let hops = 0;
      while (vm && hops < 12) {
        const inst = vm.popperJS || vm.popper || vm.popperInstance;
        if (inst && typeof inst.update === 'function') return inst;
        vm = vm.$parent;
        hops++;
      }
      return null;
    }

    /**
     * 让原生浮层重新摆放一次。
     *
     * Popper.js v1 只在 scroll / resize 时重算位置，
     * 我们把内容塞进浮层后它并不知道尺寸变了，
     * 于是仍按旧位置摆放，最后把「分享」按钮盖住。
     */
    function reposition(popover) {
      if (!popover) return false;
      let visible = false;
      try {
        visible = getComputedStyle(popover).display !== 'none';
      } catch (_) {
        visible = false;
      }
      if (!visible) return false;

      const inst = findPopperInstance(popover);
      if (inst) {
        try {
          inst.update();
          return true;
        } catch (_) {
          /* 落到下面的兜底 */
        }
      }
      // 兜底：Popper 监听 scroll 事件，派发一个空滚动同样能触发重算
      try {
        document.dispatchEvent(new Event('scroll', { bubbles: true }));
        return true;
      } catch (_) {
        return false;
      }
    }

    function apply() {
      if (!isActive()) return;
      const reference = getReference();
      const popover = getPopover();
      const dropdown = getDropdown();
      const body = getBody();
      const scroll = getScroll();
      if (!body) return;

      const avail = availableHeight(reference, popover, dropdown);
      const outside = fixedHeight(dropdown);
      const inside = innerFixedHeight(body);

      // 面板容器可用高度 = 可用空间 - 组合区外侧的固定块 - 自校正收紧量
      let panelMax = avail - outside - shrink;
      panelMax = Math.max(MIN_PANEL, Math.min(MAX_PANEL, panelMax));

      // 滚动区可用高度 = 面板高度 - 面板内固定块 - 容器内边距
      const bodyPad = parseFloat(getComputedStyle(body).paddingTop) || 0;
      const scrollMax = Math.max(80, panelMax - inside - bodyPad);

      const changed = Math.abs(panelMax - lastPanelMax) > EPS;
      if (changed) {
        lastPanelMax = panelMax;
        body.style.setProperty('--bsf-panel-max-height', `${Math.round(panelMax)}px`);
      }

      // 滚动区的 max-height：与 flex 分配结果一致，作为 flex 之外的第二道保险。
      // 写在滚动区自己身上（CSS 里是 `max-height: var(--bsf-scroll-max-height, none)`）。
      const scrollChanged = Math.abs(scrollMax - lastScrollMax) > EPS;
      if (scrollChanged) {
        lastScrollMax = scrollMax;
        scroll?.style.setProperty('--bsf-scroll-max-height', `${Math.round(scrollMax)}px`);
      }

      if (changed) {
        scheduleReposition();
        scheduleFitCheck();
      }
    }

    /** 合并到下一帧执行，避免连续重排 */
    function schedule() {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        apply();
      });
    }

    /** 高度变化后让 Popper 重算位置 */
    function scheduleReposition() {
      clearTimeout(repositionTimer);
      repositionTimer = setTimeout(() => {
        const popover = getPopover();
        if (reposition(popover)) scheduleFitCheck();
      }, 60);
    }

    /**
     * 自校正：浮层摆好之后检查有没有压住「分享」按钮。
     *
     * 压住了就再收紧一档高度重来（最多几轮）——
     * 这道保险是为了应对 B 站改了原生间距、或者按钮位置变化等未知情况。
     */
    function scheduleFitCheck() {
      clearTimeout(fitTimer);
      fitTimer = setTimeout(runFitCheck, 320);
    }

    function runFitCheck() {
      const reference = getReference();
      const popover = getPopover();
      if (!reference || !popover) return;
      if (getComputedStyle(popover).display === 'none') return;

      const r = reference.getBoundingClientRect();
      const p = popover.getBoundingClientRect();
      if (!r.height || !p.height) return;

      // 页面布局变了（按钮挪了位置）→ 之前的收紧量作废，重新算
      if (lastRefTop && Math.abs(r.top - lastRefTop) > 30) {
        shrink = 0;
      }
      lastRefTop = r.top;

      calibrateOffset(popover, reference);

      const overlap = Math.min(p.bottom, r.bottom) - Math.max(p.top, r.top);
      if (overlap > 0 && shrink < MAX_FIT_ROUNDS * 200) {
        shrink += overlap + 4;
        apply();
        scheduleReposition();
      }
    }

    function attach() {
      if (attached) {
        schedule();
        return;
      }
      attached = true;
      apply();
      window.addEventListener('resize', schedule, { passive: true });
      window.addEventListener('scroll', schedule, { passive: true, capture: true });

      // 浮层尺寸变化（内容撑开 / 折叠）时重新分配
      const popover = getPopover();
      if (popover && typeof ResizeObserver === 'function') {
        observer = new ResizeObserver(schedule);
        observer.observe(popover);
        const reference = getReference();
        if (reference) observer.observe(reference);
      }
    }

    return { attach, schedule };
  }

  window.__BSF_LAYOUT = { createLayoutManager };
})();

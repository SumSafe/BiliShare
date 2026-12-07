/**
 * 原生分享浮层的显隐控制器。
 *
 * ── 为什么需要它（结论来自对线上 bundle 与真实页面的实测）────────────
 * B 站的分享浮层是一个 Element-UI 风格的 tooltip（线上 bundle 实测）：
 *   trigger="hover"、open-delay=200，其关闭条件有四条：
 *     · handleMouseLeave    —— 指针离开「分享」按钮 200ms 后关闭
 *     · handleBlur          —— 焦点离开「分享」按钮 → **立即**关闭
 *     · handleKeydown       —— Esc → 关闭
 *     · handleDocumentClick —— 点到浮层之外 → 关闭
 *
 * 其中「焦点离开按钮就立即关闭」这一条，正是「点进面板后浮层立刻消失」的根因：
 * 用户点评价输入框 / 点好友头像时，焦点从按钮移进浮层，
 * 按钮的 focusout 立刻把整块浮层关掉 —— 分享还没完成就退出了页面。
 *
 * ── 处理方式（对齐 Radix UI / Reka UI / Floating UI 的成熟做法）─────
 * 我们接管「什么时候该关」，但**不重画浮层、不改 B 站的 Vue 状态**：
 *   · 关闭判定改成显式的状态机，不再由原生的事件流决定；
 *   · 焦点事件只负责「打开」，不再负责「关闭」——
 *     焦点被第三方抢走（站点快捷键会 blur 掉按钮）时浮层保持不动；
 *   · 指针从按钮斜着移向浮层时，用 Reka UI useGraceArea 的凸包「安全区」判定，
 *     指针走在安全区内就不算离开；
 *   · 显隐仍然通过原生触发器本身（mouseenter / mouseleave）驱动，
 *     因此 B 站的过渡动画、Popper 定位、aria 状态全部保持原样。
 *
 * ── 状态机 ──────────────────────────────────────────────
 *   开：指针进入触发器 ∪ 浮层，或焦点进入触发器
 *   关：指针离开整个组合区、焦点真的离开组合区、Esc、点击组合区之外、点击「分享」按钮
 *   例外一：私信发送过程中一律不收起（否则看不到发送结果）
 *   例外二：**焦点还在面板内部时，指针移出去不收起** ——
 *           用户正在搜索框里打字 / 在评价框里编辑，这就是「还在用面板」。
 *           这条规则对所有输入框一视同仁，也正是「搜索的处理逻辑要和
 *           其它部分保持一致」的那个「一致」。
 */
(() => {
  // ── 常量（取值对齐业界通行做法）
  const CLOSE_DELAY = 220;      // 指针离开后多久关闭（Element Plus hide-after 200ms 附近）
  const GRACE_PADDING = 6;      // 安全区：退出点外扩（Reka UI useGraceArea 同量级）
  const GRACE_TIMEOUT = 1200;   // 安全区最长存活时间，避免指针卡住时永不关闭
  const SYNC_COOLDOWN = 420;    // 与原生过渡动画之间的最小间隔，避免互相打架
  const HIDDEN_GRACE = 300;     // 浮层被藏起来后，至少等这么久才尝试拉回
  const POINTER_RECENT_MS = 500; // 「最近发生过指针事件」的判定窗口
  const CHECK_INTERVAL = 160;   // 兜底自检间隔

  // ───────────────────────────────────────────── 几何工具

  const rectCorners = (r) => [
    [r.left, r.top],
    [r.right, r.top],
    [r.right, r.bottom],
    [r.left, r.bottom],
  ];

  /**
   * 指针离开矩形时，按所在的那条边把退出点向外扩 pad，
   * 得到安全区的两个端点（Reka UI getPaddedExitPoints 同款）。
   */
  function paddedExitPoints(x, y, rect, pad) {
    const dTop = Math.abs(rect.top - y);
    const dBottom = Math.abs(rect.bottom - y);
    const dLeft = Math.abs(rect.left - x);
    const dRight = Math.abs(rect.right - x);
    const min = Math.min(dTop, dBottom, dLeft, dRight);
    if (min === dLeft) return [[x + pad, y - pad], [x + pad, y + pad]];
    if (min === dRight) return [[x - pad, y - pad], [x - pad, y + pad]];
    if (min === dTop) return [[x - pad, y + pad], [x + pad, y + pad]];
    return [[x - pad, y - pad], [x + pad, y - pad]];
  }

  /** Andrew monotone chain 求凸包 */
  function convexHull(points) {
    const pts = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (pts.length < 3) return pts;
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower = [];
    for (const p of pts) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
      lower.push(p);
    }
    const upper = [];
    for (let i = pts.length - 1; i >= 0; i--) {
      const p = pts[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
      upper.push(p);
    }
    lower.pop();
    upper.pop();
    return lower.concat(upper);
  }

  /** 射线法：点是否落在多边形内 */
  function pointInPolygon([px, py], poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i];
      const [xj, yj] = poly[j];
      if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  /** 点是否落在矩形内 */
  function pointInRect([px, py], r) {
    if (!r || !r.width || !r.height) return false;
    return px >= r.left && px <= r.right && py >= r.top && py <= r.bottom;
  }

  // ───────────────────────────────────────────── 控制器

  /**
   * @param {object} o
   * @param {() => HTMLElement} o.getReference 触发器（#share-btn-outer）
   * @param {() => HTMLElement} o.getPopover   原生浮层容器（.video-share-popover）
   * @param {() => HTMLElement} o.getPanel     面板根（.video-share-dropdown）
   * @param {() => boolean} [o.isBusy]          是否正在发送（发送期间不许关）
   * @param {(open: boolean) => void} [o.onChange]
   */
  function createVisibilityController(o) {
    const getReference = o.getReference;
    const getPopover = o.getPopover;
    const getPanel = o.getPanel;
    const isBusy = o.isBusy || (() => false);
    const onChange = o.onChange || null;

    let reference = null;
    let popover = null;
    let panel = null;
    /** 包裹触发器的整块分享组件（原生可能把 blur 挂在它上面） */
    let shareWrap = null;

    /** 浮层应该可见 */
    let desired = false;
    /**
     * 挂起：暂时不让原生浮层冒出来。
     *
     * 用于「分享评论」—— 那种场景下原生浮层的锚点（视频工具栏的分享按钮）
     * 在视口之外，弹出来用户根本看不见，
     * 反而会把评论区盖住。此时由评论浮层接管，原生浮层先让开。
     */
    let suspended = false;
    /**
     * 显式关闭（Esc / 点分享按钮 / 点外面）之后的闩锁：
     * 在指针真正离开「分享」按钮之前，不再自动打开。
     * 否则浮层一消失、光标下的按钮立刻又收到 mouseenter，原生会把它重新打开。
     */
    let latchedClosed = false;

    /** 指针是否停在触发器 / 浮层内 */
    let pointerOnReference = false;
    let pointerOnPanel = false;
    /** 焦点是否落在触发器 / 浮层内 */
    let focusOnReference = false;
    let focusInPanel = false;

    /** 安全区多边形（指针从触发器斜着移向浮层时生效） */
    let gracePolygon = null;
    let graceTimer = 0;

    let closeTimer = 0;
    let lastSync = 0;
    let hiddenSince = 0;
    let checkTimer = 0;
    /** 放行我们自己派发的原生事件 */
    let bypass = false;
    /** 最近一次指针事件的时间戳，用于区分「用户点了外面」与「焦点被第三方抢走」 */
    let lastPointerAt = 0;
    /** 最近一次 pointerdown 是否落在组合区内部 */
    let lastPointerDownInside = null;
    /** 最近一次真实指针移动的坐标（用来识别「布局变化导致的 pointerout」） */
    let lastMoveX = -1;
    let lastMoveY = -1;

    let observer = null;
    let observedPopover = null;
    let boundReference = null;
    let attached = false;

    // ------------------------------------------------------------ 基础

    function refresh() {
      reference = getReference();
      popover = getPopover();
      panel = getPanel();
      shareWrap =
        document.querySelector('.video-share-wrap') ||
        reference?.closest?.('.video-share-wrap') ||
        null;
      if (!attached) return;
      bindReference();
      observePopover();
    }

    /** 触发器被 Vue 重建时，重新挂上监听 */
    function bindReference() {
      if (boundReference === reference) return;
      boundReference?.removeEventListener('click', onReferenceClick, true);
      boundReference = reference;
      reference?.addEventListener('click', onReferenceClick, true);
    }

    /** 浮层被 Vue 重建时，把兜底观察器挪到新节点上 */
    function observePopover() {
      if (observedPopover === popover) return;
      observer?.disconnect();
      observer = null;
      observedPopover = popover;
      if (!popover) return;
      observer = new MutationObserver(() => {
        refresh();
        if (desired && !isVisible()) scheduleCheck();
      });
      observer.observe(popover, { attributes: true, attributeFilter: ['style', 'class', 'hidden'] });
    }

    function isVisible() {
      if (!popover || !popover.isConnected) return false;
      const cs = getComputedStyle(popover);
      return cs.display !== 'none' && cs.visibility !== 'hidden';
    }

    /** 组合区 = 触发器 ∪ 原生浮层（含我们的面板与原生预览） */
    function inComposite(node) {
      if (!node) return false;
      if (reference && reference.contains(node)) return true;
      if (popover && popover.contains(node)) return true;
      return false;
    }

    /**
     * 节点是否属于「分享组件」。
     *
     * 比组合区更宽：还包含包裹触发器的 .video-share-wrap。
     * 原生把 blur 监听挂在哪个节点上不受我们控制（可能挂在触发器，
     * 也可能挂在整块包裹层上），拦截范围必须覆盖到整块分享组件，
     * 否则原生抢先一步把浮层关掉 —— 表现就是「点进面板就没了」。
     */
    function inShareWidget(node) {
      if (!node) return false;
      if (inComposite(node)) return true;
      if (shareWrap && shareWrap.contains(node)) return true;
      return false;
    }

    /**
     * 焦点当前是否落在**面板内部**（原生浮层里）。
     *
     * 用 document.activeElement 判断，而不是靠事件去维护标志位：
     * 标志位在「焦点从面板内的一个元素移到另一个元素」时会短暂为假
     * （focusout 先于 focusin 触发），而且一旦有一次 focusout 没被接住，
     * 标志位就再也对不上了。
     */
    function focusInsidePanel() {
      const ae = document.activeElement;
      if (!ae || ae === document.body || ae === document.documentElement) return false;
      return !!(popover && popover.contains(ae));
    }

    function hadRecentPointer() {
      return performance.now() - lastPointerAt < POINTER_RECENT_MS;
    }

    // ------------------------------------------------------------ 开关

    /** 打开浮层（原生自己会在真实 mouseenter / focusin 时完成显示） */
    function open() {
      if (desired) return;
      if (latchedClosed) return;
      if (suspended) return; // 挂起期间不抢评论浮层的场
      desired = true;
      onChange?.(true);
      scheduleCheck();
    }

    /** 关闭浮层 */
    function close(reason) {
      if (!desired) return;
      if (isBusy()) return; // 发送过程中不收起，否则看不到发送结果

      /*
       * 焦点还在面板内部（例如正在搜索框里打字、或者在评价框里编辑），
       * 说明用户仍在与面板交互 —— 这时候指针移出去**不应该**把浮层收走。
       *
       * 这条规则对搜索框、评价框、好友头像一视同仁，
       * 也正是「搜索的处理逻辑和其它部分不一致」要修的那一刀：
       * 以前评价框靠 focusout 的特判侥幸保住了自己，
       * 搜索框却因为「打字 → 列表重建 → 面板几何突变 → 浮层被重摆」
       * 而在指针底下平移，看起来就像凭空消失。
       *
       * 显式关闭（Esc / 点外面 / 点分享按钮）不受此限制 ——
       * 那是用户明确的动作，reason === 'explicit'。
       */
      if (reason !== 'explicit' && focusInsidePanel()) return;

      desired = false;
      onChange?.(false);
      closeNative();
    }

    /** 显式关闭（Esc / 点分享按钮 / 点外面）：闩锁住，别马上又被打开 */
    function dismiss() {
      latchedClosed = true;
      close('explicit');
      clearTimeout(closeTimer);
    }

    /**
     * 挂起 / 恢复原生浮层。
     *
     * 挂起期间：既不主动打开，已经打开的也会收起来
     * —— 「分享评论」时用户人在评论区，原生浮层弹出来只会碍事。
     */
    function suspend(on) {
      suspended = !!on;
      if (suspended) {
        desired = false;
        onChange?.(false);
        closeNative();
      }
    }

    /**
     * 把原生浮层的实际显隐拉回到我们期望的状态。
     *
     * 打开：向触发器派发 mouseenter —— 原生按 open-delay 显示，过渡动画照旧。
     * 关闭：向触发器派发 mouseleave  —— 原生按自己的延迟隐藏，状态始终一致。
     *
     * 这样我们并不需要去改 B 站 Vue 里的 isSharePopupVisible，
     * 原生的定位、动画、aria 全部保持原样。
     */
    function sync() {
      if (!reference || !reference.isConnected) return;
      if (isVisible() === desired) return;
      const now = Date.now();
      if (now - lastSync < SYNC_COOLDOWN) return;
      lastSync = now;
      fireNative(desired ? 'mouseenter' : 'mouseleave');
    }

    function closeNative() {
      if (!reference || !reference.isConnected) return;
      if (!isVisible()) return;
      const now = Date.now();
      if (now - lastSync < SYNC_COOLDOWN) {
        scheduleCheck();
        return;
      }
      lastSync = now;
      fireNative('mouseleave');
    }

    function fireNative(type) {
      if (!reference) return;
      bypass = true;
      try {
        reference.dispatchEvent(
          new MouseEvent(type, { bubbles: false, cancelable: true, view: window })
        );
      } catch (_) {
        /* 忽略：极端情况下触发器已被移除 */
      } finally {
        bypass = false;
      }
    }

    /** 兜底自检：浮层该在却不在时，把它拉回来 */
    function check() {
      clearTimeout(checkTimer);
      checkTimer = 0;
      if (!desired) return;
      if (isVisible()) {
        hiddenSince = 0;
        return;
      }
      const now = performance.now();
      if (!hiddenSince) hiddenSince = now;
      if (now - hiddenSince >= HIDDEN_GRACE) {
        hiddenSince = 0;
        sync();
      }
      scheduleCheck();
    }

    function scheduleCheck() {
      if (checkTimer) return;
      checkTimer = setTimeout(check, CHECK_INTERVAL);
    }

    // ------------------------------------------------------------ 指针

    function armGraceArea(e) {
      if (!panel || !reference) return;
      const from = reference.getBoundingClientRect();
      const to = panel.getBoundingClientRect();
      if (!from.width || !to.width) return;
      gracePolygon = convexHull([
        ...paddedExitPoints(e.clientX, e.clientY, from, GRACE_PADDING),
        ...rectCorners(to),
      ]);
      clearTimeout(graceTimer);
      graceTimer = setTimeout(() => {
        gracePolygon = null;
      }, GRACE_TIMEOUT);
    }

    /** 指针是否仍走在「安全区」内（Reka UI grace area 同款判定） */
    function inGraceArea(e) {
      if (!gracePolygon) return false;
      if (pointInPolygon([e.clientX, e.clientY], gracePolygon)) return true;
      gracePolygon = null;
      return false;
    }

    function onPointerOver(e) {
      const enteredReference =
        reference && reference.contains(e.target) && !reference.contains(e.relatedTarget);
      const enteredPanel =
        popover && popover.contains(e.target) && !popover.contains(e.relatedTarget);

      if (enteredReference) {
        pointerOnReference = true;
        clearTimeout(closeTimer);
        open();
      }
      if (enteredPanel) {
        pointerOnPanel = true;
        // 指针已经移到浮层里，解除「显式关闭」闩锁
        latchedClosed = false;
        clearTimeout(closeTimer);
        open();
      }
    }

    /**
     * 一次 pointerout 有两种来源，必须区分开：
     *
     *   · 鼠标真的移走了 —— 坐标一定和上一次 pointermove 不同；
     *   · 内容重排把指针下方的元素换掉了 —— 坐标和上一次 pointermove 完全一样。
     *     典型场景：切换页签后面板高度骤变，原生浮层整体上移，
     *     指针下面的「链接与二维码」页签被换成了页面顶部的其它元素，
     *     浏览器照例派发 pointerout。若把它当成「鼠标离开」，
     *     用户点一下页签面板就自己消失了 —— 这不是我们要的。
     */
    function isLayoutInducedOut(e) {
      if (lastMoveX < 0) return false;
      return e.clientX === lastMoveX && e.clientY === lastMoveY;
    }

    function onPointerOut(e) {
      if (isLayoutInducedOut(e)) return; // 指针没动，是布局变化，不算离开

      const leftReference =
        reference && reference.contains(e.target) && !reference.contains(e.relatedTarget);
      const leftPanel =
        popover && popover.contains(e.target) && !popover.contains(e.relatedTarget);

      if (leftReference) {
        pointerOnReference = false;
        armGraceArea(e);
      }
      if (leftPanel) pointerOnPanel = false;

      if (!pointerOnReference && !pointerOnPanel) {
        // 指针离开了整个组合区 —— 延迟关闭，
        // 期间若指针进入组合区或走在安全区内，则取消 / 续期。
        schedulePointerClose();
      }
    }

    function schedulePointerClose() {
      clearTimeout(closeTimer);
      closeTimer = setTimeout(() => {
        if (pointerOnReference || pointerOnPanel) return;
        close('pointer-left');
      }, CLOSE_DELAY);
    }

    /**
     * 指针移动。
     *
     * 除了续期安全区，还要用真实坐标复核「指针是否还在组合区里」——
     * 内容重排之后，事件派发出来的状态可能已经过期，
     * 这里以几何为准把它纠正回来。
     */
    function onPointerMove(e) {
      lastMoveX = e.clientX;
      lastMoveY = e.clientY;

      // 指针真正离开了「分享」按钮 → 解除「显式关闭」闩锁
      if (latchedClosed && reference) {
        const r = reference.getBoundingClientRect();
        if (!pointInRect([e.clientX, e.clientY], r)) latchedClosed = false;
      }

      // 指针走在安全区内 → 续期，不算离开
      if (gracePolygon && inGraceArea(e)) {
        schedulePointerClose();
        return;
      }

      // 复核：状态说「指针还在组合区里」，但几何上已经不在 → 状态过期，纠正
      if (pointerOnReference || pointerOnPanel) {
        const where = pointerInsideComposite(e.clientX, e.clientY);
        if (where === null) {
          pointerOnReference = false;
          pointerOnPanel = false;
          schedulePointerClose();
        } else {
          pointerOnReference = where === 'reference';
          pointerOnPanel = where === 'panel';
        }
      }
    }

    /**
     * 用最近一次的指针坐标重新校准「指针在不在组合区里」。
     *
     * 拖动横向列表时，浏览器会派发一连串 pointerout/pointerover，
     * 组合区的成员状态可能被搅乱（指针其实还停在面板里，状态却说不在）。
     * 拖动结束后按几何事实纠正一次，浮层才不会莫名其妙地收起或收不掉。
     */
    function resyncPointer() {
      if (lastMoveX < 0) return;
      const where = pointerInsideComposite(lastMoveX, lastMoveY);
      pointerOnReference = where === 'reference';
      pointerOnPanel = where === 'panel';
      if (!pointerOnReference && !pointerOnPanel) {
        schedulePointerClose();
      } else {
        clearTimeout(closeTimer);
      }
    }

    /** 指针落在组合区的哪一部分：'reference' | 'panel' | null */
    function pointerInsideComposite(x, y) {
      if (reference && pointInRect([x, y], reference.getBoundingClientRect())) return 'reference';
      if (popover && pointInRect([x, y], popover.getBoundingClientRect())) return 'panel';
      return null;
    }

    /**
     * 拦下原生「指针离开即关闭」的两条通路（触发器 / 浮层内容），
     * 改由本控制器统一决定何时关闭。
     */
    function onDocMouseLeave(e) {
      if (bypass) return;
      const t = e.target;
      if (reference && t === reference) {
        e.stopPropagation();
        return;
      }
      if (popover && popover.contains(t)) {
        e.stopPropagation();
      }
    }

    /**
     * 显式关闭后，浮层一消失，光标下的「分享」按钮会立刻收到 mouseenter，
     * 原生会据此把浮层重新打开 —— 这里在闩锁期间拦下它。
     */
    function onDocMouseEnter(e) {
      if (bypass || !latchedClosed) return;
      if (reference && reference.contains(e.target)) {
        e.stopPropagation();
      }
    }

    // ------------------------------------------------------------ 焦点

    function onFocusIn(e) {
      if (reference && reference.contains(e.target)) {
        focusOnReference = true;
        clearTimeout(closeTimer);
        open();
      }
      if (popover && popover.contains(e.target)) {
        focusInPanel = true;
        clearTimeout(closeTimer);
      }
    }

    /**
     * 原生把「焦点离开分享按钮」当作立即关闭信号 —— 这是「一点按键就消失」的根因。
     * 这里按几种情形分别处理：
     *   · 焦点移到组合区内部（点进评价框 / 搜索框 / 好友头像 / 页签）→ 保持打开
     *   · 焦点明确移到组合区之外、且指针也不在组合区 → 关闭
     *   · relatedTarget 为空（二义）             → 用「最近这次点击落在哪」区分：
     *       点在组合区里（点到不可聚焦的元素）→ 保持打开；
     *       点在组合区外                        → 用户真的点了外面，关闭；
     *       压根没有点击                         → 焦点被第三方（如站点快捷键）抢走，保持打开
     *
     * 另外：不管焦点从哪个节点离开，只要那个节点属于分享组件，
     * 都要拦住事件冒泡 —— 否则原生的 handleBlur 会抢先一步把浮层关掉。
     * （原生把 blur 挂在触发器还是挂在整块包裹层上，我们控制不了，
     *   所以拦截范围按「整块分享组件」算。）
     */
    function onFocusOut(e) {
      const t = e.target;
      const rel = e.relatedTarget;
      const wasInComposite = inComposite(t);

      if (reference && reference.contains(t)) {
        focusOnReference = false;
        // 原生会在这里给触发器摘掉 focusing 样式，被我们拦下就自己摘
        reference.classList?.remove('focusing');
      }
      if (popover && popover.contains(t)) focusInPanel = false;

      // 焦点仍在组合区内部 → 保持打开，并阻止原生把浮层关掉
      if (rel && inComposite(rel)) {
        e.stopPropagation();
        return;
      }

      if (!wasInComposite) {
        // 焦点从分享组件的其它节点上离开 —— 同样要拦住原生
        if (inShareWidget(t)) e.stopPropagation();
        return;
      }

      if (rel) {
        // 焦点明确移到了组合区之外
        e.stopPropagation();
        if (!pointerOnReference && !pointerOnPanel) dismiss();
        return;
      }

      // relatedTarget 为空：无法直接区分「点了不可聚焦区域」与「被第三方 blur()」
      if (hadRecentPointer() && lastPointerDownInside === false) {
        // 这次点击落在组合区之外 → 用户真的点了外面
        e.stopPropagation();
        dismiss();
        return;
      }

      // 焦点被第三方抢走，或者点击发生在组合区内部 —— 保持浮层打开
      e.stopPropagation();
    }

    // ------------------------------------------------------------ 显式关闭

    function onPointerDown(e) {
      // 先记下这次点击落在哪 —— 焦点事件那边要靠它区分
      // 「点了组合区内部的不可聚焦元素」与「真的点了外面」
      lastPointerDownInside = inComposite(e.target);
      if (!desired) return;
      if (lastPointerDownInside) return;
      // 点在组合区之外 → 关闭（与原生 handleDocumentClick 行为一致）
      dismiss();
    }

    function onKeyDown(e) {
      if (e.key === 'Escape' || e.keyCode === 27) {
        if (!desired) return;
        e.stopPropagation();
        dismiss();
      }
    }

    /** 点击「分享」按钮 → 收起面板（用户明确要求：点分享按钮才消失） */
    function onReferenceClick() {
      if (!desired) return;
      // 原生对这个按钮的点击行为是「复制链接」，我们不干预它，只额外收起面板
      dismiss();
    }

    // ------------------------------------------------------------ 生命周期

    const markPointer = () => {
      lastPointerAt = performance.now();
    };

    function attach() {
      if (attached) {
        refresh();
        return true;
      }
      attached = true;
      refresh();
      if (!reference || !popover) return false;

      document.addEventListener('pointerover', onPointerOver, true);
      document.addEventListener('pointerout', onPointerOut, true);
      document.addEventListener('pointermove', onPointerMove, true);
      document.addEventListener('pointerdown', onPointerDown, true);
      document.addEventListener('pointerdown', markPointer, true);
      document.addEventListener('focusin', onFocusIn, true);
      document.addEventListener('focusout', onFocusOut, true);
      // blur 不冒泡，但捕获阶段照样能收到 —— 原生若用 @blur，
      // 只拦 focusout 是拦不住的，两条一起拦才稳。
      document.addEventListener('blur', onFocusOut, true);
      document.addEventListener('keydown', onKeyDown, true);
      document.addEventListener('mouseleave', onDocMouseLeave, true);
      document.addEventListener('mouseenter', onDocMouseEnter, true);
      bindReference();

      // 兜底：原生如果还是把浮层藏了（站点改版 / 其它未覆盖的通路），把它拉回来
      observePopover();

      return true;
    }

    refresh();

    return {
      attach,
      refresh,
      dismiss,
      /** 挂起/恢复原生浮层（评论分享时由评论浮层接管） */
      suspend,
      /** 交互打断后重新校准指针状态（拖动横向列表结束时调用） */
      resyncPointer,
      isOpen: () => desired,
      /** 供外部查询状态 */
      get state() {
        return {
          desired,
          latchedClosed,
          pointerOnReference,
          pointerOnPanel,
          focusInPanel: focusInsidePanel(),
          focusOnReference,
        };
      },
    };
  }

  window.__BSF_VISIBILITY = { createVisibilityController };
})();

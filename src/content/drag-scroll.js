/**
 * 横向列表的「拖动翻找」控制器。
 *
 * ── 为什么要自己实现 ────────────────────────────────────
 * 最近联系人是一排横向排列的头像，容器宽度有限，多出来的人被挡在右边。
 * 原生 `overflow-x: auto` 只支持触控板横扫 / Shift+滚轮，
 * 普通鼠标用户完全没办法把后面的人翻出来 —— 这一栏等于只显示前 6 个人。
 *
 * ── 借鉴的成熟做法 ──────────────────────────────────────
 * Ant Design Carousel（react-slick）与 Element Plus Carousel 都默认支持
 * 桌面端鼠标拖拽，核心是同一套 Pointer Events 套路：
 *   · pointerdown 记录起点 → 超过阈值才判定为拖动（否则算点击）
 *   · 拖动中用 scrollLeft 反向补偿位移，实现「抓住就跟着走」
 *   · 松手后按末速度做一段惯性衰减动画
 *   · 拖动产生的 click 必须吞掉，否则松手时会误选中一个好友
 *
 * 另外补了业界通行的两件配套：
 *   · 左右箭头按钮（Element Plus 的 arrow="hover"）——
 *     横向条没有滚动条时，普通鼠标只能靠 Shift+滚轮，用户根本不知道；
 *     箭头是最直观的翻页入口；
 *   · 边缘渐隐遮罩（mask-image）——提示「右边还有内容」。
 *
 * 所有事件都走 root 上的委托，列表重建后无需重新绑定。
 */
(() => {
  /** 位移超过这个值才判定为拖动（否则视为普通点击） */
  const DRAG_THRESHOLD = 4;
  /** 惯性衰减系数（每帧） */
  const FRICTION = 0.94;
  /** 低于这个速度（px/ms）就停下 */
  const MIN_VELOCITY = 0.05;
  /** 单帧最大位移，防止甩飞 */
  const MAX_VELOCITY = 3;
  /** 一帧约 16ms，用来把速度换算成每帧位移 */
  const FRAME_MS = 16;
  /** 拖动结束后吞掉 click 的有效期 */
  const CLICK_SUPPRESS_MS = 320;

  /**
   * @param {object} o
   * @param {HTMLElement} o.root 委托根节点（面板根，列表重建后依然存在）
   * @param {(dragging:boolean)=>void} [o.onDragChange] 拖动状态变化回调
   * @param {(state:{overflow:boolean,start:boolean,end:boolean})=>void} [o.onOverflowChange]
   */
  function createDragScroller(o) {
    const root = o.root;
    const onDragChange = o.onDragChange || (() => {});
    const onOverflowChange = o.onOverflowChange || (() => {});

    /** 当前横向列表元素 */
    let strip = null;
    /** 已经绑过 scroll 监听的元素 */
    let bound = null;

    // ---- 拖动状态
    let dragging = false;
    let pointerId = null;
    let startX = 0;
    let startScrollLeft = 0;
    let lastX = 0;
    let lastT = 0;
    let velocity = 0;
    let rafId = 0;
    /** 拖动结束后需要吞掉的那一次 click */
    let suppressClick = false;
    let suppressTimer = 0;

    // ------------------------------------------------------------ 元素解析

    function resolveStrip() {
      const el = root?.querySelector('.bsf-recent');
      if (el && el !== bound) {
        bound?.removeEventListener('scroll', onScroll, { passive: true });
        bound?.__bsfRO?.disconnect();
        bound = el;
        el.addEventListener('scroll', onScroll, { passive: true });
        // 宽度变化（窗口缩放 / 浮层重排）后溢出状态要重算
        if (typeof ResizeObserver === 'function' && !el.__bsfRO) {
          el.__bsfRO = new ResizeObserver(() => updateOverflow());
          el.__bsfRO.observe(el);
        }
      }
      strip = el;
      return el;
    }

    function wrapOf(el) {
      return el?.closest('.bsf-recent-wrap') || null;
    }

    // ------------------------------------------------------------ 溢出状态

    function updateOverflow() {
      const el = strip || resolveStrip();
      if (!el) return;
      const max = el.scrollWidth - el.clientWidth;
      const overflow = max > 1;
      const start = overflow && el.scrollLeft > 1;
      const end = overflow && el.scrollLeft < max - 1;

      const wrap = wrapOf(el);
      if (wrap) {
        wrap.classList.toggle('has-overflow', overflow);
        wrap.classList.toggle('has-overflow-start', start);
        wrap.classList.toggle('has-overflow-end', end);
      }
      onOverflowChange({ overflow, start, end });
    }

    function onScroll() {
      updateOverflow();
    }

    // ------------------------------------------------------------ 拖动

    function onPointerDown(e) {
      // 只处理主键；箭头按钮不参与拖动
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (e.target.closest?.('.bsf-recent-arrow')) return;

      const el = e.target.closest?.('.bsf-recent');
      if (!el || !root.contains(el)) return;

      resolveStrip();
      strip = el;

      dragging = false;
      pointerId = e.pointerId;
      startX = e.clientX;
      lastX = e.clientX;
      lastT = e.timeStamp;
      startScrollLeft = el.scrollLeft;
      velocity = 0;

      window.addEventListener('pointermove', onPointerMove, { passive: false });
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerUp);
    }

    function onPointerMove(e) {
      if (pointerId === null || e.pointerId !== pointerId) return;
      const el = strip;
      if (!el) return;

      const dx = e.clientX - startX;

      if (!dragging) {
        if (Math.abs(dx) < DRAG_THRESHOLD) return;
        // 正式进入拖动
        dragging = true;
        el.classList.add('is-dragging');
        try {
          el.setPointerCapture(pointerId);
        } catch (_) {
          /* 某些环境不支持指针捕获，不影响拖动本身 */
        }
        onDragChange(true);
      }

      // 拖动中：位移反向补偿到 scrollLeft，并抑制浏览器的选中行为
      const next = startScrollLeft - dx;
      if (el.scrollLeft !== next) el.scrollLeft = next;
      e.preventDefault();

      // 记录末速度（px/ms），供松手后的惯性使用
      const dt = e.timeStamp - lastT;
      if (dt > 0) {
        velocity = (e.clientX - lastX) / dt;
        lastX = e.clientX;
        lastT = e.timeStamp;
      }
    }

    function onPointerUp(e) {
      if (pointerId === null || e.pointerId !== pointerId) return;
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);

      const releasedId = pointerId;
      pointerId = null;

      if (!dragging) return; // 只是点了一下，不算拖动

      const el = strip;
      if (el) {
        try {
          el.releasePointerCapture(releasedId);
        } catch (_) {
          /* 忽略 */
        }
        el.classList.remove('is-dragging');
      }

      dragging = false;
      // 拖动结束：吞掉紧随其后的那次 click，避免误选中好友
      suppressClick = true;
      clearTimeout(suppressTimer);
      suppressTimer = setTimeout(() => {
        suppressClick = false;
      }, CLICK_SUPPRESS_MS);

      onDragChange(false);
      startInertia();
      updateOverflow();
    }

    /** 松手后的惯性滑动 */
    function startInertia() {
      cancelAnimationFrame(rafId);
      rafId = 0;
      if (!strip) return;
      let v = Math.max(-MAX_VELOCITY, Math.min(MAX_VELOCITY, velocity));
      if (Math.abs(v) < MIN_VELOCITY) return;

      const step = () => {
        const el = strip;
        if (!el) {
          rafId = 0;
          return;
        }
        v *= FRICTION;
        if (Math.abs(v) < MIN_VELOCITY) {
          rafId = 0;
          return;
        }
        const before = el.scrollLeft;
        el.scrollLeft = before - v * FRAME_MS;
        if (el.scrollLeft === before) {
          rafId = 0;
          return;
        }
        rafId = requestAnimationFrame(step);
      };
      rafId = requestAnimationFrame(step);
    }

    // ------------------------------------------------------------ 箭头翻页

    function scrollByPage(dir) {
      const el = strip || resolveStrip();
      if (!el) return;
      // 翻一「页」：可视宽度减去一点重叠，翻页时能看出是连续内容
      const step = Math.max(80, Math.round(el.clientWidth * 0.9));
      const target = el.scrollLeft + dir * step;
      el.scrollTo({ left: target, behavior: 'smooth' });
    }

    // ------------------------------------------------------------ 事件绑定

    function onRootClick(e) {
      const arrow = e.target.closest?.('.bsf-recent-arrow');
      if (arrow) {
        e.preventDefault();
        e.stopPropagation();
        scrollByPage(arrow.dataset.dir === 'prev' ? -1 : 1);
        return;
      }
    }

    /** 拖动产生的 click 必须吞掉（捕获阶段拦下，冒泡到选人逻辑之前） */
    function onRootClickCapture(e) {
      if (!suppressClick) return;
      suppressClick = false;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    }

    /** 图片默认可拖拽，会和我们的横向拖动打架 */
    function onDragStart(e) {
      if (e.target.closest?.('.bsf-recent')) e.preventDefault();
    }

    root?.addEventListener('pointerdown', onPointerDown);
    root?.addEventListener('click', onRootClick);
    root?.addEventListener('click', onRootClickCapture, true);
    root?.addEventListener('dragstart', onDragStart);

    /** 列表重建后调用：重新解析元素并刷新溢出状态 */
    function sync() {
      resolveStrip();
      updateOverflow();
    }

    return { sync };
  }

  window.__BSF_DRAG = { createDragScroller };
})();

/**
 * 页面级 Toast（全局提示）。
 *
 * ── 为什么单独做一个模块 ──────────────────────────────────
 * 分享浮层是原生 Popover，发送成功后它会被收起 —— 提示如果画在浮层内部，
 * 用户根本看不到。因此提示必须挂在 **页面** 上（document.body 直属子节点），
 * 与浮层的生命周期完全解耦。
 *
 * ── 设计参考（业界通行做法）────────────────────────────────
 * 对齐 Ant Design `message` 与 Element Plus `Message`：
 *   · 位置：顶部居中（fixed，top 24px）—— 不遮挡用户正在看的内容；
 *   · 样式：深色胶囊（rgba(0,0,0,.85)）+ 白字，和站点主题无关，任何页面都协调；
 *   · 内容：左侧语义图标 + 右侧文案；
 *   · 生命周期：默认 3s 自动消失（AntD v5 默认值），鼠标悬停时暂停倒计时；
 *   · 堆叠：多条提示纵向堆叠，最新的在最上面，最多同时显示 3 条；
 *   · 动画：淡入 + 轻微下滑（AntD 的 move-up），退场淡出。
 *
 * ── 与浮层的关系 ─────────────────────────────────────────
 * Toast 容器挂在 document.body 上，不在 .video-share-popover 里，
 * 因此浮层收起 / 展开 / 被 Vue 重建都不会影响它。
 */
(() => {
  /** 默认停留时长（毫秒）—— 对齐 Ant Design v5 的 3s */
  const DEFAULT_DURATION = 3000;

  /** 同时最多显示几条，超出的把最旧的挤掉（AntD 的 threshold 机制） */
  const MAX_VISIBLE = 3;

  /** 容器类名（样式在 style.css 里，与面板共用一份令牌） */
  const LAYER_CLASS = 'bsf-toast-layer';

  const ICONS = {
    success:
      '<svg viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="8" cy="8" r="7" stroke="currentColor" stroke-width="1.4"/><path d="m5 8.2 2.1 2.1L11 6.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    error:
      '<svg viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="8" cy="8" r="7" stroke="currentColor" stroke-width="1.4"/><path d="M5.7 5.7 10.3 10.3M10.3 5.7 5.7 10.3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
    warning:
      '<svg viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M8 1.6 15 14H1L8 1.6Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M8 6v3.4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><circle cx="8" cy="11.6" r=".85" fill="currentColor"/></svg>',
    info:
      '<svg viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="8" cy="8" r="7" stroke="currentColor" stroke-width="1.4"/><path d="M8 7.2v4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><circle cx="8" cy="4.8" r=".9" fill="currentColor"/></svg>',
  };

  /** 容器（懒创建，第一次用时才挂到 body 上） */
  let layer = null;

  /**
   * 取（必要时创建）Toast 容器。
   *
   * B 站是 SPA，body 的子节点偶尔会被整体替换，
   * 所以每次都检查容器是否还挂在 body 上，掉了就重新挂。
   */
  function ensureLayer() {
    if (layer && layer.isConnected && layer.parentElement === document.body) {
      return layer;
    }
    layer = document.createElement('div');
    layer.className = LAYER_CLASS;
    layer.setAttribute('role', 'status');
    layer.setAttribute('aria-live', 'polite');
    document.body.appendChild(layer);
    return layer;
  }

  /**
   * 弹出一条提示。
   *
   * @param {object} o
   * @param {string} o.message 文案
   * @param {'success'|'error'|'warning'|'info'} [o.type] 语义类型
   * @param {number} [o.duration] 停留时长（毫秒），0 表示不自动消失
   * @param {() => void} [o.onClose] 关闭回调
   * @returns {{ close: () => void }} 句柄，可手动关闭
   */
  function show(o = {}) {
    const type = ICONS[o.type] ? o.type : 'info';
    const duration = o.duration === undefined ? DEFAULT_DURATION : o.duration;

    const host = ensureLayer();

    const el = document.createElement('div');
    el.className = `bsf-toast bsf-toast--${type}`;
    el.innerHTML =
      `<span class="bsf-toast-icon">${ICONS[type]}</span>` +
      `<span class="bsf-toast-text"></span>`;
    el.querySelector('.bsf-toast-text').textContent = String(o.message ?? '');

    // 最新的一条放在最上面（与 AntD / Element Plus 一致）
    host.insertBefore(el, host.firstChild);

    let closed = false;
    let timer = 0;

    const close = () => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      el.classList.add('is-closing');
      // 退场动画结束后再摘掉，避免元素突然消失
      const remove = () => el.remove();
      if (typeof el.addEventListener === 'function') {
        el.addEventListener('animationend', remove, { once: true });
        // 动画被系统禁用时兜底
        setTimeout(remove, 400);
      } else {
        remove();
      }
      try {
        o.onClose?.();
      } catch (_) {
        /* 忽略回调异常 */
      }
    };

    // 悬停暂停倒计时（AntD v6 的 pauseOnHover）
    el.addEventListener('mouseenter', () => clearTimeout(timer));
    el.addEventListener('mouseleave', () => {
      if (duration > 0 && !closed) timer = setTimeout(close, duration);
    });

    if (duration > 0) timer = setTimeout(close, duration);

    // 超出上限时把最旧的一条挤掉
    const alive = Array.from(host.children).filter((c) => !c.classList.contains('is-closing'));
    if (alive.length > MAX_VISIBLE) {
      const oldest = alive[alive.length - 1];
      oldest?.classList.add('is-closing');
      setTimeout(() => oldest?.remove(), 400);
    }

    return { close };
  }

  const success = (message, o = {}) => show({ ...o, message, type: 'success' });
  const error = (message, o = {}) => show({ ...o, message, type: 'error' });
  const warning = (message, o = {}) => show({ ...o, message, type: 'warning' });
  const info = (message, o = {}) => show({ ...o, message, type: 'info' });

  /** 清掉全部提示 */
  function destroy() {
    clearTimeout(0);
    layer?.remove();
    layer = null;
  }

  window.__BSF_TOAST = { show, success, error, warning, info, destroy, DEFAULT_DURATION };
})();

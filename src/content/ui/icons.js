/**
 * 面板图标集。
 *
 * 统一放一处，方便替换与对齐视觉；全部是 16×16 的线性图标，
 * 颜色走 currentColor，跟随所在容器的文字色。
 */
(() => {
  const ICONS = {
    search:
      '<svg viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M10.5 9.5a5 5 0 1 0-1-1l4 4-1 1-4-4ZM6 10a4 4 0 1 1 0-8 4 4 0 0 1 0 8Z" fill="currentColor"/></svg>',
    check:
      '<svg viewBox="0 0 12 12" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M2.6 6.3 4.9 8.6 9.4 3.5" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    empty:
      '<svg viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="18" cy="16" r="7" stroke="currentColor" stroke-width="2"/><path d="M6 40c0-6.6 5.4-12 12-12 2.2 0 4.2.6 5.9 1.6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="34" cy="30" r="5" stroke="currentColor" stroke-width="2"/><path d="M30 38h12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    warn:
      '<svg viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M8 1.6 15 14H1L8 1.6Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M8 6v3.4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><circle cx="8" cy="11.6" r=".85" fill="currentColor"/></svg>',
    error:
      '<svg viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="8" cy="8" r="7" stroke="currentColor" stroke-width="1.5"/><path d="M5.5 5.5 10.5 10.5M10.5 5.5 5.5 10.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
    close:
      '<svg viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
    repost:
      '<svg viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M3 7a5 5 0 0 1 5-5h5M13 9a5 5 0 0 1-5 5H3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/><path d="M11 0.5 13.5 2 11 3.5M5 12.5 2.5 14 5 15.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    chevron:
      '<svg viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M10 3.5 5.5 8l4.5 4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    /** 评论气泡（分享评论时顶部的上下文标识） */
    comment:
      '<svg viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M14 8.2c0 2.9-2.7 5.2-6 5.2-.8 0-1.6-.1-2.3-.3L2 14l.9-2.6C1.7 10.4 1 9.4 1 8.2 1 5.3 3.7 3 7 3s7 2.3 7 5.2Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
  };

  window.__BSF_ICONS = ICONS;
})();

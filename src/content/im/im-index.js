/**
 * 私信页入口。
 *
 * 只做一件事：把「纯视频链接」私信渲染成视频卡片
 * （封面 / 标题 / 时长 / UP主 / 播放量由收端自己调官方接口查）。
 * 具体识别在 im-detect.js，卡片在 im-card.js，调度在 im-watch.js。
 */
(() => {
  const watch = window.__BSF_IM_WATCH;

  function init() {
    // 诊断标记：内容脚本是否真的注入了私信页
    // （content script 跑在隔离世界里，页面 JS 看不到 window.__BSF_*）
    document.documentElement.setAttribute('data-bsf-im', '1');

    if (!watch?.start) return;
    watch.start();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();

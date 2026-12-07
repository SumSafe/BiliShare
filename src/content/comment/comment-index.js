/**
 * 「分享评论」功能的装配入口。
 *
 * 四块拼起来：
 *   comment-bridge       —— 主世界桥接（把评论 id 搬到 DOM 属性上）
 *   comment-share-button —— 往评论的操作栏里塞一个「分享」按钮
 *   comment-menu         —— 往评论的「更多」菜单里塞「分享评论」
 *   comment-panel        —— 打开评论模式的面板浮层
 *
 * 这里只做接线。
 */
(() => {
  const menu = window.__BSF_COMMENT_MENU;
  const shareBtn = window.__BSF_COMMENT_SHARE_BTN;
  const panel = window.__BSF_COMMENT_PANEL;
  const bridge = window.__BSF_COMMENT_BRIDGE;

  let started = false;

  function start() {
    if (started) return;
    started = true;

    // 两个入口（操作栏按钮 / 菜单项）走同一个流程：打开评论模式的浮层
    menu.start((comment, renderer) => {
      panel.open(comment, renderer);
    });

    // 按钮路径把按钮本身也传过去 —— 浮层的箭头指向用户真正点的那个图标
    shareBtn?.start?.((comment, renderer, button) => {
      panel.open(comment, renderer, button);
    });

    panel.start();

    /*
     * 尽早把主世界桥接打进去。
     *
     * 桥接是**外部脚本**（B 站 CSP 禁内联），加载是异步的；
     * 如果等到用户点「分享评论」才注入，那一下就得等 —— 冷启动会明显卡。
     * 这里提前注入，等用户真点的时候桥基本都在了。
     */
    bridge?.ensureBridge?.();
  }

  window.__BSF_COMMENT_INDEX = { start };
})();

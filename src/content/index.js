/**
 * 入口：在 B 站视频页接管原生「分享」浮层。
 *
 * 集成策略（关键，均由真实页面验证得出）：
 *   · 原生分享浮层 `.video-share-popover` 由 Vue 预先渲染、常驻 DOM，
 *     通过 display 显隐（不是挂载/卸载），因此我们在页面就绪时直接注入，
 *     并用 MutationObserver 兜底应对 Vue 重建节点；
 *   · 注入位置是 `.video-share-dropdown` 内部 —— 复用原生浮层的定位、动画、
 *     阴影与圆角，视觉上与 B 站完全一致，不会出现第二套割裂的浮层；
 *   · 原生能力完整保留：
 *       - 「链接与二维码」页签直接复用原生 .dropdown-top
 *         （视频预览 + 官方生成的二维码 canvas + 「获取视频分享链接」按钮）
 *       - 原生 .dropdown-bottom（动态/微信/QQ/微博…）始终保留
 *
 * 浮层内的最终结构（自上而下）：
 *   .bsf-slot      ← 我们的页签栏
 *   .bsf-body      ← 我们的面板（仅「分享给好友」页签显示）
 *   .dropdown-top  ← 原生预览 + 二维码（仅「链接与二维码」页签显示）
 *   .dropdown-bottom← 原生分享渠道，始终显示
 *
 * 另外接管三件事（都不改变原生浮层的形态）：
 *   · 显隐：交给 visibility.js —— 原生 tooltip 把「焦点离开分享按钮」
 *     当作立即关闭信号，导致点进面板就消失，这里由我们自己判定何时该关；
 *   · 高度：交给 layout.js —— 原生浮层 overflow:hidden，
 *     面板高过一屏时底部「发送」按钮会被裁掉，这里按视口实测重新分配高度；
 *   · 提示：交给 toast.js —— 发送成功后浮层会收起，结果得在页面上说。
 *
 * 本文件只做「接线」，业务逻辑都在 src/content/ui/ 下的各个模块里。
 */
(() => {
  const panel = window.__BSF_PANEL;
  const visibility = window.__BSF_VISIBILITY;
  const layout = window.__BSF_LAYOUT;
  const search = window.__BSF_SEARCH;
  const commentPanel = window.__BSF_COMMENT_PANEL;
  const commentIndex = window.__BSF_COMMENT_INDEX;
  const { state, hooks, reset } = window.__BSF_STATE;

  /**
   * 分享按钮候选选择器。
   * 注意：不能直接给某个具体节点绑事件 —— B 站是 Vue 应用，视频页工具栏
   * 会随数据加载整体重渲染，绑定到的节点很快就会被替换，监听器随之失效。
   * 因此这里只用选择器做「命中判定」，事件统一走 document 级委托。
   */
  const SHARE_BTN_SELECTORS = [
    '#share-btn-outer',
    '.video-share-wrap .video-share',
    '.video-share-wrap',
  ];

  /** 已注入的浮层，避免重复注入 */
  const enhanced = new WeakSet();

  let dataLoaded = false;
  let triggerBound = false;

  /** 当前挂载的面板根与原生浮层容器 */
  let currentDropdown = null;
  let currentPopover = null;
  /** 面板的主体节点 —— 分享评论时会被搬到评论浮层里 */
  let currentBody = null;

  /** 显隐控制器与高度分配器（全程只建一份） */
  let ctl = null;
  let lay = null;

  // ------------------------------------------------------------ 定位

  function findShareButton() {
    for (const sel of SHARE_BTN_SELECTORS) {
      const el = document.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  /** 判断事件目标是否落在原生分享按钮上 */
  function isShareTarget(target) {
    if (!(target instanceof Element)) return false;
    for (const sel of SHARE_BTN_SELECTORS) {
      const hit = target.closest(sel);
      // .video-share-wrap 覆盖整个按钮区域；命中即视为触发
      if (hit) return true;
    }
    return false;
  }

  /** 原生浮层容器（.video-share-popover），浮层显隐由它承载 */
  function findPopover(dropdown) {
    const near = dropdown?.closest?.('.video-share-popover');
    if (near) return near;
    return document.querySelector('.video-share-popover');
  }

  // ------------------------------------------------------------ 注入

  /**
   * 把页签栏与选人面板注入原生分享浮层。
   * @param {HTMLElement} dropdown .video-share-dropdown
   */
  function enhanceDropdown(dropdown) {
    if (!dropdown || enhanced.has(dropdown)) return;
    enhanced.add(dropdown);

    const nativeTop = dropdown.querySelector('.dropdown-top');

    // 页签栏：贴在浮层最上方
    const slot = document.createElement('div');
    slot.className = 'bsf-slot';
    dropdown.insertBefore(slot, dropdown.firstChild);

    // 面板主体：紧跟页签栏，位于原生预览区之前
    const body = document.createElement('div');
    body.className = 'bsf-body';
    dropdown.insertBefore(body, slot.nextSibling);

    currentDropdown = dropdown;
    currentPopover = findPopover(dropdown);
    currentBody = body;

    panel.mount({
      tabs: slot,
      body,
      onTabChange: (tab) => {
        // 「链接与二维码」页签 → 交还给原生预览区（含官方二维码）
        if (nativeTop) nativeTop.style.display = tab === 'links' ? '' : 'none';
      },
      onContentChange: () => lay?.schedule(),
    });

    // 分享评论时，评论浮层要把这块面板搬走 —— 登记一下节点
    commentPanel?.attach?.({ slot, body, dropdown });

    // 默认停在「分享给好友」，隐藏原生预览区
    if (nativeTop) nativeTop.style.display = 'none';

    ensureControllers();
    ctl?.refresh();
    lay?.schedule();
  }

  /** 扫描并注入所有存在的分享浮层 */
  function scan() {
    document.querySelectorAll('.video-share-dropdown').forEach(enhanceDropdown);
  }

  // ------------------------------------------------------------ 控制器

  /**
   * 建立显隐控制器与高度分配器。
   *
   * 两个控制器都通过 getter 拿元素，因此 Vue 重建浮层后只要 refresh() 一下即可，
   * 不需要重新创建实例。
   */
  function ensureControllers() {
    if (!ctl && visibility?.createVisibilityController) {
      ctl = visibility.createVisibilityController({
        getReference: findShareButton,
        getPopover: () => currentPopover || findPopover(currentDropdown),
        getPanel: () => currentDropdown,
        // 发送过程中、拖动最近联系人时都不许收起面板
        isBusy: () => !!(state.sending || state.posting || state.dragging),
        // 浮层重新显示后刷新横向列表的溢出状态（左右箭头是否出现）
        onChange: (open) => {
          if (open) panel.syncOverflow?.();
        },
      });
      ctl.attach();
    }

    // 发送成功后由面板调用：收起原生浮层
    hooks.dismiss = () => {
      ctl?.dismiss?.();
      commentPanel?.close?.();
    };

    // 分享评论时，原生浮层先让开（锚点在视口外，弹出来只会碍事）
    hooks.suspendNative = (on) => ctl?.suspend?.(on);

    // 横向拖动结束时，重新校准「指针是否还在组合区里」
    state.onDragEnd = () => ctl?.resyncPointer?.();

    if (!lay && layout?.createLayoutManager) {
      lay = layout.createLayoutManager({
        getReference: findShareButton,
        getPopover: () => currentPopover || findPopover(currentDropdown),
        getDropdown: () => currentDropdown,
        // 面板可能被搬到评论浮层里 —— 用引用而不是再查一次 DOM
        getBody: () => currentBody,
        getScroll: () => currentBody?.querySelector('.bsf-scroll'),
        // 评论浮层接管时，原生这套高度预算不再适用
        isActive: () => !commentPanel?.isOpen?.(),
      });
      lay.attach();
    }
  }

  // ------------------------------------------------------------ 数据加载时机

  /**
   * 首次悬停/聚焦分享按钮时才拉取好友列表 —— 避免每次打开视频页都产生无谓请求。
   *
   * 采用 document 级事件委托而非直接绑定节点：
   *   B 站视频页工具栏是 Vue 渲染的，数据到达后会整体替换节点；
   *   直接绑定会导致监听器挂在被丢弃的旧节点上，事件永远收不到。
   */
  function bindTrigger() {
    if (triggerBound) return true;
    triggerBound = true;

    const load = (e) => {
      if (dataLoaded) return;
      if (!isShareTarget(e.target)) return;
      dataLoaded = true;
      panel.loadData();
    };

    // mouseover 可冒泡（mouseenter 不冒泡），在捕获阶段监听 document 最稳
    document.addEventListener('mouseover', load, true);
    document.addEventListener('focusin', load, true);

    return true;
  }

  // ------------------------------------------------------------ 生命周期

  function init() {
    // 1) 先注入已存在的浮层
    scan();

    // 2) 绑定触发器（工具栏可能晚于 document_idle 渲染，故用委托 + 兜底扫描）
    bindTrigger();

    // 3) 评论区的「更多」菜单 → 分享评论
    commentIndex?.start?.();

    // 4) 兜底：Vue 重建浮层节点时重新注入
    const mo = new MutationObserver((mutations) => {
      for (const m of mutations) {
        for (const node of m.removedNodes) {
          if (node instanceof HTMLElement && node.classList?.contains('video-share-dropdown')) {
            enhanced.delete(node);
          }
        }
        for (const node of m.addedNodes) {
          if (!(node instanceof HTMLElement)) continue;
          if (node.classList?.contains('video-share-dropdown')) {
            enhanceDropdown(node);
          } else {
            node.querySelectorAll?.('.video-share-dropdown').forEach(enhanceDropdown);
          }
        }
      }
    });
    mo.observe(document.body, { childList: true, subtree: true });

    // 4) SPA 路由切换时重置视频信息（工具栏与浮层都会重建）
    const resetAll = () => {
      dataLoaded = false;
      commentPanel?.close?.();
      reset();
      search?.reset();
      setTimeout(() => {
        scan();
        bindTrigger();
        ctl?.refresh();
        lay?.schedule();
      }, 60);
    };
    window.addEventListener('popstate', resetAll);
    const origPush = history.pushState;
    history.pushState = function (...args) {
      const r = origPush.apply(this, args);
      setTimeout(resetAll, 0);
      return r;
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();

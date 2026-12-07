/**
 * 面板共享状态。
 *
 * 面板被拆成多个小模块（dom / icons / user-item / recent-strip / friends-view /
 * footer / search / panel）之后，它们需要一个共同的「当前处于什么状态」的载体，
 * 否则每个模块都要自己维护一份选中名单、搜索词之类的东西，
 * 迟早会出现「两处状态不一致」的经典问题。
 *
 * 约定：
 *   · state 里只放**数据**，不放行为；
 *   · 行为通过 hooks 回调反向调用上层（panel.js / index.js），
 *     避免模块之间互相引用形成环。
 */
(() => {
  const state = {
    /** 登录信息（/x/web-interface/nav） */
    nav: null,
    /** 视频信息（/x/web-interface/view）—— 只用于「转发到动态」需要 aid */
    video: null,
    /**
     * 当前视频号（BV）。
     *
     * 分享只需要它 —— 标题、封面这些由收端自己查接口补齐，
     * 所以这里从地址栏就能拿到，不必等 view 接口返回。
     */
    bvid: '',
    /** 好友数据（最近联系人 / 关注 / 合计 / 最近分享合集） */
    data: null,

    /** 已选好友：mid -> user */
    selected: new Map(),
    /** 搜索词 */
    keyword: '',
    /** 搜索结果（null 表示还没搜过 / 不在搜索态） */
    searchResults: null,
    /** 附带的评价 */
    comment: '',

    /**
     * 当前要分享的东西。
     *
     * null   → 分享当前视频（默认）
     * {kind:'comment', link, comment}
     *         → 分享一条评论：link 是评论链接（带 comment_on / comment_root_id /
     *           comment_id），comment 是这条评论的正文与作者。
     *
     * 两种模式共用同一块面板、同一套评价框、同一个发送按钮 ——
     * 差别只在「发出去的链接是什么」，以及面板顶部的上下文条。
     */
    shareTarget: null,

    sending: false,
    posting: false,
    loading: false,
    loadingMore: false,
    /** 正在横向拖动最近联系人（拖动期间不许收起面板） */
    dragging: false,

    /** 面板内的结果提示（失败等需要留在面板里看的情况） */
    result: null,
    followPage: 1,
    tab: 'friends',

    tabsHost: null,
    bodyHost: null,
    onTabChange: null,
    onContentChange: null,
    onDragEnd: null,

    /**
     * 搜索期间锁定的列表高度（px）。
     *
     * 搜索结果通常比「最近联系人 + 我的关注」短很多。
     * 如果放任面板在搜索时变矮，原生浮层（Popper）会跟着重新摆放：
     * 浮层在指针底下平移，用户明明还在面板里，浮层却像「消失」了 ——
     * 而面板里其它交互（评价框）都不会触发这种几何突变，
     * 这正是「搜索的处理逻辑和其它部分不一致」的根源。
     *
     * 所以进入搜索时记下列表当前的可见高度并锁住，
     * 让面板几何保持不变，搜索体验与评价框完全一致。
     */
    searchBaseHeight: 0,
  };

  /**
   * 行为钩子（由 panel.js 注入）。
   *
   * 模块之间不直接互相调用，而是通过这些回调反向通知上层，
   * 这样拆分出来的模块都是「叶子」，可以单独替换或测试。
   */
  const hooks = {
    /** 重绘面板 */
    refresh: null,
    /** 发送私信 */
    doSend: null,
    /** 收起原生浮层（发送成功后用） */
    dismiss: null,
  };

  /** SPA 路由切换 / 换视频时复位 */
  function reset() {
    state.video = null;
    state.bvid = '';
    state.data = null;
    state.selected.clear();
    state.comment = '';
    state.result = null;
    state.searchResults = null;
    state.keyword = '';
    state.followPage = 1;
    state.dragging = false;
    state.sending = false;
    state.posting = false;
    state.searchBaseHeight = 0;
    state.shareTarget = null;
  }

  window.__BSF_STATE = { state, hooks, reset };
})();

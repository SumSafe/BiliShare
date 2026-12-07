/**
 * 视频页评论区：定位评论、读评论数据、拼评论链接。
 *
 * ── 评论区的真实结构（实测自真实视频页）────────────────────────
 * 评论区是一个自定义元素 <bili-comments>，内容全在 Shadow DOM 里：
 *
 *   #commentapp
 *     └ bili-comments
 *        └ (shadow) #contents
 *           └ (shadow) #feed
 *              └ (shadow) bili-comment-thread-renderer
 *                 └ (shadow) bili-comment-renderer#comment   ← 一条根评论
 *                    └ (shadow) div#body
 *                       └ div#main
 *                          └ div#footer
 *                             └ bili-comment-action-buttons-renderer
 *                                └ (shadow) div#more         ← 「更多」按钮
 *                                   ├ button
 *                                   └ bili-comment-menu
 *                                      └ (shadow) ul#options → li × N
 *
 * ── 楼中楼是**另一个组件** ──────────────────────────────────
 * 楼中楼回复不是「根评论里再套一层」，而是独立的
 * <bili-comment-reply-renderer>，挂在根评论旁边的
 * <bili-comment-replies-renderer>（点开才渲染）里：
 *
 *   bili-comment-replies-renderer
 *     └ (shadow) div#expander-contents
 *        └ bili-comment-reply-renderer   ← 一条楼中楼回复
 *           └ (shadow) div#body …（结构与根评论一致）
 *
 * 两者的内部结构几乎一样、数据都挂在 `.data` 上，
 * 区别只在 `data.parent > 0`、`data.root` 指向根评论。
 *
 * 「更多」菜单里目前是：复制评论链接 / 加入黑名单 / 举报。
 * 我们往这个列表里加一项「分享评论」——
 * 插进同一个 <ul>，样式完全由站点自己的 CSS 决定，
 * 看起来与原生菜单项一模一样。
 *
 * 注意：Shadow DOM 是「事件可穿透、选择器不穿透」的 ——
 * 事件冒泡到 document 时 target 会被重定向到宿主，
 * 但 event.composedPath() 里仍然有真正的内部节点。
 */
(() => {
  const bridge = window.__BSF_COMMENT_BRIDGE;
  const api = window.__BSF_API;

  /**
   * 评论组件的标签名 —— **有两类**。
   *
   * 根评论是 <bili-comment-renderer>；
   * 楼中楼回复是**另一个组件** <bili-comment-reply-renderer>。
   *
   * 这两者结构几乎一样（都是 div#body > div#main + div#footer >
   * bili-comment-action-buttons-renderer），数据也都挂在 `.data` 上，
   * 唯一区别是回复的 `data.parent > 0`、`data.root` 指向根评论。
   *
   * 只认前者的话，楼中楼就永远找不到（老版本只能分享第一层的原因）。
   */
  const RENDERERS = ['bili-comment-renderer', 'bili-comment-reply-renderer'];

  /** 楼中楼回复的标签名 */
  const REPLY_RENDERER = 'bili-comment-reply-renderer';

  /**
   * 穿透 Shadow DOM 找元素。
   *
   * ⚠️ `acc` 必须能一路传下去 —— 递归的返回值不能丢：
   * 早期版本写成 `deepQueryAll(root, selector)`，递归结果直接被扔掉，
   * 于是它**只能找到最外层那棵树里的元素**，一进影子树就瞎。
   *
   * @param {ParentNode} root 起点
   * @param {string} selector
   * @param {Element[]} acc 累加器（递归时透传）
   * @returns {Element[]}
   */
  function deepQueryAll(root, selector, acc = []) {
    if (!root || typeof root.querySelectorAll !== 'function') return acc;
    for (const el of root.querySelectorAll(selector)) acc.push(el);
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) deepQueryAll(el.shadowRoot, selector, acc);
    }
    return acc;
  }

  /** 元素所在影子根的宿主（跨出影子树的那一层） */
  function hostOf(el) {
    const root = el?.getRootNode?.();
    return root && root.host ? root.host : null;
  }

  /**
   * 往上找祖先（可跨影子树）。
   *
   * closest() 只在同一个树里找，跨影子树就断了 —— 评论区正好到处跨影子树，
   * 所以这里自己走一遍 parentElement / shadow host。
   */
  function closestAcrossShadow(el, predicate) {
    let cur = el;
    let guard = 0;
    while (cur && guard++ < 40) {
      if (predicate(cur)) return cur;
      cur = cur.parentElement || hostOf(cur);
    }
    return null;
  }

  /** 当前页面上的所有评论（根评论 + 楼中楼回复） */
  function listRenderers() {
    const acc = [];
    for (const tag of RENDERERS) {
      for (const el of deepQueryAll(document, tag)) acc.push(el);
    }
    return acc;
  }

  // ------------------------------------------------------------ 递归影子观察
  //
  // 为什么需要它（这是「加载更多后失效」的第二道保险）：
  //
  //   评论区每层都是独立影子树：
  //     bili-comments ─shadow→ #feed ─→ bili-comment-thread-renderer
  //     ─shadow→ bili-comment-renderer（根评论）
  //     ─shadow→ bili-comment-replies-renderer ─shadow→ bili-comment-reply-renderer（楼中楼）
  //
  //   而 **MutationObserver 不跨影子边界** ——
  //   只盯最外层的 bili-comments.shadowRoot，看不见 thread-renderer 里的东西。
  //
  //   所以这里给每一层影子树都挂一个观察器（递归挂），
  //   新评论一出现就能被发现 —— 不必等用户去点「更多」。
  //
  //   另外 lit 是**异步渲染**的：元素刚插进 DOM 时它的 shadowRoot 可能还是空的，
  //   所以发现「还没有 shadowRoot 的自定义元素」时要留到下一轮再看。

  /** 已经挂过观察器的树 */
  const watchedRoots = new WeakSet();
  /** 待处理的子树根（下一帧再看） */
  const pendingNodes = new Set();
  /** 重试记录（元素 → 已经重试到什么时候） */
  const retries = new WeakMap();
  /** 重试最长持续时间（毫秒） */
  const RETRY_WINDOW = 4000;
  let flushScheduled = false;

  /**
   * 发现新评论组件时的回调（由 comment-menu.js / comment-share-button.js 注入）。
   *
   * 用 Set 而不是单个函数：「菜单项」和「操作栏的分享按钮」是两个独立模块，
   * 各自订阅即可，不用在 comment-index 里手动串一条回调链。
   */
  const rendererHandlers = new Set();

  /** 评论区宿主是否已经挂上观察器 */
  let hostReady = false;
  /** 轮询计时器（评论区是懒加载的，脚本跑起来时它可能还不存在） */
  let pollTimer = 0;
  let pollTicks = 0;

  /** 合帧处理，避免一次批量加载触发几十次扫描 */
  function scheduleFlush() {
    if (flushScheduled) return;
    flushScheduled = true;
    /*
     * 用 setTimeout 而不是 requestAnimationFrame。
     *
     * rAF 在**后台标签页/未聚焦窗口**里会被浏览器节流到几乎不触发，
     * 于是观察器收到变更却永远等不到那一帧 —— 表现就是「菜单项死活不出现」。
     * setTimeout 在后台只被节流到 1s（仍然会触发），稳得多。
     */
    setTimeout(() => {
      flushScheduled = false;
      const items = Array.from(pendingNodes);
      pendingNodes.clear();
      const now = Date.now();
      for (const el of items) {
        if (!el || !el.isConnected) continue;
        visitNode(el, now);
      }
      // 还有要重试的（自定义元素还没渲染出影子树）→ 下一轮继续
      if (pendingNodes.size) scheduleFlush();
    }, 0);
  }

  /**
   * 把「发现了一条评论」通知给所有订阅者。
   *
   * 任何一个订阅者返回 false（它自己还没准备好）都要重试，
   * 所以这里取「与」：只要有一个说没好，就整体重来。
   *
   * @param {Element} el 评论组件
   * @returns {boolean} 全部就绪返回 true
   */
  function notifyRenderer(el) {
    let ready = true;
    for (const handler of rendererHandlers) {
      try {
        if (handler(el) === false) ready = false;
      } catch (e) {
        console.warn('[BiliShare] 评论装配回调出错：', e);
      }
    }
    return ready;
  }

  /** 是不是评论组件 */
  function isRendererEl(el) {
    return !!el && el.nodeType === 1 && RENDERERS.includes(el.tagName?.toLowerCase());
  }

  /**
   * 排进重试队列：自定义元素可能还没渲染出影子树（lit 是异步渲染的），
   * 过几帧再看一次。超过窗口就放弃（拉取机制会兜底）。
   */
  function queueRetry(el, now) {
    const t = Date.now();
    const until = retries.get(el) || 0;
    if (!until) {
      retries.set(el, t + RETRY_WINDOW);
    } else if (t > until) {
      return;
    }
    pendingNodes.add(el);
    // 关键：重试队列本身也得有人推一把 ——
    // 否则队列里的元素会一直躺着，直到下一次无关的 DOM 变动才被处理。
    scheduleFlush();
  }

  /**
   * 处理一个节点：它自己是评论组件就报上去；
   * 它内部的影子树也挂上观察器。
   *
   * @param {Element} el
   * @param {number} [now]
   */
  function visitNode(el, now) {
    if (!el || el.nodeType !== 1) return;

    if (isRendererEl(el)) {
      // 回调返回 false = 还没准备好（比如「更多」按钮还没渲染出来）→ 稍后重来
      if (!notifyRenderer(el)) queueRetry(el, now);
    }

    // 元素自己的影子树
    if (el.shadowRoot) {
      observeRoot(el.shadowRoot);
    } else if (el.tagName?.includes('-')) {
      // 自定义元素还没升级出 shadowRoot（lit 异步渲染）—— 下一帧再看
      queueRetry(el, now);
    }
  }

  /**
   * 给一棵树挂观察器，并递归挂到它内部的每一层影子树上。
   *
   * 装观察器的同时要把**树里已经存在的东西**也认领一遍：
   *   · 有影子树的 → 递归观察（评论本体就在那里面）；
   *   · 是自定义元素但还没影子树的 → 排进重试队列
   *     （lit 异步渲染，装观察器那一刻它可能还是空的）。
   *
   * 不做这一步的话，「装观察器之前就已经存在」的楼层永远不会被下沉观察 ——
   * 楼中楼就藏在这些楼层的影子树里。
   *
   * @param {Node} root
   */
  function observeRoot(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    if (watchedRoots.has(root)) return;
    watchedRoots.add(root);

    const mo = new MutationObserver((records) => {
      for (const r of records) {
        for (const node of r.addedNodes) {
          if (node.nodeType !== 1) continue;
          pendingNodes.add(node);
          /*
           * 整块插入时，观察器**只报根节点**，后代不在 addedNodes 里。
           *
           * 实测：站点是用一个 <div id="contents"> 把 #feed 和里面的
           * bili-comment-thread-renderer 一次性插进来的 ——
           * 只认 addedNodes 的话，这棵树里的评论一条也发现不了，
           * 只能等 10 秒一次的全量扫描，表现就是「评论都渲染出来了，
           * 分享按钮却要等半天 / 点一下才出现」。
           */
          for (const el of node.querySelectorAll('*')) pendingNodes.add(el);
        }
      }
      scheduleFlush();
    });
    mo.observe(root, { childList: true, subtree: true });

    // 树里已经存在的东西
    for (const el of root.querySelectorAll('*')) {
      if (isRendererEl(el)) {
        if (!notifyRenderer(el)) queueRetry(el);
      }
      if (el.shadowRoot) observeRoot(el.shadowRoot);
      else if (el.tagName?.includes('-')) queueRetry(el);
    }
  }

  /**
   * 扫一遍评论区：把已有的评论报上去，并把每一层影子树盯住。
   */
  function scanComments() {
    // 已有的评论
    for (const el of listRenderers()) {
      if (!notifyRenderer(el)) queueRetry(el);
    }

    // 盯住评论区的每一层影子树
    for (const host of deepQueryAll(document, 'bili-comments')) {
      if (!host.shadowRoot) continue;
      hostReady = true;
      observeRoot(host.shadowRoot);
    }
  }

  /**
   * 开始盯着评论区。
   *
   * 评论区是**懒加载**的 —— 内容脚本跑起来（document_idle）时它往往还不存在，
   * 所以这里先轮询一会儿，等它出现再挂观察器；挂上之后靠观察器增量更新。
   *
   * 但观察器有两个躲不开的盲区，所以还留了一条「每秒扫一遍评论区」的兜底：
   *   · 整块插入时只报根节点（后代要自己认领，见 observeRoot 里的注释）；
   *   · attachShadow 不是 DOM 变更，元素插进来之后才挂影子树的，
   *     观察器永远收不到通知。
   * 兜底的范围只限评论区内部（不是整页），代价与评论条数成正比，
   * 好处是出现延迟从「10 秒一次的全量扫描」压到 1 秒内。
   *
   * @param {(renderer:Element)=>boolean|void} handler 每发现一条新评论就调一次
   *   （返回 false 表示「还没准备好」，会稍后重试）
   */
  function watchRenderers(handler) {
    if (typeof handler === 'function') rendererHandlers.add(handler);
    scanComments();

    if (pollTimer) return;
    pollTimer = setInterval(() => {
      pollTicks++;
      const hosts = deepQueryAll(document, 'bili-comments');

      if (!hostReady) {
        // 评论区还没出现 —— 继续等
        scanComments();
        return;
      }

      // 宿主被换掉（SPA 路由切换）→ 重新挂观察器
      let needScan = false;
      for (const host of hosts) {
        if (host.shadowRoot && !watchedRoots.has(host.shadowRoot)) needScan = true;
      }
      if (needScan) scanComments();

      // 兜底扫描（限定在评论区内部）：新评论的按钮最迟 1 秒内出现。
      // 这里**不进重试队列** —— 下一秒还会再扫，没必要为此空转 setTimeout(0)。
      const selector = RENDERERS.join(',');
      for (const host of hosts) {
        if (!host.shadowRoot) continue;
        for (const el of deepQueryAll(host, selector)) notifyRenderer(el);
      }

      // 偶尔全量扫一次，防止评论被挂到意料之外的宿主里
      if (pollTicks % 10 === 0) scanComments();
    }, 1000);
  }

  /** 一条评论是不是楼中楼回复 */
  function isReply(renderer) {
    return renderer?.tagName?.toLowerCase() === REPLY_RENDERER;
  }

  /**
   * 一条评论的操作栏（点赞 / 回复 / 更多 那一行）。
   *
   * 两类评论的 action-buttons 都在**同一个影子树**里
   * （div#body > div#footer > bili-comment-action-buttons-renderer），
   * 所以一句 querySelector 就够，不用逐层进影子树。
   */
  function actionBarOf(renderer) {
    return renderer?.shadowRoot?.querySelector('bili-comment-action-buttons-renderer') || null;
  }

  /** 一条评论对应的「更多」按钮 */
  function moreButtonOf(renderer) {
    const bar = actionBarOf(renderer);
    return bar?.shadowRoot?.querySelector('#more') || null;
  }

  /** 一条评论对应的菜单容器（<bili-comment-menu>） */
  function menuOf(renderer) {
    const more = moreButtonOf(renderer);
    return more?.querySelector('bili-comment-menu') || null;
  }

  /** 由菜单 / 按钮反查它属于哪条评论（根评论或楼中楼回复） */
  function rendererOf(el) {
    return closestAcrossShadow(el, (n) =>
      RENDERERS.includes(n.tagName?.toLowerCase())
    );
  }

  /**
   * 读一条评论的数据。
   *
   * 数据来自主世界桥接（见 comment-bridge.js）；
   * 属性缺失时**当场向主世界要一次**（同步）——
   * 评论是懒加载的，刚出现在页面上的那批往往还没被标注过，
   * 而新加载的评论因为影子树边界更是永远不会被主动标注。
   *
   * @param {Element} renderer
   * @returns {object|null}
   */
  function readComment(renderer) {
    if (!renderer) return null;
    let info = bridge?.readComment(renderer);
    if (!info) {
      bridge?.ensureBridge?.();
      info = bridge?.readComment(renderer);
    }
    return info;
  }

  /**
   * 拼这条评论的分享链接。
   *
   * 用官方那套参数（comment_on / comment_root_id / comment_id）+ #reply 锚点，
   * 点开能直接落到那条评论上。
   *
   * @param {object} comment readComment 的结果
   * @param {string} bvid 当前视频号
   */
  function buildLink(comment, bvid) {
    if (!comment) return '';
    return api?.buildCommentLink?.({
      bvid,
      root: comment.root && comment.root !== '0' ? comment.root : comment.rpid,
      rpid: comment.rpid,
    }) || '';
  }

  window.__BSF_COMMENT_DETECT = {
    RENDERERS,
    deepQueryAll,
    isReply,
    watchRenderers,
    notifyRenderer,
    actionBarOf,
    moreButtonOf,
    menuOf,
    rendererOf,
    readComment,
    buildLink,
  };
})();

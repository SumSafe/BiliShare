/**
 * 评论区数据桥 —— **在页面主世界执行**的那一半。
 *
 * 这个文件不由内容脚本直接加载，而是被内容脚本以
 * `<script src="chrome-extension://<id>/src/content/comment/bridge-main.js">`
 * 的形式注入页面 —— 只有这样它才会跑在**主世界**里，
 * 才读得到 Web Component 挂在元素上的属性。
 *
 * 为什么必须用外部脚本而不是内联：
 *   B 站页面的 CSP 是 `script-src 'self' ...`，**不允许内联脚本**
 *   （实测会报 "Executing inline script violates ... Content Security Policy"）。
 *   而站点允许 `chrome-extension://` 源，所以把桥做成
 *   web-accessible resource 再用 src 引进来，是唯一走得通的路子。
 *
 * ── 干的事 ────────────────────────────────────────────────
 * ① 把评论组件的属性读出来，写成 data 属性（DOM 是两个世界共享的）。
 * ② **按需打标**：隔离世界派发 `bsf:annotate` 事件时，
 *    立刻给那一条评论打标 —— 这是解决「加载更多后失效」的关键（见下）。
 *
 * ── 为什么必须有 ②（推 vs 拉）────────────────────────────
 * 新版评论区的层级是：
 *   bili-comments ─shadow→ #contents ─→ #feed ─→ bili-comment-thread-renderer
 *   ─shadow→ bili-comment-renderer（根评论）
 *   ─shadow→ bili-comment-replies-renderer ─shadow→ bili-comment-reply-renderer（楼中楼）
 *
 * 注意最后两段：**每一层都是独立的影子树**。
 * 而 MutationObserver **不跨影子边界** —— 在 `bili-comments.shadowRoot`
 * 上挂观察器，看不见 `bili-comment-thread-renderer.shadowRoot` 里的东西。
 * 更糟的是 lit 是**异步渲染**的：thread-renderer 刚插进 #feed 时，
 * 它的 shadowRoot 还是空的，观察器那一刻扫不到任何评论；
 * 等 lit 渲染完，节点已经落到影子边界内侧，没人再看它了。
 *
 * 结果就是：**第一屏评论有标记，往后加载的评论全都没有标记** ——
 * 菜单项照插（菜单在同一个渲染器里），但读不到 rpid → 点了没反应。
 *
 * 所以改成「拉」：用的时候才向主世界要数据。
 * 派发事件是**同步**的，主世界在捕获阶段打标，
 * 隔离世界 dispatchEvent 返回时属性已经写好，天然没有竞态。
 */
(() => {
  const KEY = '__BSF_COMMENT_BRIDGE__';
  const S = (window[KEY] = window[KEY] || {
    /** 已经挂过观察器的根节点 */
    roots: new WeakSet(),
    /** 已经扫过的宿主 */
    hosts: new WeakSet(),
    /** 诊断计数 */
    stats: { annotated: 0, requested: 0, missed: 0 },
  });

  /**
   * 两类评论组件。
   *
   * 根评论是 `bili-comment-renderer`，
   * **楼中楼回复是另一个组件** `bili-comment-reply-renderer` ——
   * 只认前者的话楼中楼永远找不到（这正是老版本只能分享第一层的原因）。
   */
  const RENDERER_TAGS = new Set(['bili-comment-renderer', 'bili-comment-reply-renderer']);

  /** 楼中楼回复的标签名 */
  const REPLY_TAG = 'bili-comment-reply-renderer';

  /** 隔离世界请求打标时派发的事件名 */
  const ANNOTATE_EVENT = 'bsf:annotate';

  /** 是不是评论组件 */
  const isRenderer = (el) =>
    !!el && el.nodeType === 1 && RENDERER_TAGS.has(el.tagName.toLowerCase());

  /**
   * 把组件属性写进 data 属性（DOM 共享，两个世界都读得到）。
   *
   * @param {Element} el 评论组件
   * @returns {boolean} 是否成功打标
   */
  const annotate = (el) => {
    if (!isRenderer(el)) return false;
    // 已经打过标
    if (el.getAttribute('data-bsf-rpid')) return true;

    const d = el.data;
    if (!d) return false;

    // 根评论与楼中楼都是同一份 reply 结构；rpid 是数字，rpid_str 是字符串
    const rpid = d.rpid != null ? d.rpid : d.rpid_str;
    if (!rpid) return false;

    const c = d.content || {};
    const m = d.member || {};

    el.setAttribute('data-bsf-rpid', String(rpid));
    el.setAttribute('data-bsf-oid', String(d.oid == null ? '' : d.oid));
    el.setAttribute('data-bsf-root', String(d.root == null ? 0 : d.root));
    el.setAttribute('data-bsf-parent', String(d.parent == null ? 0 : d.parent));
    el.setAttribute('data-bsf-type', String(d.type == null ? 1 : d.type));
    el.setAttribute('data-bsf-text', String(c.message || '').replace(/\s+/g, ' ').trim().slice(0, 500));
    el.setAttribute('data-bsf-img', c.pictures && c.pictures.length ? '1' : '0');
    el.setAttribute('data-bsf-author', String(m.uname || ''));
    el.setAttribute('data-bsf-mid', String(m.mid == null ? '' : m.mid));
    // 根评论还是楼中楼 —— 浮层摆位要用
    el.setAttribute('data-bsf-kind', el.tagName.toLowerCase() === REPLY_TAG ? 'reply' : 'root');

    S.stats.annotated++;
    return true;
  };

  // ------------------------------------------------------------ 按需打标（拉）

  /**
   * 隔离世界派发 `bsf:annotate` → 这里同步给那条评论打标。
   *
   * 两个坑：
   *   ① 必须用 **捕获阶段** —— 事件要从影子树里冒出来，
   *      冒泡阶段在 document 上监听也能收到，但捕获更早、更稳。
   *   ② **不能用 event.target** —— 事件穿出影子树后 target 会被重定向到宿主，
   *      真正被打标的那个节点在 `event.composedPath()[0]`。
   */
  document.addEventListener(
    ANNOTATE_EVENT,
    (e) => {
      const path = typeof e.composedPath === 'function' ? e.composedPath() : null;
      const el = (path && path[0]) || e.target;
      S.stats.requested++;
      if (!annotate(el)) S.stats.missed++;
    },
    true
  );

  // ------------------------------------------------------------ 主动发现（推）

  /**
   * 递归找出 root 下的所有评论组件（含所有嵌套影子树）。
   *
   * @param {Node} root
   * @param {Element[]} acc
   * @returns {Element[]}
   */
  const deepRenderers = (root, acc = []) => {
    if (!root || typeof root.querySelectorAll !== 'function') return acc;
    for (const el of root.querySelectorAll('*')) {
      if (isRenderer(el)) acc.push(el);
      if (el.shadowRoot) deepRenderers(el.shadowRoot, acc);
    }
    return acc;
  };

  /** 已经在扫描队列里的子树根 */
  const pending = new Set();
  let flushScheduled = false;

  /** 合帧处理：一帧内合并所有新增子树 */
  const flush = () => {
    flushScheduled = false;
    const roots = Array.from(pending);
    pending.clear();
    for (const node of roots) {
      if (!node || !node.isConnected) continue;
      // 它自己可能就是一条评论
      annotate(node);
      // 它内部（含嵌套影子树）的评论
      for (const el of deepRenderers(node)) annotate(el);
      // 它的影子树也要盯上 —— 评论本体就在那里面
      if (node.shadowRoot) {
        observeRoot(node.shadowRoot);
        for (const el of deepRenderers(node.shadowRoot)) annotate(el);
      }
    }
  };

  const scheduleFlush = () => {
    if (flushScheduled) return;
    flushScheduled = true;
    /*
     * 用 setTimeout 而不是 requestAnimationFrame ——
     * rAF 在后台标签页 / 未聚焦窗口里会被节流到几乎不触发，
     * 那样观察器收到变更却永远等不到那一帧。
     */
    setTimeout(flush, 0);
  };

  /**
   * 给一个树挂观察器，并**递归挂到它内部的每一层影子树上**。
   *
   * 站点每次加载更多评论，都是往 #feed 里塞新的 thread-renderer，
   * 而评论本体渲染在它自己的影子树里；
   * 楼中楼更是要再往下钻一层（thread-renderer → replies-renderer）。
   * 只盯最外层的话，这些全都看不见。
   *
   * @param {Node} root
   */
  const observeRoot = (root) => {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    if (S.roots.has(root)) return;
    S.roots.add(root);

    const mo = new MutationObserver((records) => {
      for (const r of records) {
        for (const node of r.addedNodes) {
          if (node.nodeType !== 1) continue;
          // 只扫新加进来的子树，不重扫整棵树（评论多的时候差别很大）
          pending.add(node);
        }
      }
      scheduleFlush();
    });
    mo.observe(root, { childList: true, subtree: true });

    // 树里已经存在的影子宿主也要盯上
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) observeRoot(el.shadowRoot);
    }
  };

  /**
   * 站点把评论区挂上来之后，开始盯着。
   *
   * `bili-comments` 可能比脚本晚出现（自定义元素还没升级），
   * 所以这里轮询一小会儿，直到拿到 shadowRoot。
   *
   * 用**一条**重试链（而不是每个 host 各排一条）——
   * 否则 host 多了会排出并行链，白白重复扫描同一片 DOM。
   */
  const HOST_POLL_MS = 250;
  /** 轮询上限（次）。250ms × 120 ≈ 30 秒，足够覆盖慢速加载。 */
  const HOST_POLL_MAX = 120;
  let hostAttempts = 0;

  const watchHosts = () => {
    hostAttempts++;
    const hosts = document.querySelectorAll('bili-comments');
    let pending = false;

    for (const host of hosts) {
      if (S.hosts.has(host)) continue;
      if (!host.shadowRoot) {
        // 自定义元素还没升级出影子树 —— 下一轮再来（此时不记进 hosts）
        pending = true;
        continue;
      }
      S.hosts.add(host);
      observeRoot(host.shadowRoot);
      for (const el of deepRenderers(host.shadowRoot)) annotate(el);
    }

    // 还没就位（或有 host 还没升级）→ 再等一轮
    if ((pending || !hosts.length) && hostAttempts < HOST_POLL_MAX) {
      setTimeout(watchHosts, HOST_POLL_MS);
    }
  };

  watchHosts();

  document.documentElement.setAttribute('data-bsf-comment-bridge', '1');
})();

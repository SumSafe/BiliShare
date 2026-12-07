/**
 * 私信页：把「视频链接」消息渲染成一张视频卡片。
 *
 * 流程：
 *   1. MutationObserver 盯着消息列表（B 站是 Vue 应用，消息到达 / 切换会话都会重绘）；
 *   2. 扫到纯视频链接消息 → 用官方 view 接口把封面 / 标题 / 时长 / UP主 / 播放量查出来
 *      （见 im-detect.js）；
 *   3. 插入卡片，原来的链接消息让位隐藏；
 *   4. 统计结果回报：写进 <html data-bsf-im-diag> 并在控制台打一行。
 *
 * 幂等：同一条消息只处理一次（WeakSet），卡片按 msg-key 登记，
 * Vue 重绘导致元素被替换时会撤掉旧卡片重新插一张，不会出现两张。
 */
(() => {
  const detect = window.__BSF_IM_DETECT;
  const { buildCard } = window.__BSF_IM_CARD;

  /** 隐藏原消息用的类名（样式在 im-style.css） */
  const HIDDEN_CLASS = 'bsf-im-hidden';

  /** 已处理过的链接消息（弱引用：元素被 Vue 重建后自然失效） */
  const processed = new WeakSet();

  /** msg-key → 卡片元素 */
  const cardByKey = new Map();

  let scanning = false;
  let pending = false;
  let timer = null;

  /** 诊断统计（写进 <html data-bsf-im-diag> + 控制台） */
  const stats = {
    scans: 0,
    scanned: 0,
    groups: 0,
    merged: 0,
    failed: 0,
    lastBvid: '',
    lastResult: '尚未扫描',
    lastDetail: '',
    error: '',
  };

  /** 上一次打过的内容，避免无意义的刷屏 */
  let lastLogSig = '';

  function report() {
    // 统计同时写进 <html> 的 data 属性和控制台：
    // 真实环境排查时，开控制台就能看清识别链断在哪一环。
    try {
      document.documentElement.setAttribute('data-bsf-im-diag', JSON.stringify(stats));
    } catch {
      /* 忽略 */
    }

    const sig = JSON.stringify(stats);
    if (sig !== lastLogSig) {
      lastLogSig = sig;
      console.info(
        `[BiliShare] 私信页：消息 ${stats.scanned} 条，识别 ${stats.groups} 条视频链接，已渲染 ${stats.merged} 张卡片`,
        stats
      );
    }
  }

  /**
   * 判断这条消息是不是「我自己发的」。
   *
   * 私信页自己的消息靠右、对方的消息靠左。两种判据互补：
   *   · 消息行上带 IsMe 之类的类名（B 站编译后的类名里稳定含有这个片段）；
   *   · 几何关系：气泡偏右就是自己的。
   */
  function isMine(el) {
    const row = detect.messageRow(el);

    try {
      if (row.closest('[class*="IsMe"], [class*="isMe"], [class*="is-me"]')) return true;
    } catch {
      /* 忽略 */
    }

    try {
      const wrap = detect.bubbleOf(el, row);
      if (getComputedStyle(wrap).flexDirection === 'row-reverse') return true;
    } catch {
      /* 忽略 */
    }

    const bubble = detect.bubbleOf(el, row);
    const r = bubble.getBoundingClientRect();
    const p = row.getBoundingClientRect();
    if (!r.width || !p.width) return false;
    return p.right - r.right < r.left - p.left;
  }

  /**
   * 把一条链接消息换成视频卡片。
   *
   * 「只留卡片」的关键在于**藏的是正文、不是整行**：
   *   私信页的一条消息在视觉上是 _Msg 这一行（头像 + 气泡），
   *   而 data-msg-key 挂的是最内层的 _Msg__Content。
   * 藏掉正文 → 气泡消失、卡片顶上；保留这一行 → 头像与时间分隔还在，
   * 整条消息看起来就像官方发的一张视频卡片。
   *
   * @param {object} group detect.findGroups 的一组
   * @param {object} info  view 接口返回的视频信息
   */
  function mergeGroup(group, info) {
    const linkEl = group.linkEl;
    const row = detect.messageRow(linkEl);
    // 正文节点的父容器 = 气泡容器（_Msg__Main）：卡片插在这里、原正文之前
    const host = linkEl.parentElement;
    if (!row || !host) return;

    // 同一条消息被 Vue 重绘过 → 先撤掉旧卡片
    const old = cardByKey.get(group.key);
    if (old?.isConnected) old.remove();

    // 视频号以接口为准（链接里只有 av 号时，接口会补回 BV 号）
    const bvid = info?.bvid || group.bvid;
    const aid = info?.aid || group.aid;

    const card = buildCard({
      bvid,
      aid,
      // 分享评论时跳到那条评论本身
      link: group.comment ? group.href : '',
      // 评论引用：卡片上方那段灰色引用框
      comment: group.commentInfo || null,
      title: info?.title || '',
      pic: info?.cover || info?.pic || '',
      duration: info?.duration || 0,
      owner: info?.owner || null,
      view: info?.stat?.view || 0,
      like: info?.stat?.like || 0,
      pubdate: info?.pubdate || 0,
    });

    // 自己发的靠右对齐
    if (isMine(linkEl)) card.classList.add('bsf-im-card--right');

    // 点卡片时别让 IM 自己的消息点击逻辑（撤回菜单等）抢走这次点击
    card.addEventListener('click', (e) => e.stopPropagation());

    // 卡片插到气泡容器里、原正文之前
    host.insertBefore(card, linkEl);

    // 两行封顶的文本：引用框与标题。
    // 必须等插入 DOM 之后才能量到真实断行位置（Chrome 130+ 的 line-clamp 只画不裁，绕不过去）。
    const clamp = window.__BSF_CLAMP;
    if (clamp) {
      clamp.clampWhenReady(card.querySelector('.bsf-im-card__quote'), 2);
      clamp.clampWhenReady(card.querySelector('.bsf-im-card__title'), 2);
    }

    // 原链接正文让位（**保留这一行**：头像、时间分隔都还在）
    linkEl.classList.add(HIDDEN_CLASS);

    cardByKey.set(group.key, card);
  }

  /** 扫一遍当前页面 */
  async function scan() {
    if (scanning) {
      pending = true;
      return;
    }
    scanning = true;
    stats.scans++;

    try {
      const messages = detect.collectMessages();
      const groups = detect.findGroups(messages);
      stats.scanned = messages.length;
      stats.groups = groups.length;

      for (const group of groups) {
        if (processed.has(group.linkEl)) continue;

        stats.lastBvid = group.bvid || `av${group.aid}`;

        // 从链接里查视频信息 —— 卡片的内容全部来自这里
        const info = await detect.fetchVideoInfo(group);
        if (!info) {
          // 查不到就不动原消息：宁可留一条普通链接，也不留下一个空卡片
          stats.failed++;
          stats.lastResult = '接口没查到，保留原链接';
          stats.lastDetail = '视频可能已被删除，或接口暂时不可用';
          continue;
        }

        processed.add(group.linkEl);
        stats.lastResult = '已渲染成卡片';
        stats.lastDetail = `标题：${info.title || '（无）'}`;

        // 分享评论的链接：再查一次评论正文，卡片上方那段引用用它
        if (group.comment) {
          const commentInfo = await detect.fetchCommentInfo(group, info.aid);
          if (commentInfo) {
            group.commentInfo = commentInfo;
            stats.lastDetail += ` · 评论：${commentInfo.quote || '（无）'}`;
          } else {
            // 评论查不到也照样渲染视频卡片 —— 链接本身没问题，
            // 只是少了一段引用；宁可少一段，也不要把整条消息丢掉。
            stats.lastDetail += ' · 评论正文没查到';
          }
        }

        mergeGroup(group, info);
        stats.merged++;
      }

      stats.error = '';
    } catch (err) {
      stats.error = String(err && err.message ? err.message : err);
      stats.lastResult = '识别出错';
    } finally {
      scanning = false;
      report();
      if (pending) {
        pending = false;
        schedule();
      }
    }
  }

  /** 合并触发（防抖） */
  function schedule() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      scan();
    }, 150);
  }

  function start() {
    schedule();

    const mo = new MutationObserver(() => {
      schedule();
    });
    mo.observe(document.body, { childList: true, subtree: true });

    // 切换会话是 hash 路由，DOM 换得比较彻底，补一次兜底扫描
    window.addEventListener('hashchange', schedule);
  }

  window.__BSF_IM_WATCH = { start, scan, schedule, mergeGroup, stats };
})();

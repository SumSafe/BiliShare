/**
 * 私信页：识别「视频链接」消息。
 *
 * ── 分享格式（2026-10-29 起）───────────────────────────────────────────
 * 发送端一次分享只发两条普通私信：
 *   1) 视频链接   https://www.bilibili.com/video/BVxxxxxxxxxx
 *   2) 我的评价   （可选）
 *
 * 标题、封面、时长、UP主、播放量**不再随消息发送**，
 * 而是由收端拿到链接后自己调官方接口
 * （`GET /x/web-interface/view`，见 api.js 的 getVideoCard）查出来渲染成卡片。
 *
 * 这样做的收益：
 *   · 消息条数少一半，IM 里不会被刷屏；
 *   · 卡片信息永远以官方接口为准 —— 不会拿到过期的标题、也不会被聊天软件
 *     把封面压缩得看不清；
 *   · 没装扩展的人看到的就是一条普通链接消息，正是 IM 该有的样子。
 *
 * ── 私信页的真实结构（实测自 message.bilibili.com 的前端包 + 真实页面探针）────
 * 每条消息的正文节点带两个稳定的 data 属性：
 *   data-content-type   消息类型：text / picture / share / video / system-notify …
 *   data-msg-key       消息唯一键
 *
 * 消息正文里：
 *   · 文字消息 → 富文本节点渲染成 <span>
 *   · 图片消息 → <img src="…">（官方会按气泡尺寸改写尺寸参数，形如 xxx.jpg@532w_300h_1c.webp）
 *   · 链接消息 → <a href="…">，**可见文字是「网页链接」，不能靠正文取链接**
 *   · 头像     → 也是 <img>（30×30，地址里带 /bfs/face/），取图时必须排除掉
 *
 * ── 识别策略（重要）──────────────────────────────────────────────────────
 * 只认「纯链接消息」：正文里除了链接什么都没有。
 *   · 带图片的（图片消息、官方视频卡片）→ 不碰；
 *   · 链接之外还有别的文字（「你看看这个 https://…」）→ 不碰，
 *     那是一句聊天话，替用户把话删掉是越权；
 *   · 官方自己的卡片类消息（data-content-type 是 share / video / card …）→ 不碰。
 *
 * 识别只看**内容结构**，不依赖 data-content-type 的具体取值 ——
 * 官方改版把类型名改掉时，整组链接照样认得出来。
 */
(() => {
  /** 消息节点选择器：优先带 data-msg-key 的，退而求其次用 data-content-type */
  const MSG_SELECTOR = '[data-msg-key], [data-content-type]';

  /** 视频链接里的 BV 号 */
  const BV_RE = /\/video\/(BV[0-9A-Za-z]+)/;
  /** 视频链接里的 av 号 */
  const AV_RE = /\/video\/av(\d+)/i;
  /**
   * 纯文本里的裸链接。
   *
   * 必须把**整条地址**都吃掉 —— 评论链接的定位参数
   * （comment_on / comment_root_id / comment_id）在 BV 号后面，
   * 只匹配到 BV 号就丢了评论信息。
   */
  const RAW_LINK_RE = /https?:\/\/\S*?bilibili\.com\/video\/BV[0-9A-Za-z]+[^\s]*/;

  /** 头像图片的特征 */
  const AVATAR_RE = /\/bfs\/(face|emote)\//i;
  const AVATAR_SIZE_RE = /@(\d+)w_(\d+)h/;

  /**
   * 官方自己的卡片类消息类型 —— 这些消息自带封面与跳转，
   * 我们渲染的卡片会和它们重复，绝不能当成链接消息处理。
   */
  const OFFICIAL_CARD_TYPES = new Set([
    'share',
    'video',
    'card',
    'article',
    'live',
    'vote',
    'ugc',
    'system-notify',
  ]);

  // ------------------------------------------------------------------ 采集

  /**
   * 收集当前页面上的所有消息（DOM 顺序 = 聊天顺序）。
   *
   * 官方在同一个节点上同时给了两个属性；万一哪天只给一个，
   * 就按「有哪个用哪个」退化 —— 所以**不能**简单地「只取两个都有的」，
   * 否则缺属性的那批消息会整批丢失。
   *
   * 只保留**最内层**的消息节点：万一某个带 data-msg-key 的元素其实是
   * 外层容器，真正的消息体是它里面的子元素，那就取子元素。
   */
  function collectMessages(root = document) {
    const all = Array.from(root.querySelectorAll(MSG_SELECTOR));
    if (!all.length) return [];
    return all.filter((el) => !el.querySelector(MSG_SELECTOR));
  }

  /** 消息类型（小写）；没有该属性时返回空串 */
  function typeOf(el) {
    return (el.getAttribute('data-content-type') || '').toLowerCase();
  }

  /**
   * 找一条消息所在的「消息行」。
   *
   * 私信页的真实层级（实测自官方前端包 + 真实页面探针）：
   *   _MessageList（flex column-reverse）
   *     └ _Msg                 ← 消息行：时间分隔 + wrap（头像 + 气泡）
   *         └ _Msg__Wrap
   *             ├ _Msg__Avatar
   *             └ _Msg__Main
   *                 └ _Msg__Content   ← data-content-type / data-msg-key 在这一层
   *
   * 判据：从消息节点往上走，找到「父节点里含 ≥2 条消息」的那个祖先 —— 它就是消息行。
   *
   * @param {Element} el 带 data-msg-key / data-content-type 的消息节点
   * @returns {Element} 消息行元素（找不到就退回自己）
   */
  function messageRow(el) {
    let cur = el;
    while (cur.parentElement) {
      const p = cur.parentElement;
      // 父节点里有多条消息 → cur 正好是消息列表的一个子项 = 消息行
      if (p.querySelectorAll(MSG_SELECTOR).length >= 2) return cur;
      cur = p;
    }
    return el;
  }

  /**
   * 取消息所在的「气泡外壳」—— 消息行里包着这条消息的那一层（含头像）。
   *
   * @param {Element} el 带 data-msg-key 的消息节点
   * @param {Element} [row] 消息行（不给就自己找）
   * @returns {Element} 外壳元素
   */
  function bubbleOf(el, row) {
    const r = row || messageRow(el);
    let node = el;
    while (node.parentElement && node.parentElement !== r) node = node.parentElement;
    return node.parentElement === r ? node : el;
  }

  /**
   * 取消息正文里的链接。
   *
   * IM 会把 URL 渲染成 <a href>，可见文字统一是「网页链接」，
   * 所以链接只能从 href 里取；正文里的裸链接只作为兜底。
   *
   * @returns {{href:string, bvid:string, aid:number, comment:object|null}|null}
   */
  function findVideoLink(el) {
    for (const a of el.querySelectorAll('a[href]')) {
      const href = a.getAttribute('href') || '';
      const id = parseVideoLink(href);
      if (id) return { href, ...id, comment: parseCommentLink(href) };
    }
    const m = rawText(el).match(RAW_LINK_RE);
    if (m) {
      const id = parseVideoLink(m[0]);
      if (id) return { href: m[0], ...id, comment: parseCommentLink(m[0]) };
    }
    return null;
  }

  /**
   * 链接里有没有评论定位信息。
   *
   * 分享评论时链接长这样：
   *   https://www.bilibili.com/video/BVxxx/?comment_on=1&comment_root_id=123&comment_id=456#reply456
   *
   * @param {string} href
   * @returns {{root:string, rpid:string}|null}
   */
  function parseCommentLink(href) {
    const api = window.__BSF_API;
    if (api?.parseCommentLink) return api.parseCommentLink(href);
    return null;
  }

  /**
   * 从一段地址里解析视频号。
   *
   * @param {string} href
   * @returns {{bvid:string, aid:number}|null}
   */
  function parseVideoLink(href) {
    const s = String(href || '');
    let m = s.match(BV_RE);
    if (m) return { bvid: m[1], aid: 0 };
    m = s.match(AV_RE);
    if (m) return { bvid: '', aid: Number(m[1]) };
    return null;
  }

  /**
   * 判断一个 <img> 是不是头像。
   *
   * 头像的特征：地址在 /bfs/face/ 下、被官方缩成 @30w_30h、或尺寸很小。
   */
  function isAvatarImg(img) {
    const src = img.getAttribute('src') || '';
    if (!src) return true;
    if (AVATAR_RE.test(src)) return true;

    const sized = src.match(AVATAR_SIZE_RE);
    if (sized && Number(sized[1]) <= 64 && Number(sized[2]) <= 64) return true;

    const w = Number(img.getAttribute('width') || 0);
    const h = Number(img.getAttribute('height') || 0);
    if (w && h && w <= 64 && h <= 64) return true;

    return false;
  }

  /**
   * 消息正文里有没有「真正的图片」。
   *
   * 链接里的预览缩略图不算 —— 它是链接的一部分，不影响「这是一条纯链接」的判定。
   * 头像也不算（头像在气泡外面，但保险起见一起排除）。
   */
  function hasBodyImage(el) {
    for (const img of el.querySelectorAll('img')) {
      if (img.closest('a')) continue; // 链接预览图
      if (isAvatarImg(img)) continue; // 头像
      return true;
    }
    return false;
  }

  /**
   * 取消息正文（纯文本）。
   *
   * **拼接所有文本节点**，而不是只取最后一个 ——
   * 标题里带 emoji / 特殊符号时富文本会被拆成多个节点，只取最后一段会漏。
   * 链接里的文字（「网页链接」）要排除，否则正文里会混进这四个字。
   */
  function rawText(el) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const parts = [];
    let node;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent) continue;
      if (parent.closest('a, svg, script, style')) continue;
      const t = (node.nodeValue || '').replace(/\s+/g, ' ').trim();
      if (t) parts.push(t);
    }
    return parts.join(' ').trim();
  }

  /**
   * 正文里「除链接以外」还剩下什么。
   *
   * rawText 已经排除了 <a> 里的文字，但有些客户端会把裸 URL 原样显示成文本，
   * 那就要把 URL 本身也剔掉才算数。
   */
  function textWithoutLink(el) {
    return rawText(el)
      .replace(/https?:\/\/\S+/gi, ' ')
      .replace(/网页链接/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // ------------------------------------------------------------------ 判定

  /**
   * 这条消息是不是「纯视频链接消息」。
   *
   * 判据（全部满足）：
   *   1. 不是官方卡片类消息（自带封面与跳转，我们渲染的会和它重复）；
   *   2. 正文里没有图片（图片消息、官方卡片都靠这条排除）；
   *   3. 正文里有一个 B 站视频链接（BV 或 av）；
   *   4. 除了链接，正文没有别的字。
   */
  function isPureVideoLink(el) {
    const t = typeOf(el);
    if (t && OFFICIAL_CARD_TYPES.has(t)) return false;
    if (hasBodyImage(el)) return false;

    const link = findVideoLink(el);
    if (!link) return false;

    return textWithoutLink(el) === '';
  }

  /**
   * 在消息序列里找出所有「纯视频链接消息」。
   *
   * @returns {Array<{key:string, linkEl:Element, bvid:string, aid:number, href:string, comment:object|null}>}
   */
  function findGroups(messages) {
    const groups = [];

    for (const el of messages) {
      if (!isPureVideoLink(el)) continue;
      const link = findVideoLink(el);
      if (!link) continue;

      groups.push({
        key: el.getAttribute('data-msg-key') || '',
        linkEl: el,
        bvid: link.bvid,
        aid: link.aid,
        href: link.href,
        /** 评论定位信息（普通视频链接没有这一项） */
        comment: link.comment || null,
      });
    }

    return groups;
  }

  // ------------------------------------------------------------------ 反查

  /**
   * bvid → 视频信息（同一个视频只查一次）。
   *
   * 成功的结果永久缓存（视频信息在一次会话里不会变）；
   * 失败只缓存 30 秒 —— 网络抖动不该让这条消息永远变不成卡片。
   */
  const infoCache = new Map();
  const inflight = new Map();
  const FAIL_TTL = 30 * 1000;

  async function fetchVideoInfo(id) {
    const key = id?.bvid ? id.bvid : id?.aid ? `av${id.aid}` : '';
    if (!key) return null;

    const hit = infoCache.get(key);
    if (hit && (hit.ok || Date.now() - hit.at < FAIL_TTL)) {
      return hit.ok ? hit.info : null;
    }
    if (inflight.has(key)) return inflight.get(key);

    const p = (async () => {
      try {
        const api = window.__BSF_API;
        if (!api?.getVideoCard) return null;
        // view 接口本来就允许匿名调用，这里不签名，省一次 nav 往返
        const info = await api.getVideoCard(id, { signed: false });
        infoCache.set(key, { ok: true, info, at: Date.now() });
        return info;
      } catch {
        infoCache.set(key, { ok: false, info: null, at: Date.now() });
        return null;
      } finally {
        inflight.delete(key);
      }
    })();

    inflight.set(key, p);
    return p;
  }

  /**
   * 取评论正文（分享评论的链接才有这一段）。
   *
   * @param {object} group findGroups 的一组
   * @param {number|string} oid 视频 aid（评论接口按 aid 查）
   * @returns {Promise<object|null>} 查不到返回 null
   */
  async function fetchCommentInfo(group, oid) {
    const c = group?.comment;
    if (!c || !oid) return null;
    const api = window.__BSF_API;
    if (!api?.getCommentInfo) return null;
    try {
      return await api.getCommentInfo({ oid, rpid: c.rpid, root: c.root });
    } catch {
      return null;
    }
  }

  window.__BSF_IM_DETECT = {
    collectMessages,
    findGroups,
    fetchVideoInfo,
    fetchCommentInfo,
    messageRow,
    bubbleOf,
  };
})();

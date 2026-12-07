/**
 * B 站官方接口封装。
 *
 * 安全约束：
 *  1. 只访问 *.bilibili.com 官方域名，绝不外接第三方域；
 *  2. 请求在内容脚本中发起 —— B 站 API 的 Access-Control-Allow-Origin 会回显
 *     https://www.bilibili.com 且 Access-Control-Allow-Credentials: true，
 *     因此浏览器会自动携带 SESSDATA / bili_jct Cookie，无需额外权限；
 *  3. 不读取、不外传任何 Cookie 内容（SESSDATA 为 HttpOnly，JS 无法读取）。
 */
(() => {
  const API = 'https://api.bilibili.com';
  const VC_API = 'https://api.vc.bilibili.com';

  /** 跨浏览器扩展 API 适配层（browser.* / chrome.* 统一成 Promise） */
  const EXT = window.__BSF_EXT;

  /** 统一的接口错误 */
  class BiliError extends Error {
    constructor(code, message, url) {
      super(message || `接口返回 code=${code}`);
      this.name = 'BiliError';
      this.code = code;
      this.url = url;
    }
  }

  /**
   * 统一升级为 https：B 站部分接口仍返回 http:// 资源地址，
   * 直接用在 https 页面会被浏览器按「混合内容」拦截。
   */
  function httpsUrl(u) {
    if (!u) return '';
    let s = String(u);
    if (s.startsWith('//')) return 'https:' + s;
    if (s.startsWith('http://')) return s.replace(/^http:\/\//, 'https://');
    return s;
  }

  /**
   * 封面缩略地址。
   *
   * 官方 CDN 支持在图片路径后追加尺寸参数（`@672w_378h_1c.webp`），
   * 卡片只有 260px 宽，拉原图纯属浪费带宽。
   * 已经是带尺寸的地址时先去掉旧参数再重新拼。
   */
  function coverUrl(pic, w = 672, h = 378) {
    if (!pic) return '';
    const base = String(pic).split('@')[0];
    return `${base}@${w}w_${h}h_1c.webp`;
  }

  /**
   * 视频链接里的 BV 号 */
  const BV_RE = /\/video\/(BV[0-9A-Za-z]+)/;
  /** 视频链接里的 av 号 */
  const AV_RE = /\/video\/av(\d+)/i;

  /**
   * 评论链接的参数名。
   *
   * 官方分享一条评论时给出的地址形如：
   *   https://www.bilibili.com/video/BVxxxxxxxxxx/?comment_on=1&comment_root_id=123456&comment_id=789012
   * 末尾还可能跟着 #reply789012（老评论区的锚点定位）。
   * 三套参数都留着，兼容官方历史格式与第三方脚本的格式。
   */
  const COMMENT_PARAMS = {
    on: 'comment_on',
    root: 'comment_root_id',
    id: 'comment_id',
    secondary: 'comment_secondary_id',
  };

  /**
   * 从链接里解析评论定位信息。
   *
   * @param {string} href
   * @returns {{root:string, rpid:string}|null} 没有评论参数时返回 null
   */
  function parseCommentLink(href) {
    const s = String(href || '');
    if (!s) return null;

    let root = '';
    let rpid = '';

    try {
      const u = new URL(s, 'https://www.bilibili.com');
      root = u.searchParams.get(COMMENT_PARAMS.root) || '';
      rpid =
        u.searchParams.get(COMMENT_PARAMS.id) ||
        u.searchParams.get(COMMENT_PARAMS.secondary) ||
        '';
      // 锚点兜底：#reply123456
      if (!rpid) {
        const m = u.hash.match(/reply(\d+)/);
        if (m) rpid = m[1];
      }
    } catch {
      /* 非法链接，按无评论处理 */
    }

    if (!rpid) return null;
    // 根评论没有单独的 root —— 它自己就是根
    return { root: root || rpid, rpid };
  }

  /**
   * 拼一条评论的分享链接。
   *
   * 用官方的参数形式（comment_on / comment_root_id / comment_id），
   * 同时保留 #reply 锚点 —— 新旧两代评论区都认这套定位方式，
   * 点开链接能直接落到那条评论上。
   *
   * @param {object} o
   * @param {string} o.bvid 视频号
   * @param {string|number} o.root 根评论 id
   * @param {string|number} o.rpid 评论 id
   */
  function buildCommentLink({ bvid, root, rpid }) {
    const vid = String(bvid || '').trim();
    const id = String(rpid || '').trim();
    if (!vid || !id) return '';
    const rootId = String(root || id).trim() || id;
    return (
      `https://www.bilibili.com/video/${vid}/` +
      `?${COMMENT_PARAMS.on}=1&${COMMENT_PARAMS.root}=${rootId}&${COMMENT_PARAMS.id}=${id}` +
      `#reply${id}`
    );
  }

  /**
   * 从链接 / 文本里提取视频号。
   *
   * 分享与卡片渲染都以「链接」为唯一入口，
   * 所以这里既认完整 URL，也认裸 BV / av 号。
   *
   * @param {string} input
   * @returns {{bvid:string, aid:number}}
   */
  function extractVideoId(input) {
    const s = String(input || '');
    let m = s.match(BV_RE) || s.match(/(?:^|[^0-9A-Za-z])(BV[0-9A-Za-z]{10})(?![0-9A-Za-z])/);
    if (m) return { bvid: m[1], aid: 0 };
    m = s.match(AV_RE) || s.match(/(?:^|[^0-9A-Za-z])av(\d+)(?![0-9A-Za-z])/i);
    if (m) return { bvid: '', aid: Number(m[1]) };
    return { bvid: '', aid: 0 };
  }

  // ---------------------------------------------------------------- WBI 密钥

  let mixinKeyCache = { key: '', at: 0 };
  const MIXIN_TTL = 60 * 60 * 1000; // 密钥每日更替，缓存 1 小时足够

  /**
   * 读取 bili_jct（CSRF）。
   *
   * 该 Cookie 非 HttpOnly，内容脚本在 B 站页面里可以直接读到，
   * 因此不需要申请 cookies 权限（1.0.0 已按最小权限原则移除）。
   */
  async function getCsrf() {
    const m = document.cookie.match(/(?:^|;\s*)bili_jct=([^;]+)/);
    return m ? decodeURIComponent(m[1]) : '';
  }

  async function getMixinKey(force = false) {
    if (!force && mixinKeyCache.key && Date.now() - mixinKeyCache.at < MIXIN_TTL) {
      return mixinKeyCache.key;
    }
    const res = await fetch(`${API}/x/web-interface/nav`, {
      credentials: 'include',
      headers: { Accept: 'application/json' },
    });
    const json = await res.json();
    const img = json?.data?.wbi_img;
    const key = window.__BSF_WBI.getMixinKey(img?.img_url, img?.sub_url);
    if (key) mixinKeyCache = { key, at: Date.now() };
    return key;
  }

  // ---------------------------------------------------------------- 请求封装

  /**
   * 发起请求。
   * @param {string} url 完整 URL
   * @param {object} opts
   * @param {'GET'|'POST'} [opts.method]
   * @param {object} [opts.params] query 参数
   * @param {object} [opts.body] POST body（表单编码）
   * @param {object} [opts.json] POST body（JSON 编码）
   * @param {boolean} [opts.wbi] 是否附加 WBI 签名
   * @param {boolean} [opts.csrfInQuery] csrf 放 query（polymer 新式接口）
   */
  async function request(url, opts = {}) {
    const { method = 'GET', params = {}, body, json, wbi = false, csrfInQuery = false } = opts;

    let query = { ...params };
    let csrf = '';

    if (csrfInQuery) {
      csrf = await getCsrf();
      if (csrf) query.csrf = csrf;
    }

    if (wbi) {
      const mixinKey = await getMixinKey();
      if (mixinKey) {
        const { signed } = window.__BSF_WBI.encWbi(query, mixinKey);
        query = signed;
      }
    }

    const target = new URL(url);
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null) continue;
      target.searchParams.set(k, String(v));
    }

    const init = { method, credentials: 'include', headers: { Accept: 'application/json' } };

    if (json !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(json);
    } else if (body !== undefined) {
      init.headers['Content-Type'] = 'application/x-www-form-urlencoded';
      const form = new URLSearchParams();
      for (const [k, v] of Object.entries(body)) form.append(k, String(v));
      if (!csrfInQuery) {
        csrf = await getCsrf();
        if (csrf) {
          form.append('csrf', csrf);
          form.append('csrf_token', csrf);
        }
      }
      init.body = form.toString();
    }

    // 首选内容脚本直连；被 CORS 拦截时降级到后台 Service Worker 代理
    let res;
    let data;
    try {
      res = await fetch(target.toString(), init);
    } catch (e) {
      const proxied = await fetchViaBackground(target.toString(), init);
      if (!proxied) {
        throw new BiliError(-1, `网络请求失败：${e.message}`, target.toString());
      }
      data = proxied;
    }

    if (!data) {
      try {
        data = await res.json();
      } catch (e) {
        // 响应不是 JSON（例如被登录页或风控页替换）—— 尝试后台代理再试一次
        const proxied = await fetchViaBackground(target.toString(), init);
        if (!proxied) {
          throw new BiliError(-1, `接口返回非 JSON（HTTP ${res.status}）`, target.toString());
        }
        data = proxied;
      }
    }

    if (data.code !== 0) {
      throw new BiliError(data.code, data.message || '接口错误', target.toString());
    }
    return data.data;
  }

  /**
   * 通过后台 Service Worker 代理转发请求。
   *
   * 何时使用：内容脚本直连 api.bilibili.com 被 CORS 拦截时。
   * 后台发起的请求同样携带 B 站 Cookie，且后台只允许转发
   * *.bilibili.com 域下的白名单接口，不会变成开放代理。
   *
   * @returns {Promise<object|null>} 解析后的 JSON；失败返回 null
   */
  async function fetchViaBackground(url, init) {
    try {
      const res = await EXT.runtime.sendMessage({
        type: 'bsf-fetch',
        url,
        method: init.method,
        headers: init.headers,
        body: init.body ?? null,
      });
      if (!res?.ok) return null;
      const json = JSON.parse(res.text);
      return json && typeof json === 'object' ? json : null;
    } catch {
      return null;
    }
  }

  // ---------------------------------------------------------------- 业务接口

  /** 当前登录用户信息（含 wbi 密钥） */
  async function getNav() {
    const url = `${API}/x/web-interface/nav`;
    let json;
    try {
      const res = await fetch(url, {
        credentials: 'include',
        headers: { Accept: 'application/json' },
      });
      json = await res.json();
    } catch (e) {
      json = await fetchViaBackground(url, { method: 'GET', headers: { Accept: 'application/json' } });
      if (!json) throw new BiliError(-1, `网络请求失败：${e.message}`, url);
    }

    const img = json?.data?.wbi_img;
    const key = window.__BSF_WBI.getMixinKey(img?.img_url, img?.sub_url);
    if (key) mixinKeyCache = { key, at: Date.now() };
    return {
      isLogin: !!json?.data?.isLogin,
      mid: json?.data?.mid ?? 0,
    };
  }

  /**
   * view 接口返回 → 归一化后的视频信息。
   *
   * 字段只多不少：卡片需要的封面 / 标题 / 时长 / UP主 / 播放量都在这里，
   * 发送端与收端共用同一份结构。
   */
  function normalizeVideo(data) {
    const pic = httpsUrl(data.pic);
    return {
      aid: data.aid,
      bvid: data.bvid,
      title: data.title,
      /** 封面原图 */
      pic,
      /** 卡片用的缩略图（省流量） */
      cover: coverUrl(pic),
      owner: {
        mid: data.owner?.mid,
        name: data.owner?.name,
        face: httpsUrl(data.owner?.face),
      },
      duration: data.duration,
      /** 发布时间（秒级时间戳） */
      pubdate: data.pubdate || 0,
      stat: {
        view: data.stat?.view ?? 0,
        like: data.stat?.like ?? 0,
      },
    };
  }

  /**
   * 视频信息（aid / 标题 / 封面 / UP 主 / 分辨率 / 播放量）
   *
   * @param {string} bvid
   * @param {object} [opts]
   * @param {boolean} [opts.signed=true] 是否走 WBI 签名。
   *   view 接口本身允许匿名调用，私信页批量反查视频时关掉签名可以省一次 nav 往返。
   */
  async function getVideo(bvid, { signed = true } = {}) {
    const data = await request(`${API}/x/web-interface/view`, {
      params: { bvid },
      wbi: signed,
    });
    return normalizeVideo(data);
  }

  /**
   * 视频卡片数据 —— 「从链接查卡片」的统一入口。
   *
   * 收端（私信页）拿到一条视频链接后调用它，一次性把
   * **封面 / 标题 / 时长 / UP主 / 播放量** 补齐，用来渲染卡片。
   *
   * @param {string|{bvid?:string,aid?:number}} id 链接、BV 号或 av 号
   * @param {object} [opts]
   * @param {boolean} [opts.signed=false] 是否走 WBI 签名（匿名调用时不必签）
   */
  async function getVideoCard(id, { signed = false } = {}) {
    const parsed = typeof id === 'object' && id !== null ? id : extractVideoId(id);
    const bvid = parsed.bvid || '';
    const aid = Number(parsed.aid) || 0;
    if (!bvid && !aid) {
      throw new BiliError(-400, '链接里没有可识别的视频号', String(id));
    }
    const params = bvid ? { bvid } : { aid };
    const data = await request(`${API}/x/web-interface/view`, {
      params,
      wbi: signed,
    });
    return normalizeVideo(data);
  }

  // ---------------------------------------------------------------- 评论

  /** 评论正文缓存：同一条评论只查一次 */
  const commentCache = new Map();
  /** 查失败只缓存 30 秒 —— 网络抖动恢复后还能补上 */
  const COMMENT_FAIL_TTL = 30 * 1000;

  /**
   * 拉一页评论（按 rpid 定位）。
   *
   * 用的是官方站点自己用的 `x/v2/reply/main`：
   *   带 seek_rpid 时，返回的列表里会包含那一条评论（实测命中）。
   *   接口需要浏览器的 Cookie（buvid 等风控参数），
   *   内容脚本直连时浏览器会自动带上。
   */
  async function fetchReplyPage(oid, seekRpid) {
    const params = { oid, type: 1, mode: 3 };
    if (seekRpid) params.seek_rpid = seekRpid;
    return request(`${API}/x/v2/reply/main`, { params });
  }

  /**
   * 在接口返回里找出目标评论。
   *
   * 一级评论在 data.replies 里；二级评论挂在对应一级评论的 replies 里。
   */
  function pickReply(data, rpid) {
    const target = String(rpid || '');
    if (!target) return null;
    const list = data?.replies || [];
    for (const r of list) {
      if (String(r.rpid) === target) return r;
      for (const sub of r.replies || []) {
        if (String(sub.rpid) === target) return sub;
      }
    }
    return null;
  }

  /**
   * 评论正文 → 卡片/引用块用的结构。
   *
   * 官方接口里带图片的评论，正文里会留一个图片占位，
   * 同时 pictures 数组里有图 —— 两种信号都算「这条评论有图」。
   */
  function normalizeComment(reply) {
    const content = reply?.content || {};
    const message = String(content.message || '').replace(/\s+/g, ' ').trim();
    const pictures = Array.isArray(content.pictures) ? content.pictures : [];
    const hasImage = pictures.length > 0 || /\[图片\]|\[分享图片\]/.test(message);

    return {
      rpid: String(reply?.rpid || ''),
      oid: String(reply?.oid || ''),
      /** 根评论 id（子回复时指向它） */
      root: String(reply?.root || 0),
      /** 评论正文 */
      text: message,
      /** 有没有配图 */
      hasImage,
      author: {
        mid: String(reply?.member?.mid || ''),
        name: String(reply?.member?.uname || ''),
        face: httpsUrl(reply?.member?.avatar || reply?.member?.face || ''),
      },
      /** 引用块里显示的文本：图片用 [分享图片] 占位 */
      quote: buildQuoteText(message, hasImage),
    };
  }

  /**
   * 引用文本：评论里有图就用 [分享图片] 代替图片本身。
   *
   * @param {string} message 评论正文
   * @param {boolean} hasImage 是否带图
   */
  function buildQuoteText(message, hasImage) {
    const text = String(message || '').replace(/\[图片\]/g, '').trim();
    if (!hasImage) return text;
    return text ? `${text} [分享图片]` : '[分享图片]';
  }

  /**
   * 取一条评论的正文（分享评论时由收端调用）。
   *
   * 三级兜底：
   *   ① 按 rpid 直接定位（评论还在热评列表里时最准）；
   *   ② 按根评论定位（子回复只挂在根评论下面时用）；
   *   ③ detail 接口（老接口，现在常常返回空，但留着不亏）。
   *
   * @param {object} o
   * @param {string|number} o.oid 视频 aid
   * @param {string|number} o.rpid 评论 id
   * @param {string|number} [o.root] 根评论 id
   * @returns {Promise<object|null>} 查不到返回 null
   */
  async function getCommentInfo({ oid, rpid, root }) {
    const id = String(rpid || '').trim();
    const vid = String(oid || '').trim();
    if (!id || !vid) return null;

    const key = `${vid}:${id}`;
    const hit = commentCache.get(key);
    if (hit && (hit.ok || Date.now() - hit.at < COMMENT_FAIL_TTL)) {
      return hit.ok ? hit.info : null;
    }

    const rootId = String(root || id).trim() || id;
    let reply = null;

    try {
      reply = pickReply(await fetchReplyPage(vid, id), id);
    } catch {
      /* 换下一种方式 */
    }

    if (!reply && rootId !== id) {
      try {
        reply = pickReply(await fetchReplyPage(vid, rootId), id);
      } catch {
        /* 换下一种方式 */
      }
    }

    if (!reply) {
      try {
        const data = await request(`${API}/x/v2/reply/detail`, {
          params: { oid: vid, type: 1, root: rootId },
        });
        reply =
          pickReply(data, id) ||
          (data?.reply && String(data.reply.rpid) === id ? data.reply : null);
      } catch {
        /* 没有就算了 */
      }
    }

    if (!reply) {
      commentCache.set(key, { ok: false, info: null, at: Date.now() });
      return null;
    }

    const info = normalizeComment(reply);
    commentCache.set(key, { ok: true, info, at: Date.now() });
    return info;
  }

  /**
   * 关注列表（自己可见全部页数）。
   * order_type=attention 表示「最常访问」排序 —— 与抖音「常用好友优先」一致。
   */  async function getFollowings(mid, { pn = 1, ps = 50, orderType = 'attention' } = {}) {
    const data = await request(`${API}/x/relation/followings`, {
      params: { vmid: mid, pn, ps, order_type: orderType },
      wbi: true,
    });
    return {
      list: data.list || [],
      total: data.total ?? 0,
    };
  }

  /** 在关注列表中搜索 */
  async function searchFollowings(mid, name) {
    const data = await request(`${API}/x/relation/followings/search`, {
      params: { vmid: mid, name, ps: 50, pn: 1 },
      wbi: true,
    });
    return data.list || [];
  }

  /** 批量用户卡片（昵称 / 头像），最多 50 个 mid */
  async function getUserCards(uids) {
    if (!uids.length) return {};
    const data = await request(`${API}/x/polymer/pc-electron/v1/user/cards`, {
      params: { uids: uids.slice(0, 50).join(',') },
      wbi: true,
    });
    return data || {};
  }

  /** 生成设备 ID：一次分享的多条消息共用同一个 */
  function newDevId() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) {
      return crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
    });
  }

  /** 私信接口的节流：连续多条之间留一点间隔，避免被判定成刷屏 */
  const IM_STEP_DELAY = 320;

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  /**
   * 发一条私信（官方 IM 接口 web_im/v1/web_im/send_msg）。
   *
   * @param {object} o
   * @param {number} o.senderUid
   * @param {number} o.receiverId
   * @param {string} o.devId
   * @param {1|2} o.msgType 消息类型：1=文字（本扩展只发文字）、2=图片（预留）
   * @param {object} o.content 文字 {content} / 图片 {url,width,height,...}
   * @param {number} o.timestamp 秒级时间戳
   */
  async function sendOneIM({ senderUid, receiverId, devId, msgType, content, timestamp }) {
    const body = {
      'msg[sender_uid]': senderUid,
      'msg[receiver_id]': receiverId,
      'msg[receiver_type]': 1,
      'msg[msg_status]': 0,
      'msg[dev_id]': devId,
      'msg[timestamp]': timestamp,
      'msg[new_face_version]': 1,
      'msg[msg_type]': msgType,
      'msg[content]': JSON.stringify(content),
      build: 0,
      mobi_app: 'web',
    };

    return request(`${VC_API}/web_im/v1/web_im/send_msg`, {
      method: 'POST',
      params: {
        w_sender_uid: senderUid,
        w_receiver_id: receiverId,
        w_dev_id: devId,
      },
      body,
      wbi: true,
    });
  }

  /**
   * 发送一次视频分享。
   *
   * 分享内容只有两样：**一条视频链接** + **（可选）一句评价**。
   *
   * 为什么不再把标题 / 封面也发过去：
   *   卡片信息（封面、标题、时长、UP主、播放量）全部由**收端**拿到链接后
   *   自己调官方 `view` 接口查出来渲染 —— 信息以官方接口为准，
   *   不会出现「发出去的是旧标题」「封面被聊天软件压缩得看不清」。
   *   顺带的好处是消息条数少一半，IM 里不会被刷屏；
   *   没装扩展的人看到的就是一条普通的链接消息，正是 IM 该有的样子。
   *
   * 分享评论时传的是**评论链接**（带 comment_on / comment_root_id / comment_id），
   * 收端照样认得出来 —— 只是多渲染一段评论引用。
   *
   * @param {object} o
   * @param {number} o.senderUid 自己 mid
   * @param {number} o.receiverId 对方 mid
   * @param {string} [o.bvid] 视频号（BV）；没有 link 时用它拼地址
   * @param {string} [o.link] 完整链接（分享评论时用这个）
   * @param {string} [o.comment] 评价文本
   * @returns {Promise<{ok:boolean, sent:string[]}>} sent 里是实际发出的步骤
   */
  async function sendShareMessage({ senderUid, receiverId, bvid, link, comment }) {
    const url =
      String(link || '').trim() ||
      (bvid ? `https://www.bilibili.com/video/${String(bvid).trim()}` : '');
    if (!url) {
      throw new BiliError(-400, '没有识别出要分享的内容，无法分享', '');
    }

    const devId = newDevId();
    const commentText = (comment || '').trim();

    /** 已发出的步骤 */
    const sent = [];

    // 时间戳必须严格递增 —— 同秒的多条消息在部分客户端里排序会乱
    let ts = Math.floor(Date.now() / 1000);
    const nextTs = () => {
      ts = Math.max(Math.floor(Date.now() / 1000), ts + 1);
      return ts;
    };

    // ---- 1) 视频链接
    await sendOneIM({
      senderUid,
      receiverId,
      devId,
      msgType: 1,
      content: { content: url },
      timestamp: nextTs(),
    });
    sent.push('link');

    // ---- 2) 评价（可选）
    if (commentText) {
      await sleep(IM_STEP_DELAY);
      await sendOneIM({
        senderUid,
        receiverId,
        devId,
        msgType: 1,
        content: { content: commentText },
        timestamp: nextTs(),
      });
      sent.push('comment');
    }

    return { ok: true, sent };
  }

  /**
   * 转发视频到动态（附带评价）。
   *
   * 网页端「转发」按钮走的正是该接口：
   *   scene=5 表示「转发资源(视频)」，视频通过 web_repost_src.revs_id 引用
   *   （dyn_type=8 即 DYNAMIC_TYPE_AV），评论写入 content.contents[].raw_text。
   * csrf 走 URL 参数。
   */
  async function repostDynamic({ aid, comment }) {
    const uploadId = `0_${Math.floor(Date.now() / 1000)}_${Math.floor(Math.random() * 10000)}`;
    const contents = comment
      ? { contents: [{ raw_text: comment, type: 1, biz_id: '' }] }
      : { contents: [] };

    const body = {
      dyn_req: {
        content: contents,
        scene: 5,
        upload_id: uploadId,
        meta: { app_meta: { from: 'create.dynamic.web', mobi_app: 'web' } },
        option: {
          up_choose_comment: 1,
          close_comment: 0,
          aigc: 2,
          private_pub: 0,
          timer_pub_time: 0,
        },
        pics: null,
        attach_card: null,
        topic: null,
      },
      web_repost_src: {
        dyn_id_str: null,
        revs_id: { dyn_type: 8, rid: aid },
      },
    };

    return request(`${API}/x/dynamic/feed/create/dyn`, {
      method: 'POST',
      params: { platform: 'web' },
      json: body,
      csrfInQuery: true,
    });
  }

  window.__BSF_API = {
    httpsUrl,
    getNav,
    getVideo,
    getVideoCard,
    parseCommentLink,
    buildCommentLink,
    buildQuoteText,
    getCommentInfo,
    getFollowings,
    searchFollowings,
    getUserCards,
    sendShareMessage,
    repostDynamic,
  };
})();

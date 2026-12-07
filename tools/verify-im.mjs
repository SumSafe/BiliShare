/**
 * 私信页验证：把「视频链接」消息渲染成视频卡片。
 *
 * 这一套不打桩登录态，而是**搭一个仿真私信页**：
 * 用真实的 message.bilibili.com 地址 + 拦截主文档，
 * 页面结构**照抄官方真实 DOM**（实测自 message.bilibili.com 的前端包 +
 * 真实页面探针；探针脚本属一次性调试产物，未随仓库保留）：
 *
 *   _MessageList（flex column-reverse）
 *     └ _Msg                    ← 消息行：头像 + 气泡
 *         └ _Msg__Wrap（flex）
 *             ├ _Msg__Avatar    ← 头像（也是 <img>，取图时必须排除）
 *             └ _Msg__Main
 *                 └ _Msg__Content  ← data-content-type / data-msg-key 在这一层
 *
 * ⚠️ 结构必须和真实页面一致，断言才算数 ——
 * data-msg-key 挂在最内层的 _Msg__Content 上，
 * 卡片要插在 _Msg__Main 里、藏掉的是 _Msg__Content。
 *
 * 断言覆盖：
 *   · 纯链接消息 → 卡片（封面 / 标题 / 时长 / UP主 / 播放量全部来自官方接口）；
 *   · 原链接消息**正文**隐藏，但**整行保留**（头像还在，像官方发的一张卡）；
 *   · 评价消息**不受影响**；
 *   · 点卡片能跳到视频页（新标签页）；
 *   · 自己发的消息卡片靠右；
 *   · **不误伤**：链接之外还有别的文字、带图的消息、非 BV 链接、官方自己的卡片；
 *   · **抗环境**：av 号链接、链接里带预览缩略图、接口查不到时保留原消息。
 *
 * 全程不触碰真实账号，也不发送真实消息。
 */
import { launchWithExtension } from './loader.mjs';

const ctx = await launchWithExtension('.pwim');
const page = await ctx.newPage();
const errs = [];

page.on('pageerror', (e) => {
  const text = String(e.stack || e);
  if (/Failed to load resource/.test(text)) return;
  errs.push(text.slice(0, 600));
});

// ------------------------------------------------------------ 打桩数据

const BVID = 'BV1GJ411x7h7';
const PIC_HASH = '5242750857121e05146d5d5b13a47a2a6dd36e98';
const AV_BVID = 'BV1av411c7mZ';
const AV_AID = 114514;
const EMOJI_BVID = 'BV1emo411c7m';
const OFFICIAL_BVID = 'BV1off411c7m';
const GONE_BVID = 'BV1gon411c7m';

const mkVideo = (over = {}) => ({
  code: 0,
  message: '0',
  data: {
    aid: 524275085,
    bvid: BVID,
    title: '【官方 MV】Never Gonna Give You Up',
    pic: `http://i1.hdslb.com/bfs/archive/${PIC_HASH}.jpg`,
    duration: 213,
    pubdate: 1600000000,
    dimension: { width: 1920, height: 1080, rotate: 0 },
    stat: { view: 107794567, danmaku: 3000, like: 200000 },
    owner: {
      mid: 2,
      name: '索尼音乐中国',
      face: 'https://i2.hdslb.com/bfs/face/6bc95d0670863d36bf9167a37b825c39ce258506.jpg',
    },
    ...over,
  },
});

const VIDEO_INFO = {
  [BVID]: mkVideo(),
  [AV_BVID]: mkVideo({
    aid: AV_AID,
    bvid: AV_BVID,
    title: 'av 号的视频',
    pic: 'http://i0.hdslb.com/bfs/archive/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg',
    duration: 61,
    stat: { view: 888, danmaku: 8, like: 88 },
    owner: { mid: 3, name: '路人甲', face: 'https://i0.hdslb.com/bfs/face/other.jpg' },
  }),
  [EMOJI_BVID]: mkVideo({
    aid: 888888,
    bvid: EMOJI_BVID,
    title: '【4K】神曲⭐现场版',
    pic: 'http://i0.hdslb.com/bfs/archive/eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee.jpg',
    duration: 125,
    stat: { view: 23456, danmaku: 100, like: 2000 },
    owner: { mid: 4, name: '现场版君', face: 'https://i0.hdslb.com/bfs/face/emoji.jpg' },
  }),
  [OFFICIAL_BVID]: mkVideo({
    aid: 555555,
    bvid: OFFICIAL_BVID,
    title: '官方自己发的卡片',
    pic: 'http://i0.hdslb.com/bfs/archive/2222222222222222222222222222222222222222.jpg',
    duration: 30,
    stat: { view: 5, danmaku: 1, like: 1 },
    owner: { mid: 7, name: '官方君', face: 'https://i0.hdslb.com/bfs/face/official.jpg' },
  }),
  // 这个视频「查不到」 —— 用来验证接口失败时保留原消息
  [GONE_BVID]: { code: -404, message: '啥都木有', data: null },
};

const FACE = 'https://i0.hdslb.com/bfs/face/friend.jpg@30w_30h';
const COVER = `https://i1.hdslb.com/bfs/archive/${PIC_HASH}.jpg@666w_375h_1c.webp`;

/**
 * 一条消息 —— 照抄官方真实结构：
 *   行 → wrap（头像 + 主体）→ 气泡容器 → 正文节点（data-* 在这一层）
 *
 * @param {string} key 消息键
 * @param {string|null} type data-content-type（null = 模拟官方改版后没有这个属性）
 * @param {string} inner 正文
 * @param {boolean} mine 是我自己发的
 */
const row = (key, type, inner, mine = false) => `
  <div class="msg-row${mine ? ' msg-IsMe' : ''}" data-row="${key}">
    <div class="msg-wrap">
      <div class="msg-avatar"><img class="avatar" src="${FACE}" /></div>
      <div class="msg-main">
        <div class="msg-content"${type ? ` data-content-type="${type}"` : ''} data-msg-key="${key}">${inner}</div>
      </div>
    </div>
  </div>`;

const textBubble = (s) => `<div class="msg-bubble"><span>${s}</span></div>`;
const picBubble = (src) =>
  `<div class="msg-picture" style="width:266px;height:150px"><img src="${src}" /></div>`;
/** 官方把链接渲染成 <a>，可见文字统一是「网页链接」 */
const linkBubble = (bvid) =>
  `<div class="msg-bubble"><a target="_blank" href="https://www.bilibili.com/video/${bvid}?spm_id_from=333.1007">网页链接</a></div>`;
/** av 号链接 */
const avLinkBubble = () =>
  `<div class="msg-bubble"><a target="_blank" href="https://www.bilibili.com/video/av${AV_AID}">网页链接</a></div>`;
/** 链接里带预览缩略图（缩略图在 <a> 内部） */
const previewLinkBubble = (bvid) =>
  `<div class="msg-bubble"><a target="_blank" href="https://www.bilibili.com/video/${bvid}"><img class="link-preview" src="https://i0.hdslb.com/bfs/archive/preview.jpg" />网页链接</a></div>`;
/** 链接之外还有别的文字 —— 是一句聊天话，不该被替成卡片 */
const mixedLinkBubble = (bvid) =>
  `<div class="msg-bubble"><span>你看看这个</span><a target="_blank" href="https://www.bilibili.com/video/${bvid}">网页链接</a></div>`;
/** 官方自己的视频分享卡片（msg_type=7）：有链接也有封面图 */
const officialCard = (bvid) => `
  <div class="msg-card">
    <img class="card-cover" src="https://i0.hdslb.com/bfs/archive/2222222222222222222222222222222222222222.jpg@320w_180h.webp" />
    <a target="_blank" href="https://www.bilibili.com/video/${bvid}">官方自己发的卡片</a>
  </div>`;

// ------------------------------------------------------------ 分享评论

/** 一条评论的 id */
const CM_RPID = 3760801399;
const CM_ROOT = 3760801399;
/** 带图评论的 id */
const CM_PIC_RPID = 4065967309;

/** 评论链接（官方那套参数 + #reply 锚点） */
const commentLinkBubble = (rpid, root) =>
  `<div class="msg-bubble"><a target="_blank" href="https://www.bilibili.com/video/${BVID}/?comment_on=1&comment_root_id=${root}&comment_id=${rpid}#reply${rpid}">网页链接</a></div>`;

/** 评论接口返回的评论（按 seek_rpid 命中） */
const REPLIES = {
  [CM_RPID]: {
    rpid: CM_RPID,
    oid: 524275085,
    type: 1,
    root: 0,
    parent: 0,
    content: {
      message:
        '这条评论说得太好了，Mark！这是一条很长很长的评论，长到一行根本放不下，正好可以验证引用框最多只显示两行，超出的部分会被省略号截断。',
    },
    member: { mid: 320773657, uname: '老咸鱼A' },
  },
  [CM_PIC_RPID]: {
    rpid: CM_PIC_RPID,
    oid: 524275085,
    type: 1,
    root: CM_ROOT,
    parent: CM_ROOT,
    content: {
      message: '看图',
      pictures: [{ img_src: 'https://i0.hdslb.com/bfs/archive/pic.jpg', img_width: 100, img_height: 100 }],
    },
    member: { mid: 495970426, uname: '带图君' },
  },
};

const FAKE_HTML = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>消息中心</title>
<style>
  body { margin:0; font-family: "Microsoft YaHei", sans-serif; background:#f6f7f8; }
  .message-list { width: 720px; margin: 0 auto; padding: 16px; display:flex; flex-direction:column-reverse; }
  .msg-row { width: 100%; padding: 0 16px 16px; }
  .msg-wrap { display:flex; gap:8px; align-items:flex-start; }
  .msg-IsMe .msg-wrap { flex-direction: row-reverse; }
  .msg-avatar .avatar { width:30px; height:30px; border-radius:50%; flex:none; }
  .msg-main { flex:1; min-width:0; }
  .msg-content { display:flex; }
  .msg-bubble { background:#fff; border-radius:6px; padding:6px 10px; display:inline-block; }
  .msg-picture img { width:266px; height:150px; object-fit:cover; display:block; }
  .link-preview { width:60px; height:34px; object-fit:cover; vertical-align:middle; }
  .msg-card { background:#fff; border-radius:6px; padding:8px; display:inline-block; }
  .card-cover { width:160px; height:90px; object-fit:cover; display:block; }
</style></head>
<body>
<div id="message-pc-app">
  <div class="message-list" id="list">
    <!-- ① 标准：一条纯链接消息 -->
    ${row('1001', 'text', linkBubble(BVID))}
    ${row('1002', 'text', textBubble('这条视频不错，强烈推荐！'))}

    <!-- ② 我自己发的 -->
    ${row('2001', 'text', linkBubble(BVID), true)}

    <!-- ③ 链接之外还有别的文字：不该被换成卡片 -->
    ${row('3001', 'text', mixedLinkBubble(BVID))}

    <!-- ④ 带图的消息：不该被碰 -->
    ${row('4001', 'picture', picBubble(COVER))}

    <!-- ⑤ 非 BV 链接：不该被碰 -->
    ${row('5001', 'text', `<div class="msg-bubble"><a target="_blank" href="https://www.bilibili.com/read/cv12345">网页链接</a></div>`)}

    <!-- ⑥ 官方自己的视频卡片：绝不能被吃掉 -->
    ${row('6001', 'share', officialCard(OFFICIAL_BVID))}

    <!-- ⑦ av 号链接 -->
    ${row('7001', 'text', avLinkBubble())}

    <!-- ⑧ 链接里带预览缩略图 -->
    ${row('8001', 'text', previewLinkBubble(EMOJI_BVID))}

    <!-- ⑨ data-content-type 没了（官方改版） -->
    ${row('9001', null, linkBubble(BVID))}

    <!-- ⑩ 接口查不到的视频：保留原消息，不出卡片 -->
    ${row('10001', 'text', linkBubble(GONE_BVID))}

    <!-- ⑪ 分享评论的链接：卡片上方要带一段灰色引用 -->
    ${row('11001', 'text', commentLinkBubble(CM_RPID, CM_ROOT))}

    <!-- ⑫ 评论里带图：图片用「[分享图片]」占位 -->
    ${row('11002', 'text', commentLinkBubble(CM_PIC_RPID, CM_ROOT))}
  </div>
</div>
</body></html>`;

const CORS = {
  'Access-Control-Allow-Origin': 'https://message.bilibili.com',
  'Access-Control-Allow-Credentials': 'true',
  'Content-Type': 'application/json',
};

// 主文档：整个私信页用仿真 HTML 顶替
await page.route(/^https:\/\/message\.bilibili\.com\//, (route) =>
  route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: FAKE_HTML })
);

// view 接口：按 bvid / aid 返回不同的视频信息
await page.route(/x\/web-interface\/view/, async (route) => {
  const url = new URL(route.request().url());
  const bvid = url.searchParams.get('bvid') || '';
  const aid = url.searchParams.get('aid') || '';
  const info = bvid ? VIDEO_INFO[bvid] : VIDEO_INFO[Object.keys(VIDEO_INFO).find((k) => VIDEO_INFO[k].data?.aid === Number(aid))];
  if (!info) {
    return route.fulfill({ headers: CORS, body: JSON.stringify({ code: -404, message: 'no such video' }) });
  }
  return route.fulfill({ headers: CORS, body: JSON.stringify(info) });
});

// 评论接口：按 seek_rpid 返回对应的那条评论
await page.route(/x\/v2\/reply\/main/, async (route) => {
  const url = new URL(route.request().url());
  const seek = url.searchParams.get('seek_rpid') || '';
  const reply = REPLIES[seek];
  return route.fulfill({
    headers: CORS,
    body: JSON.stringify({
      code: 0,
      message: '0',
      data: { replies: reply ? [reply] : [] },
    }),
  });
});

// ------------------------------------------------------------ 断言工具

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    console.log(`  ✗ ${name}${detail ? ' —— ' + detail : ''}`);
  }
};
const section = (t) => console.log(`\n=== ${t} ===`);

// ------------------------------------------------------------ 跑起来

await page.setViewportSize({ width: 1280, height: 900 });
await page.goto('https://message.bilibili.com/#/whisper/mid123', {
  waitUntil: 'domcontentloaded',
  timeout: 60000,
});
await page.waitForTimeout(3500);

section('1. 链接 → 卡片');
const state = await page.evaluate(() => {
  const cards = [...document.querySelectorAll('.bsf-im-card')];
  const byBvid = {};
  const byRow = {};
  for (const c of cards) {
    const item = {
      href: c.getAttribute('href'),
      target: c.getAttribute('target'),
      title: c.querySelector('.bsf-im-card__title')?.textContent,
      cover: c.querySelector('.bsf-im-card__img')?.getAttribute('src'),
      duration: c.querySelector('.bsf-im-card__duration')?.textContent,
      owner: c.querySelector('.bsf-im-card__owner')?.textContent,
      view: c.querySelector('.bsf-im-card__view')?.textContent,
      right: c.classList.contains('bsf-im-card--right'),
      tooltip: c.getAttribute('title'),
      // 卡片挂在哪一行（行 = 头像 + 气泡）
      rowKey: c.closest('[data-row]')?.dataset?.row || '',
      // 卡片插在哪一层（应该在气泡容器里）
      inMain: !!c.closest('.msg-main'),
    };
    byBvid[c.dataset.bsfBvid] = byBvid[c.dataset.bsfBvid] || item;
    byRow[item.rowKey] = item;
  }

  /** 行是否还看得见 */
  const rows = {};
  for (const row of document.querySelectorAll('[data-row]')) {
    rows[row.dataset.row] = getComputedStyle(row).display !== 'none';
  }
  /** 正文节点是否还看得见 */
  const contents = {};
  for (const el of document.querySelectorAll('[data-msg-key]')) {
    contents[el.dataset.msgKey] = getComputedStyle(el).display !== 'none';
  }
  /** 头像还在不在（卡片所在行的头像要保留） */
  const avatarVisible = {};
  for (const r of document.querySelectorAll('[data-row]')) {
    const av = r.querySelector('.msg-avatar');
    avatarVisible[r.dataset.row] = av ? getComputedStyle(av).display !== 'none' : null;
  }

  return {
    cardCount: cards.length,
    byBvid,
    byRow,
    hiddenKeys: [...document.querySelectorAll('.bsf-im-hidden')].map((el) => el.dataset.msgKey),
    rows,
    contents,
    avatarVisible,
    commentVisible: contents['1002'],
    mixedVisible: contents['3001'],
    pictureVisible: contents['4001'],
    nonBvLinkVisible: contents['5001'],
    officialCardVisible: contents['6001'],
    officialCardImgVisible: (() => {
      const el = document.querySelector('[data-msg-key="6001"] .card-cover');
      return el ? getComputedStyle(el).display !== 'none' : null;
    })(),
    goneVisible: contents['10001'],
    goneCard: !!document.querySelector('[data-row="10001"] .bsf-im-card'),
    diag: document.documentElement.getAttribute('data-bsf-im-diag'),
    // 1.0.0 已移除诊断角标 —— 这里保留反向断言，防止它被误加回来
    badgePresent: !!document.getElementById('bsf-im-badge'),
    badgeNodeCount: document.querySelectorAll('.bsf-im-badge, .bsf-im-badge__btn, .bsf-im-badge__panel, .bsf-im-badge__toast').length,
    injectedMarker: document.documentElement.getAttribute('data-bsf-im'),
  };
});
console.log('  ', JSON.stringify(state.byBvid, null, 1).slice(0, 1800));

const normal = state.byBvid[BVID];
check('纯链接消息渲染出卡片', !!normal, JSON.stringify(Object.keys(state.byBvid)));
check('卡片指向视频页', normal?.href === `https://www.bilibili.com/video/${BVID}`, normal?.href);
check('卡片在新标签页打开', normal?.target === '_blank', normal?.target);
check('标题取自官方接口', normal?.title === '【官方 MV】Never Gonna Give You Up', normal?.title);
check(
  '封面用的是官方接口给的地址（带尺寸参数）',
  /5242750857121e05146d5d5b13a47a2a6dd36e98\.jpg@672w_378h_1c\.webp$/.test(normal?.cover || ''),
  normal?.cover
);
check('时长角标正确（213 秒 → 3:33）', normal?.duration === '3:33', normal?.duration);
check('UP主名正确', normal?.owner === '索尼音乐中国', normal?.owner);
check('播放量正确（1.1亿）', normal?.view === '1.1亿播放', normal?.view);
check('悬停提示里有发布日期', /发布于 \d{4}-\d{2}-\d{2}/.test(normal?.tooltip || ''), normal?.tooltip);
check('卡片插在气泡容器里', normal?.inMain === true);
check('自己发的消息卡片靠右', state.byRow['2001']?.right === true, JSON.stringify(state.byRow['2001']));
check('对方发的那条不靠右', state.byRow['1001']?.right === false, JSON.stringify(state.byRow['1001']));

section('2. 只留卡片：原链接消息让位，行保留');
check('原链接消息正文已隐藏', state.hiddenKeys.includes('1001'), JSON.stringify(state.hiddenKeys));
check('原链接消息所在行保留（头像还在）', state.rows['1001'] === true, String(state.rows['1001']));
check('那一行的头像可见', state.avatarVisible['1001'] === true, String(state.avatarVisible['1001']));
check('评价消息不受影响', state.commentVisible === true, String(state.commentVisible));

section('3. 不误伤');
check('链接之外还有文字的消息没被替换', state.mixedVisible === true, String(state.mixedVisible));
check('图片消息没被碰', state.pictureVisible === true, String(state.pictureVisible));
check('非 BV 链接没被碰', state.nonBvLinkVisible === true, String(state.nonBvLinkVisible));
check('官方自己的视频卡片没被吃掉', state.officialCardVisible === true, String(state.officialCardVisible));
check('官方卡片里的封面图还在', state.officialCardImgVisible === true, String(state.officialCardImgVisible));

section('4. 抗环境（真实世界会遇到的坑）');
const av = state.byBvid[AV_BVID];
check('av 号链接照样渲染出卡片', !!av, JSON.stringify(Object.keys(state.byBvid)));
check('av 卡片的标题来自接口', av?.title === 'av 号的视频', av?.title);

const emoji = state.byBvid[EMOJI_BVID];
check('链接里带预览缩略图照样渲染', !!emoji, JSON.stringify(Object.keys(state.byBvid)));
check('带预览图的标题取自接口', emoji?.title === '【4K】神曲⭐现场版', emoji?.title);

const noType = state.byRow['9001'];
check('data-content-type 没了照样渲染', !!noType, JSON.stringify(Object.keys(state.byRow)));
check('类型没了也能取到标题', noType?.title === '【官方 MV】Never Gonna Give You Up', noType?.title);

section('5. 接口查不到：保留原消息');
check('查不到的视频没有生成卡片', state.goneCard === false);
check('查不到的视频保留原链接消息', state.goneVisible === true, String(state.goneVisible));

section('6. 诊断信息（1.0.0 已移除诊断角标，改为控制台 + html 属性）');
check('诊断角标已彻底移除', state.badgePresent === false && state.badgeNodeCount === 0, `badgePresent=${state.badgePresent} nodes=${state.badgeNodeCount}`);
check('内容脚本确实注入了私信页', state.injectedMarker === '1', String(state.injectedMarker));
check('诊断信息写进了 html 属性', !!state.diag && /"merged"/.test(state.diag), state.diag || '');
// 卡片插进 DOM 会触发观察器 → 再扫一遍；scans 是这个「改 DOM → 触发扫描」死循环的探针
const scanCount = Number((state.diag || '').match(/"scans":(\d+)/)?.[1] || 0);
check('没有陷入「改 DOM → 触发扫描」的死循环', scanCount > 0 && scanCount <= 12, `scans=${scanCount}`);
check('已渲染卡片数与诊断统计一致', Number((state.diag || '').match(/"merged":(\d+)/)?.[1] || -1) === state.cardCount, state.diag || '');

section('7. 点卡片跳转');
const popupPromise = ctx.waitForEvent('page', { timeout: 8000 }).catch(() => null);
await page.locator('.bsf-im-card').first().click();
const popup = await popupPromise;
check('点击后打开视频页', !!popup && popup.url().includes(`/video/${BVID}`), popup ? popup.url() : 'no popup');
if (popup) await popup.close();

section('8. 分享评论：卡片上方带灰色引用框');
const cmState = await page.evaluate(() => {
  const read = (rowKey) => {
    const card = document.querySelector(`[data-row="${rowKey}"] .bsf-im-card`);
    const quote = card?.querySelector('.bsf-im-card__quote');
    const cover = card?.querySelector('.bsf-im-card__cover');
    const cr = card?.getBoundingClientRect();
    const qr = quote?.getBoundingClientRect();
    const kvr = cover?.getBoundingClientRect();
    const cs = quote ? getComputedStyle(quote) : null;
    return {
      hasCard: !!card,
      href: card?.getAttribute('href') || '',
      quoteText: quote?.textContent || '',
      quoteFullLen: Number(quote?.dataset?.bsfFullText?.length || 0),
      quoteBg: cs?.backgroundColor || '',
      quoteRadius: cs?.borderRadius || '',
      quoteClamp: cs?.webkitLineClamp || cs?.lineClamp || '',
      quoteW: qr ? Math.round(qr.width) : 0,
      quoteH: qr ? Math.round(qr.height) : 0,
      quoteContentH: quote ? quote.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) : 0,
      quoteBorderW: cs ? parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth) : 0,
      pageBg: getComputedStyle(document.body).backgroundColor,
      quoteTop: qr ? Math.round(qr.top) : 0,
      coverTop: kvr ? Math.round(kvr.top) : 0,
      cardW: cr ? Math.round(cr.width) : 0,
      lineHeight: cs ? parseFloat(cs.lineHeight) : 0,
      title: card?.querySelector('.bsf-im-card__title')?.textContent || '',
      hidden: (() => {
        const el = document.querySelector(`[data-msg-key="${rowKey === '11001' ? '11001' : '11002'}"]`);
        return el ? getComputedStyle(el).display === 'none' : null;
      })(),
    };
  };
  return { text: read('11001'), pic: read('11002') };
});
console.log('  ', JSON.stringify(cmState, null, 1).slice(0, 1600));

const cm = cmState.text;
check('评论链接渲染出卡片', cm.hasCard);
check('卡片指向那条评论', cm.href.includes(`comment_id=${CM_RPID}`), cm.href);
check('视频信息照常来自接口', cm.title === '【官方 MV】Never Gonna Give You Up', cm.title);
check('卡片上方有引用框', !!cm.quoteText, JSON.stringify(cm));
check('引用框是灰底', cm.quoteBg === 'rgb(241, 242, 243)', cm.quoteBg);
check('引用框是圆角矩形', cm.quoteRadius === '6px', cm.quoteRadius);
check('引用框最多两行', cm.quoteClamp === '2', cm.quoteClamp);
// 只看 clamp 计算值是假阳性保障 —— 还要量「内容区真的只有两行高」
check(
  '引用框内容区真的只有两行',
  cm.lineHeight > 0 && cm.quoteContentH <= cm.lineHeight * 2 + 1,
  `contentH=${cm.quoteContentH} lineHeight=${cm.lineHeight}`
);
check(
  '超长评论被截断并以省略号收尾',
  cm.quoteText.endsWith('…') && cm.quoteText.length < cm.quoteFullLen,
  `${cm.quoteText.slice(-12)} (${cm.quoteText.length}/${cm.quoteFullLen})`
);
check(
  '引用框底色与页面背景不同（否则灰底框隐形）',
  !!cm.quoteBg && cm.quoteBg !== cm.pageBg,
  `${cm.quoteBg} vs page=${cm.pageBg}`
);
check('引用框不超过两行的高度', cm.lineHeight > 0 && cm.quoteH <= cm.lineHeight * 2 + 20, `${cm.quoteH} vs ${cm.lineHeight}`);
check('引用框宽度不超出卡片', cm.quoteW > 0 && cm.quoteW <= cm.cardW, `${cm.quoteW} vs ${cm.cardW}`);
check('引用框在封面之上', cm.quoteTop < cm.coverTop, `${cm.quoteTop} vs ${cm.coverTop}`);
check('评论正文已渲染', cm.quoteText.includes('这条评论说得太好了'), cm.quoteText);
check('原链接消息让位隐藏', cm.hidden === true, String(cm.hidden));

const cmp = cmState.pic;
check('带图评论也渲染出卡片', cmp.hasCard);
check('图片用「[分享图片]」占位', cmp.quoteText.includes('[分享图片]'), cmp.quoteText);
check('带图评论的文字仍在', cmp.quoteText.includes('看图'), cmp.quoteText);

await page.screenshot({ path: 'tools/shot-im-card.png', fullPage: true });

console.log(`\n================ 结果：${pass} 通过 / ${fail} 失败 ================`);
console.log('ERRORS:', errs.length ? errs : 'none');
await ctx.close();
process.exit(fail ? 1 : 0);

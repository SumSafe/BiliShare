/**
 * 「分享评论」回归：**加载更多** 与 **楼中楼** 两条路径。
 *
 * 跑在真实 B 站视频页上，只把扩展自己用到的接口打桩（登录态 / 关注列表 / 私信），
 * 评论数据走真实站点。
 *
 * 为什么用「模拟站点行为」而不是画一份假 DOM：
 *   评论区是 5 层嵌套的 Shadow DOM + lit 异步渲染，
 *   自己画的仿真页面会骗人（老教训）。
 *   这里改成**照着站点的真实数据流走**：
 *     · 加载更多 = 往 bili-comments.list 里塞一条
 *       → 站点自己的 lit 会渲染出新的 thread-renderer；
 *     · 楼中楼   = 往 bili-comment-replies-renderer 的 #expander-contents 里
 *       塞一个 bili-comment-reply-renderer（站点就是这么挂的）。
 *
 * 覆盖：
 *   1. 菜单项**主动**出现（不必先点「更多」）；
 *   2. 加载更多之后出现的评论：能被标注、能点、能分享，链接带对 id；
 *   3. 楼中楼回复：能被识别、能点、能分享，链接带对 root 与 id。
 */
import { launchWithExtension } from './loader.mjs';

const VIDEO = process.argv[2] || 'https://www.bilibili.com/video/BV1GJ411x7h7';

const ctx = await launchWithExtension('.pwc2');
const page = await ctx.newPage();
await page.setViewportSize({ width: 1440, height: 900 });

page.on('pageerror', (e) => {
  const text = String(e.stack || e);
  if (/Failed to load resource/.test(text)) return;
  console.log('[pageerror]', text.slice(0, 200));
});

// ------------------------------------------------------------ 打桩

const CORS = {
  'Access-Control-Allow-Origin': 'https://www.bilibili.com',
  'Access-Control-Allow-Credentials': 'true',
  'Content-Type': 'application/json',
};
const ok = (data) => ({ code: 0, message: '0', ttl: 1, data });

/** 抓到的私信请求体 */
const sent = [];

await page.route(/bilibili\.com\/(x\/|session_svr|web_im)/, async (route) => {
  const url = new URL(route.request().url());
  const p = url.pathname;

  if (p === '/x/web-interface/nav') {
    return route.fulfill({
      headers: CORS,
      body: JSON.stringify(
        ok({
          isLogin: true,
          mid: 10001,
          uname: '测试用户',
          face: '',
          wbi_img: {
            img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
            sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png',
          },
        })
      ),
    });
  }

  if (p === '/x/relation/followings') {
    const list = [];
    for (let i = 0; i < 3; i++) {
      list.push({
        mid: 30000 + i,
        uname: `好友${i}`,
        face: '',
        attribute: 2,
        sign: '',
        tag: [],
        official_verify: { type: 0 },
        vip: { vipType: 0 },
      });
    }
    return route.fulfill({ headers: CORS, body: JSON.stringify(ok({ list, total: list.length })) });
  }

  if (p === '/web_im/v1/web_im/send_msg') {
    sent.push(route.request().postData() || '');
    return route.fulfill({ headers: CORS, body: JSON.stringify(ok({ msg_key: 'x' })) });
  }

  // 其它（评论组件自己要的接口等）走真实站点
  return route.continue();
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

/** 页面内通用工具：穿透影子树 */
const HELPERS = `
  const deepAll = (root, sel, acc = []) => {
    if (!root || typeof root.querySelectorAll !== 'function') return acc;
    for (const el of root.querySelectorAll(sel)) acc.push(el);
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) deepAll(el.shadowRoot, sel, acc);
    return acc;
  };
  const deepOne = (root, sel) => deepAll(root, sel)[0] || null;
`;

// ------------------------------------------------------------ 跑起来

await page.goto(VIDEO, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(6000);
await page.evaluate(() => document.querySelector('#commentapp')?.scrollIntoView({ block: 'start' }));
await page.waitForTimeout(7000);

/**
 * 在某条评论的「更多」上派发一次点击（页面内合成，绕开未登录遮罩）。
 * 这一步正是真实用户点「更多」时扩展走的那条路。
 */
const clickMore = (rpid) =>
  page.evaluate(
    `(() => {
      ${HELPERS}
      const rs = deepAll(document, 'bili-comment-renderer').concat(deepAll(document, 'bili-comment-reply-renderer'));
      const target = rs.find(r => r.getAttribute('data-bsf-rpid') === '${rpid}')
        || rs.find(r => r.data && String(r.data.rpid_str) === '${rpid}');
      if (!target) return { ok: false, why: 'target not annotated yet' };
      const bar = target.shadowRoot && target.shadowRoot.querySelector('bili-comment-action-buttons-renderer');
      const more = bar && bar.shadowRoot && bar.shadowRoot.querySelector('#more');
      if (!more) return { ok: false, why: 'no #more' };
      more.querySelector('button')?.click();
      return { ok: true };
    })()`
  );

/** 看某条评论的菜单里有没有「分享评论」 */
const menuOfTarget = (rpid) =>
  page.evaluate(
    `(() => {
      ${HELPERS}
      const rs = deepAll(document, 'bili-comment-renderer').concat(deepAll(document, 'bili-comment-reply-renderer'));
      const target = rs.find(r => r.getAttribute('data-bsf-rpid') === '${rpid}')
        || rs.find(r => r.data && String(r.data.rpid_str) === '${rpid}');
      if (!target) return { found: false };
      const bar = target.shadowRoot && target.shadowRoot.querySelector('bili-comment-action-buttons-renderer');
      const more = bar && bar.shadowRoot && bar.shadowRoot.querySelector('#more');
      const menu = more && more.querySelector('bili-comment-menu');
      if (!menu || !menu.shadowRoot) return { found: false, why: 'no menu' };
      const items = [...menu.shadowRoot.querySelectorAll('li')].map(li => li.textContent.trim());
      return { found: true, items, hasOurs: items.includes('分享评论') };
    })()`
  );

/** 点某条评论菜单里的「分享评论」 */
const clickShare = (rpid) =>
  page.evaluate(
    `(() => {
      ${HELPERS}
      const rs = deepAll(document, 'bili-comment-renderer').concat(deepAll(document, 'bili-comment-reply-renderer'));
      const target = rs.find(r => r.getAttribute('data-bsf-rpid') === '${rpid}')
        || rs.find(r => r.data && String(r.data.rpid_str) === '${rpid}');
      if (!target) return { ok: false, why: 'no target' };
      const bar = target.shadowRoot && target.shadowRoot.querySelector('bili-comment-action-buttons-renderer');
      const more = bar && bar.shadowRoot && bar.shadowRoot.querySelector('#more');
      const menu = more && more.querySelector('bili-comment-menu');
      const li = menu && menu.shadowRoot && menu.shadowRoot.querySelector('[data-bsf-share-comment]');
      if (!li) return { ok: false, why: 'no menu item' };
      li.click();
      return { ok: true };
    })()`
  );

/** 读浮层状态 */
const panelState = () =>
  page.evaluate(`(() => {
    const shell = document.querySelector('.bsf-cmt-pop');
    const head = document.querySelector('.bsf-share-head__text');
    return {
      open: !!shell && shell.classList.contains('is-open'),
      headText: head ? head.textContent.trim().slice(0, 60) : '',
    };
  })()`);

/** 选好友 + 写评价 + 发送，返回发出去的消息 */
async function send(commentText) {
  sent.length = 0;
  await page.locator('.bsf-cmt-pop .bsf-user').first().click({ timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(300);
  await page.locator('.bsf-cmt-pop .bsf-comment').fill(commentText).catch(() => {});
  await page.waitForTimeout(200);
  await page.locator('.bsf-cmt-pop .bsf-send').click({ timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(2500);
  return sent.map((b) => {
    const m = /msg%5Bcontent%5D=([^&]*)/.exec(b);
    if (!m) return b;
    try {
      return JSON.parse(decodeURIComponent(m[1])).content;
    } catch {
      return decodeURIComponent(m[1]);
    }
  });
}

// ============================================================ 1. 基线

section('1. 菜单项主动出现（不用先点「更多」）');
const base = await page.evaluate(`(() => {
  ${HELPERS}
  const rs = deepAll(document, 'bili-comment-renderer');
  const menus = deepAll(document, 'bili-comment-menu');
  return {
    renderers: rs.length,
    annotated: rs.filter(r => r.getAttribute('data-bsf-rpid')).length,
    menus: menus.length,
    menusWithOurs: menus.filter(m => m.shadowRoot && m.shadowRoot.querySelector('[data-bsf-share-comment]')).length,
  };
})()`);
console.log('   ', JSON.stringify(base));
check('页面上有评论', base.renderers > 0, `renderers=${base.renderers}`);
check('根评论被桥接标注', base.annotated > 0, `annotated=${base.annotated}`);
check(
  '菜单里已经主动出现「分享评论」',
  base.menusWithOurs > 0,
  `${base.menusWithOurs}/${base.menus}`
);

// ============================================================ 2. 加载更多

section('2. 加载更多之后出现的评论');
const injected = await page.evaluate(`(() => {
  ${HELPERS}
  const host = document.querySelector('bili-comments');
  if (!host) return { ok: false, why: 'no bili-comments' };
  const fake = {
    rpid: 999999001, rpid_str: '999999001', oid: 80433022, type: 1, root: 0, parent: 0,
    mid: 777001, ctime: 1700000000, like: 0, action: 0,
    reply_control: { support_share: true, is_up_top: false, fold_pictures: '' },
    member: { mid: 777001, uname: '后加载的用户', avatar: 'https://i0.hdslb.com/bfs/face/x.jpg' },
    content: { message: '这是模拟「加载更多」之后才出现的评论' },
    replies: null, rcount: 0,
  };
  // 站点加载更多就是这么干的：往 list 里塞一条，lit 自己渲染
  host.list = [...(host.list || []), fake];
  return { ok: true };
})()`);
console.log('   ', JSON.stringify(injected));
check('已向站点 list 注入一条新评论', injected.ok, injected.why || '');
await page.waitForTimeout(2500);

const found = await page.evaluate(`(() => {
  ${HELPERS}
  const rs = deepAll(document, 'bili-comment-renderer');
  const t = rs.find(r => r.data && r.data.rpid_str === '999999001');
  const bar = t && t.shadowRoot && t.shadowRoot.querySelector('bili-comment-action-buttons-renderer');
  return {
    rendered: !!t,
    annotated: !!t?.getAttribute('data-bsf-rpid'),
    text: t?.getAttribute('data-bsf-text') || '',
    hasShareBtn: !!(bar && bar.shadowRoot && bar.shadowRoot.querySelector('[data-bsf-share-btn]')),
  };
})()`);
console.log('   ', JSON.stringify(found));
check('新评论被渲染出来', found.rendered);
check('★ 新评论被桥接标注（加载更多后失效的根因）', found.annotated);
check('新评论正文读得到', found.text.includes('模拟'), found.text);
check('★ 新评论的操作栏里也有分享按钮', found.hasShareBtn);

const m1 = await menuOfTarget('999999001');
console.log('   菜单:', JSON.stringify(m1));
check('★ 新评论的菜单里有「分享评论」', m1.hasOurs, JSON.stringify(m1));

const c1 = await clickShare('999999001');
check('能点到新评论的「分享评论」', c1.ok, c1.why || '');
await page.waitForTimeout(1200);
const p1 = await panelState();
console.log('   浮层:', JSON.stringify(p1));
check('★ 浮层打开了', p1.open);
check('★ 上下文条是这条评论的正文', p1.headText.includes('模拟'), p1.headText);

const msgs1 = await send('新评论也来分享一下');
console.log('   发出的消息:', JSON.stringify(msgs1));
const link1 = msgs1.find((m) => m.includes('bilibili.com/video/')) || '';
check('★ 发出去两条（链接 + 评价）', msgs1.length === 2, JSON.stringify(msgs1));
check(
  '★ 链接带对了新评论的 id',
  link1.includes('comment_id=999999001') && link1.includes('comment_root_id=999999001'),
  link1
);

// ============================================================ 3. 楼中楼

section('3. 楼中楼回复');
const replyMade = await page.evaluate(`(() => {
  ${HELPERS}
  const thread = deepOne(document, 'bili-comment-thread-renderer');
  if (!thread) return { ok: false, why: 'no thread-renderer' };
  const root = deepOne(document, 'bili-comment-renderer');
  const rootRpid = root?.data?.rpid_str || root?.getAttribute('data-bsf-rpid') || '0';

  // 站点就是把楼中楼挂在 bili-comment-replies-renderer 的 #expander-contents 里
  const rr = deepOne(document, 'bili-comment-replies-renderer');
  const box = (rr && rr.shadowRoot && rr.shadowRoot.querySelector('#expander-contents'))
    || (thread.shadowRoot && (thread.shadowRoot.querySelector('#reply-container') || thread.shadowRoot.querySelector('#div')));
  if (!box) return { ok: false, why: 'no reply box' };

  const el = document.createElement('bili-comment-reply-renderer');
  el.data = {
    rpid: 999999002, rpid_str: '999999002', oid: 80433022, type: 1,
    root: Number(rootRpid), parent: Number(rootRpid),
    mid: 777002, ctime: 1700000001, like: 0, action: 0,
    reply_control: { support_share: true, is_up_top: false, fold_pictures: '' },
    member: { mid: 777002, uname: '楼中楼用户', avatar: 'https://i0.hdslb.com/bfs/face/y.jpg' },
    content: { message: '这是一条楼中楼回复' },
  };
  el.oid = 80433022;
  el.type = 1;
  el.root = String(rootRpid);
  // upMid 决定站点的「更多」菜单里有哪些项 —— 不给就没有菜单
  el.upMid = 10001;
  el.mode = 3;
  box.appendChild(el);
  return { ok: true, rootRpid };
})()`);
console.log('   ', JSON.stringify(replyMade));
check('已插入一条楼中楼回复', replyMade.ok, replyMade.why || '');
await page.waitForTimeout(2500);

const replySeen = await page.evaluate(`(() => {
  ${HELPERS}
  const rs = deepAll(document, 'bili-comment-reply-renderer');
  const t = rs.find(r => r.data && r.data.rpid_str === '999999002');
  let moreFound = false;
  let items = null;
  let hasShareBtn = false;
  if (t) {
    const bar = t.shadowRoot && t.shadowRoot.querySelector('bili-comment-action-buttons-renderer');
    const more = bar && bar.shadowRoot && bar.shadowRoot.querySelector('#more');
    moreFound = !!more;
    hasShareBtn = !!(bar && bar.shadowRoot && bar.shadowRoot.querySelector('[data-bsf-share-btn]'));
    const menu = more && more.querySelector('bili-comment-menu');
    if (menu && menu.shadowRoot) items = [...menu.shadowRoot.querySelectorAll('li')].map((li) => li.textContent.trim());
  }
  return { found: !!t, moreFound, items, hasShareBtn };
})()`);
console.log('   ', JSON.stringify(replySeen));
check('★ 楼中楼回复被识别到（只能分享第一层的根因）', replySeen.found);
check('楼中楼回复有「更多」按钮', replySeen.moreFound);
check('★ 楼中楼回复的操作栏里也有分享按钮', replySeen.hasShareBtn);
check(
  '★ 楼中楼回复的菜单里有「分享评论」',
  Array.isArray(replySeen.items) && replySeen.items.includes('分享评论'),
  JSON.stringify(replySeen.items)
);

// 点「更多」→ 再点「分享评论」（真实用户路径）
await clickMore('999999002');
await page.waitForTimeout(600);
const m2 = await menuOfTarget('999999002');
console.log('   菜单:', JSON.stringify(m2));
check('★ 点开「更多」后菜单里有「分享评论」', m2.hasOurs, JSON.stringify(m2));

const c2 = await clickShare('999999002');
check('★ 能点到楼中楼回复的「分享评论」', c2.ok, c2.why || '');
await page.waitForTimeout(1200);
const p2 = await panelState();
console.log('   浮层:', JSON.stringify(p2));
check('★ 楼中楼回复的浮层打开了', p2.open);
check('★ 楼中楼上下文条是这条回复的正文', p2.headText.includes('楼中楼'), p2.headText);

const msgs2 = await send('楼中楼也来分享');
console.log('   发出的消息:', JSON.stringify(msgs2));
const link2 = msgs2.find((m) => m.includes('bilibili.com/video/')) || '';
check('★ 楼中楼发出去两条', msgs2.length === 2, JSON.stringify(msgs2));
check(
  '★ 楼中楼链接带对了 root 与 id',
  link2.includes('comment_id=999999002') &&
    link2.includes(`comment_root_id=${replyMade.rootRpid}`),
  link2
);

// ------------------------------------------------------------ 结果

console.log(`\n================ 结果：${pass} 通过 / ${fail} 失败 ================`);
await ctx.close();
process.exit(fail ? 1 : 0);

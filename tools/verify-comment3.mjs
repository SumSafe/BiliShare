/**
 * 「评论操作栏的分享按钮」验证。
 *
 * 跑在**真实** B 站视频页上（评论区是 Web Component + 5 层 Shadow DOM，
 * 仿真 DOM 骗过人，这里不再走那条路），只把扩展自己用到的接口打桩：
 * 登录态 / 关注列表 / 私信。
 *
 * 覆盖：
 *   1. 每条评论的操作栏里都长出一个分享按钮（根评论 + 楼中楼）；
 *   2. 按钮位置在「回复」和「更多」之间，不破坏 #more 贴右的布局；
 *   3. 外观：16×16 的 SVG，24×24 的可点区域，颜色跟站点一致；
 *   4. 点它会打开评论模式的分享浮层（与菜单项同一条路）；
 *   5. 浮层箭头指向这个按钮，发出去的是评论链接 + 评价；
 *   6. 原有的「更多 → 分享评论」仍然可用（两个入口并存）。
 */
import { launchWithExtension } from './loader.mjs';

const VIDEO = process.argv[2] || 'https://www.bilibili.com/video/BV1GJ411x7h7';

const ctx = await launchWithExtension('.pwc3');
const page = await ctx.newPage();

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
`;

// ------------------------------------------------------------ 跑起来

await page.setViewportSize({ width: 1440, height: 900 });
await page.goto(VIDEO, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(4000);
await page.evaluate(() => document.querySelector('#commentapp')?.scrollIntoView({ block: 'start' }));

/*
 * 等评论渲染出来，但**不点任何东西**。
 *
 * 这是本套测试最关键的一条时序要求：
 * 站点是把整棵评论树（#contents → #feed → thread-renderer）一次性插进来的，
 * 而 MutationObserver 只报根节点；早期版本只认 addedNodes 本身，
 * 导致评论已经显示、按钮却要等 10 秒一次的全量扫描（或用户点一下）才出现。
 */
let firstRenderAt = 0;
let countNow = 0;
for (let i = 0; i < 40; i++) {
  countNow = await page.evaluate(`(() => {
    ${HELPERS}
    return deepAll(document, 'bili-comment-renderer').length;
  })()`);
  if (countNow > 0) {
    firstRenderAt = Date.now();
    break;
  }
  await page.waitForTimeout(250);
}
check('评论渲染出来了', countNow > 0, `renderers=${countNow}`);
// 给发现机制 1 秒（兜底扫描是 1 秒一拍）
await page.waitForTimeout(1200);

section('1. 每条评论的操作栏里都有分享按钮');
const base = await page.evaluate(`(() => {
  ${HELPERS}
  const renderers = deepAll(document, 'bili-comment-renderer').concat(
    deepAll(document, 'bili-comment-reply-renderer')
  );
  const rows = renderers.map((r) => {
    const bar = r.shadowRoot && r.shadowRoot.querySelector('bili-comment-action-buttons-renderer');
    const root = bar && bar.shadowRoot;
    const holder = root && root.querySelector('[data-bsf-share-btn]');
    return {
      kind: r.tagName.toLowerCase(),
      hasBar: !!bar,
      hasHolder: !!holder,
      html: holder ? holder.innerHTML.slice(0, 1200) : '',
      kids: root ? [...root.children].map((c) => c.id || c.getAttribute('data-bsf-share-btn') || c.tagName) : [],
    };
  });
  const withBar = rows.filter((r) => r.hasBar);
  return {
    total: renderers.length,
    withBar: withBar.length,
    withHolder: withBar.filter((r) => r.hasHolder).length,
    sample: rows.find((r) => r.hasHolder) || null,
  };
})()`);
console.log('   ', JSON.stringify({ total: base.total, withBar: base.withBar, withHolder: base.withHolder }));
console.log('    操作栏子节点:', JSON.stringify(base.sample?.kids || []));
check('页面上有评论', base.total > 0, `renderers=${base.total}`);
check(
  '★ 无需任何点击：评论一出现，按钮就跟着出现',
  firstRenderAt > 0 && base.withBar > 0 && base.withHolder === base.withBar,
  `${base.withHolder}/${base.withBar}`
);
check(
  '按钮里有 SVG 图标',
  /<svg[\s\S]*<\/svg>/.test(base.sample?.html || ''),
  base.sample?.html
);
check(
  '★ 按钮排在「回复」之后、「更多」之前',
  (() => {
    const kids = base.sample?.kids || [];
    const iShare = kids.findIndex((k) => k === '1');
    const iMore = kids.indexOf('more');
    const iReply = kids.indexOf('reply');
    return iShare > 0 && iMore > iShare && iReply >= 0 && iShare > iReply;
  })(),
  JSON.stringify(base.sample?.kids || [])
);

section('2. 外观与站点一致');
const look = await page.evaluate(`(() => {
  ${HELPERS}
  const r = deepAll(document, 'bili-comment-renderer')[0];
  const bar = r.shadowRoot.querySelector('bili-comment-action-buttons-renderer');
  const holder = bar.shadowRoot.querySelector('[data-bsf-share-btn]');
  const btn = holder.querySelector('button');
  const svg = btn.querySelector('svg');
  const more = bar.shadowRoot.querySelector('#more');
  const cs = (el) => getComputedStyle(el);
  const box = (el) => {
    const x = el.getBoundingClientRect();
    return { w: Math.round(x.width), h: Math.round(x.height), left: Math.round(x.left) };
  };
  return {
    holder: box(holder),
    btn: box(btn),
    svg: box(svg),
    color: cs(btn).color,
    siteColor: cs(bar).color,
    holderMarginLeft: cs(holder).marginLeft,
    cursor: cs(btn).cursor,
    shareLeft: box(holder).left,
    replyLeft: box(bar.shadowRoot.querySelector('#reply')).left,
    moreLeft: box(more).left,
    title: btn.getAttribute('title'),
    label: btn.getAttribute('aria-label'),
  };
})()`);
console.log('   ', JSON.stringify(look));
check('可点区域 24×24（与「更多」同尺寸）', look.btn.w === 24 && look.btn.h === 24, JSON.stringify(look.btn));
check('图标 16×16', look.svg.w === 16 && look.svg.h === 16, JSON.stringify(look.svg));
check('颜色跟随站点的 --text3', look.color === look.siteColor, `${look.color} vs ${look.siteColor}`);
check('左间距 20px（站点操作栏的间距）', look.holderMarginLeft === '20px', look.holderMarginLeft);
check('水平位置在「回复」与「更多」之间', look.shareLeft > look.replyLeft && look.shareLeft < look.moreLeft,
  `reply=${look.replyLeft} share=${look.shareLeft} more=${look.moreLeft}`);
check('有可读的 title / aria-label', !!look.title && !!look.label, `${look.title} / ${look.label}`);

section('3. 点按钮 → 打开评论模式的分享浮层');
const clicked = await page.evaluate(`(() => {
  ${HELPERS}
  const r = deepAll(document, 'bili-comment-renderer')[0];
  const bar = r.shadowRoot.querySelector('bili-comment-action-buttons-renderer');
  const btn = bar.shadowRoot.querySelector('[data-bsf-share-btn] button');
  if (!btn) return { ok: false, why: 'no button' };
  btn.click();
  return {
    ok: true,
    rpid: r.getAttribute('data-bsf-rpid') || '',
    text: r.getAttribute('data-bsf-text') || '',
  };
})()`);
console.log('   ', JSON.stringify(clicked));
check('点得到按钮', clicked.ok, clicked.why || '');
await page.waitForTimeout(3000);

const pop = await page.evaluate(`(() => {
  ${HELPERS}
  const shell = document.querySelector('.bsf-cmt-pop');
  const head = shell && shell.querySelector('.bsf-share-head');
  const body = shell && shell.querySelector('.bsf-body');
  const share = deepAll(document, 'bili-comment-renderer')[0]
    .shadowRoot.querySelector('bili-comment-action-buttons-renderer')
    .shadowRoot.querySelector('[data-bsf-share-btn]');
  const sr = share.getBoundingClientRect();
  const shellRect = shell ? shell.getBoundingClientRect() : null;
  return {
    open: !!shell && shell.classList.contains('is-open'),
    display: shell ? getComputedStyle(shell).display : null,
    headTitle: head?.querySelector('.bsf-share-head__title')?.textContent || '',
    headText: head?.querySelector('.bsf-share-head__text')?.textContent || '',
    inShell: !!body && !!shell?.contains(body),
    friendCount: body?.querySelectorAll('.bsf-user').length || 0,
    arrowX: shell ? shell.style.getPropertyValue('--bsf-cmt-arrow-x') : '',
    // 箭头应该落在按钮附近（按钮中心相对浮层左边的距离 ±30px）
    expectX: shellRect ? Math.round(sr.left + sr.width / 2 - shellRect.left) : null,
    viewportH: document.documentElement.clientHeight,
    bottom: shellRect ? Math.round(shellRect.bottom) : null,
  };
})()`);
console.log('   ', JSON.stringify(pop));
check('★ 浮层打开了', pop.open && pop.display === 'block', JSON.stringify(pop));
check('面板搬进了浮层', pop.inShell);
check('顶部是「分享评论」上下文条', pop.headTitle === '分享评论', pop.headTitle);
check('★ 上下文条是这条评论的正文', !!clicked.text && pop.headText.includes(clicked.text.slice(0, 6)),
  `${clicked.text} vs ${pop.headText}`);
check('好友列表已加载', pop.friendCount > 0, `friendCount=${pop.friendCount}`);
check('浮层没有超出视口底部', pop.bottom !== null && pop.bottom <= pop.viewportH, String(pop.bottom));
check(
  '★ 浮层箭头指向分享按钮',
  (() => {
    const x = parseInt(pop.arrowX, 10);
    return Number.isFinite(x) && Math.abs(x - pop.expectX) <= 30;
  })(),
  `arrowX=${pop.arrowX} expect≈${pop.expectX}`
);

section('4. 发送：评论链接 + 评价');
sent.length = 0;
await page.locator('.bsf-cmt-pop .bsf-user').first().click({ timeout: 8000 }).catch(() => {});
await page.waitForTimeout(400);
await page.locator('.bsf-cmt-pop .bsf-comment').fill('操作栏按钮分享的').catch(() => {});
await page.waitForTimeout(300);
await page.locator('.bsf-cmt-pop .bsf-send').click({ timeout: 8000 }).catch(() => {});
await page.waitForTimeout(3000);

const messages = sent.map((b) => {
  const m = /msg%5Bcontent%5D=([^&]*)/.exec(b);
  if (!m) return b;
  try {
    return JSON.parse(decodeURIComponent(m[1])).content;
  } catch {
    return decodeURIComponent(m[1]);
  }
});
console.log('   发出的消息:', JSON.stringify(messages));
const link = messages.find((m) => m.includes('bilibili.com/video/')) || '';
check('发出去两条（链接 + 评价）', messages.length === 2, JSON.stringify(messages));
check('★ 链接带对了这条评论的 id', !!clicked.rpid && link.includes(`comment_id=${clicked.rpid}`), link);
check('发送后浮层收起', await page.evaluate(() => !document.querySelector('.bsf-cmt-pop.is-open')));

section('5. 原有入口仍然可用');
const menuStill = await page.evaluate(`(() => {
  ${HELPERS}
  const menu = deepAll(document, 'bili-comment-menu').find((m) => m.shadowRoot);
  return {
    hasItem: !!(menu && menu.shadowRoot.querySelector('[data-bsf-share-comment]')),
    buttons: deepAll(document, 'bili-comment-action-buttons-renderer').filter(
      (b) => b.shadowRoot && b.shadowRoot.querySelector('[data-bsf-share-btn]')
    ).length,
  };
})()`);
console.log('   ', JSON.stringify(menuStill));
check('「更多」菜单里的「分享评论」还在', menuStill.hasItem);

console.log(`\n================ 结果：${pass} 通过 / ${fail} 失败 ================`);
await ctx.close();
process.exit(fail ? 1 : 0);

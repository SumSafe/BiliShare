/**
 * 「分享评论」验证（发送端）。
 *
 * 跑在**真实**的 B 站视频页上 —— 评论区是 Web Component + Shadow DOM，
 * 仿真一份假评论区测不出真问题（自己的仿真 DOM 会骗人）。
 * 只把扩展自己用到的三个接口打桩（登录态 / 关注列表 / 私信），
 * 评论数据走真实站点。
 *
 * 覆盖：
 *   1. 评论的「更多」菜单里多出「分享评论」；
 *   2. 主世界桥接拿得到评论 id（跨世界读组件属性）；
 *   3. 点「分享评论」弹出评论模式的分享浮层（位置在视口内、与原生浮层同宽）；
 *   4. 上下文条显示评论摘要，评价框提示语换成「评论」；
 *   5. 「转发到动态」在评论模式下不出现（动态只能转发视频）；
 *   6. 发送出去的是**评论链接** + 评价，而不是视频链接。
 *
 * 全程不触碰真实账号，也不发送真实消息（私信接口已打桩）。
 */
import { launchWithExtension } from './loader.mjs';

const ctx = await launchWithExtension('.pwc');
const page = await ctx.newPage();
const errs = [];

page.on('pageerror', (e) => {
  const text = String(e.stack || e);
  if (/Failed to load resource/.test(text)) return;
  errs.push(text.slice(0, 600));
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
    const pn = Number(url.searchParams.get('pn') || 1);
    const total = 137;
    const size = 50;
    const start = (pn - 1) * size;
    const count = Math.min(size, Math.max(0, total - start));
    const list = [];
    for (let i = 0; i < count; i++) {
      list.push({
        mid: 30000 + start + i,
        uname: `关注用户${30000 + start + i}`,
        face: `https://i0.hdslb.com/bfs/face/f${30000 + start + i}.jpg`,
        attribute: 2,
        sign: '',
        tag: [],
        official_verify: { type: -1 },
        vip: { vipType: 0 },
      });
    }
    return route.fulfill({ headers: CORS, body: JSON.stringify(ok({ list, total })) });
  }

  if (p === '/web_im/v1/web_im/send_msg') {
    const body = route.request().postData() || '';
    sent.push(body);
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

// ------------------------------------------------------------ 跑起来

await page.setViewportSize({ width: 1440, height: 900 });
await page.goto('https://www.bilibili.com/video/BV1GJ411x7h7', {
  waitUntil: 'domcontentloaded',
  timeout: 60000,
});
await page.waitForTimeout(6000);

// 滚到评论区（它是懒加载的）
await page.evaluate(() => {
  document.querySelector('#commentapp')?.scrollIntoView({ block: 'start' });
});
await page.waitForTimeout(6000);

section('1. 评论区就位');
const ready = await page.evaluate(() => {
  const deep = (root, sel, acc = []) => {
    for (const el of root.querySelectorAll(sel)) acc.push(el);
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) deep(el.shadowRoot, sel, acc);
    return acc;
  };
  const renderers = deep(document, 'bili-comment-renderer');
  return { count: renderers.length };
});
check('页面上有评论', ready.count > 0, `renderers=${ready.count}`);

// 悬停第一条评论，把「更多」按钮唤出来
const firstComment = page.locator('bili-comment-renderer').first();
await firstComment.scrollIntoViewIfNeeded();
await page.waitForTimeout(500);
await firstComment.hover({ force: true }).catch(() => {});
await page.waitForTimeout(800);

const more = page.locator('#more').first();
await more.scrollIntoViewIfNeeded().catch(() => {});
await more.click({ timeout: 8000 }).catch(async () => {
  // 站点把「更多」藏在 hover 态里时，真实点击可能点不到 —— 退一步用合成点击
  await page.evaluate(() => {
    const deep = (root, fn) => {
      let r = null;
      try {
        r = fn(root);
      } catch {}
      if (r) return r;
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) {
          const x = deep(el.shadowRoot, fn);
          if (x) return x;
        }
      }
      return null;
    };
    deep(document, (r) => r.querySelector('#more'))?.querySelector('button')?.click();
  });
});
await page.waitForTimeout(1500);

section('2. 「更多」菜单里多出「分享评论」');
const menuState = await page.evaluate(() => {
  const deep = (root, fn) => {
    let r = null;
    try {
      r = fn(root);
    } catch {}
    if (r) return r;
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) {
        const x = deep(el.shadowRoot, fn);
        if (x) return x;
      }
    }
    return null;
  };
  const item = deep(document, (r) => r.querySelector('li[data-bsf-share-comment]'));
  const items = deep(document, (r) => {
    const ul = r.querySelector('ul#options');
    return ul ? [...ul.children].map((li) => li.textContent.trim()) : null;
  });
  const renderer = deep(document, (r) => r.querySelector('bili-comment-renderer'));
  return {
    found: !!item,
    text: item?.textContent?.trim() || '',
    items,
    rpid: renderer?.getAttribute('data-bsf-rpid') || '',
    oid: renderer?.getAttribute('data-bsf-oid') || '',
    root: renderer?.getAttribute('data-bsf-root') || '',
    commentText: renderer?.getAttribute('data-bsf-text') || '',
    author: renderer?.getAttribute('data-bsf-author') || '',
  };
});
console.log('  ', JSON.stringify(menuState, null, 1).slice(0, 900));
check('菜单里有「分享评论」', menuState.found);
check('菜单项文案正确', menuState.text === '分享评论', menuState.text);
check(
  '菜单项与原生项排在一起',
  Array.isArray(menuState.items) && menuState.items.length >= 2,
  JSON.stringify(menuState.items)
);
check('桥接拿到了评论 id', !!menuState.rpid, JSON.stringify(menuState));

section('3. 点「分享评论」→ 弹出评论模式的分享浮层');
await page.locator('li[data-bsf-share-comment]').first().click({ timeout: 8000 }).catch(() => {});
// 等好友列表加载完（列表到位后面板会变高，浮层要跟着回摆）
await page.waitForTimeout(3000);

const pop = await page.evaluate(() => {
  const shell = document.querySelector('.bsf-cmt-pop');
  const box = shell?.querySelector('.bsf-cmt-pop__box');
  const head = shell?.querySelector('.bsf-share-head');
  const body = shell?.querySelector('.bsf-body');
  const repost = body?.querySelector('.bsf-repost');
  const ta = body?.querySelector('.bsf-comment');
  const r = (el) => {
    const x = el?.getBoundingClientRect();
    return x ? { top: Math.round(x.top), left: Math.round(x.left), bottom: Math.round(x.bottom), right: Math.round(x.right), w: Math.round(x.width), h: Math.round(x.height) } : null;
  };
  return {
    open: !!shell?.classList.contains('is-open'),
    display: shell ? getComputedStyle(shell).display : null,
    shellRect: r(shell),
    boxRect: r(box),
    headText: head?.querySelector('.bsf-share-head__text')?.textContent || '',
    headTitle: head?.querySelector('.bsf-share-head__title')?.textContent || '',
    headAuthor: head?.querySelector('.bsf-share-head__author')?.textContent || '',
    tabsHidden: shell
      ? getComputedStyle(shell.querySelector('.bsf-tabs') || document.body).display
      : null,
    repostHidden: repost ? getComputedStyle(repost).display === 'none' : null,
    placeholder: ta?.getAttribute('placeholder') || '',
    inShell: !!body && !!shell?.contains(body),
    viewportH: document.documentElement.clientHeight,
    viewportW: document.documentElement.clientWidth,
    friendCount: body?.querySelectorAll('.bsf-user').length || 0,
  };
});
console.log('  ', JSON.stringify(pop, null, 1).slice(0, 1200));
check('浮层已打开', pop.open && pop.display === 'block', JSON.stringify(pop));
check('面板搬进了浮层', pop.inShell);
check('顶部是「分享评论」上下文条', pop.headTitle === '分享评论', pop.headTitle);
check(
  '上下文条显示评论摘要',
  !!pop.headText && pop.headText !== '（这条评论没有文字）',
  pop.headText
);
check(
  '上下文条里的摘要是这条评论的内容',
  !!menuState.commentText && pop.headText.slice(0, 8) === menuState.commentText.slice(0, 8),
  `${menuState.commentText} vs ${pop.headText}`
);
check('页签栏在评论模式下隐藏', pop.tabsHidden === 'none', String(pop.tabsHidden));
check('「转发到动态」已隐藏', pop.repostHidden === true);
check(
  '评价框提示语换成评论',
  pop.placeholder.includes('评论'),
  pop.placeholder
);
check('浮层整体在视口内', pop.shellRect && pop.shellRect.top >= 0 && pop.shellRect.bottom <= pop.viewportH,
  JSON.stringify(pop.shellRect));
check('浮层宽度与原生一致（514 + 描边）', pop.boxRect && Math.abs(pop.boxRect.w - 516) <= 2, String(pop.boxRect?.w));
check('好友列表已加载', pop.friendCount > 0, `friendCount=${pop.friendCount}`);

section('4. 发送：发出去的是评论链接 + 评价');
await page.locator('.bsf-cmt-pop .bsf-user').first().click({ timeout: 8000 }).catch(() => {});
await page.waitForTimeout(400);
await page.locator('.bsf-cmt-pop .bsf-comment').fill('这条评论笑死我了').catch(() => {});
await page.waitForTimeout(300);
await page.locator('.bsf-cmt-pop .bsf-send').click({ timeout: 8000 }).catch(() => {});
await page.waitForTimeout(3000);

const sentInfo = await page.evaluate(() => ({
  popOpen: !!document.querySelector('.bsf-cmt-pop.is-open'),
  toast: document.querySelector('.bsf-toast')?.textContent || '',
}));

const messages = sent.map((body) => {
  // 请求体是表单编码：msg%5Bcontent%5D=%7B%22content%22%3A...%7D
  const m = /msg%5Bcontent%5D=([^&]*)/.exec(body);
  if (!m) return body;
  try {
    return JSON.parse(decodeURIComponent(m[1])).content;
  } catch {
    return decodeURIComponent(m[1]);
  }
});
console.log('  发出的消息:', JSON.stringify(messages, null, 1));
check('私信已发出', sent.length === 2, `sent=${sent.length}`);

const linkMsg = messages.find((m) => m.includes('bilibili.com/video/')) || '';
const evalMsg = messages.find((m) => m.includes('这条评论笑死我了')) || '';
check('第一条是链接消息', !!linkMsg, JSON.stringify(messages));
check(
  '链接带评论定位参数',
  /comment_on=1/.test(linkMsg) &&
    /comment_root_id=\d+/.test(linkMsg) &&
    /comment_id=\d+/.test(linkMsg),
  linkMsg
);
check(
  '链接里的评论 id 就是那条评论',
  linkMsg.includes(`comment_id=${menuState.rpid}`),
  `${linkMsg} vs rpid=${menuState.rpid}`
);
check('第二条是评价', evalMsg === '这条评论笑死我了', evalMsg);
check('发送后浮层收起', sentInfo.popOpen === false, JSON.stringify(sentInfo));

// ------------------------------------------------------------ 收尾

console.log(`\n================ 结果：${pass} 通过 / ${fail} 失败 ================`);
if (errs.length) {
  console.log('ERRORS:');
  for (const e of errs.slice(0, 5)) console.log('  ', e);
}
await ctx.close();
process.exit(fail > 0 || errs.length ? 1 : 0);

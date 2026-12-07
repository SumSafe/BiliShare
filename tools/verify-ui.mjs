/**
 * 交互与布局验证（打桩登录态）。
 *
 * 覆盖本次改动的两条主线：
 *   A. 显隐 —— 面板在交互过程中不得消失，只在「鼠标离开」或「点击分享按钮」时收起；
 *   B. 布局 —— 面板必须完整落在视口内，底栏不被裁切，列表有浏览器原生滚动条。
 *
 * 全程用真实鼠标 / 真实键盘事件（不能用 dispatchEvent 伪造），
 * 否则测不到原生 tooltip 的真实关闭逻辑。
 * 接口全部打桩，不触碰真实账号、不发送真实消息。
 */
import { launchWithExtension, getExtensionWorker } from './loader.mjs';

const ctx = await launchWithExtension('.pwui');
const page = await ctx.newPage();
const errs = [];

/**
 * 扩展存储：先清空，再灌入一批「最近联系人」分享记录。
 *
 * 「最近联系人」来自本地分享记录（栈结构），要测横向拖动翻找，
 * 就得先有一条足够长的记录列表 —— 20 条肯定超出可视宽度。
 */
async function seedRecentContacts() {
  const sw = await getExtensionWorker(ctx);
  if (!sw) {
    console.warn('[warn] 拿不到扩展 Service Worker，无法预置最近联系人');
    return false;
  }
  await sw.evaluate(async () => {
    await chrome.storage.local.clear();
    const items = [];
    // 数组头部即栈顶：越靠前分享得越晚
    for (let i = 0; i < 20; i++) {
      const mid = 50001 + i;
      items.push({
        mid,
        name: `历史好友${mid}`,
        face: `https://i0.hdslb.com/bfs/face/r${mid}.jpg`,
        ts: 1700000000000 + i,
      });
    }
    await chrome.storage.local.set({ 'bsf.recent.v1.10001': { v: 1, items } });
  });
  return true;
}

/**
 * 站点自身在「伪登录态」下抛出的错误，与本扩展无关。
 *
 * 我们把 /x/web-interface/nav 打桩成已登录，B 站顶栏（bili-header.umd.js）
 * 于是按登录用户去渲染（头像 / 会员 / B 币），但服务端并没有这个会话，
 * 顶栏读不到对应字段就抛了 TypeError。栈里全是站点自己的文件，不在我们这边。
 */
const isSiteNoise = (text) =>
  /bili-header\.umd\.js/.test(text) || /Failed to load resource/.test(text);

page.on('pageerror', (e) => {
  const text = String(e.stack || e);
  if (isSiteNoise(text)) return;
  errs.push(text.slice(0, 900));
});
page.on('console', (m) => {
  if (m.type() === 'error' && !isSiteNoise(m.text())) {
    errs.push('[console] ' + m.text().slice(0, 300));
  }
});

const CORS = {
  'Access-Control-Allow-Origin': 'https://www.bilibili.com',
  'Access-Control-Allow-Credentials': 'true',
  'Content-Type': 'application/json',
};
const ok = (data) => ({ code: 0, message: '0', ttl: 1, data });
const mkUser = (mid, name) => ({
  mid, uname: name, face: `https://i0.hdslb.com/bfs/face/face${mid}.jpg`,
  attribute: 2, sign: '', tag: [], official_verify: { type: -1 }, vip: { vipType: 0 },
});

await page.route(/bilibili\.com\/(x\/|session_svr|web_im)/, async (route) => {
  const url = new URL(route.request().url());
  const p = url.pathname;
  if (p === '/x/web-interface/nav') {
    return route.fulfill({ headers: CORS, body: JSON.stringify(ok({
      isLogin: true, mid: 10001, uname: '测试用户',
      face: 'https://i0.hdslb.com/bfs/face/test.jpg',
      wbi_img: {
        img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
        sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png',
      },
    })) });
  }
  if (p === '/x/web-interface/view') {
    return route.fulfill({ headers: CORS, body: JSON.stringify(ok({
      aid: 999, bvid: 'BV1GJ411x7h7', title: '测试视频标题',
      pic: 'https://i0.hdslb.com/bfs/archive/test.jpg', duration: 213,
      owner: { mid: 20002, name: '测试UP主', face: 'https://i0.hdslb.com/bfs/face/up.jpg' },
    })) });
  }
  if (p === '/x/relation/followings') {
    const pn = Number(url.searchParams.get('pn') || 1);
    const total = 137, size = 50, start = (pn - 1) * size;
    const count = Math.min(size, Math.max(0, total - start));
    const list = [];
    for (let i = 0; i < count; i++) {
      const mid = 30000 + start + i;
      const u = mkUser(mid, `关注用户${mid}`);
      if (mid === 30000) u.tag = [-10];
      if (mid === 30001) u.attribute = 6;
      list.push(u);
    }
    return route.fulfill({ headers: CORS, body: JSON.stringify(ok({ list, total })) });
  }
  if (p === '/x/relation/followings/search') {
    return route.fulfill({ headers: CORS, body: JSON.stringify(ok({ list: [mkUser(31000, '搜索到的用户')] })) });
  }
  if (p === '/x/polymer/pc-electron/v1/user/cards') {
    const uids = (url.searchParams.get('uids') || '').split(',').filter(Boolean);
    const cards = {};
    for (const id of uids) cards[id] = { mid: Number(id), name: `最近联系人${id}`, face: `https://i0.hdslb.com/bfs/face/r${id}.jpg`, official: { type: -1 } };
    return route.fulfill({ headers: CORS, body: JSON.stringify(ok(cards)) });
  }
  if (p === '/web_im/v1/web_im/send_msg' || p === '/x/dynamic/feed/create/dyn') {
    await page.evaluate((b) => { (window.__STUB__ ||= []).push(b); }, route.request().postData() || '');
    return route.fulfill({ headers: CORS, body: JSON.stringify(ok({ msg_key: 'stub', msg_id: 1, dyn_id: 's' })) });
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

const snap = () =>
  page.evaluate(() => {
    const pop = document.querySelector('.video-share-popover');
    const dd = document.querySelector('.video-share-dropdown');
    const body = document.querySelector('.bsf-body');
    const scroll = document.querySelector('.bsf-scroll');
    const foot = document.querySelector('.bsf-footer');
    const dr = dd?.getBoundingClientRect();
    const fr = foot?.getBoundingClientRect();
    const sr = scroll?.getBoundingClientRect();
    return {
      popVisible: pop ? getComputedStyle(pop).display !== 'none' : false,
      dropdown: dr ? { l: Math.round(dr.left), r: Math.round(dr.right), t: Math.round(dr.top), b: Math.round(dr.bottom), h: Math.round(dr.height) } : null,
      bodyH: body ? Math.round(body.getBoundingClientRect().height) : 0,
      panelMax: body ? body.style.getPropertyValue('--bsf-panel-max-height') : '',
      scrollH: scroll ? Math.round(sr?.height || 0) : 0,
      scrollClientH: scroll?.clientHeight ?? 0,
      scrollScrollH: scroll?.scrollHeight ?? 0,
      scrollOverflow: scroll ? scroll.scrollHeight > scroll.clientHeight + 1 : false,
      // 滚动条槽位：clientWidth 比 offsetWidth 小，说明原生滚动条占了位
      scrollbarGutter: scroll ? scroll.offsetWidth - scroll.clientWidth : 0,
      // 横向「最近联系人」条的状态
      recentStrip: (() => {
        const st = document.querySelector('.bsf-recent');
        if (!st) return null;
        const arrow = (sel) => {
          const a = document.querySelector(sel);
          return a ? getComputedStyle(a).display !== 'none' : false;
        };
        return {
          count: st.querySelectorAll('.bsf-user').length,
          scrollLeft: Math.round(st.scrollLeft),
          scrollW: st.scrollWidth,
          clientW: st.clientWidth,
          overflow: st.scrollWidth > st.clientWidth + 1,
          prevArrow: arrow('.bsf-recent-arrow--prev'),
          nextArrow: arrow('.bsf-recent-arrow--next'),
        };
      })(),
      footerRight: fr ? Math.round(fr.right) : null,
      footerClipped: fr && dr ? Math.round(fr.right - dr.right) : null,
      viewportH: window.innerHeight,
      activeEl: document.activeElement?.tagName + '#' + (document.activeElement?.id || '') + '.' + String(document.activeElement?.className).slice(0, 30),
      selected: document.querySelectorAll('.bsf-user.is-selected').length,
      selectedMids: [...new Set([...document.querySelectorAll('.bsf-user.is-selected')].map((e) => e.dataset.mid))],
      comment: document.querySelector('.bsf-comment')?.value ?? '',
      keyword: document.querySelector('.bsf-search-input')?.value ?? '',
      searchCount: document.querySelectorAll('.bsf-view--friends .bsf-grid .bsf-user').length,
      // 搜索期间是否锁住了列表高度
      scrollLocked: !!document.querySelector('.bsf-scroll.is-locked'),
      // 输入框描边
      borders: (() => {
        const g = (sel) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const cs = getComputedStyle(el);
          return { style: cs.borderTopStyle, width: cs.borderTopWidth, color: cs.borderTopColor };
        };
        return { search: g('.bsf-search-input'), comment: g('.bsf-comment') };
      })(),
      // 页面级 toast
      toast: document.querySelector('.bsf-toast-text')?.textContent.trim() ?? '',
      toastClass: document.querySelector('.bsf-toast')?.className ?? '',
      // 最近分享人合集
      group: (() => {
        const g = document.querySelector('.bsf-group');
        const strip = document.querySelector('.bsf-recent');
        return {
          exists: !!g,
          isFirst: !!strip?.firstElementChild?.classList.contains('bsf-group'),
          faces: g?.querySelectorAll('.bsf-group-face').length || 0,
          selected: !!document.querySelector('.bsf-group.is-selected'),
        };
      })(),
    };
  });

const section = (t) => console.log(`\n=== ${t} ===`);

/**
 * 清掉 B 站自己弹出来的遮罩（例如视频快捷键触发的对话框），
 * 否则它会挡住分享按钮，后续用例就点不到了。
 */
const clearSiteOverlays = () =>
  page.evaluate(() => {
    document.querySelectorAll('.bili-dialog-m, .bili-dialog, .bili-mini-close-icon').forEach((el) => el.remove());
    document.body.classList.remove('bili-dialog-m-fix');
  });

// ------------------------------------------------------------ 准备

await page.setViewportSize({ width: 1440, height: 900 });
const seeded = await seedRecentContacts();
check('已预置最近联系人分享记录', seeded);
await page.goto('https://www.bilibili.com/video/BV1GJ411x7h7', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(6000);

// ------------------------------------------------------------ 1. 打开

section('1. 悬停「分享」按钮 → 面板展开');
await page.locator('#share-btn-outer').hover();
await page.waitForTimeout(1500);
let s = await snap();
console.log('  ', JSON.stringify(s));
check('面板已展开', s.popVisible);
check('好友列表有内容', s.scrollScrollH > 0, `scrollHeight=${s.scrollScrollH}`);
await page.screenshot({ path: 'tools/shot-ui-1-open.png' });

// ------------------------------------------------------------ 2. 布局

section('2. 布局：完整落在视口内 + 底栏不被裁切 + 隐藏原生滚动条');
s = await snap();
check('面板底边在视口内', s.dropdown.b <= s.viewportH, `底边=${s.dropdown.b} 视口=${s.viewportH}`);
check('面板顶边在视口内', s.dropdown.t >= 0, `顶边=${s.dropdown.t}`);
check('高度上限已按视口实测写入', !!s.panelMax, `--bsf-panel-max-height=${s.panelMax}`);
check('底栏右侧未被浮层裁切', s.footerClipped <= 0, `溢出 ${s.footerClipped}px`);
check('列表内容超出可视区（需要滚动）', s.scrollOverflow, `client=${s.scrollClientH} scroll=${s.scrollScrollH}`);
check('浏览器原生滚动条已隐藏（不再占位）', s.scrollbarGutter === 0, `gutter=${s.scrollbarGutter}px`);

// ---- 输入框必须有可见描边（不然用户找不到能打字的地方）
//
// 注意：Chrome 会把边框宽度**吸附到设备像素**，在 1.5 倍缩放的屏幕上
// 1px 的边框量出来是 0.667px —— 所以断言不能写死 1px，
// 只要求「有实线、非透明、且不是白底色」。
const bd = s.borders;
const visible = (b) =>
  b && b.style === 'solid' && parseFloat(b.width || 0) >= 0.5 && b.color !== 'rgba(0, 0, 0, 0)';
check('搜索框有实线描边', visible(bd.search), JSON.stringify(bd.search));
check('评价框有实线描边', visible(bd.comment), JSON.stringify(bd.comment));
check(
  '描边颜色与面板背景有区分（不是白色）',
  bd.search?.color !== 'rgb(255, 255, 255)' && bd.comment?.color !== 'rgb(255, 255, 255)',
  `${bd.search?.color} / ${bd.comment?.color}`
);

// 隐藏滚动条不能影响滚动能力：滚轮依然要能滚
const scrollBox = await page.locator('.bsf-scroll').boundingBox();
if (scrollBox) {
  await page.mouse.move(scrollBox.x + scrollBox.width / 2, scrollBox.y + scrollBox.height / 2);
  await page.mouse.wheel(0, 400);
  await page.waitForTimeout(500);
}
const afterWheel = await page.evaluate(() => document.querySelector('.bsf-scroll')?.scrollTop ?? 0);
check('滚轮仍可纵向滚动（滚动条只是被隐藏）', afterWheel > 0, `scrollTop=${afterWheel}`);
await page.evaluate(() => {
  const el = document.querySelector('.bsf-scroll');
  if (el) el.scrollTop = 0;
});

// ------------------------------------------------------------ 3. 最近联系人：横向拖动翻找

section('3. 最近联系人：左右拖动 + 箭头翻页');
s = await snap();
console.log('  ', JSON.stringify(s.recentStrip));
check('最近联系人已渲染', (s.recentStrip?.count || 0) === 20, `count=${s.recentStrip?.count}`);
check('内容超出可视宽度（存在被挡住的人）', !!s.recentStrip?.overflow,
  `scrollW=${s.recentStrip?.scrollW} clientW=${s.recentStrip?.clientW}`);
check('右侧翻页箭头可见', !!s.recentStrip?.nextArrow);
check('左侧箭头初始隐藏（已在最前）', !s.recentStrip?.prevArrow);

// ---- 真实鼠标拖动
const stripBox = await page.locator('.bsf-recent').boundingBox();
if (stripBox) {
  const y = stripBox.y + 30;
  await page.mouse.move(stripBox.x + Math.min(300, stripBox.width - 40), y);
  await page.mouse.down();
  await page.mouse.move(stripBox.x + 60, y, { steps: 25 });
  await page.mouse.up();
  await page.waitForTimeout(900);
}
s = await snap();
console.log('  拖动后:', JSON.stringify(s.recentStrip));
check('拖动后横向位置已右移', (s.recentStrip?.scrollLeft || 0) > 0, `scrollLeft=${s.recentStrip?.scrollLeft}`);
check('面板在拖动过程中没有消失', s.popVisible);
check('拖到中间后左侧箭头出现', !!s.recentStrip?.prevArrow);

// 拖动不该误选好友
const pickedAfterDrag = await page.evaluate(() => document.querySelectorAll('.bsf-user.is-selected').length);
check('拖动没有误触发好友选中', pickedAfterDrag === 0, `selected=${pickedAfterDrag}`);

// ---- 箭头翻页
const beforeArrow = s.recentStrip?.scrollLeft || 0;
await page.locator('.bsf-recent-arrow--next').click({ timeout: 10000 });
await page.waitForTimeout(900);
s = await snap();
console.log('  点箭头后:', JSON.stringify(s.recentStrip));
check('点右侧箭头能继续往后翻',
  (s.recentStrip?.scrollLeft || 0) > beforeArrow,
  `${beforeArrow} -> ${s.recentStrip?.scrollLeft}`);
check('面板仍然在', s.popVisible);

// ---- 点左箭头翻回
const beforePrev = s.recentStrip?.scrollLeft || 0;
await page.locator('.bsf-recent-arrow--prev').click({ timeout: 10000 });
await page.waitForTimeout(900);
s = await snap();
check('点左侧箭头能翻回来',
  (s.recentStrip?.scrollLeft || 0) < beforePrev,
  `${beforePrev} -> ${s.recentStrip?.scrollLeft}`);
await page.screenshot({ path: 'tools/shot-ui-3-recent.png' });

// ---- 直接点最近联系人里的头像（横向条里的点选不能被拖动逻辑吃掉）
const recentUser = page.locator('.bsf-recent .bsf-user').first();
await recentUser.click({ timeout: 10000 });
await page.waitForTimeout(500);
const afterRecentClick = await page.evaluate(() => ({
  selected: document.querySelectorAll('.bsf-user.is-selected').length,
  popVisible: getComputedStyle(document.querySelector('.video-share-popover')).display !== 'none',
}));
check('点最近联系人里的头像能选中', afterRecentClick.selected === 1, `selected=${afterRecentClick.selected}`);
check('点最近联系人后面板仍在', afterRecentClick.popVisible);
await recentUser.click({ timeout: 10000 }); // 取消选中，保持后续用例干净
await page.waitForTimeout(300);

// ------------------------------------------------------------ 4. 鼠标移入面板

section('4. 真实鼠标移入面板（不应消失）');
const avatar = page.locator('.bsf-view--friends .bsf-grid .bsf-user').first();
await avatar.scrollIntoViewIfNeeded();
const box = await avatar.boundingBox();
if (box) {
  await page.mouse.move(box.x + 20, box.y + 20, { steps: 15 });
}
await page.waitForTimeout(700);
s = await snap();
check('移入面板后面板仍在', s.popVisible, JSON.stringify(s.dropdown));

// ------------------------------------------------------------ 5. 点击好友头像

section('5. 真实点击好友头像（不应消失）');
if (box) await page.mouse.click(box.x + 20, box.y + 20);
await page.waitForTimeout(700);
s = await snap();
check('点击好友后面板仍在', s.popVisible);
check('好友已被选中', s.selected === 1, `selected=${s.selected}`);

// ------------------------------------------------------------ 6. 聚焦评价框并输入

section('6. 聚焦评价输入框并输入（不应消失）');
const ta = await page.locator('.bsf-comment').boundingBox();
if (ta) await page.mouse.click(ta.x + 20, ta.y + 10);
await page.waitForTimeout(400);
await page.keyboard.type('这条视频不错');
await page.waitForTimeout(500);
s = await snap();
check('聚焦输入框后面板仍在', s.popVisible);
check('输入内容已写入', s.comment === '这条视频不错', `value="${s.comment}"`);

// ------------------------------------------------------------ 7. 搜索框键盘交互

section('7. 搜索框键盘交互（核心回归：打字时分享框不能消失）');

// 先把面板恢复成「未搜索」状态，并记下当前几何
await page.locator('.bsf-search-input').fill('');
await page.waitForTimeout(900);
const beforeSearch = await snap();
console.log('  搜索前:', JSON.stringify({ h: beforeSearch.dropdown?.h, locked: beforeSearch.scrollLocked }));

const searchBox = await page.locator('.bsf-search-input').boundingBox();
if (searchBox) {
  await page.mouse.click(searchBox.x + 60, searchBox.y + searchBox.height / 2);
}
await page.waitForTimeout(500);
let ss = await snap();
check('点击搜索框后面板仍在', ss.popVisible, JSON.stringify(ss.dropdown));
check('焦点落在搜索框内', /bsf-search-input/.test(ss.activeEl), ss.activeEl);

// 用**真实键盘事件**敲 ASCII 字符 —— 这正是会触发站点全局快捷键、
// 从而把输入框 blur 掉、把浮层关掉的那条路径
await page.keyboard.type('abc');
await page.waitForTimeout(1400);
ss = await snap();
console.log('  搜索后:', JSON.stringify({ h: ss.dropdown?.h, locked: ss.scrollLocked, kw: ss.keyword }));
check('输入 ASCII 字符后面板仍在（关键回归）', ss.popVisible, JSON.stringify(ss.dropdown));
check('焦点仍在搜索框内（没有被站点抢走）', /bsf-search-input/.test(ss.activeEl), ss.activeEl);
check('输入内容已写入搜索框', ss.keyword === 'abc', `keyword="${ss.keyword}"`);
check('搜索期间列表高度被锁定', ss.scrollLocked);
check(
  '面板几何未突变（浮层不会被重摆）',
  Math.abs((ss.dropdown?.h || 0) - (beforeSearch.dropdown?.h || 0)) <= 2,
  `${beforeSearch.dropdown?.h} -> ${ss.dropdown?.h}`
);

// 打字后把指针移开 —— 焦点还在输入框里，浮层不该被收走
await page.mouse.move(20, 20, { steps: 15 });
await page.waitForTimeout(1200);
ss = await snap();
check('焦点在输入框时把指针移开，浮层不收起', ss.popVisible, JSON.stringify(ss.dropdown));

// 复原：清空搜索词并把焦点移回分享按钮
await page.locator('#share-btn-outer').hover({ timeout: 15000 });
await page.waitForTimeout(600);
await page.locator('.bsf-search-input').fill('');
await page.waitForTimeout(900);
await page.evaluate(() => document.querySelector('#share-btn-outer')?.focus());
await page.waitForTimeout(300);

// ------------------------------------------------------------ 8. 焦点在分享按钮时按任意键

section('8. 焦点回到「分享」按钮后按任意键（核心回归：不应消失）');
await page.evaluate(() => document.querySelector('#share-btn-outer')?.focus());
await page.waitForTimeout(300);
for (const key of ['KeyQ', 'Space', 'ArrowDown', 'KeyW']) {
  await page.keyboard.press(key);
  await page.waitForTimeout(250);
}
s = await snap();
check('按任意键后面板仍在', s.popVisible, JSON.stringify(s.dropdown));
check('输入内容没有被打断', s.comment === '这条视频不错', `value="${s.comment}"`);
await page.screenshot({ path: 'tools/shot-ui-2-keys.png' });

// ------------------------------------------------------------ 8. 鼠标离开 → 应关闭

section('9. 鼠标移出面板与按钮 → 应当收起');
await page.mouse.move(20, 20, { steps: 20 });
await page.waitForTimeout(1200);
s = await snap();
check('鼠标离开后面板已收起', !s.popVisible);

// ------------------------------------------------------------ 9. 重新打开 + 点分享按钮 → 应关闭

section('10. 重新打开后点击「分享」按钮 → 应当收起');
await clearSiteOverlays();
await page.mouse.move(700, 400, { steps: 5 });
await page.waitForTimeout(400);
await page.locator('#share-btn-outer').hover({ timeout: 15000 });
await page.waitForTimeout(1200);
s = await snap();
check('重新悬停后面板再次展开', s.popVisible);
if (s.popVisible) {
  const btn = await page.locator('#share-btn-outer').boundingBox();
  if (btn) await page.mouse.click(btn.x + btn.width / 2, btn.y + btn.height / 2);
  await page.waitForTimeout(1400);
  s = await snap();
  check('点击分享按钮后面板收起', !s.popVisible, JSON.stringify(s.dropdown));
}

// ------------------------------------------------------------ 11. 页签切换

section('11. 页签切换');
await clearSiteOverlays();
// 上一步点分享按钮收起时指针还停在按钮上，闩锁未解除；
// 必须先把指针移开再悬停，否则不会重新展开。
await page.mouse.move(700, 300, { steps: 8 });
await page.waitForTimeout(500);
await page.locator('#share-btn-outer').hover({ timeout: 15000 });
await page.waitForTimeout(1200);
await page.locator('.bsf-tab[data-tab="links"]').click();
await page.waitForTimeout(900);
const links = await page.evaluate(() => {
  const dd = document.querySelector('.video-share-dropdown');
  const top = document.querySelector('.dropdown-top');
  const qr = !!top?.querySelector('canvas');
  return {
    popVisible: getComputedStyle(document.querySelector('.video-share-popover')).display !== 'none',
    nativeTopShown: top ? getComputedStyle(top).display !== 'none' : false,
    qrCanvas: qr,
    bottom: dd ? Math.round(dd.getBoundingClientRect().bottom) : 0,
    viewportH: window.innerHeight,
  };
});
console.log('  ', JSON.stringify(links));
check('「链接与二维码」页签下原生预览可见', links.nativeTopShown);
check('官方二维码 canvas 保留', links.qrCanvas);
check('原生预览未超出视口', links.bottom <= links.viewportH, `底边=${links.bottom}`);

await page.locator('.bsf-tab[data-tab="friends"]').click();
await page.waitForTimeout(800);
s = await snap();
check('切回「分享给好友」正常', s.popVisible && s.footerClipped <= 0);

// ------------------------------------------------------------ 12. 发送

section('12. 发送链路：关闭浮层 + 页面 toast + 清空现场');

// 先把已有的选择清空（前面的用例已经选过第一个好友了）
const preset = (await snap()).selectedMids;
for (const mid of preset) {
  const el = page.locator(`.bsf-view--friends .bsf-grid .bsf-user[data-mid="${mid}"]`).first();
  if (await el.count()) {
    await el.click({ timeout: 10000 });
    await page.waitForTimeout(300);
  }
}

// 选两个好友 —— 一次分享给多人，才会生成「最近分享人合集」
const gridUsers = page.locator('.bsf-view--friends .bsf-grid .bsf-user');
for (const idx of [0, 1]) {
  const u = gridUsers.nth(idx);
  await u.scrollIntoViewIfNeeded();
  await u.click({ timeout: 10000 });
  await page.waitForTimeout(300);
}
s = await snap();
check('两个好友已选中', s.selectedMids.length === 2, JSON.stringify(s.selectedMids));

// 顺便补一句评价，验证发送后会被清空
await page.locator('.bsf-comment').fill('这条视频不错');
await page.waitForTimeout(300);

await page.locator('.bsf-send').click({ timeout: 10000 });

// 发送过程中浮层不能消失（要看得见「发送中…」）
await page.waitForTimeout(400);
const during = await snap();
check('发送过程中浮层没有消失', during.popVisible);

// 等待发送完成：每人发 2 条（链接 + 评价），两人之间还隔 1.1s，
// 固定 sleep 容易读到一半 —— 等 toast 冒出来再读（toast 只活 3 秒）
await page.waitForSelector('.bsf-toast', { timeout: 20000 }).catch(() => {});
// 浮层收起有原生过渡，等它走完再断言
await page.waitForTimeout(800);
const sent = await snap();
const stubCount = await page.evaluate(() => (window.__STUB__ || []).length);
console.log('  ', JSON.stringify({
  toast: sent.toast, toastClass: sent.toastClass, popVisible: sent.popVisible,
  selected: sent.selected, comment: sent.comment, count: stubCount,
}));
check('私信已发出（2 人 × 2 条）', stubCount === 4, `count=${stubCount}`);
check('发送成功弹出页面级 toast', /成功/.test(sent.toast), sent.toast);
check('toast 是成功态', sent.toastClass.includes('bsf-toast--success'), sent.toastClass);
check('发送后分享浮层已收起', !sent.popVisible);
check('发送后选中记录已清空', sent.selected === 0, `selected=${sent.selected}`);
check('发送后评价内容已清空', sent.comment === '', `comment="${sent.comment}"`);

await page.screenshot({ path: 'tools/shot-ui-3-send.png' });

// ------------------------------------------------------------ 13. 最近分享人合集

section('13. 最近分享人合集：排在最近联系人第一位 + 一键全选');
// 重新打开面板
await page.mouse.move(700, 300, { steps: 8 });
await page.waitForTimeout(500);
await page.locator('#share-btn-outer').hover({ timeout: 15000 });
await page.waitForTimeout(1500);
s = await snap();
console.log('  ', JSON.stringify(s.group));
check('面板重新展开', s.popVisible);
check('多人分享后出现「最近分享人合集」', s.group.exists);
check('合集排在最近联系人第一位', s.group.isFirst);
check('合集叠放了成员头像', s.group.faces === 2, `faces=${s.group.faces}`);

// 点合集 → 一键全选那批人
if (s.group.exists) {
  await page.locator('.bsf-group').click({ timeout: 10000 });
  await page.waitForTimeout(500);
  s = await snap();
  check('点合集能一键全选上次分享的人', s.selectedMids.length === 2, JSON.stringify(s.selectedMids));
  check('合集显示为已选中', s.group.selected);
}
await page.screenshot({ path: 'tools/shot-ui-4-group.png' });

// ------------------------------------------------------------ 14. 一键清空本机分享记录

section('14. 一键清空本机的分享记录');
// 面板在上一节仍是展开的；这一节放在最后，因为它会清掉最近联系人记录
const clearBtn = page.locator('.bsf-section-clear');
const clearCount = await clearBtn.count();
check('最近联系人栏有「清空」入口', clearCount === 1, `count=${clearCount}`);

if (clearCount === 1) {
  await clearBtn.click({ timeout: 10000 });
  await page.waitForTimeout(700);

  const after = await snap();
  check('点「清空」后最近联系人整栏消失', !after.recentStrip, JSON.stringify(after.recentStrip));
  check('点「清空」后页面给出提示', /清空/.test(after.toast), after.toast);
  check('点「清空」后面板仍在', after.popVisible);

  // 存储里的记录也真的删掉了（不只是界面上的）
  const sw = await getExtensionWorker(ctx);
  const left = sw
    ? await sw.evaluate(async () => {
        const all = await chrome.storage.local.get(null);
        return Object.keys(all).filter((k) => k.startsWith('bsf.recent.v1.')).length;
      })
    : -1;
  check('扩展存储里的分享记录已删除', left === 0, `剩余 ${left} 个键`);
}

console.log(`\n================ 结果：${pass} 通过 / ${fail} 失败 ================`);
console.log('ERRORS:', errs.length ? errs : 'none');
await ctx.close();
process.exit(fail ? 1 : 0);

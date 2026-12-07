/**
 * 端到端验证（打桩登录态）：
 * 在网络层拦截 B 站接口并返回构造数据，
 * 验证「关注列表 / 最近联系人 / 卡片头像 / 私信构造 / 分页 / 搜索」全链路。
 *
 * 关键：内容脚本运行在隔离世界，覆盖页面主世界的 window.fetch 对它无效，
 * 因此必须用网络层拦截（route.fulfill）才能真正命中内容脚本发出的请求。
 * 拦截响应需带 CORS 头，否则浏览器仍会拦截跨域读取。
 *
 * 全程不触碰真实账号，不发送真实消息。
 */
import { launchWithExtension, getExtensionWorker } from './loader.mjs';

const ctx = await launchWithExtension('.pwe2e');
const page = await ctx.newPage();
const errs = [];

/**
 * 清空扩展存储。
 *
 * 「最近联系人」来自本地分享记录，扩展存储会跨会话保留，
 * 所以每次跑测试前都要清干净，否则「没有分享记录时不显示这一栏」
 * 这条断言在第二次运行时就会失效。
 */
async function resetExtensionStorage() {
  const sw = await getExtensionWorker(ctx);
  if (!sw) {
    console.warn('[warn] 拿不到扩展 Service Worker，扩展存储可能没清干净');
    return false;
  }
  await sw.evaluate(async () => {
    await chrome.storage.local.clear();
  });
  return true;
}

/**
 * 站点自身在「伪登录态」下抛出的错误，与本扩展无关。
 * 我们把 nav 打桩成已登录，B 站顶栏按登录用户渲染（头像 / 会员 / B 币），
 * 但服务端并没有这个会话，顶栏读不到字段就抛了 TypeError。
 */
const isSiteNoise = (text) =>
  /bili-header\.umd\.js/.test(text) || /Failed to load resource/.test(text);

page.on('pageerror', (e) => {
  const text = String(e.stack || e);
  if (isSiteNoise(text)) return;
  errs.push(text.slice(0, 600));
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

/** 记录被请求过的接口路径，用来断言「不再调用最近会话接口」 */
const requested = new Set();

await page.route(/bilibili\.com\/(x\/|session_svr|web_im)/, async (route) => {
  const url = new URL(route.request().url());
  const p = url.pathname;
  requested.add(p);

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
    const total = 137, size = 50;
    const start = (pn - 1) * size;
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
  if (p === '/web_im/v1/web_im/send_msg') {
    const body = route.request().postData() || '';
    await page.evaluate((b) => { (window.__STUB__ ||= []).push({ body: b, kind: 'im' }); }, body);
    return route.fulfill({ headers: CORS, body: JSON.stringify(ok({ msg_key: 'stub', msg_id: 1 })) });
  }
  if (p === '/x/dynamic/feed/create/dyn') {
    const body = route.request().postData() || '';
    await page.evaluate((b) => { (window.__STUB__ ||= []).push({ body: b, kind: 'dyn' }); }, body);
    return route.fulfill({ headers: CORS, body: JSON.stringify(ok({ dyn_id: 'stub123' })) });
  }
  return route.continue();
});

/** 在页面内派发真实可点击事件（避免 Playwright 真实鼠标触发 B 站 popover 关闭逻辑） */
const clickIn = (sel, idx = 0) => page.evaluate(({ sel, idx }) => {
  const els = document.querySelectorAll(sel);
  const el = els[idx];
  if (!el) throw new Error('not found: ' + sel + '[' + idx + ']');
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
  el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
}, { sel, idx });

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

await page.setViewportSize({ width: 1440, height: 900 });
const storageCleared = await resetExtensionStorage();
check('扩展存储已清空', storageCleared);
await page.goto('https://www.bilibili.com/video/BV1GJ411x7h7', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(5000);
await page.locator('#share-btn-outer').hover();
await page.waitForTimeout(3500);

// ------------------------------------------------------------ 1. 面板状态

section('1. 面板渲染');
const state = await page.evaluate(() => ({
  recent: [...document.querySelectorAll('.bsf-recent .bsf-user-name')].map((e) => e.textContent.trim()),
  recentMids: [...document.querySelectorAll('.bsf-recent .bsf-user')].map((e) => e.dataset.mid),
  gridCount: document.querySelectorAll('.bsf-view--friends .bsf-grid .bsf-user').length,
  sections: [...document.querySelectorAll('.bsf-section-title')].map((e) => e.textContent.trim()),
  moreBtn: document.querySelector('.bsf-more')?.textContent.trim(),
  tags: [...document.querySelectorAll('.bsf-user-tag')].map((e) => e.textContent.trim()),
  loginPrompt: !!document.querySelector('.bsf-login'),
  avatarSrc: document.querySelector('.bsf-user-avatar img')?.getAttribute('src'),
  moreText: document.querySelector('.bsf-more-text')?.textContent.trim(),
}));
console.log('  ', JSON.stringify(state));
check('没有分享记录时不显示「最近联系人」栏', state.recent.length === 0, JSON.stringify(state.recent));
check('关注列表已渲染 50 条', state.gridCount === 50, `count=${state.gridCount}`);
check('分组标题只有「我的关注」', state.sections.join('|') === '我的关注50/137', state.sections.join('|'));
check('「加载更多」按钮存在', state.moreBtn === '加载更多', state.moreBtn);
check('特殊标记已渲染', state.tags.includes('特别关注') && state.tags.includes('互关'), JSON.stringify(state.tags));
check('已登录时不显示登录提示', !state.loginPrompt);
check('头像走的是官方资源', /hdslb\.com/.test(state.avatarSrc || ''), state.avatarSrc);
check(
  '不再调用「最近会话」接口',
  !requested.has('/session_svr/v1/session_svr/get_sessions'),
  [...requested].join('|')
);

// ------------------------------------------------------------ 2. 分页

section('2. 分页加载');
const before = await page.locator('.bsf-view--friends .bsf-grid .bsf-user').count();
await clickIn('.bsf-more');
await page.waitForTimeout(2500);
const after = await page.locator('.bsf-view--friends .bsf-grid .bsf-user').count();
console.log(`  ${before} -> ${after}`);
check('点「加载更多」后追加一页', after === before + 50, `${before} -> ${after}`);
check('「加载更多」按钮仍然存在', (await page.locator('.bsf-more').count()) === 1);

// ------------------------------------------------------------ 3. 搜索

section('3. 搜索');
await page.locator('.bsf-search-input').fill('搜索');
await page.waitForTimeout(1500);
const searched = await page.evaluate(() => ({
  sections: [...document.querySelectorAll('.bsf-section-title')].map((e) => e.textContent.trim()),
  count: document.querySelectorAll('.bsf-view--friends .bsf-grid .bsf-user').length,
  names: [...document.querySelectorAll('.bsf-view--friends .bsf-grid .bsf-user-name')].map((e) => e.textContent.trim()).slice(0, 5),
}));
console.log('  ', JSON.stringify(searched));
check('搜索结果只有 1 条', searched.count === 1, `count=${searched.count}`);
check('搜索结果分组正确', searched.sections.join('|') === '搜索结果1', searched.sections.join('|'));
check('搜索结果名字正确', searched.names[0] === '搜索到的用户', searched.names[0]);

await page.locator('.bsf-search-input').fill('');
await page.waitForTimeout(1500);
const restored = await page.locator('.bsf-view--friends .bsf-grid .bsf-user').count();
check('清空搜索后恢复完整列表', restored === after, `${restored}`);

// ------------------------------------------------------------ 4. 选中 + 发送

section('4. 选中好友并发送');
await clickIn('.bsf-view--friends .bsf-grid .bsf-user', 0);
await clickIn('.bsf-view--friends .bsf-grid .bsf-user', 1);
await page.locator('.bsf-comment').fill('这条视频不错，强烈推荐！');
await page.waitForTimeout(300);
const sendText = await page.locator('.bsf-send').textContent();
const hint = await page.locator('.bsf-selected-hint').textContent();
const picked = await page.locator('.bsf-user.is-selected').count();
console.log(`  按钮=${sendText} 提示=${hint} 选中=${picked}`);
check('发送按钮显示人数', sendText.includes('2'), sendText);
check('已选提示列出好友', /关注用户30000/.test(hint) && /关注用户30001/.test(hint), hint);
check('两个好友被标记为选中', picked === 2, `count=${picked}`);

await clickIn('.bsf-send');
// 一次分享现在是「链接 +（可选）评价」两条，耗时比原来短；
// toast 只存活 3 秒，所以等它出现再读，别用固定 sleep
await page.waitForSelector('.bsf-toast', { timeout: 20000 }).catch(() => {});
// 浮层收起有原生过渡，等它真的藏起来再断言
await page
  .waitForFunction(
    () => {
      const el = document.querySelector('.video-share-popover');
      return !!el && getComputedStyle(el).display === 'none';
    },
    { timeout: 8000 }
  )
  .catch(() => {});
const sent = await page.evaluate(() => ({
  toast: document.querySelector('.bsf-toast-text')?.textContent.trim(),
  toastClass: document.querySelector('.bsf-toast')?.className || '',
  popVisible: getComputedStyle(document.querySelector('.video-share-popover')).display !== 'none',
  selected: document.querySelectorAll('.bsf-user.is-selected').length,
  comment: document.querySelector('.bsf-comment')?.value ?? '',
  keyword: document.querySelector('.bsf-search-input')?.value ?? '',
  list: (window.__STUB__ || []).map((s) => ({ kind: s.kind, body: s.body })),
}));
console.log('  ', JSON.stringify({
  toast: sent.toast, toastClass: sent.toastClass, popVisible: sent.popVisible,
  selected: sent.selected, comment: sent.comment, count: sent.list.length,
}));
check('四条私信都已发出（2 位好友 × 链接/评价）',
  sent.list.length === 4 && sent.list.every((s) => s.kind === 'im'), `count=${sent.list.length}`);
check('发送成功弹出页面级 toast', /成功/.test(sent.toast || ''), sent.toast);
check('toast 是成功态', sent.toastClass.includes('bsf-toast--success'), sent.toastClass);
check('发送成功后分享浮层已收起', !sent.popVisible);
check('发送后选中记录已清空', sent.selected === 0, `selected=${sent.selected}`);
check('发送后评价内容已清空', sent.comment === '', `comment="${sent.comment}"`);

// ---- 逐条解析：发送顺序必须是「链接 → 评价」
const parseForm = (body) => {
  const out = {};
  for (const [k, v] of new URLSearchParams(body)) out[k] = v;
  return out;
};
const msgs = sent.list.map((s) => {
  const f = parseForm(s.body);
  let content = {};
  try {
    content = JSON.parse(f['msg[content]'] || '{}');
  } catch {
    /* 保持空对象 */
  }
  return {
    receiver: f['msg[receiver_id]'],
    type: f['msg[msg_type]'],
    ts: Number(f['msg[timestamp]']),
    content,
  };
});
console.log('  ', JSON.stringify(msgs.map((m) => ({ r: m.receiver, t: m.type }))));

const first = msgs.slice(0, 2);
const second = msgs.slice(2, 4);
check('消息类型全是 1（文字）',
  msgs.every((m) => m.type === '1'), msgs.map((m) => m.type).join(','));
check('第 1 条是视频链接',
  first[0].content.content === 'https://www.bilibili.com/video/BV1GJ411x7h7', first[0].content.content);
check('第 2 条是评价', first[1].content.content === '这条视频不错，强烈推荐！', first[1].content.content);
check('没有再发封面（消息里只有链接与评价两条）',
  msgs.length === 4 && !msgs.some((m) => m.type === '2'), msgs.map((m) => m.type).join(','));
check('两位好友收到的内容一致',
  second.map((m) => m.content.content).join('|') === first.map((m) => m.content.content).join('|'),
  second.map((m) => m.content.content).join('|'));
check('同一次分享内时间戳严格递增',
  first.every((m, i) => i === 0 || m.ts > first[i - 1].ts),
  first.map((m) => m.ts).join(','));
check('两位好友各自独立成组',
  first.every((m) => m.receiver === first[0].receiver) && second.every((m) => m.receiver === second[0].receiver)
    && first[0].receiver !== second[0].receiver,
  `${first[0].receiver} / ${second[0].receiver}`);

// ------------------------------------------------------------ 5. 最近联系人（栈）+ 合集

section('5. 最近联系人：分享记录 → 栈序 + 最近分享人合集');
const recentMids = await page.evaluate(() =>
  [...document.querySelectorAll('.bsf-recent .bsf-user')].map((e) => e.dataset.mid)
);
console.log('  栈序:', recentMids.join(','));
check('分享后出现「最近联系人」栏', recentMids.length === 2, `count=${recentMids.length}`);
check(
  '按栈序排列（最后分享的排最前）',
  recentMids.join(',') === '30001,30000',
  recentMids.join(',')
);

// ---- 合集：一次分享给 2 个人后，最近联系人第一位应出现「最近分享人合集」
const groupInfo = await page.evaluate(() => {
  const g = document.querySelector('.bsf-group');
  const strip = document.querySelector('.bsf-recent');
  return {
    exists: !!g,
    isFirst: !!strip?.firstElementChild?.classList.contains('bsf-group'),
    faces: g?.querySelectorAll('.bsf-group-face').length || 0,
    name: g?.querySelector('.bsf-group-name')?.textContent.trim(),
    count: g?.querySelector('.bsf-group-count')?.textContent.trim(),
  };
});
console.log('  合集:', JSON.stringify(groupInfo));
check('多人分享后出现「最近分享人合集」', groupInfo.exists);
check('合集排在最近联系人第一位', groupInfo.isFirst);
check('合集叠放了成员头像', groupInfo.faces === 2, `faces=${groupInfo.faces}`);
check('合集文案为「上次分享」', groupInfo.name === '上次分享', groupInfo.name);

// 点合集 → 一键全选那批人
await clickIn('.bsf-group');
await page.waitForTimeout(300);
const groupPicked = await page.evaluate(() => ({
  // 同一个人会同时出现在「最近联系人」横排与「我的关注」网格里，
  // 所以要按唯一 mid 统计，而不是数 DOM 节点
  selected: new Set(
    [...document.querySelectorAll('.bsf-user.is-selected')].map((e) => e.dataset.mid)
  ).size,
  groupSelected: !!document.querySelector('.bsf-group.is-selected'),
  hint: document.querySelector('.bsf-selected-hint')?.textContent.trim(),
}));
console.log('  点合集后:', JSON.stringify(groupPicked));
check('点合集能一键全选上次分享的人', groupPicked.selected === 2, `selected=${groupPicked.selected}`);
check('合集显示为已选中', groupPicked.groupSelected);
check('已选提示列出两人', /30000/.test(groupPicked.hint || '') && /30001/.test(groupPicked.hint || ''), groupPicked.hint);

// 再点一次 → 取消全选
await clickIn('.bsf-group');
await page.waitForTimeout(300);
const groupUnpicked = await page.evaluate(
  () =>
    new Set([...document.querySelectorAll('.bsf-user.is-selected')].map((e) => e.dataset.mid)).size
);
check('再点合集能取消全选', groupUnpicked === 0, `selected=${groupUnpicked}`);

// 再单独分享给 30000 → 它应回到栈顶，且不产生重复项
await clickIn('.bsf-view--friends .bsf-grid .bsf-user', 0); // 选中 30000
await page.waitForTimeout(300);
await clickIn('.bsf-send');
await page.waitForTimeout(5000);
const recentMids2 = await page.evaluate(() =>
  [...document.querySelectorAll('.bsf-recent .bsf-user')].map((e) => e.dataset.mid)
);
console.log('  再次分享后:', recentMids2.join(','));
check('重复分享不产生重复项', recentMids2.length === 2, `count=${recentMids2.length}`);
check(
  '再次分享的人回到栈顶',
  recentMids2.join(',') === '30000,30001',
  recentMids2.join(',')
);

// 单人分享不会把已有的合集抹掉
const groupStill = await page.evaluate(() => !!document.querySelector('.bsf-group'));
check('单人分享后合集依然保留', groupStill);

// 分享记录应当已经落盘（下次打开面板仍然可见）
const stored = await (async () => {
  const sw = await getExtensionWorker(ctx);
  if (!sw) return null;
  return sw.evaluate(async () => {
    const bag = await chrome.storage.local.get('bsf.recent.v1.10001');
    const box = bag?.['bsf.recent.v1.10001'];
    return { items: box?.items ?? null, group: box?.group ?? null };
  });
})();
check('分享记录已写入扩展存储', Array.isArray(stored?.items) && stored.items.length === 2, JSON.stringify(stored?.items));
check(
  '存储里的顺序同样是栈序',
  Array.isArray(stored?.items) && stored.items.map((x) => x.mid).join(',') === '30000,30001',
  Array.isArray(stored?.items) ? stored.items.map((x) => x.mid).join(',') : 'null'
);
check(
  '合集也落盘了（2 位成员）',
  Array.isArray(stored?.group?.users) && stored.group.users.length === 2,
  JSON.stringify(stored?.group)
);

console.log(`\n================ 结果：${pass} 通过 / ${fail} 失败 ================`);
console.log('ERRORS:', errs.length ? errs : 'none');
await page.screenshot({ path: 'tools/shot-e2e.png' });
await ctx.close();
process.exit(fail ? 1 : 0);

/**
 * 结构与视觉验证（**不**打桩登录态，直接跑真实站点）。
 *
 * 这一套检查的是「我们没有破坏原生浮层」：
 *   · 浮层宽度仍是原生 514px，切页签时宽度零跳动；
 *   · 原生预览区（视频封面 + 官方二维码 canvas + 「获取视频分享链接」）完整保留；
 *   · 原生分享渠道（.dropdown-bottom）始终保留；
 *   · 面板内容没有横向溢出（底栏曾经因为 content-box 被裁掉 32px）；
 *   · 页签切换前后的浮层宽度一致。
 *
 * 登录态相关的断言在 tools/e2e-stub.mjs 与 tools/verify-ui.mjs 里。
 */
import { launchWithExtension } from './loader.mjs';

const ctx = await launchWithExtension('.pwver');
const page = await ctx.newPage();
const errs = [];

const isSiteNoise = (text) =>
  /bili-header\.umd\.js/.test(text) || /Failed to load resource/.test(text);

page.on('pageerror', (e) => {
  const text = String(e.stack || e);
  if (isSiteNoise(text)) return;
  errs.push(text.slice(0, 600));
});
page.on('console', (m) => {
  if (m.type() === 'error' && !isSiteNoise(m.text())) {
    errs.push('[console] ' + m.text().slice(0, 300));
  }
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

const snap = async () =>
  page.evaluate(() => {
    const dd = document.querySelector('.video-share-dropdown');
    const pop = document.querySelector('.video-share-popover');
    const top = document.querySelector('.video-share-dropdown .dropdown-top');
    const bottom = document.querySelector('.video-share-dropdown .dropdown-bottom');
    const r = (el) => (el ? el.getBoundingClientRect() : null);
    const dr = r(dd);
    const foot = document.querySelector('.bsf-footer');
    const fr = r(foot);
    return {
      dropdownW: dr ? Math.round(dr.width) : 0,
      dropdownT: dr ? Math.round(dr.top) : 0,
      dropdownB: dr ? Math.round(dr.bottom) : 0,
      popVisible: pop ? getComputedStyle(pop).display !== 'none' : false,
      placement: pop?.getAttribute('x-placement') || '',
      children: [...(dd?.children || [])].map((c) => ({
        cls: c.className,
        display: getComputedStyle(c).display,
        w: Math.round(r(c).width || 0),
      })),
      nativeTopDisplay: top ? getComputedStyle(top).display : null,
      nativeBottomDisplay: bottom ? getComputedStyle(bottom).display : null,
      qrCanvas: !!top?.querySelector('canvas'),
      activeTab: document.querySelector('.bsf-tab.is-active')?.textContent.trim(),
      moreBtn: !!document.querySelector('.bsf-more'),
      repostBtn: !!document.querySelector('.bsf-repost'),
      sendBtn: document.querySelector('.bsf-send')?.textContent,
      // 底栏是否被浮层裁掉（曾经因为 content-box 宽 546px 被裁 32px）
      footerOverflow: fr && dr ? Math.round(fr.right - dr.right) : null,
      // 横向溢出：面板里有没有元素的右边界超过浮层右边界
      horizontalOverflow: [...(dd?.querySelectorAll('*') || [])]
        .filter((el) => {
          const b = el.getBoundingClientRect();
          return b.width > 0 && b.right > dr.right + 1;
        })
        .map((el) => `${el.tagName}.${String(el.className).slice(0, 30)}`)
        .slice(0, 5),
      viewportH: window.innerHeight,
      bodyScrollable: (() => {
        const s = document.querySelector('.bsf-scroll');
        return s ? s.scrollHeight > s.clientHeight + 1 : false;
      })(),
      scrollbarGutter: (() => {
        const s = document.querySelector('.bsf-scroll');
        return s ? s.offsetWidth - s.clientWidth : 0;
      })(),
    };
  });

await page.setViewportSize({ width: 1440, height: 900 });
await page.goto('https://www.bilibili.com/video/BV1GJ411x7h7', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(5000);
await page.locator('#share-btn-outer').hover();
await page.waitForTimeout(2500);

// ------------------------------------------------------------ 1. 好友页签

section('1. 「分享给好友」页签');
const friends = await snap();
console.log('  ', JSON.stringify(friends));
check('浮层已展开', friends.popVisible);
check('浮层宽度为原生 514px', friends.dropdownW === 514, `width=${friends.dropdownW}`);
check('页签栏已注入', friends.children.some((c) => c.cls === 'bsf-slot'));
check('原生预览区在好友页签隐藏', friends.nativeTopDisplay === 'none', String(friends.nativeTopDisplay));
check('原生分享渠道始终保留', friends.nativeBottomDisplay !== 'none', String(friends.nativeBottomDisplay));
check('没有横向溢出', friends.horizontalOverflow.length === 0, JSON.stringify(friends.horizontalOverflow));
check('底栏未被浮层裁切', friends.footerOverflow <= 0, `溢出 ${friends.footerOverflow}px`);
check('浮层整体在视口内', friends.dropdownT >= 0 && friends.dropdownB <= friends.viewportH,
  `top=${friends.dropdownT} bottom=${friends.dropdownB} vh=${friends.viewportH}`);
await page.screenshot({ path: 'tools/shot-friends.png' });

// ------------------------------------------------------------ 2. 链接页签

section('2. 切到「链接与二维码」页签');
await page.locator('.bsf-tab[data-tab="links"]').click();
await page.waitForTimeout(1200);
const links = await snap();
console.log('  ', JSON.stringify(links));
check('页签已切换', links.activeTab === '链接与二维码', links.activeTab);
check('原生预览区已恢复', links.nativeTopDisplay !== 'none', String(links.nativeTopDisplay));
check('官方二维码 canvas 保留', links.qrCanvas);
check('宽度与好友页签一致（零跳动）', links.dropdownW === friends.dropdownW,
  `${friends.dropdownW} -> ${links.dropdownW}`);
check('原生预览未超出视口', links.dropdownB <= links.viewportH,
  `bottom=${links.dropdownB} vh=${links.viewportH}`);
await page.screenshot({ path: 'tools/shot-links2.png' });

// ------------------------------------------------------------ 3. 切回来

section('3. 切回「分享给好友」页签');
await page.locator('.bsf-tab[data-tab="friends"]').click();
await page.waitForTimeout(900);
const back = await snap();
console.log('  ', JSON.stringify(back));
check('页签已切回', back.activeTab === '分享给好友', back.activeTab);
check('宽度仍然一致', back.dropdownW === friends.dropdownW, `${friends.dropdownW} -> ${back.dropdownW}`);
check('没有横向溢出', back.horizontalOverflow.length === 0, JSON.stringify(back.horizontalOverflow));

console.log(`\n================ 结果：${pass} 通过 / ${fail} 失败 ================`);
console.log('ERRORS:', errs.length ? errs : 'none');
await ctx.close();
process.exit(fail ? 1 : 0);

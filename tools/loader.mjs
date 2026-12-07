import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT = ROOT;

/**
 * Chrome 137+ 禁用了 --load-extension，改用 CDP 的 Extensions.loadUnpacked。
 *
 * Chrome 155 实测结论：
 *  - 仅加 `--load-extension` 无效（Chrome 已彻底关闭该命令行开关）；
 *  - 需额外加 `--enable-unsafe-extension-debugging`，否则 `Extensions.loadUnpacked`
 *    虽返回扩展 id，但不会真正注册 content script / 隔离世界；
 *  - `--disable-features=DisableLoadExtensionCommandLineSwitch` 无效；
 *  - `--remote-debugging-pipe` 与 Playwright 冲突，会导致启动异常，不要使用。
 */
export async function launchWithExtension(profile = '.pwext') {
  // 需要指定 Chrome 时设置 CHROME_PATH；否则使用 Playwright 自带 Chromium。
  const executablePath = process.env.CHROME_PATH || undefined;
  const ctx = await chromium.launchPersistentContext(path.join(ROOT, profile), {
    headless: false,
    ...(executablePath ? { executablePath } : {}),
    // Playwright 默认注入 --disable-extensions，会连 CDP 加载的扩展一起禁用，必须移除
    ignoreDefaultArgs: ['--disable-extensions', '--disable-component-extensions-with-background-pages'],
    args: ['--no-sandbox', '--enable-unsafe-extension-debugging'],
  });
  const browser = ctx.browser();
  const cdp = await browser.newBrowserCDPSession();
  try {
    const res = await cdp.send('Extensions.loadUnpacked', { path: EXT });
    console.log('[extension loaded]', JSON.stringify(res));
    // 记下扩展 id：浏览器里还挂着 Chrome 自带组件扩展的 worker，
    // 光按 chrome-extension:// 协议筛会选错对象（它们没有 chrome.storage）。
    ctx.__bsfExtId = res?.id || '';
  } catch (e) {
    console.log('[loadUnpacked failed]', String(e).slice(0, 300));
  }
  return ctx;
}

/**
 * 找到**我们这个扩展**的 Service Worker。
 *
 * 扩展的存储（storage.local）只能在扩展上下文里读写，
 * 而 context.serviceWorkers() 里还混着 Chrome 自带组件扩展的 worker，
 * 必须按扩展 id 精确匹配。
 *
 * @param {import('playwright').BrowserContext} ctx
 * @returns {Promise<import('playwright').Worker|null>}
 */
export async function getExtensionWorker(ctx) {
  const id = ctx.__bsfExtId || '';
  const isOurs = (w) => !!id && (w?.url?.() || '').startsWith(`chrome-extension://${id}/`);
  const existing = ctx.serviceWorkers().filter(isOurs);
  if (existing.length) return existing[0];
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const w = await ctx.waitForEvent('serviceworker', { timeout: 3000 }).catch(() => null);
    if (isOurs(w)) return w;
  }
  return null;
}

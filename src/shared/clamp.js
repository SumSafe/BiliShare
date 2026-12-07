/**
 * 两行截断 —— 跨浏览器一致的 JS 实现。
 *
 * 为什么不能只靠 CSS 的 `-webkit-line-clamp`：
 * Chrome 130+ 把 `display:-webkit-box` 规范化成了 `flow-root`，
 * 新的 line-clamp 实现会**正确画出「N 行 + 省略号」**，
 * 却**不再裁剪溢出的行绘制** —— 实测 Chrome 155 上第 3 行仍然画在盒子外面
 * （页面上找不到对应的 DOM 节点，是纯绘制溢出）。
 * Firefox / Safari 仍是老实现，裁剪正常 —— 于是同一份代码在不同浏览器上表现不一致。
 *
 * 所以这里用 Range 量出**实际断行位置**，把文本直接裁到 N 行能放下的字数，末尾补「…」。
 * CSS 的 line-clamp 保留作双保险（文本裁短后它不会再触发）。
 *
 * 注意：调用前元素必须已经在 DOM 里（否则量不到断行位置）。
 */
(function () {
  const NS = '__BSF_CLAMP';

  /** Range rects → 每行的行顶（同一行可能有多个 rect，top 相同） */
  function lineTops(rects) {
    const tops = [];
    for (const r of rects) {
      const t = Math.round(r.top);
      if (!tops.length || tops[tops.length - 1] !== t) tops.push(t);
    }
    return tops;
  }

  /**
   * 把 el 的文字裁到最多 maxLines 行。
   *
   * @param {HTMLElement} el 目标元素（纯文本内容）
   * @param {number} [maxLines=2]
   */
  function clampLines(el, maxLines = 2) {
    if (!el) return;
    const full = el.dataset.bsfFullText || el.textContent || '';
    if (!full) return;
    el.dataset.bsfFullText = full;

    let node = el.firstChild;
    if (!node || node.nodeType !== 3) {
      el.textContent = full;
      return;
    }
    if (node.data !== full) node.data = full;

    const range = document.createRange();

    /**
     * 取「前 n 个字 + 省略号」占几行。
     * 二分时**必须把省略号算进去** —— 否则裁完再加「…」会多出一个字，
     * 正好把内容挤到第 N+1 行（这正是第一版实现踩的坑）。
     */
    const countLines = (n) => {
      node.data = n < full.length ? full.slice(0, n) + '…' : full;
      range.setStart(node, 0);
      range.setEnd(node, node.length);
      return lineTops([...range.getClientRects()]).length;
    };

    if (countLines(full.length) <= maxLines) {
      node.data = full; // 原文就放得下
      return;
    }

    // 二分：找最后一个「加上省略号后仍不超过 maxLines 行」的字符数
    let lo = 0;
    let hi = full.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (countLines(mid) <= maxLines) lo = mid;
      else hi = mid - 1;
    }

    node.data =
      lo < full.length ? full.slice(0, lo).replace(/\s+$/, '') + '…' : full;
  }

  /**
   * 布局稳定后再裁一次 —— 字体加载完 / 宽度变化后断行会变。
   */
  function clampWhenReady(el, maxLines = 2) {
    if (!el) return;
    clampLines(el, maxLines);
    const again = () => clampLines(el, maxLines);
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(again).catch(() => {});
    }
    setTimeout(again, 80);
  }

  window[NS] = { clampLines, clampWhenReady };
})();

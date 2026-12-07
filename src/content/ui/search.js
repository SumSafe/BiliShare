/**
 * 搜索模块。
 *
 * ── 为什么搜索要单独抽出来 ────────────────────────────────
 * 面板里所有其它输入（评价框）只改自己的内容，不动面板几何；
 * 只有搜索会**整块替换好友区**，导致面板高度突变。
 * 把搜索的「输入 → 防抖 → 请求 → 回写」这条链路独立出来，
 * 才能保证它跟其它交互遵守同一套规则（见 panel.js 的高度锁定）。
 *
 * ── 键盘事件必须被隔离（问题 1 的另一半）──────────────────
 * B 站视频页有全局快捷键（按 q/w/e 等会弹出快捷键面板）。
 * 那些监听器挂在 document / window 上，**捕获阶段**就会收到事件。
 * 用户在搜索框里打字时，事件会冒泡上去 → 站点快捷键被触发 →
 * 它可能顺手 blur 掉输入框、甚至弹出一个遮罩层，
 * 于是「分享框」看起来就自己消失了。
 *
 * 成熟的做法（Ant Design / Element Plus 的输入组件都是这么干的）：
 * **输入框独占键盘事件** —— 在面板内的输入框上打字，
 * 事件不允许外传，站点全局快捷键根本收不到。
 * 评价框同样适用，这条规则对两者一视同仁。
 */
(() => {
  const { debounce } = window.__BSF_DOM;
  const { state, hooks } = window.__BSF_STATE;
  const contacts = window.__BSF_CONTACTS;

  /** 防抖时长（ms）：太短会频繁打接口，太长会让人觉得「没反应」 */
  const DEBOUNCE_MS = 260;

  /** 请求序号：只有最后一次请求的结果才允许写回，避免竞态（旧结果覆盖新结果） */
  let seq = 0;

  /** 真正的搜索请求 */
  const request = debounce(async (kw) => {
    const my = ++seq;
    const trimmed = kw.trim();

    if (!trimmed) {
      state.searchResults = null;
      hooks.refresh?.();
      return;
    }

    hooks.refresh?.();

    const results = await contacts
      .searchContacts(state.nav?.mid || 0, trimmed, state.data)
      .catch(() => []);

    // 期间用户又改了关键词 → 这次结果作废
    if (my !== seq) return;

    state.searchResults = results;
    hooks.refresh?.();
  }, DEBOUNCE_MS);

  /**
   * 绑定搜索框。
   * @param {HTMLInputElement} input
   */
  function bind(input) {
    if (!input) return;

    input.addEventListener('input', (e) => {
      const kw = e.target.value;
      const wasSearching = !!state.keyword.trim();
      const isSearching = !!kw.trim();

      state.keyword = kw;

      // 只在「进出搜索态」时立刻重绘（此时面板要锁定高度），
      // 其余情况等请求回来再重绘，避免每敲一个字就重建一次列表。
      if (wasSearching !== isSearching) hooks.refresh?.();

      request(kw);
    });

    // 回车不提交表单，也不冒泡给站点（站点可能把回车绑成「打开搜索」）
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.keyCode === 13) e.preventDefault();
      e.stopPropagation();
    });
  }

  /** 清空搜索态 */
  function reset() {
    seq++;
    state.keyword = '';
    state.searchResults = null;
  }

  window.__BSF_SEARCH = { bind, reset, DEBOUNCE_MS };
})();

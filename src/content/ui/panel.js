/**
 * 面板编排层。
 *
 * 这是唯一「知道全部」的模块：它把各个叶子模块拼起来，
 * 并负责所有跨模块的动作（加载数据、发送、清空、刷新）。
 * 叶子模块（dom / icons / state / user-item / recent-strip / friends-view /
 * footer / search）互相之间不认识，全部通过这里的编排与 state 通信，
 * 因此任何一个都可以单独替换而不牵动其它人。
 *
 * 面板被渲染进 B 站原生分享浮层内部（.video-share-dropdown），
 * 从而完全复用原生弹层的定位、动画与遮罩，避免出现第二套割裂的浮层。
 *
 * 与原生区的关系（关键）：
 *   .video-share-dropdown 是 flex 列容器，子元素依次为
 *     [我们的页签栏 .bsf-slot] → [我们的面板 .bsf-body] → [原生 .dropdown-top] → [原生 .dropdown-bottom]
 *   「分享给好友」页签：显示 .bsf-body，隐藏原生 .dropdown-top；
 *   「链接与二维码」页签：隐藏 .bsf-body，显示原生 .dropdown-top
 *                        （原生区自带视频预览、官方生成的二维码 canvas 与「获取视频分享链接」按钮，
 *                          无需重画，也就不存在预览重复的问题）。
 */
(() => {
  const api = window.__BSF_API;
  const contacts = window.__BSF_CONTACTS;
  const recentStore = window.__BSF_RECENT;
  const dragFactory = window.__BSF_DRAG?.createDragScroller;
  const toast = window.__BSF_TOAST;

  const { h, esc, sleep, getBvid } = window.__BSF_DOM;
  const ICONS = window.__BSF_ICONS;
  const { state, hooks } = window.__BSF_STATE;
  const { renderFriendsContent } = window.__BSF_FRIENDS_VIEW;
  const { renderFooter, MAX_COMMENT } = window.__BSF_FOOTER;
  const search = window.__BSF_SEARCH;

  const LOGIN_URL =
    'https://passport.bilibili.com/login?returnURL=' + encodeURIComponent(location.href);

  /** 横向拖动控制器（最近联系人那一栏） */
  let drag = null;
  /** 键盘隔离监听是否已装（mount 可能被重复调用） */
  let keyboardGuardInstalled = false;

  // ------------------------------------------------------------------ 挂载

  /**
   * 把页签栏与面板分别挂到指定容器。
   * @param {object} o
   * @param {HTMLElement} o.tabs 页签栏容器
   * @param {HTMLElement} o.body 面板容器
   * @param {(tab:string)=>void} [o.onTabChange] 页签切换回调（用于显隐原生区域）
   * @param {()=>void} [o.onContentChange] 内容/页签变化回调（用于重新分配高度）
   */
  function mount({ tabs, body, onTabChange, onContentChange }) {
    state.tabsHost = tabs;
    state.bodyHost = body;
    state.onTabChange = onTabChange || null;
    state.onContentChange = onContentChange || null;
    state.tab = 'friends';

    // ---- 页签栏
    // tabindex="0"：页签可聚焦 —— 点击时焦点留在组合区内（不会被原生当成
    // 「焦点离开分享按钮」而收起浮层），同时键盘用户也能用 Tab 切换页签。
    tabs.innerHTML = '';
    const tabsEl = h(`
      <div class="bsf-tabs" role="tablist">
        <div class="bsf-tab is-active" data-tab="friends" role="tab" tabindex="0" aria-selected="true">分享给好友</div>
        <div class="bsf-tab" data-tab="links" role="tab" tabindex="0" aria-selected="false">链接与二维码</div>
      </div>
    `);
    tabs.appendChild(tabsEl);
    bindTabEvents(tabsEl);

    // ---- 面板主体
    body.innerHTML = '';

    const root = h('<div class="bsf-root"></div>');

    // 搜索框是静态 DOM：动态区域重建时不销毁它，
    // 否则每次刷新都会丢失焦点并让输入框尺寸塌陷。
    const searchBox = h(`
      <div class="bsf-search" hidden>
        <div class="bsf-search-icon">${ICONS.search}</div>
        <input class="bsf-search-input" type="text" placeholder="搜索你关注的人" autocomplete="off" />
      </div>
    `);

    // 好友列表是面板里唯一的滚动区（.bsf-scroll），
    // 高度由 flex 分配，具体上限由 layout.js 按视口实测写入。
    const friendsView = h('<div class="bsf-view bsf-view--friends bsf-scroll is-active"></div>');

    root.appendChild(searchBox);
    root.appendChild(friendsView);
    root.appendChild(renderRepostBtn());
    root.appendChild(renderFooter());

    body.appendChild(root);
    bindEvents(root);
    search?.bind(searchBox.querySelector('.bsf-search-input'));

    // 横向拖动控制器：事件全部走 root 委托，
    // 好友列表重建后不需要重新绑定，只需要 sync() 刷新一次溢出状态。
    if (dragFactory) {
      drag = dragFactory({
        root,
        onDragChange: (dragging) => {
          state.dragging = !!dragging;
          if (!dragging) state.onDragEnd?.();
        },
      });
    }

    installKeyboardGuard();
    refresh();
    return root;
  }

  /** 切换页签 */
  function setTab(tab) {
    if (state.tab === tab) return;
    state.tab = tab;

    const tabsEl = state.tabsHost?.querySelector('.bsf-tabs');
    tabsEl?.querySelectorAll('.bsf-tab').forEach((t) => {
      const on = t.dataset.tab === tab;
      t.classList.toggle('is-active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });

    const isFriends = tab === 'friends';

    // 「链接与二维码」页签把整个面板收起（连同自身 padding），
    // 让原生预览区紧贴页签栏，不留空隙。
    if (state.bodyHost) state.bodyHost.style.display = isFriends ? '' : 'none';

    state.onTabChange?.(tab);

    // 页签切换改变了组合区的固定块高度，需要重新分配可用高度
    state.onContentChange?.();
  }

  // ------------------------------------------------------------------ 刷新

  /**
   * 刷新动态区域（好友列表 / 视频信息 / 结果提示）。
   * 保留当前页签、搜索词与输入焦点。
   */
  function refresh() {
    const root = state.bodyHost?.querySelector('.bsf-root');
    if (!root) return;

    const keyword = state.keyword;

    // ---- 搜索框：静态节点，只切换显隐（登录且已拿到数据才显示）
    const searchBox = root.querySelector('.bsf-search');
    if (searchBox) {
      const showSearch = !!state.nav?.isLogin && !!state.data;
      searchBox.hidden = !showSearch;
      const input = searchBox.querySelector('.bsf-search-input');
      // 输入框正在被编辑时不要回写，否则会打断用户输入
      if (input && input.value !== keyword && document.activeElement !== input) {
        input.value = keyword;
      }
    }

    // ---- 好友区
    const friendsView = root.querySelector('.bsf-view--friends');
    if (friendsView) {
      applySearchHeightLock(friendsView);
      friendsView.innerHTML = '';
      friendsView.appendChild(
        renderFriendsContent({ state, loadMore, loginUrl: LOGIN_URL, onClearRecent: clearRecent })
      );
      friendsView.classList.toggle('is-active', state.tab === 'friends');
    }

    // ---- 横向列表重建后，刷新「还有多少没露出来」的状态
    drag?.sync();

    // ---- 结果提示
    const oldResult = root.querySelector('.bsf-result');
    if (oldResult) oldResult.remove();
    const res = renderResult();
    if (res) {
      const footer = root.querySelector('.bsf-footer');
      if (footer) footer.before(res);
      else root.appendChild(res);
    }

    // ---- 底栏同步
    root.querySelector('.bsf-footer')?.syncHint?.();

    // ---- 评价框：与 state 同步
    // 评价框是静态 DOM（不随列表重建），发送成功后要把已输入的文字清掉，
    // 靠这里把 state.comment 的变化写回输入框。
    const ta = root.querySelector('.bsf-comment');
    if (ta && ta.value !== state.comment) {
      ta.value = state.comment;
      const counter = root.querySelector('.bsf-comment-count');
      if (counter) counter.textContent = `${state.comment.length}/${MAX_COMMENT}`;
    }

    // ---- 分享模式：视频 / 评论
    // 分享评论时「转发到我的动态」用不了（动态只能转发视频），
    // 评价框的提示语也要跟着改 —— 否则用户在给一条视频写评价。
    const isComment = state.shareTarget?.kind === 'comment';
    const repostBtn = root.querySelector('.bsf-repost');
    if (repostBtn) repostBtn.hidden = isComment;
    if (ta) {
      const placeholder = isComment
        ? '说点什么，让好友更了解这条评论…'
        : '说点什么，让好友更了解你推荐的这条视频…';
      if (ta.placeholder !== placeholder) ta.placeholder = placeholder;
    }

    // ---- 搜索框保持焦点
    const input = root.querySelector('.bsf-search-input');
    if (input && keyword && document.activeElement === input) {
      input.setSelectionRange(keyword.length, keyword.length);
    }

    // ---- 高度重新分配（内容变了，固定块高度也可能变）
    state.onContentChange?.();
  }

  /**
   * 搜索期间**锁定列表高度**。
   *
   * 这是「搜索框一打字分享框就消失」的正解：
   * 搜索结果比「最近联系人 + 我的关注」矮得多，一旦放任面板变矮，
   * 原生浮层（Popper）会重新摆放，浮层在指针底下平移 ——
   * 用户明明还在面板里，浮层却像凭空消失。
   * 面板里其它交互（评价框）都不会引发这种几何突变，
   * 锁住高度就等于把搜索的行为对齐到其它部分。
   */
  function applySearchHeightLock(friendsView) {
    const searching = !!state.keyword.trim();

    if (!searching) {
      state.searchBaseHeight = 0;
      friendsView.classList.remove('is-locked');
      friendsView.style.height = '';
      return;
    }

    if (!state.searchBaseHeight) {
      // 刚进入搜索态：先量下当前可见高度（此刻还是旧内容，量得准）
      const h0 = Math.round(friendsView.getBoundingClientRect().height);
      if (h0 > 0) state.searchBaseHeight = h0;
    }
    if (!state.searchBaseHeight) return;

    friendsView.classList.add('is-locked');
    friendsView.style.height = `${state.searchBaseHeight}px`;
  }

  // ------------------------------------------------------------------ 事件

  function bindTabEvents(tabsEl) {
    tabsEl.addEventListener('click', (e) => {
      const tab = e.target.closest('.bsf-tab');
      if (!tab) return;
      setTab(tab.dataset.tab);
    });
  }

  function bindEvents(root) {
    // ---- 选人（多选）
    root.addEventListener('click', (e) => {
      // 合集头像：一键全选 / 取消全选「上次分享」的那批人
      const groupEl = e.target.closest('.bsf-group');
      if (groupEl) {
        e.preventDefault();
        e.stopPropagation();
        toggleGroup();
        return;
      }

      const item = e.target.closest('.bsf-user');
      if (!item) return;
      const mid = Number(item.dataset.mid);
      if (!mid) return;
      if (state.selected.has(mid)) {
        state.selected.delete(mid);
      } else {
        state.selected.set(mid, findUser(mid));
      }
      syncSelectionClasses();
    });
  }

  /**
   * 把「已选」状态同步到 DOM。
   *
   * 刻意**不重建列表** —— 重建会打断搜索框的焦点与已输入的文字。
   */
  function syncSelectionClasses() {
    const root = state.bodyHost?.querySelector('.bsf-root');
    if (!root) return;

    root.querySelectorAll('.bsf-user[data-mid]').forEach((el) => {
      const mid = Number(el.dataset.mid);
      el.classList.toggle('is-selected', state.selected.has(mid));
    });

    const group = state.data?.group;
    const groupEl = root.querySelector('.bsf-group');
    if (groupEl && Array.isArray(group?.users)) {
      const all = group.users.length > 0 && group.users.every((u) => state.selected.has(u.mid));
      groupEl.classList.toggle('is-selected', all);
    }

    root.querySelector('.bsf-footer')?.syncHint?.();
  }

  /**
   * 全选 / 取消全选「最近分享」的合集。
   *
   * 抖音的做法：点一下合集头像，上次分享的那批人全部选中，
   * 用户改个评价就能直接再发一次。
   */
  function toggleGroup() {
    const group = state.data?.group;
    const users = Array.isArray(group?.users) ? group.users : [];
    if (!users.length) return;

    const allSelected = users.every((u) => state.selected.has(u.mid));
    if (allSelected) {
      users.forEach((u) => state.selected.delete(u.mid));
    } else {
      for (const u of users) state.selected.set(u.mid, u);
    }
    syncSelectionClasses();
  }

  /**
   * 键盘隔离：面板内的输入框独占键盘事件。
   *
   * B 站视频页有全局快捷键（按 q/w/e 会弹出快捷键面板），
   * 那些监听器挂在 document / window 上，我们在输入框里打的字会被它们收走，
   * 于是站点顺手 blur 掉输入框、甚至弹出一层遮罩 ——
   * 表现出来就是「一打字，分享框就没了」。
   *
   * 成熟组件（Ant Design / Element Plus 的 Input）都会做同样的隔离：
   * 输入期间的按键事件不允许外传。
   * 这里在**捕获阶段**就拦下，站点无论在哪个阶段监听都收不到。
   *
   * Esc 例外：交给 visibility.js 处理（它要靠 Esc 收起浮层）。
   */
  function installKeyboardGuard() {
    if (keyboardGuardInstalled) return;
    keyboardGuardInstalled = true;

    const guard = (e) => {
      if (e.key === 'Escape' || e.keyCode === 27) return;
      const t = e.target;
      if (!(t instanceof HTMLElement)) return;
      const editable =
        t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable;
      if (!editable) return;
      if (!state.bodyHost?.contains(t)) return;
      e.stopPropagation();
    };

    document.addEventListener('keydown', guard, true);
    document.addEventListener('keyup', guard, true);
    document.addEventListener('keypress', guard, true);
  }

  // ------------------------------------------------------------------ 数据加载

  /**
   * 拉取面板所需数据。
   *
   * 三块数据分成两拨：
   *   · **必需**：登录信息 + 好友列表 —— 拿不到就没法选人；
   *   · **可选**：视频信息 —— 只有「转发到动态」需要它的 aid，
   *     分享本身只要一个视频号（从地址栏就能拿），
   *     所以它拉不到也不该拖累整个面板。
   */
  async function loadData() {
    if (state.data || state.loading) return;
    state.loading = true;
    refresh();

    // 视频号从地址栏直接取 —— 分享只发一条链接，够用了
    state.bvid = getBvid();

    try {
      const nav = await api.getNav();
      state.nav = nav;
      if (nav.isLogin) {
        state.data = await contacts.loadContacts(nav.mid);
        state.followPage = 1;
      }
    } catch (err) {
      state.result = { kind: 'err', text: '加载失败：' + friendlyError(err) };
    } finally {
      state.loading = false;
      refresh();
    }

    // 视频信息单独拉：失败也不影响选人与分享
    if (state.bvid) {
      api
        .getVideo(state.bvid)
        .then((v) => {
          state.video = v;
          if (v?.bvid) state.bvid = v.bvid;
        })
        .catch(() => {});
    }
  }

  /** 加载更多关注 */
  async function loadMore() {
    if (state.loadingMore || !state.nav?.isLogin || !state.data) return;
    state.loadingMore = true;
    refresh();

    try {
      const next = state.followPage + 1;
      const res = await contacts.loadMoreFollowings(state.nav.mid, next);
      const seen = new Set([...state.data.special, ...state.data.rest].map((u) => u.mid));
      const added = res.list.filter((u) => !seen.has(u.mid));
      state.data.rest = state.data.rest.concat(added);
      state.followPage = next;
    } catch (err) {
      state.result = { kind: 'err', text: '加载更多失败：' + friendlyError(err) };
    } finally {
      state.loadingMore = false;
      refresh();
    }
  }

  /**
   * 清空本机保存的分享记录。
   *
   * 分享记录只落在本机的 storage.local 里（不上传、不同步），
   * 用户有权随时清掉 —— 「最近联系人」栏右侧的「清空」就是入口。
   * 记录没了，这一栏整块不渲染（与「从未分享过」是同一种状态）。
   */
  async function clearRecent() {
    const mid = state.nav?.mid;
    if (!mid || !recentStore?.clear) return;
    try {
      await recentStore.clear(mid);
    } catch (_) {
      /* 忽略：即便存储没删掉，也把界面上的记录清掉 */
    }
    if (state.data) {
      state.data.recent = [];
      state.data.group = null;
    }
    toast.success('已清空本机的分享记录');
    refresh();
  }

  // ------------------------------------------------------------------ 发送

  /**
   * 发送给选中的好友。
   *
   * 成功后的三件事（对应需求）：
   *   1. 清空选中记录与评价文字 —— 下次分享不必手动删；
   *   2. 收起分享浮层；
   *   3. 弹一条页面级 toast 告知结果（浮层已经关了，结果得在页面上说）。
   *
   * 失败时**不关浮层**：错误要留在原地，用户才能看到并重试。
   */
  async function doSend() {
    if (state.sending || state.selected.size === 0) return;

    const targets = [...state.selected.values()];
    const comment = state.comment.trim();
    const bvid = state.bvid || getBvid();

    /*
     * 分享对象有两种：
     *   · 视频 —— 链接就是视频页地址；
     *   · 评论 —— 链接是带评论定位参数的那条地址。
     * 评价的附带方式两者完全一致。
     */
    const target = state.shareTarget;
    const link = target?.link || (bvid ? `https://www.bilibili.com/video/${bvid}` : '');

    if (!link) {
      state.result = { kind: 'err', text: '没有识别出要分享的内容，无法分享' };
      refresh();
      toast.error(state.result.text);
      return;
    }

    state.sending = true;
    state.bodyHost?.querySelector('.bsf-footer')?.syncHint?.();

    let ok = 0;
    const failures = [];
    /** 成功送达的人 —— 待会儿压进「最近联系人」的栈 */
    const sent = [];

    for (let i = 0; i < targets.length; i++) {
      const u = targets[i];
      try {
        await api.sendShareMessage({
          senderUid: state.nav.mid,
          receiverId: u.mid,
          link,
          bvid,
          comment,
        });
        ok++;
        sent.push(u);
      } catch (err) {
        failures.push({ user: u, msg: friendlyError(err) });
      }
      // 私信接口有频率限制，连续发送之间需要间隔
      if (i < targets.length - 1) await sleep(1100);
    }

    // ---- 分享成功的人记入「最近联系人」（栈：最后分享的排在最前）
    if (sent.length && state.nav?.mid && recentStore?.record) {
      const stack = await recentStore.record(state.nav.mid, sent).catch(() => null);
      if (stack && state.data) {
        // 用已有用户的完整资料（昵称/头像/标签）覆盖栈里的快照，顺序按栈来
        const merged = new Map();
        for (const u of state.data.recent || []) merged.set(u.mid, u);
        for (const u of sent) merged.set(u.mid, u);
        state.data.recent = stack.map((rec) => merged.get(rec.mid)).filter(Boolean);
        // 「最近一次多人分享」的合集 —— 面板里排在最近联系人第一位
        const group = await recentStore.getGroup?.(state.nav.mid).catch(() => null);
        if (group) state.data.group = group;
      }
    }

    state.sending = false;
    state.bodyHost?.querySelector('.bsf-footer')?.syncHint?.();

    // ---- 全失败：留在面板里显示错误，选中状态保留，方便重试
    if (ok === 0) {
      state.result = { kind: 'err', text: failures[0]?.msg || '发送失败，请稍后重试' };
      refresh();
      toast.error(state.result.text);
      return;
    }

    // ---- 部分失败：保留失败的人，浮层不关，让用户补发
    if (failures.length) {
      state.selected.clear();
      for (const f of failures) state.selected.set(f.user.mid, f.user);
      state.result = {
        kind: 'warn',
        text: `已分享给 ${ok} 位好友，${failures.length} 位失败（${failures[0].msg}）`,
      };
      refresh();
      toast.warning(state.result.text);
      return;
    }

    // ---- 全部成功
    const text =
      state.shareTarget?.kind === 'comment'
        ? `已成功分享这条评论给 ${ok} 位好友${comment ? '，并附上了你的评价' : ''}`
        : `已成功分享给 ${ok} 位好友${comment ? '，并附上了你的评价' : ''}`;
    clearAfterSend();
    toast.success(text);
    hooks.dismiss?.();
  }

  /** 分享成功后清场：选中名单、评价文字、搜索条件、结果提示 */
  function clearAfterSend() {
    state.selected.clear();
    state.comment = '';
    state.result = null;
    state.shareTarget = null;
    search?.reset();

    // 搜索框也是静态 DOM，输入框可能正聚焦着 —— 直接把 DOM 值清掉
    const input = state.bodyHost?.querySelector('.bsf-search-input');
    if (input) input.value = '';

    refresh();
  }

  /**
   * 转发视频到自己的动态。
   *
   * 与「分享给好友」是两条独立链路：
   *   私信走 web_im/v1/web_im/send_msg，转发动态走 x/dynamic/feed/create/dyn。
   * 转发动态是公开行为，因此额外做一次确认。
   */
  async function doRepost() {
    if (state.posting) return;
    if (!state.nav?.isLogin) {
      state.result = { kind: 'err', text: '请先登录 B 站账号' };
      refresh();
      toast.error(state.result.text);
      return;
    }
    if (!state.video?.aid) {
      state.result = { kind: 'err', text: '正在获取视频信息，请稍候再试' };
      refresh();
      toast.error(state.result.text);
      return;
    }

    const comment = state.comment.trim();
    const confirmed = window.confirm(
      '转发到动态会公开发布到你的主页，确定继续吗？' + (comment ? `\n\n附带评价：${comment}` : '')
    );
    if (!confirmed) return;

    state.posting = true;
    const btn = state.bodyHost?.querySelector('.bsf-repost');
    if (btn) {
      btn.disabled = true;
      btn.classList.add('is-busy');
    }

    try {
      await api.repostDynamic({
        aid: state.video.aid,
        comment,
      });
      state.result = null;
      toast.success('已转发到你的动态');
    } catch (err) {
      state.result = { kind: 'err', text: '转发失败：' + friendlyError(err) };
      toast.error(state.result.text);
    } finally {
      state.posting = false;
      if (btn) {
        btn.disabled = false;
        btn.classList.remove('is-busy');
      }
      refresh();
    }
  }

  /** 「转发到动态」按钮 —— 与私信发送相互独立 */
  function renderRepostBtn() {
    const btn = h(`
      <button class="bsf-repost" type="button">
        <span class="bsf-repost-icon">${ICONS.repost}</span>
        转发到我的动态
      </button>
    `);
    btn.addEventListener('click', () => doRepost());
    return btn;
  }

  function renderResult() {
    if (!state.result) return null;
    const { kind, text } = state.result;
    const el = h(`
      <div class="bsf-result bsf-result--${kind}">
        <span class="bsf-result-icon">${kind === 'warn' ? ICONS.warn : ICONS.error}</span>
        <span class="bsf-result-text">${esc(text)}</span>
        <span class="bsf-result-close">${ICONS.close}</span>
      </div>
    `);
    el.querySelector('.bsf-result-close').addEventListener('click', () => {
      state.result = null;
      el.remove();
    });
    return el;
  }

  function findUser(mid) {
    const all = [
      ...(state.data?.recent || []),
      ...(state.data?.special || []),
      ...(state.data?.rest || []),
      ...(state.data?.group?.users || []),
      ...(state.searchResults || []),
    ];
    return all.find((u) => u.mid === mid) || { mid, name: '用户', face: '' };
  }

  function friendlyError(err) {
    const code = err?.code;
    const map = {
      21047: '对方未关注你，最多只能发送 1 条私信',
      21020: '发送太频繁，请稍后再试',
      21046: '发送过于频繁，请 24 小时后再试',
      21015: '你的账号未绑定手机号，无法发送私信',
      25003: '对方隐私设置不允许你发送消息',
      25005: '你已拉黑对方，请先解除拉黑',
      21026: '不能给自己发送消息',
      21007: '消息内容过长',
      '-101': '登录状态已失效，请重新登录',
      '-111': 'CSRF 校验失败，请刷新页面重试',
      '-352': '请求被风控拦截，请稍后重试',
      '-412': '请求被风控拦截，请稍后重试',
    };
    if (map[code]) return map[code];
    if (err?.message) return err.message;
    return '发送失败';
  }

  // ------------------------------------------------------------------ 分享目标

  /**
   * 切换分享对象（视频 ↔ 评论）。
   *
   * 评论分享面板与视频分享面板是同一块 UI：
   * 好友列表、评价框、发送按钮全都一样，
   * 变的只是「发出去的链接」与顶部那条上下文说明。
   *
   * @param {null|{kind:'video'|'comment', link?:string, comment?:object}} target
   */
  function setShareTarget(target) {
    state.shareTarget = target || null;
    refresh();
  }

  // ------------------------------------------------------------------ 装配

  hooks.refresh = refresh;
  hooks.doSend = doSend;

  window.__BSF_PANEL = {
    mount,
    setShareTarget,
    loadData,
    /** 浮层重新显示后调用：刷新横向列表的溢出状态（箭头是否出现） */
    syncOverflow: () => drag?.sync(),
  };
})();

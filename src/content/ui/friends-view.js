/**
 * 好友区视图（搜索结果 / 最近联系人 / 我的关注 / 空态 / 加载态）。
 *
 * 与「最近联系人」横排分开，因为两者的排版规则完全不同：
 * 横排是固定宽度、横向滚动；这里是六列网格、纵向流动。
 *
 * 本模块是**纯渲染**的：不发请求、不改状态，
 * 需要触发副作用时通过 ctx 上挂的回调（loadMore）。
 */
(() => {
  const { h } = window.__BSF_DOM;
  const ICONS = window.__BSF_ICONS;
  const { renderUserItem } = window.__BSF_USER_ITEM;
  const { renderRecentStrip } = window.__BSF_RECENT_STRIP;

  /** 空态 */
  function renderEmpty(text) {
    return h(`
      <div class="bsf-state">
        <div class="bsf-state-icon">${ICONS.empty}</div>
        <div>${text}</div>
      </div>
    `);
  }

  /** 加载态 */
  function renderLoading() {
    return h('<div class="bsf-state"><div class="bsf-spinner"></div>正在加载可分享的好友…</div>');
  }

  /**
   * 好友视图内容（不含页签与底栏）。
   *
   * @param {object} ctx { state, loadMore, loginUrl }
   */
  function renderFriendsContent(ctx) {
    const { state } = ctx;
    const frag = document.createDocumentFragment();

    // 加载中优先展示 spinner，避免出现空白面板
    if (state.loading && !state.data) {
      frag.appendChild(renderLoading());
      return frag;
    }

    // nav 尚未拿到 —— 说明还没开始请求，或请求失败
    if (!state.nav) {
      if (state.result?.kind === 'err') {
        frag.appendChild(renderEmpty(state.result.text));
      } else {
        frag.appendChild(renderLoading());
      }
      return frag;
    }

    if (!state.nav.isLogin) {
      frag.appendChild(
        h(`
          <div class="bsf-state">
            <div class="bsf-state-icon">${ICONS.empty}</div>
            <div>登录后即可把视频分享给好友</div>
            <a class="bsf-login" href="${ctx.loginUrl}" target="_blank" rel="noopener">去登录</a>
          </div>
        `)
      );
      return frag;
    }

    if (!state.data) {
      frag.appendChild(renderEmpty('暂时无法获取好友列表，请刷新页面重试'));
      return frag;
    }

    const isSelected = (mid) => state.selected.has(mid);

    // ---- 搜索态
    //
    // 判定用「搜索词」而不是「搜索结果」：
    // 请求还在路上时（防抖 + 网络延迟），搜索词已经变了，
    // 若按结果判定，列表会在「有结果 → 无结果 → 有结果」之间来回闪。
    const searching = !!state.keyword.trim();
    if (searching) {
      const results = state.searchResults;
      // 还没有结果 = 还在等（防抖中 / 请求在路上 / 首次搜索）
      const pending = !results;

      frag.appendChild(
        h(
          `<div class="bsf-section"><div class="bsf-section-title">搜索结果<span class="bsf-section-count">${
            pending ? '' : results.length
          }</span></div></div>`
        )
      );

      const grid = h('<div class="bsf-grid"></div>');
      if (pending) {
        grid.appendChild(renderLoading());
      } else if (!results.length) {
        grid.appendChild(renderEmpty('没有找到相关好友'));
      } else {
        results.forEach((u) => grid.appendChild(renderUserItem(u, isSelected(u.mid))));
      }
      frag.appendChild(grid);
      return frag;
    }

    const { recent, special, rest, group } = state.data;

    // ---- 最近联系人（横排）
    // 没有分享记录时整块都不渲染 —— 「最近」必须有据可依，
    // 而不是把聊天会话硬塞过来充数。
    if (recent.length) {
      const head = h(`
        <div class="bsf-section">
          <div class="bsf-section-title">
            最近联系人
            <span class="bsf-section-count">${recent.length}</span>
            <button class="bsf-section-clear" type="button" title="清除本机保存的分享记录">清空</button>
          </div>
        </div>
      `);
      head.querySelector('.bsf-section-clear')?.addEventListener('click', () => ctx.onClearRecent?.());
      frag.appendChild(head);
      // group = 最近一次「多人分享」的合集，排在横排第一位
      frag.appendChild(renderRecentStrip(recent, group, isSelected));
    }

    // ---- 我的关注（网格）
    const loaded = special.length + rest.length;
    const total = state.data.total || loaded;
    if (loaded) {
      frag.appendChild(
        h(
          `<div class="bsf-section"><div class="bsf-section-title">我的关注<span class="bsf-section-count">${
            loaded < total ? `${loaded}/${total}` : total
          }</span></div></div>`
        )
      );
      const grid = h('<div class="bsf-grid"></div>');
      special.forEach((u) => grid.appendChild(renderUserItem(u, isSelected(u.mid))));
      rest.forEach((u) => grid.appendChild(renderUserItem(u, isSelected(u.mid))));
      frag.appendChild(grid);

      // ---- 加载更多（关注数超过一页时才出现）
      if (loaded < total) {
        const more = h(
          `<button class="bsf-more" type="button">${state.loadingMore ? '加载中…' : '加载更多'}</button>`
        );
        more.addEventListener('click', () => ctx.loadMore());
        frag.appendChild(more);
      }
    } else if (!recent.length) {
      frag.appendChild(renderEmpty('你还没有关注任何人，去关注几个 UP 主试试吧'));
    }

    return frag;
  }

  window.__BSF_FRIENDS_VIEW = { renderFriendsContent, renderEmpty, renderLoading };
})();

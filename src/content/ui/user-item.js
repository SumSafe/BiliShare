/**
 * 单个好友头像单元。
 *
 * 同时服务两个场景：
 *   · 「我的关注」网格里的方头像（44px）
 *   · 「最近联系人」横排里的头像（44px，下面加昵称）
 *
 * 选中态用蓝色描边 + 右下角勾选角标表示（与抖音一致）。
 */
(() => {
  const { h, esc, avatarUrl } = window.__BSF_DOM;
  const ICONS = window.__BSF_ICONS;

  /**
   * 渲染一个好友单元。
   * @param {object} u 用户
   * @param {boolean} selected 是否已选中
   * @returns {HTMLElement}
   */
  function renderUserItem(u, selected) {
    const el = h(`
      <div class="bsf-user${selected ? ' is-selected' : ''}" data-mid="${u.mid}">
        <div class="bsf-user-avatar-wrap">
          <div class="bsf-user-avatar">
            <img src="${avatarUrl(u)}" alt="${esc(u.name)}" loading="lazy" referrerpolicy="no-referrer" draggable="false" />
          </div>
          <!--
            选中角标挂在**外层**定位盒上，不放在 .bsf-user-avatar 里：
            头像自身是 overflow:hidden + border-radius:50% 的圆形裁切区，
            角标放在里面会被圆弧切掉一角（看起来像缺了一块）。
            放到外面就能完整地骑在头像右下角。
          -->
          <div class="bsf-user-check">${ICONS.check}</div>
        </div>
        <div class="bsf-user-name" title="${esc(u.name)}">${esc(u.name)}</div>
      </div>
    `);

    // 头像加载失败时隐藏破图图标，只留首字母占位
    const wrap = el.querySelector('.bsf-user-avatar-wrap');
    const avatar = el.querySelector('.bsf-user-avatar');
    const img = avatar?.querySelector('img');
    if (avatar) {
      avatar.dataset.initial = (u.name || '?').trim().charAt(0) || '?';
    }
    if (img) {
      img.addEventListener('load', () => avatar.classList.add('has-image'));
      img.addEventListener('error', () => {
        img.style.visibility = 'hidden';
        avatar.classList.remove('has-image');
      });
      if (img.complete && img.naturalWidth > 0) avatar.classList.add('has-image');
    }
    if (!u.face) {
      // 没有头像信息时直接不渲染 img，避免出现破图
      img?.remove();
    }

    // 特别关注 / 互关 标签：挂在头像定位盒上，落在头像顶部
    if (u.special) {
      wrap?.appendChild(h('<div class="bsf-user-tag">特别关注</div>'));
    } else if (u.mutual) {
      wrap?.appendChild(h('<div class="bsf-user-tag bsf-user-tag--mutual">互关</div>'));
    }

    return el;
  }

  window.__BSF_USER_ITEM = { renderUserItem };
})();

/**
 * 最近联系人横排（含「最近分享人合集」）。
 *
 * ── 横排头像条 ──────────────────────────────────────────
 * 容器宽度有限，多出来的人被挡在右边，所以这一栏要能左右翻找：
 *   · 拖动翻找（drag-scroll.js）
 *   · 左右箭头按钮（普通鼠标不知道能 Shift+滚轮，箭头是最直观的入口）
 *   · 边缘渐隐遮罩（mask-image，提示右边还有内容）
 *
 * ── 最近分享人合集（抖音的做法）──────────────────────────
 * 用户一次分享给多个人后，下次打开面板时，
 * 在最近联系人的**第一位**放一个「合集头像」：
 * 几个人的头像叠在一起（Ant Design Avatar.Group 的做法：
 * 负 margin 叠放 + 描边分隔），点击即可**一键全选**上次分享的所有人。
 *
 * 为什么放在第一位、为什么做成叠放头像：
 *   · 位置 —— 用户找「上次那批人」时会先看最上面，不用横向拖；
 *   · 形态 —— 叠放头像一眼能看出「这是一组人」而不是某一个人；
 *   · 数量 —— 超过 3 人时最后一张显示 +N，提示还有人被折叠了。
 */
(() => {
  const { h, esc, avatarUrl } = window.__BSF_DOM;
  const ICONS = window.__BSF_ICONS;

  /** 合集头像最多叠几张（再多用 +N 折叠，对齐 Element Plus 的 maxCollapseAvatars） */
  const MAX_STACK = 3;

  /**
   * 渲染合集头像（叠放）。
   *
   * @param {Array} users 成员列表
   * @param {boolean} selected 是否整组都已选中
   */
  function renderGroupAvatar(users, selected) {
    const shown = users.slice(0, MAX_STACK);
    const rest = users.length - shown.length;

    const stack = h('<div class="bsf-group-stack"></div>');
    for (const u of shown) {
      const item = h(`
        <span class="bsf-group-face">
          <img src="${avatarUrl(u)}" alt="${esc(u.name)}" loading="lazy" referrerpolicy="no-referrer" draggable="false" />
        </span>
      `);
      const img = item.querySelector('img');
      img?.addEventListener('load', () => item.classList.add('has-image'));
      img?.addEventListener('error', () => img.remove());
      stack.appendChild(item);
    }
    if (rest > 0) {
      stack.appendChild(h(`<span class="bsf-group-face bsf-group-face--more">+${rest}</span>`));
    }

    const el = h(`
      <div class="bsf-group${selected ? ' is-selected' : ''}" data-group="1"
           title="上次分享给了 ${users.length} 位好友，点击可一键全选">
        <div class="bsf-group-avatar"></div>
        <div class="bsf-group-name">上次分享</div>
        <div class="bsf-group-count">${users.length} 人</div>
      </div>
    `);
    el.querySelector('.bsf-group-avatar').appendChild(stack);
    return el;
  }

  /**
   * 最近联系人横排。
   *
   * @param {Array} recent 最近联系人（栈序，最后分享的在前）
   * @param {object|null} group 最近一次「多人分享」的合集信息
   * @param {(mid:number)=>boolean} isSelected 选中判定
   */
  function renderRecentStrip(recent, group, isSelected) {
    const wrap = h('<div class="bsf-recent-wrap"></div>');
    const strip = h('<div class="bsf-recent" role="list" aria-label="最近联系人"></div>');

    // ---- 合集头像排第一位
    if (group && Array.isArray(group.users) && group.users.length > 1) {
      const all = group.users.every((u) => isSelected(u.mid));
      strip.appendChild(renderGroupAvatar(group.users, all));
    }

    for (const u of recent) {
      strip.appendChild(renderRecentUser(u, isSelected(u.mid)));
    }

    wrap.appendChild(strip);
    wrap.appendChild(
      h(
        `<button class="bsf-recent-arrow bsf-recent-arrow--prev" type="button" data-dir="prev" aria-label="向左翻页">${ICONS.chevron}</button>`
      )
    );
    wrap.appendChild(
      h(
        `<button class="bsf-recent-arrow bsf-recent-arrow--next" type="button" data-dir="next" aria-label="向右翻页">${ICONS.chevron}</button>`
      )
    );
    return wrap;
  }

  /** 最近联系人里的单个头像（横向条内，宽度固定 72px） */
  function renderRecentUser(u, selected) {
    const el = h(`
      <div class="bsf-user bsf-recent-item${selected ? ' is-selected' : ''}" data-mid="${u.mid}">
        <div class="bsf-user-avatar-wrap">
          <div class="bsf-user-avatar">
            <img src="${avatarUrl(u)}" alt="${esc(u.name)}" loading="lazy" referrerpolicy="no-referrer" draggable="false" />
          </div>
          <!-- 角标挂外层定位盒（头像内部是圆形裁切区，会把角标切掉一角） -->
          <div class="bsf-user-check">${ICONS.check}</div>
        </div>
        <div class="bsf-user-name bsf-recent-name" title="${esc(u.name)}">${esc(u.name)}</div>
      </div>
    `);

    const avatar = el.querySelector('.bsf-user-avatar');
    const img = avatar?.querySelector('img');
    if (avatar) avatar.dataset.initial = (u.name || '?').trim().charAt(0) || '?';
    if (img) {
      img.addEventListener('load', () => avatar.classList.add('has-image'));
      img.addEventListener('error', () => {
        img.style.visibility = 'hidden';
        avatar.classList.remove('has-image');
      });
      if (img.complete && img.naturalWidth > 0) avatar.classList.add('has-image');
    }
    if (!u.face) img?.remove();

    return el;
  }

  window.__BSF_RECENT_STRIP = { renderRecentStrip, renderGroupAvatar, MAX_STACK };
})();

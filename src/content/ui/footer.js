/**
 * 底栏：评价输入框 + 已选提示 + 发送按钮。
 *
 * 单独抽出来的原因：底栏是面板里**唯一不参与滚动**的固定块之一，
 * 它的高度会直接影响 layout.js 的高度预算；
 * 而且「评价 + 发送」是一组完整的交互，捆在一个函数里最清楚。
 */
(() => {
  const { h } = window.__BSF_DOM;
  const { state, hooks } = window.__BSF_STATE;

  /** 评价字数上限 */
  const MAX_COMMENT = 200;

  /**
   * 渲染底栏。
   *
   * 返回的元素上挂了一个 `syncHint()` 方法：
   * 选中人数变化时由上层调用它刷新按钮文案与提示，
   * 不用把整个底栏重建（重建会丢输入框焦点与已输入的文字）。
   */
  function renderFooter() {
    const footer = h('<div class="bsf-footer"></div>');

    // ---- 评价输入框
    const commentWrap = h(`
      <div class="bsf-comment-wrap">
        <textarea class="bsf-comment" maxlength="${MAX_COMMENT}" placeholder="说点什么，让好友更了解你推荐的这条视频…"></textarea>
        <div class="bsf-comment-count">0/${MAX_COMMENT}</div>
      </div>
    `);
    const ta = commentWrap.querySelector('.bsf-comment');
    const counter = commentWrap.querySelector('.bsf-comment-count');
    ta.value = state.comment;
    counter.textContent = `${state.comment.length}/${MAX_COMMENT}`;

    ta.addEventListener('input', () => {
      state.comment = ta.value;
      counter.textContent = `${ta.value.length}/${MAX_COMMENT}`;
      counter.classList.toggle('is-over', ta.value.length >= MAX_COMMENT);
    });

    footer.appendChild(commentWrap);

    // ---- 操作区
    const actions = h('<div class="bsf-actions"></div>');
    const hint = h('<div class="bsf-selected-hint"></div>');
    const btn = h('<button class="bsf-send" type="button">发送</button>');
    actions.appendChild(hint);
    actions.appendChild(btn);
    footer.appendChild(actions);

    /**
     * 同步「已选几人 / 发送按钮状态」。
     * 抽成独立方法，是因为选中人数会在多处变化：
     * 点好友头像、点合集头像、点「全选」、发送成功清空……
     */
    function syncHint() {
      const n = state.selected.size;
      btn.disabled = n === 0 || state.sending;
      btn.textContent = state.sending ? '发送中…' : n > 1 ? `发送给 ${n} 位好友` : '发送';
      if (n === 0) {
        hint.textContent = '选择好友后可发送';
      } else {
        const names = [...state.selected.values()].map((u) => u.name).slice(0, 3).join('、');
        hint.textContent = n > 3 ? `已选择 ${names} 等 ${n} 人` : `已选择 ${names}`;
      }
    }
    syncHint();
    footer.syncHint = syncHint;

    btn.addEventListener('click', () => hooks.doSend?.());
    return footer;
  }

  window.__BSF_FOOTER = { renderFooter, MAX_COMMENT };
})();

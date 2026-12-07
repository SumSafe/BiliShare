/**
 * 私信页的视频卡片。
 *
 * 视觉规范对齐 B 站站内的 `bili-video-card__wrap`（搜索页 / 首页的卡片）：
 *   封面（16:9，圆角）+ 时长角标 → 标题（两行省略）→ UP主 + 播放量
 * 结构一一对应，只是类名换成扩展自己的命名空间，避免和站点样式打架。
 *
 * 卡片的所有内容都来自**官方 view 接口**（封面 / 标题 / 时长 / UP主 / 播放量），
 * 由 im-watch.js 在识别到视频链接后传入。
 *
 * 卡片整体是一个 <a target="_blank">：点一下直接跳到视频页。
 */
(() => {
  /** 时长：秒 → 03:21 / 1:02:03 */
  function formatDuration(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
    return h > 0 ? `${h}:${mm}:${String(r).padStart(2, '0')}` : `${mm}:${String(r).padStart(2, '0')}`;
  }

  /** 播放量：12345 → 1.2万 */
  function formatCount(n) {
    const v = Number(n) || 0;
    if (v >= 100000000) return `${(v / 100000000).toFixed(1).replace(/\.0$/, '')}亿`;
    if (v >= 10000) return `${(v / 10000).toFixed(1).replace(/\.0$/, '')}万`;
    return String(v);
  }

  /** 发布时间（秒级时间戳）→ 2026-10-29 */
  function formatDate(ts) {
    const n = Number(ts) || 0;
    if (!n) return '';
    const d = new Date(n * 1000);
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  /**
   * 构造一张视频卡片。
   *
   * @param {object} o
   * @param {string} [o.bvid]
   * @param {number} [o.aid] 只有 av 号时用它拼链接
   * @param {string} [o.link] 完整跳转地址（分享评论时指向那条评论）
   * @param {object} [o.comment] 分享评论时带上 {quote} —— 卡片上方那段引用
   * @param {string} [o.title]
   * @param {string} [o.pic] 封面地址（官方接口给的缩略图）
   * @param {number} [o.duration] 时长（秒）
   * @param {object} [o.owner] {name, face}
   * @param {number} [o.view] 播放量
   * @param {number} [o.like] 点赞数
   * @param {number} [o.pubdate] 发布时间（秒级时间戳）
   * @returns {HTMLElement}
   */
  function buildCard({
    bvid,
    aid,
    link,
    comment,
    title,
    pic,
    duration,
    owner,
    view,
    like,
    pubdate,
  }) {
    const vid = bvid || (aid ? `av${aid}` : '');
    const card = document.createElement('a');
    card.className = 'bsf-im-card';
    // 分享评论时跳到那条评论；普通视频分享跳到视频页
    card.href = link || `https://www.bilibili.com/video/${vid}`;
    card.target = '_blank';
    card.rel = 'noopener noreferrer';
    card.dataset.bsfBvid = bvid || '';
    card.title = tooltip(title, owner, view, like, pubdate);

    // ---- 评论引用（分享评论时才有）
    // 放在封面之前 —— 视觉上就是「卡片上方的一段引用」
    if (comment?.quote) {
      const quote = document.createElement('div');
      quote.className = 'bsf-im-card__quote';
      quote.textContent = comment.quote;
      card.appendChild(quote);
    }

    // ---- 封面
    const cover = document.createElement('div');
    cover.className = 'bsf-im-card__cover';

    if (pic) {
      const img = document.createElement('img');
      img.className = 'bsf-im-card__img';
      img.src = pic;
      img.alt = title || '';
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      cover.appendChild(img);
    }

    if (duration) {
      const dur = document.createElement('span');
      dur.className = 'bsf-im-card__duration';
      dur.textContent = formatDuration(duration);
      cover.appendChild(dur);
    }

    card.appendChild(cover);

    // ---- 标题 + 元信息
    const info = document.createElement('div');
    info.className = 'bsf-im-card__info';

    const titleEl = document.createElement('div');
    titleEl.className = 'bsf-im-card__title';
    titleEl.textContent = title || '';
    info.appendChild(titleEl);

    const meta = document.createElement('div');
    meta.className = 'bsf-im-card__meta';

    if (owner?.face) {
      const face = document.createElement('img');
      face.className = 'bsf-im-card__face';
      face.src = owner.face;
      face.alt = owner?.name || '';
      face.loading = 'lazy';
      face.referrerPolicy = 'no-referrer';
      meta.appendChild(face);
    }

    if (owner?.name) {
      const name = document.createElement('span');
      name.className = 'bsf-im-card__owner';
      name.textContent = owner.name;
      meta.appendChild(name);
    }

    if (view) {
      const dot = document.createElement('span');
      dot.className = 'bsf-im-card__dot';
      dot.textContent = '·';
      meta.appendChild(dot);

      const v = document.createElement('span');
      v.className = 'bsf-im-card__view';
      v.textContent = `${formatCount(view)}播放`;
      meta.appendChild(v);
    }

    if (meta.childNodes.length) info.appendChild(meta);
    card.appendChild(info);

    return card;
  }

  /** 悬停提示：标题 / UP主 / 播放 / 点赞 / 发布日期 */
  function tooltip(title, owner, view, like, pubdate) {
    const parts = [];
    if (title) parts.push(title);
    if (owner?.name) parts.push(`UP主：${owner.name}`);
    if (view) parts.push(`${formatCount(view)}播放`);
    if (like) parts.push(`${formatCount(like)}点赞`);
    const date = formatDate(pubdate);
    if (date) parts.push(`发布于 ${date}`);
    return parts.join(' · ');
  }

  window.__BSF_IM_CARD = { buildCard, formatDuration, formatCount, formatDate };
})();

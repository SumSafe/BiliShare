/**
 * 可分享用户列表 —— 对齐抖音「分享给好友」的选人逻辑。
 *
 * 抖音的排序规则：
 *   1. 顶部横排「最近联系人」（最近分享过的人，优先级最高），
 *      并在第一位放一个「最近分享人合集」，点一下可一键全选上次那批人；
 *   2. 下方「我的关注」列表，特别关注置顶，其余按最常访问排序；
 *   3. 顶部搜索框可实时过滤。
 *
 * B 站对应数据源（全部为官方接口）：
 *   - 最近联系人  → 本地分享记录（见 recent-store.js，栈结构，后分享的在前）
 *   - 最近合集    → 本地分享记录里的「最近一次多人分享」（同样见 recent-store.js）
 *   - 我的关注    → x/relation/followings?order_type=attention
 *   - 搜索        → x/relation/followings/search
 *
 * 「最近联系人」刻意**不**使用 session_svr/get_sessions：
 * 那是聊天会话列表，与「分享过」是两回事，且用户没分享过时也不该显示这一栏。
 */
(() => {
  const api = window.__BSF_API;
  const recent = window.__BSF_RECENT;

  /** 关系属性：0 未关注 / 2 已关注 / 6 互关 / 128 拉黑 */
  const ATTR = { NONE: 0, FOLLOWING: 2, MUTUAL: 6, BLACK: 128 };

  function normalizeRelation(u) {
    const attr = u.attribute ?? ATTR.NONE;
    return {
      mid: u.mid,
      name: u.uname || '',
      face: u.face || '',
      attribute: attr,
      mutual: attr === ATTR.MUTUAL,
      special: u.special === 1 || (Array.isArray(u.tag) && u.tag.includes(-10)),
    };
  }

  /** 分享记录 → 统一的用户结构（保持栈序，不重新排序） */
  function normalizeRecent(rec) {
    return {
      mid: rec.mid,
      name: rec.name || '',
      face: rec.face || '',
      attribute: ATTR.NONE,
      mutual: false,
      special: false,
      ts: rec.ts || 0,
    };
  }

  /**
   * 加载可分享用户。
   * @param {number} mid 自己的 mid
   */
  async function loadContacts(mid) {
    // 分享记录模块理论上一定在（清单里排在本文件之前），但仍留一层降级
    const recentPromise = recent?.list
      ? recent.list(mid).catch(() => [])
      : Promise.resolve([]);
    const groupPromise = recent?.getGroup
      ? recent.getGroup(mid).catch(() => null)
      : Promise.resolve(null);

    const [followingsRes, records, group] = await Promise.all([
      api.getFollowings(mid, { pn: 1, ps: 50, orderType: 'attention' }).catch(() => ({ list: [], total: 0 })),
      recentPromise,
      groupPromise,
    ]);

    // ---- 最近联系人：来自本地分享记录，顺序即栈序（最后分享的在前）
    let recentList = records.map(normalizeRecent).filter((u) => u.mid && u.name);

    // ---- 最近分享人合集：一次分享给多个人时记下的那批人
    const groupUsers = group?.users?.length
      ? group.users.map((u) => normalizeRecent(u))
      : [];

    // 用官方卡片接口刷新昵称与头像；查不到就沿用记录里的快照
    const allMids = [...recentList, ...groupUsers].map((u) => u.mid);
    if (allMids.length) {
      const cards = await api.getUserCards(allMids).catch(() => ({}));
      const refresh = (u) => {
        const c = cards?.[u.mid];
        if (!c) return u;
        return { ...u, name: c.name || u.name, face: c.face || u.face };
      };
      recentList = recentList.map(refresh);
      groupUsers.splice(0, groupUsers.length, ...groupUsers.map(refresh));
    }

    // ---- 我的关注：特别关注置顶，其余保持「最常访问」顺序
    const following = (followingsRes.list || [])
      .map(normalizeRelation)
      .filter((u) => u.mid && u.attribute !== ATTR.BLACK);

    const special = following.filter((u) => u.special);
    const rest = following.filter((u) => !u.special);

    return {
      recent: recentList,
      group: groupUsers.length >= 2 ? { ts: group.ts || 0, users: groupUsers } : null,
      special,
      rest,
      total: followingsRes.total || 0,
    };
  }

  /**
   * 加载更多关注（分页）。
   *
   * 注意：接口按 order_type=attention（「最常访问」）排序，分页边界并不完全稳定，
   * 同一页可能出现重复项、也可能漏掉刚关注的新用户。
   * 因此这里只负责返回本页数据，去重交给调用方（UI 层按 mid 过滤），
   * 并且始终以接口返回的 total 作为「还有多少」的判断依据。
   */
  async function loadMoreFollowings(mid, pn) {
    const res = await api.getFollowings(mid, { pn, ps: 50, orderType: 'attention' });
    return {
      list: (res.list || []).map(normalizeRelation).filter((u) => u.mid && u.attribute !== ATTR.BLACK),
      total: res.total || 0,
    };
  }

  /**
   * 搜索用户：本地先过滤（覆盖已加载的），再用官方搜索接口补充。
   */
  async function searchContacts(mid, keyword, loaded) {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return null;

    const local = [];
    const push = (u) => {
      if (u && u.name && u.name.toLowerCase().includes(kw) && !local.some((x) => x.mid === u.mid)) {
        local.push(u);
      }
    };
    const pool = [
      ...(loaded?.recent || []),
      ...(loaded?.group?.users || []),
      ...(loaded?.special || []),
      ...(loaded?.rest || []),
    ];
    pool.forEach(push);

    // 未登录时 mid 为 0，官方搜索接口不可用，仅返回本地结果
    if (!mid) return local;

    const remote = await api.searchFollowings(mid, keyword).catch(() => []);
    remote.map(normalizeRelation).forEach(push);

    return local;
  }

  window.__BSF_CONTACTS = { loadContacts, loadMoreFollowings, searchContacts, ATTR };
})();

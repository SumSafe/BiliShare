/**
 * 最近联系人 —— 分享记录存储（栈结构）+ 最近分享人合集。
 *
 * ── 为什么不再用 B 站的「最近会话」接口 ─────────────────────
 * 原实现取的是 session_svr/get_sessions，那是**聊天会话**列表：
 *   · 用户只要跟某人聊过天就会出现在里面，跟「分享过」没有半点关系；
 *   · 排序由服务端决定，与本扩展的分享行为无关；
 *   · 用户从未分享过时，这一栏依然会显示一堆人 —— 语义完全不对。
 *
 * 现在的语义：**只有通过本扩展成功分享过的人**才会进入这一栏。
 *
 * ── 数据结构一：栈（后进先出）─────────────────────────────
 * 每次分享成功就把对方压入栈顶，于是：
 *   · 最后分享的人在最前面；
 *   · 再次分享给同一个人，他会重新回到栈顶（而不是多出一条）；
 *   · 栈超出容量时从栈底弹出最久没联系过的人。
 * 这与微信「最近聊天」、抖音「最近联系人」的取舍规则一致。
 *
 * ── 数据结构二：最近分享人合集 ────────────────────────────
 * 用户**一次性**分享给多个人之后，这批人会被记成一个「合集」，
 * 下次打开面板时以叠放头像的形式排在最近联系人的第一位，
 * 点一下就能一键全选（对齐抖音的做法）。
 *
 * 合集的更新规则：
 *   · 只有一次分享**给了 2 人及以上**才会产生/更新合集；
 *   · 之后若只分享给了 1 个人，合集保持不变 ——
 *     单人分享不需要「合集」，更不该把已有的一组人抹掉。
 *
 * ── 存储位置 ───────────────────────────────────────────
 * 扩展的 storage.local：
 *   · MV3 的 Service Worker 随时可能被回收，页面级存储（localStorage）不可靠；
 *   · storage.local 不参与账号同步，符合「本机记录」的语义；
 *   · 按登录账号（mid）分键存放，换号不会串数据。
 *
 * 若扩展存储不可用（例如个别浏览器的实现差异），降级到 localStorage，
 * 保证「分享记录不丢」这个核心能力不因环境差异而失效。
 */
(() => {
  const EXT = window.__BSF_EXT;

  /** 栈容量：超过就把栈底（最久没联系过的人）弹出去 */
  const MAX = 30;

  /** 存储键前缀 + 版本号，便于以后做数据迁移 */
  const KEY_PREFIX = 'bsf.recent.v1.';

  /** 单条记录的字段白名单（写盘前裁剪，避免把多余字段存进去） */
  function sanitize(u, ts) {
    return {
      mid: Number(u?.mid) || 0,
      name: String(u?.name || '').slice(0, 40),
      face: String(u?.face || '').slice(0, 512),
      ts: Number(ts) || 0,
    };
  }

  /** 按栈顺序（最新在前）排序；时间相同则保持数组原有顺序（现代引擎的 sort 是稳定的） */
  function byStackOrder(a, b) {
    return b.ts - a.ts;
  }

  // ---------------------------------------------------------------- 存储后端

  /** 扩展存储可用吗 */
  const hasExtStorage = (() => {
    try {
      return !!(EXT?.storage?.local?.get && EXT?.storage?.local?.set);
    } catch (_) {
      return false;
    }
  })();

  function storageKey(mid) {
    return KEY_PREFIX + mid;
  }

  /**
   * 读取整个存储盒（不排序）。
   *
   * 结构：{ v, items: [...], group: { ts, users: [...] } | null }
   * 老版本（v1）写的数据没有 group 字段，这里补成 null —— 向后兼容。
   */
  async function readBox(mid) {
    const key = storageKey(mid);
    if (hasExtStorage) {
      try {
        const bag = await EXT.storage.local.get(key);
        const box = bag?.[key];
        const items = Array.isArray(box?.items) ? box.items : [];
        const group = normalizeGroup(box?.group);
        return {
          items: items.filter((x) => x && Number(x.mid) > 0),
          group,
        };
      } catch (_) {
        return readLocal(mid);
      }
    }
    return readLocal(mid);
  }

  /** localStorage 降级路径 */
  function readLocal(mid) {
    try {
      const raw = localStorage.getItem(storageKey(mid));
      if (!raw) return { items: [], group: null };
      const box = JSON.parse(raw);
      const items = Array.isArray(box?.items) ? box.items : [];
      return {
        items: items.filter((x) => x && Number(x.mid) > 0),
        group: normalizeGroup(box?.group),
      };
    } catch (_) {
      return { items: [], group: null };
    }
  }

  /** 合集字段的规范化（老数据 / 脏数据一律降级成 null） */
  function normalizeGroup(g) {
    if (!g || !Array.isArray(g.users)) return null;
    const users = g.users
      .map((u) => ({
        mid: Number(u?.mid) || 0,
        name: String(u?.name || '').slice(0, 40),
        face: String(u?.face || '').slice(0, 512),
      }))
      .filter((u) => u.mid > 0);
    if (users.length < 2) return null;
    return { ts: Number(g.ts) || 0, users };
  }

  /** 写入整个存储盒 */
  async function writeBox(mid, box) {
    const key = storageKey(mid);
    const payload = { v: 2, items: box.items || [], group: box.group || null };
    if (hasExtStorage) {
      try {
        await EXT.storage.local.set({ [key]: payload });
        return true;
      } catch (_) {
        /* 落到下面的降级路径 */
      }
    }
    try {
      localStorage.setItem(key, JSON.stringify(payload));
      return true;
    } catch (_) {
      return false;
    }
  }

  // ---------------------------------------------------------------- 对外接口

  /**
   * 读取最近联系人（栈顶在前）。
   * @param {number} mid 登录账号 mid
   * @returns {Promise<Array<{mid:number,name:string,face:string,ts:number}>>}
   */
  async function list(mid) {
    if (!mid) return [];
    const { items } = await readBox(mid);
    return items.slice().sort(byStackOrder).slice(0, MAX);
  }

  /**
   * 读取「最近一次多人分享」的合集。
   * @param {number} mid 登录账号 mid
   * @returns {Promise<{ts:number,users:Array}|null>}
   */
  async function getGroup(mid) {
    if (!mid) return null;
    const { group } = await readBox(mid);
    return group;
  }

  /**
   * 记录一次分享（把对方压入栈顶）。
   *
   * @param {number} mid 登录账号 mid
   * @param {Array|object} users 分享对象；数组按**发送顺序**传入
   * @returns {Promise<Array>} 更新后的栈
   */
  async function record(mid, users) {
    if (!mid) return [];
    const listIn = Array.isArray(users) ? users : users ? [users] : [];
    if (!listIn.length) return list(mid);

    const box = await readBox(mid);
    const items = box.items;

    // 时间戳单调递增：同一次批量分享里也要能区分先后
    let ts = Date.now();
    const lastTs = items.reduce((max, x) => Math.max(max, Number(x.ts) || 0), 0);
    if (ts <= lastTs) ts = lastTs + 1;

    for (const u of listIn) {
      const midNum = Number(u?.mid) || 0;
      if (!midNum) continue;
      // 栈语义：先移除旧的同一人，再压到栈顶 —— 不会重复出现
      for (let i = items.length - 1; i >= 0; i--) {
        if (Number(items[i].mid) === midNum) items.splice(i, 1);
      }
      items.unshift(sanitize({ ...u, mid: midNum }, ts));
      ts += 1;
    }

    // 超过容量就从栈底弹出
    const trimmed = items.slice(0, MAX);

    // ---- 多人分享 → 记成一个「合集」
    // 单人分享不动已有的合集（否则会把「上次一起分享的那批人」抹掉）。
    let group = box.group;
    if (trimmed.length && listIn.length >= 2) {
      group = {
        ts: Date.now(),
        users: listIn
          .map((u) => ({
            mid: Number(u?.mid) || 0,
            name: String(u?.name || '').slice(0, 40),
            face: String(u?.face || '').slice(0, 512),
          }))
          .filter((u) => u.mid > 0),
      };
    }

    await writeBox(mid, { items: trimmed, group });
    return trimmed;
  }

  /** 清空某个账号的分享记录 */
  async function clear(mid) {
    if (!mid) return;
    if (hasExtStorage) {
      try {
        await EXT.storage.local.remove(storageKey(mid));
        return;
      } catch (_) {
        /* 落到降级路径 */
      }
    }
    try {
      localStorage.removeItem(storageKey(mid));
    } catch (_) {
      /* 忽略 */
    }
  }

  window.__BSF_RECENT = { list, getGroup, record, clear, MAX };
})();

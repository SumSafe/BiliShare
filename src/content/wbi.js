/**
 * WBI 签名 —— B 站接口鉴权。
 * 依据官方文档实现：mixin_key 置换表 + 参数排序 + md5。
 * 密钥从 /x/web-interface/nav 的 wbi_img 获取（未登录也可获取）。
 */
(() => {
  const MIXIN_KEY_ENC_TAB = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
    33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40,
    61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11,
    36, 20, 34, 44, 52,
  ];

  // 从图片 URL 中截取密钥：.../bfs/wbi/<32位密钥>.png
  function extractKey(url) {
    if (!url) return '';
    const m = /\/([^/]+)\.(png|jpg|jpeg|webp)$/i.exec(url);
    return m ? m[1] : '';
  }

  function getMixinKey(imgUrl, subUrl) {
    const raw = extractKey(imgUrl) + extractKey(subUrl);
    if (raw.length < 64) return '';
    return MIXIN_KEY_ENC_TAB.map((i) => raw[i]).join('').slice(0, 32);
  }

  /**
   * 对参数做 WBI 签名。
   * @param {object} params 参与签名的参数（不含 wts / w_rid）
   * @param {string} mixinKey 32 位密钥
   * @param {number} [timestamp] 秒级时间戳，便于测试
   * @returns {{wts:number, w_rid:string, signed:object}}
   */
  function encWbi(params, mixinKey, timestamp) {
    const wts = timestamp ?? Math.floor(Date.now() / 1000);
    const cleaned = {};
    for (const [k, v] of Object.entries(params)) {
      cleaned[k] = String(v).replace(/[!'()*]/g, '');
    }
    cleaned.wts = wts;

    const query = Object.keys(cleaned)
      .sort()
      .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(cleaned[k])}`)
      .join('&');

    const w_rid = window.__BSF_MD5.md5(query + mixinKey);
    return { wts, w_rid, signed: { ...cleaned, wts, w_rid } };
  }

  window.__BSF_WBI = { getMixinKey, encWbi, extractKey, MIXIN_KEY_ENC_TAB };
})();

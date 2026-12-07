/**
 * 轻量 MD5 实现 —— 供 WBI 签名使用。
 * 纯本地实现，不引入任何外部依赖 / 外部域名。
 * 算法参考 RFC 1321，输出小写十六进制字符串。
 */
(() => {
  const S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];

  const K = new Uint32Array(64);
  for (let i = 0; i < 64; i++) {
    K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296);
  }

  const add32 = (a, b) => (a + b) & 0xffffffff;
  const rotl = (x, c) => ((x << c) | (x >>> (32 - c))) & 0xffffffff;

  function utf8Bytes(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str);
    // 兜底：手动 UTF-8 编码
    const out = [];
    for (let i = 0; i < str.length; i++) {
      let c = str.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
        const c2 = str.charCodeAt(++i);
        const cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
        out.push(
          0xf0 | (cp >> 18),
          0x80 | ((cp >> 12) & 63),
          0x80 | ((cp >> 6) & 63),
          0x80 | (cp & 63)
        );
      } else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return new Uint8Array(out);
  }

  function md5(message) {
    const bytes = utf8Bytes(String(message));
    const origLen = bytes.length;
    const totalLen = Math.ceil((origLen + 9) / 64) * 64;
    const buf = new Uint8Array(totalLen);
    buf.set(bytes);
    buf[origLen] = 0x80;

    const dv = new DataView(buf.buffer);
    const bitLen = origLen * 8;
    dv.setUint32(totalLen - 8, bitLen >>> 0, true);
    dv.setUint32(totalLen - 4, Math.floor(bitLen / 4294967296), true);

    let a0 = 0x67452301;
    let b0 = 0xefcdab89;
    let c0 = 0x98badcfe;
    let d0 = 0x10325476;

    const M = new Uint32Array(16);
    for (let off = 0; off < totalLen; off += 64) {
      for (let i = 0; i < 16; i++) M[i] = dv.getUint32(off + i * 4, true);

      let A = a0;
      let B = b0;
      let C = c0;
      let D = d0;

      for (let i = 0; i < 64; i++) {
        let F;
        let g;
        if (i < 16) {
          F = (B & C) | (~B & D);
          g = i;
        } else if (i < 32) {
          F = (D & B) | (~D & C);
          g = (5 * i + 1) % 16;
        } else if (i < 48) {
          F = B ^ C ^ D;
          g = (3 * i + 5) % 16;
        } else {
          F = C ^ (B | ~D);
          g = (7 * i) % 16;
        }
        F = (F + A + K[i] + M[g]) & 0xffffffff;
        A = D;
        D = C;
        C = B;
        B = add32(B, rotl(F, S[i]));
      }

      a0 = add32(a0, A);
      b0 = add32(b0, B);
      c0 = add32(c0, C);
      d0 = add32(d0, D);
    }

    // 输出为小端字节序的十六进制
    const le = (n) => {
      let s = '';
      for (let i = 0; i < 4; i++) s += ((n >>> (i * 8)) & 0xff).toString(16).padStart(2, '0');
      return s;
    };
    return le(a0) + le(b0) + le(c0) + le(d0);
  }

  window.__BSF_MD5 = { md5 };
})();

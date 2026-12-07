/**
 * 按各浏览器官方规范打包扩展。
 *
 * 用法：
 *   node tools/pack.mjs               全量打包（Chrome zip + crx、Firefox xpi、Safari 输入）
 *   node tools/pack.mjs --zip-only    只打 Chrome 的 zip（npm run zip），给用户解压加载用
 *
 * 产物（后缀与官方分发格式一致）：
 *   dist/chrome/                          Chrome / Edge 解压目录（开发者模式加载）
 *   dist/bilishare-<ver>.zip              Chrome Web Store 上传包（官方要求 zip，manifest 在根）
 *   dist/bilishare-<ver>.crx              Chrome 自托管 / 企业分发用的 CRX3 包（等价于 --pack-extension）
 *   dist/安装说明.txt                      --zip-only 时给最终用户的三步安装说明
 *   dist/firefox/                         Firefox 解压目录（about:debugging 临时载入）
 *   dist/bilishare-<ver>.xpi              Firefox 附加组件包（XPI 就是改了后缀的 ZIP，官方定义）
 *   dist/safari/                          Safari 打包器输入目录
 *
 * Safari 无法在非 macOS 上出包：官方分发格式是原生 App（.app / App Store），
 * 必须由 Xcode 的 safari-web-extension-packager 生成工程再 Archive，故这里只准备输入目录。
 *
 * 打包只包含运行所需文件，不含 node_modules、调试脚本与临时产物。
 * zip 结构自行实现（store / deflate + CRC32），不依赖外部命令，跨平台可用。
 * CRX3 头（magic + protobuf + RSA-SHA256 签名）同样自行实现，见 buildCrx。
 */
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { buildManifest, TARGETS } from './manifests.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
/**
 * CRX 签名私钥解析顺序：
 *   CRX_KEY 环境变量 → .keys/chrome.pem（Chrome「打包扩展程序」原生产出的私钥）
 *   → .keys/bilishare.pem（本脚本首次运行时自动生成）
 * 同一扩展的不同版本必须用同一把钥匙，否则 Chrome 会当成另一个扩展。
 */
const KEY_FILE = (() => {
  if (process.env.CRX_KEY) return path.resolve(ROOT, process.env.CRX_KEY);
  for (const name of ['chrome.pem', 'bilishare.pem']) {
    const candidate = path.join(ROOT, '.keys', name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return path.join(ROOT, '.keys', 'bilishare.pem');
})();

/**
 * 仅打 zip（`node tools/pack.mjs --zip-only`，即 npm run zip）：
 * 产物就是一个解压后可直接「加载已解压的扩展程序」的目录包，不需要商店审核。
 * 与商店上传用的是同一份 zip —— 内容一致，用户解压即可用。
 */
const ZIP_ONLY = process.argv.includes('--zip-only') || process.argv.includes('--zip');

// ---------------------------------------------------------------- CRC32

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0 ^ -1;
  for (let i = 0; i < buf.length; i++) c = (c >>> 8) ^ CRC_TABLE[(c ^ buf[i]) & 0xff];
  return (c ^ -1) >>> 0;
}

// ---------------------------------------------------------------- zip 写入

class ZipWriter {
  constructor() {
    this.chunks = [];
    this.offset = 0;
    this.entries = [];
  }

  /** 写入一个文件条目（deflate 压缩） */
  addFile(name, data, date) {
    const nameBuf = Buffer.from(name, 'utf8');
    const deflated = zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const body = useDeflate ? deflated : data;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);            // version needed
    local.writeUInt16LE(0x0800, 6);        // flags: UTF-8 名称
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(date.time, 10);
    local.writeUInt16LE(date.date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    this.chunks.push(local, nameBuf, body);
    this.entries.push({ name: nameBuf, crc, compressed: body.length, size: data.length, method, date });
    this.offset += local.length + nameBuf.length + body.length;
  }

  finalize() {
    const central = [];
    let centralSize = 0;
    let localOffset = 0;

    for (const e of this.entries) {
      const header = Buffer.alloc(46);
      header.writeUInt32LE(0x02014b50, 0);
      header.writeUInt16LE(20, 4);         // version made by
      header.writeUInt16LE(20, 6);         // version needed
      header.writeUInt16LE(0x0800, 8);     // flags: UTF-8
      header.writeUInt16LE(e.method, 10);
      header.writeUInt16LE(e.date.time, 12);
      header.writeUInt16LE(e.date.date, 14);
      header.writeUInt32LE(e.crc, 16);
      header.writeUInt32LE(e.compressed, 20);
      header.writeUInt32LE(e.size, 24);
      header.writeUInt16LE(e.name.length, 28);
      header.writeUInt16LE(0, 30);          // extra len
      header.writeUInt16LE(0, 32);          // comment len
      header.writeUInt16LE(0, 34);          // disk number
      header.writeUInt16LE(0, 36);          // internal attrs
      header.writeUInt32LE(0, 38);          // external attrs
      header.writeUInt32LE(localOffset, 42);
      central.push(header, e.name);
      centralSize += header.length + e.name.length;
      localOffset += 30 + e.name.length + e.compressed;
    }

    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(this.entries.length, 8);
    end.writeUInt16LE(this.entries.length, 10);
    end.writeUInt32LE(centralSize, 12);
    end.writeUInt32LE(localOffset, 16);
    end.writeUInt16LE(0, 20);

    return Buffer.concat([...this.chunks, ...central, end]);
  }
}

// ---------------------------------------------------------------- CRX3 写入
// 规范（Chromium components/crx_file/crx3.proto）：
//   message CrxFileHeader { repeated AsymmetricKeyProof sha256_with_rsa = 2;
//                           repeated AsymmetricKeyProof sha256_with_ecdsa = 3;
//                           bytes signed_header_data = 10000; }
//   message AsymmetricKeyProof { bytes public_key = 1; bytes signature = 2; }
//   message SignedData { bytes crx_id = 1; }
// 文件布局：'Cr24' | uint32LE 版本(3) | uint32LE 头长度 | 头 protobuf | zip
// 签名原文：'CRX3 SignedData\0' | uint32LE 长度 | signed_header_data | zip

function varint(value) {
  const bytes = [];
  let n = value;
  while (n > 0x7f) {
    bytes.push((n & 0x7f) | 0x80);
    n = Math.floor(n / 128);
  }
  bytes.push(n);
  return Buffer.from(bytes);
}

function pbBytes(field, payload) {
  return Buffer.concat([varint(field * 8 + 2), varint(payload.length), payload]); // wire type 2
}

function uint32le(value) {
  const buf = Buffer.alloc(4);
  buf.writeUInt32LE(value);
  return buf;
}

/** 私钥长期固定：CRX 的扩展 ID 由公钥决定，换钥会被 Chrome 当成另一个扩展 */
function loadOrCreateKey() {
  if (fs.existsSync(KEY_FILE)) return fs.readFileSync(KEY_FILE, 'utf8');
  fs.mkdirSync(path.dirname(KEY_FILE), { recursive: true });
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  fs.writeFileSync(KEY_FILE, pem, { mode: 0o600 });
  console.log(`[pack] 已生成 CRX 私钥 ${path.relative(ROOT, KEY_FILE)}（务必备份，勿提交仓库）`);
  return pem;
}

/** 扩展 ID 推导：SHA256(SPKI) 取前 16 字节，每个十六进制位映射到 a-p */
function extensionId(publicKeyDer) {
  return crypto
    .createHash('sha256')
    .update(publicKeyDer)
    .digest()
    .subarray(0, 16)
    .toString('hex')
    .replace(/[0-9a-f]/g, (c) => String.fromCharCode(97 + parseInt(c, 16)));
}

function buildCrx(zipBuffer, privateKeyPem) {
  const publicKey = crypto.createPublicKey(privateKeyPem).export({ type: 'spki', format: 'der' });
  const crxId = crypto.createHash('sha256').update(publicKey).digest().subarray(0, 16);

  const signedHeaderData = pbBytes(1, crxId);
  const signature = crypto.sign(
    'sha256',
    Buffer.concat([
      Buffer.from('CRX3 SignedData\0', 'binary'),
      uint32le(signedHeaderData.length),
      signedHeaderData,
      zipBuffer,
    ]),
    privateKeyPem
  );
  const proof = Buffer.concat([pbBytes(1, publicKey), pbBytes(2, signature)]);
  const header = Buffer.concat([pbBytes(2, proof), pbBytes(10000, signedHeaderData)]);

  return {
    crx: Buffer.concat([Buffer.from('Cr24', 'ascii'), uint32le(3), uint32le(header.length), header, zipBuffer]),
    id: extensionId(publicKey),
  };
}

// ---------------------------------------------------------------- 目录工具

function listFiles(absDir, base = absDir) {
  const out = [];
  if (!fs.existsSync(absDir)) return out;
  for (const entry of fs.readdirSync(absDir)) {
    const full = path.join(absDir, entry);
    if (fs.statSync(full).isDirectory()) out.push(...listFiles(full, base));
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from)) {
    const src = path.join(from, entry);
    const dst = path.join(to, entry);
    if (fs.statSync(src).isDirectory()) copyDir(src, dst);
    else fs.copyFileSync(src, dst);
  }
}

/** 把解压目录里的运行文件打成官方认可的归档（manifest.json 必须在根） */
function archiveOf(dir, files, date) {
  const zip = new ZipWriter();
  for (const rel of files) zip.addFile(rel, fs.readFileSync(path.join(dir, rel)), date);
  return zip.finalize();
}

/** 随 zip 一起给最终用户的安装说明（UTF-8 BOM，避免旧版记事本乱码） */
function writeInstallGuide(ver) {
  const text = [
    '分享给好友 · B站视频多选分享',
    '',
    `适用于 Chrome / Edge。版本 ${ver}`,
    '',
    '安装（约 30 秒，不需要商店审核）',
    '1. 把 bilishare-' + ver + '.zip 解压到一个以后不会删的目录，例如 D:\\BiliShare',
    '   （解压后应能直接看到 manifest.json，不要再套一层文件夹）',
    '2. 地址栏打开 chrome://extensions/（Edge 用 edge://extensions/）',
    '3. 打开右上角「开发者模式」',
    '4. 点「加载已解压的扩展程序」，选择第 1 步解压出来的文件夹',
    '',
    '使用',
    '打开任意 B 站视频页，把鼠标移到播放器下方的「分享」按钮上，浮层里就有「分享给好友」页签。',
    '',
    '常见问题',
    '· 提示「清单文件缺失或不可读取」：选错层级了，必须选到直接包含 manifest.json 的那一层',
    '· 每次启动提示「请停用以开发者模式运行的扩展程序」：点 × 关掉即可，扩展照常可用',
    '· 不要拖入 .crx 或 .zip：Chrome 只接受解压后的文件夹，非商店来源的 crx 会被强制禁用',
    '· 更新：删掉旧文件夹，解压新包到同一路径，再到扩展页点「重新加载」',
    '',
  ].join('\r\n');
  fs.writeFileSync(path.join(DIST, '安装说明.txt'), '\ufeff' + text, 'utf8');
}

// ---------------------------------------------------------------- 主流程

const version = buildManifest('chrome').version || '0.0.0';
const now = new Date();
const date = {
  time: ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((now.getSeconds() / 2) & 0x1f),
  date: (((now.getFullYear() - 1980) & 0x7f) << 9) | (((now.getMonth() + 1) & 0x0f) << 5) | (now.getDate() & 0x1f),
};

fs.mkdirSync(DIST, { recursive: true });

// 清掉上一轮的包（含旧命名的 -firefox.zip / -safari.zip），避免 dist 里混着过期产物
// 仅打 zip 时只清 .zip，不碰已生成好的 .crx / .xpi
const staleRe = ZIP_ONLY ? /^bilishare-.*\.zip$/i : /^bilishare-.*\.(zip|crx|xpi)$/i;
for (const entry of fs.readdirSync(DIST)) {
  if (staleRe.test(entry)) fs.rmSync(path.join(DIST, entry), { force: true });
}

const outputs = [];

for (const target of ZIP_ONLY ? TARGETS.filter((t) => t.id === 'chrome') : TARGETS) {
  const manifest = buildManifest(target.id);

  // 1) 生成解压目录（开发者模式 / about:debugging 直接加载）
  const dir = path.join(DIST, target.id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  copyDir(path.join(ROOT, 'src'), path.join(dir, 'src'));

  // Chrome 包里带上 README 与 CHANGELOG —— 商店审核看得到，也方便用户查阅
  // （文件缺失时跳过，不让打包整体失败）
  const extras = target.id === 'chrome' ? ['README.md', 'CHANGELOG.md'] : [];
  const copied = [];
  for (const extra of extras) {
    const file = path.join(ROOT, extra);
    if (!fs.existsSync(file)) continue;
    fs.copyFileSync(file, path.join(dir, extra));
    copied.push(extra);
  }

  const files = ['manifest.json', ...listFiles(path.join(dir, 'src'), dir), ...copied];
  const archive = archiveOf(dir, files, date);
  const kb = (archive.length / 1024).toFixed(1);

  if (target.id === 'chrome') {
    // 官方：商店上传用 .zip，浏览器实际分发 .crx
    const zipFile = path.join(DIST, `bilishare-${version}.zip`);
    fs.writeFileSync(zipFile, archive);
    outputs.push(
      ['Chrome / Edge', 'dist/chrome/', '开发者模式「加载已解压的扩展程序」'],
      ['Chrome 分发包', `dist/${path.basename(zipFile)}`, `${kb} KB · ${files.length} 个文件 · 解压后直接加载`]
    );
    if (!ZIP_ONLY) {
      const { crx, id } = buildCrx(archive, loadOrCreateKey());
      const crxFile = path.join(DIST, `bilishare-${version}.crx`);
      fs.writeFileSync(crxFile, crx);
      outputs.push(
        ['Chrome 商店上传', `dist/${path.basename(zipFile)}`, '同一份 zip，上传后由商店签名分发'],
        ['Chrome 自托管安装', `dist/${path.basename(crxFile)}`, `${(crx.length / 1024).toFixed(1)} KB · CRX3 已签名 · 扩展 ID ${id}`]
      );
    }
  } else if (target.id === 'firefox') {
    // 官方：XPI 就是改了后缀的 ZIP；AMO 提交 zip/xpi 均可，签名后才是可分发的 xpi
    const xpiFile = path.join(DIST, `bilishare-${version}.xpi`);
    fs.writeFileSync(xpiFile, archive);
    outputs.push(
      ['Firefox 临时载入', 'dist/firefox/', 'about:debugging → 临时载入附加组件 → 选 manifest.json'],
      ['Firefox 附加组件包', `dist/${path.basename(xpiFile)}`, `${kb} KB · ${files.length} 个文件 · XPI(ZIP) · 未签名`]
    );
  } else {
    // Safari 官方只分发原生 App（.app / App Store），zip 不是可安装的扩展格式
    outputs.push(['Safari 打包器输入', 'dist/safari/', '需 macOS + Xcode：xcrun safari-web-extension-packager']);
  }
}

// ---------------------------------------------------------------- 输出汇总

// 安装说明永远随 zip 一起产出（.zip 是两种模式下共用的分发物），保证版本号不串
writeInstallGuide(version);

const pad = (rows, i) => Math.max(...rows.map((r) => r[i].length));
const w0 = pad(outputs, 0);
const w1 = pad(outputs, 1);
console.log('');
for (const [a, b, c] of outputs) console.log(`  ${a.padEnd(w0)}  ${b.padEnd(w1)}  ${c}`);

console.log('');
if (ZIP_ONLY) {
  console.log(`[zip] 产物：dist/bilishare-${version}.zip + dist/安装说明.txt（dist/chrome/ 是解压后的同款目录）`);
  console.log('[zip] 给用户的三步：解压 zip（能看到 manifest.json）→ chrome://extensions 开发者模式 → 加载已解压的扩展程序');
  console.log('[zip] 无需商店审核；同一份 zip 也可直接上传 Chrome Web Store');
} else {
  console.log(`[Chrome]  本机自用：chrome://extensions → 开发者模式 → 加载已解压的扩展程序 → dist/chrome`);
  console.log(`[Chrome]  商店上传：https://chrome.google.com/webstore/devconsole → dist/bilishare-${version}.zip`);
  console.log('[Chrome]  非商店来源的 .crx 会被 Chrome 标记 remote install 并强制禁用（开关灰掉），只适合企业策略分发');
  console.log('[Firefox] 提交前自检：cd dist/firefox && npx web-ext lint --source-dir .');
  console.log('[Firefox] 签名产出可分发包：npx web-ext sign --source-dir dist/firefox --artifacts-dir dist --api-key <key> --api-secret <secret>');
  console.log('[Safari]  仅 macOS：xcrun safari-web-extension-packager dist/safari --project-location dist/safari-app --app-name BiliShare --bundle-identifier com.workbuddy.bilishare --macos-only --swift --copy-resources --no-open --no-prompt --force');
  console.log('[Safari]  工程生成后用 Xcode Archive 分发 .app / 提交 App Store（Safari 没有独立扩展安装包）');
}

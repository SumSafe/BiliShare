/**
 * 多浏览器 manifest 派生。
 *
 * 一份代码要同时装进 Chrome / Firefox / Safari，manifest 必须按浏览器微调：
 *
 *   背景页    Chrome  → background.service_worker（经典 SW）
 *             Firefox → background.scripts（事件页；Firefox 至今不支持 module SW）
 *             Safari  → background.scripts（Safari 的 converter 会拒绝 type:module）
 *   浏览器标识 Chrome 忽略 browser_specific_settings
 *             Firefox 需要 gecko.id（发布后不可更改）
 *             Safari  读取 browser_specific_settings.safari
 *
 * 合并规则（刻意保持简单、可预期）：
 *   · 对象递归合并
 *   · 数组整体替换（不拼接，避免出现两套 background / content_scripts）
 *   · 值为 null 表示删除该键
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 深合并：对象递归，数组替换，null 视为删除 */
export function merge(base, override) {
  if (override === null || override === undefined) return undefined;
  if (Array.isArray(override) || typeof override !== 'object') return override;
  const out = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (key.startsWith('_')) continue; // 注释字段不参与合并
    if (value === null) {
      delete out[key];
      continue;
    }
    const cur = out[key];
    out[key] =
      cur && typeof cur === 'object' && !Array.isArray(cur) && typeof value === 'object' && !Array.isArray(value)
        ? merge(cur, value)
        : value;
  }
  return out;
}

/** 递归剔除 undefined / null */
function prune(obj) {
  if (Array.isArray(obj)) return obj.map(prune).filter((v) => v !== undefined);
  if (obj && typeof obj === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v === undefined || v === null) continue;
      o[k] = prune(v);
    }
    return o;
  }
  return obj;
}

/** 各浏览器的目标定义 */
export const TARGETS = [
  { id: 'chrome', label: 'Chrome / Edge', override: null },
  { id: 'firefox', label: 'Firefox', override: 'tools/manifests/firefox.json' },
  { id: 'safari', label: 'Safari', override: 'tools/manifests/safari.json' },
];

/** 读基础 manifest（根目录的 manifest.json 即 Chrome 版） */
export function readBaseManifest() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
}

/**
 * 派生某个浏览器版本的 manifest。
 * @param {string} target chrome | firefox | safari
 */
export function buildManifest(target) {
  const spec = TARGETS.find((t) => t.id === target);
  if (!spec) throw new Error(`未知的目标浏览器：${target}`);
  const base = readBaseManifest();
  if (!spec.override) return prune(base);
  const override = JSON.parse(fs.readFileSync(path.join(ROOT, spec.override), 'utf8'));
  return prune(merge(base, override));
}

/** 收集一个目录下的全部文件（相对路径，POSIX 分隔符） */
export function collectFiles(relDir) {
  const abs = path.join(ROOT, relDir);
  if (!fs.existsSync(abs)) return [];
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir)) {
      const full = path.join(dir, entry);
      if (fs.statSync(full).isDirectory()) walk(full);
      else out.push(path.relative(ROOT, full).split(path.sep).join('/'));
    }
  };
  walk(abs);
  return out;
}

export { ROOT };

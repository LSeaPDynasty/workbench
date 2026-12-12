'use strict';

// JSON 落盘：原子写（临时文件 + rename）与安全读。
// 插件包不带第三方依赖，写入量都很小，直接同步完成，避免半写状态。

const fs = require('node:fs');
const path = require('node:path');

function ensureDir(dir) {
  if (!dir) return;
  fs.mkdirSync(dir, {recursive: true});
}

function readJson(file, fallback = null) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    if (!text.trim()) return fallback;
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  ensureDir(path.dirname(file));
  const text = JSON.stringify(value);
  const tmp = file + '.' + process.pid + '.' + Math.random().toString(36).slice(2, 8) + '.tmp';
  fs.writeFileSync(tmp, text, 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
  return text;
}

function removeFile(file) {
  try { fs.unlinkSync(file); return true; } catch { return false; }
}

/** 文件名安全化：源 key 只允许字母数字与 _-. */
function safeName(key) {
  const text = String(key == null ? '' : key);
  return /^[A-Za-z0-9_.-]{1,120}$/.test(text) && text !== '.' && text !== '..' ? text : null;
}

module.exports = {ensureDir, readJson, writeJson, removeFile, safeName};

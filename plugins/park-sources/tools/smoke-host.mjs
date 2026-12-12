#!/usr/bin/env node
// 宿主冒烟测试：不依赖 Electron，直接跑 lib/host.cjs。
//   node tools/smoke-host.mjs                      列出全部源（key/name/version + broken 清单）
//   node tools/smoke-host.mjs --net nhentai feed '["category",{}]'
//   node tools/smoke-host.mjs --net ehentai feed '["popular",{}]' --net hanime1 feed '["uploads",{}]'
// 选项：--proxy <PROXY host:port|DIRECT>、--data <目录>、--bundle <文件>、--verbose、--json

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const {createHost} = require('../lib/host.cjs');

const argv = process.argv.slice(2);
const tasks = [];
let bundlePath = path.join(here, '..', 'sources', 'bundle.json');
let dataDir = process.env.PARK_DATA || path.join(os.tmpdir(), 'park-sources-smoke');
let proxy = null;
let proxySet = false;
let verbose = false;
let jsonOut = false;
let timeoutMs = 60000;

for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (arg === '--net') {
    const key = argv[++i];
    const method = argv[++i];
    const raw = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : '[]';
    if (!key || !method) throw new Error('--net 需要 <key> <method> [jsonArgs]');
    // PowerShell 会吃掉参数里的双引号，允许 @file 从文件读 JSON。
    const source = (raw.startsWith('@') ? fs.readFileSync(path.resolve(raw.slice(1)), 'utf8') : raw).replace(/^\uFEFF/, '').trim();
    let args;
    try { args = JSON.parse(source); } catch (error) { throw new Error(`--net 参数不是合法 JSON：${source}（${error.message}）`); }
    tasks.push({key, method, args: Array.isArray(args) ? args : [args]});
  } else if (arg === '--proxy') {
    proxy = argv[++i] || '';
    proxySet = true;
  } else if (arg === '--data') {
    dataDir = path.resolve(argv[++i]);
  } else if (arg === '--bundle') {
    bundlePath = path.resolve(argv[++i]);
  } else if (arg === '--timeout') {
    timeoutMs = Number(argv[++i]) || timeoutMs;
  } else if (arg === '--verbose') {
    verbose = true;
  } else if (arg === '--json') {
    jsonOut = true;
  } else if (arg === '--help' || arg === '-h') {
    console.log('用法：node tools/smoke-host.mjs [--net <key> <method> [jsonArgs]]... [--proxy <spec>] [--data <dir>] [--verbose] [--json]');
    process.exit(0);
  } else {
    throw new Error(`未知参数：${arg}`);
  }
}

if (!proxySet) {
  proxy = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.ALL_PROXY ||
    process.env.HTTP_PROXY || process.env.http_proxy || '';
}

if (!fs.existsSync(bundlePath)) {
  console.error(`找不到 ${bundlePath}\n先运行：node tools/dump-sources.mjs`);
  process.exit(2);
}

const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
if (!bundle || typeof bundle.runtime !== 'string' || !bundle.sources) {
  console.error('bundle.json 结构无效：需要 {runtime, sources}');
  process.exit(2);
}
fs.mkdirSync(dataDir, {recursive: true});

const started = Date.now();
const host = createHost({
  bundle,
  dataDir,
  proxy: proxy || '',
  userAgent: process.env.PARK_UA || undefined,
  log: record => { if (verbose) console.error(`[log:${record.level}] ${record.message}`); },
});

const pad = (text, width) => {
  const value = String(text);
  // 中文按两列宽估算，够用了。
  let size = 0;
  for (const ch of value) size += /[\u1100-\uffff]/.test(ch) ? 2 : 1;
  return value + ' '.repeat(Math.max(1, width - size));
};

function summarize(value) {
  if (value == null) return 'null';
  if (Array.isArray(value)) return `数组 ${value.length}`;
  if (typeof value === 'object') {
    const parts = [];
    if (Array.isArray(value.items)) parts.push(`items=${value.items.length}`);
    if (value.hasNext !== undefined) parts.push(`hasNext=${value.hasNext}`);
    if (Array.isArray(value.feeds)) parts.push(`feeds=${value.feeds.length}`);
    if (parts.length) return parts.join(' ');
    return `对象（${Object.keys(value).slice(0, 6).join(', ')}）`;
  }
  return String(value).slice(0, 120);
}

async function main() {
  const info = await host.ready();
  const rows = host.list();
  const loadMs = Date.now() - started;

  if (!jsonOut) {
    console.log(`bundle：${bundlePath}`);
    console.log(`数据目录：${dataDir}`);
    console.log(`代理：${proxy || 'DIRECT'}${proxy ? '' : '（未设置 HTTPS_PROXY）'}`);
    console.log(`DOM：${info.dom ? '可用' : '缺失（lib/dom.cjs 尚未就绪）'}`);
    console.log(`源 ${rows.length} 个，broken ${info.broken} 个，载入 ${loadMs} ms\n`);
    console.log(pad('key', 24) + pad('name', 26) + pad('version', 10) + (info.broken ? 'status' : ''));
    for (const row of rows) {
      console.log(pad(row.key, 24) + pad(row.name, 26) + pad(row.version, 10) + (row.broken ? `broken: ${row.error}` : ''));
    }
    if (info.broken) {
      console.log('\nbroken 清单：');
      for (const item of info.brokenList) console.log(`  ${item.key}: ${item.error}`);
    }
  }

  const results = [];
  for (const task of tasks) {
    const t0 = Date.now();
    let outcome;
    try {
      const promise = host.invoke(task.key, task.method, task.args);
      outcome = await Promise.race([
        promise,
        new Promise((_, reject) => setTimeout(() => reject(new Error(`超时 ${timeoutMs} ms`)), timeoutMs)),
      ]);
    } catch (error) {
      outcome = {ok: false, error: {code: 'TIMEOUT', message: String(error && error.message)}};
    }
    const ms = Date.now() - t0;
    const result = {key: task.key, method: task.method, args: task.args, ms, ...outcome};
    results.push(result);
    if (!jsonOut) {
      if (outcome.ok) {
        console.log(`\n[ok] ${task.key}.${task.method}(${JSON.stringify(task.args)}) — ${ms} ms`);
        console.log(`     ${summarize(outcome.value)}`);
        const sample = Array.isArray(outcome.value?.items) ? outcome.value.items[0] : null;
        if (sample) console.log(`     首条：${JSON.stringify(sample).slice(0, 400)}`);
      } else {
        const error = outcome.error || {};
        console.log(`\n[失败] ${task.key}.${task.method}(${JSON.stringify(task.args)}) — ${ms} ms`);
        console.log(`     code=${error.code} status=${error.status ?? '-'} message=${error.message}`);
        if (error.diagnostics) console.log(`     diagnostics=${JSON.stringify(error.diagnostics)}`);
      }
    }
  }

  const totalMs = Date.now() - started;
  if (jsonOut) {
    console.log(JSON.stringify({sources: rows.length, broken: info.broken, brokenList: info.brokenList,
      dom: info.dom, loadMs, totalMs, results}, null, 2));
  } else if (tasks.length) {
    console.log(`\n合计 ${tasks.length} 次调用，成功 ${results.filter(r => r.ok).length}，总耗时 ${totalMs} ms`);
  }

  host.dispose();
  const failed = results.filter(r => !r.ok).length;
  process.exit(failed ? 1 : 0);
}

main().catch(error => {
  console.error('smoke-host 失败：', error && error.stack ? error.stack : error);
  try { host.dispose(); } catch { /* ignore */ }
  process.exit(1);
});

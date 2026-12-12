// 把 Hentai-Park 的源脚本与运行时打成一个 bundle.json，
// 供插件后台（lib/host.cjs）在 vm 里载入。输出：plugins/park-sources/sources/bundle.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginDir = path.resolve(here, '..');
const parkRoot = process.env.PARK_ROOT
  || path.resolve(pluginDir, '..', '..', '..', 'hentai-park');
const outFile = path.join(pluginDir, 'sources', 'bundle.json');

const runtimeFile = path.join(parkRoot, 'assets', 'runtime', 'park_runtime.js');
const sourcesDir = path.join(parkRoot, 'assets', 'sources');

if (!fs.existsSync(runtimeFile)) throw new Error(`找不到运行时：${runtimeFile}`);
if (!fs.existsSync(sourcesDir)) throw new Error(`找不到源目录：${sourcesDir}`);

const runtime = fs.readFileSync(runtimeFile, 'utf8');
const files = fs.readdirSync(sourcesDir).filter(n => n.endsWith('.js')).sort();
const sources = {};
const skipped = [];
for (const name of files) {
  const key = name.replace(/\.js$/, '');
  const code = fs.readFileSync(path.join(sourcesDir, name), 'utf8');
  if (!/Park\s*\.\s*register\s*\(/.test(code)) { skipped.push(name); continue; }
  sources[key] = code;
}

const bundle = { generatedAt: new Date().toISOString(), runtime, sources };
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(bundle));

const bytes = fs.statSync(outFile).size;
const keys = Object.keys(sources);
console.log(JSON.stringify({
  out: outFile,
  bundleBytes: bytes,
  bundleMiB: +(bytes / 1048576).toFixed(2),
  runtimeBytes: Buffer.byteLength(runtime),
  sourceCount: keys.length,
  skipped,
  keys,
}, null, 2));
if (bytes > 4.6 * 1048576) console.warn('警告：bundle 超过 4.6 MiB，可能导致插件包超出资源上限');

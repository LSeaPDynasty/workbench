// park-sources 插件：装载、清单、真实站点请求与本地媒体服务
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { fork } = require('node:child_process');
const { Registry, validatePackage } = require('../electron/plugin-registry.cjs');
const { BackendManager } = require('../electron/backend-manager.cjs');

const PLUGIN_DIR = path.resolve(__dirname, '..', 'plugins', 'park-sources');

function nodeFork(entry) {
  const child = fork(entry, [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  child.postMessage = (message) => child.send(message);
  return child;
}

async function collectFiles(dir, base = dir, out = {}) {
  for (const item of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, item.name);
    if (item.isDirectory()) { await collectFiles(full, base, out); continue; }
    if (full === path.join(base, 'manifest.json')) continue;
    out[path.relative(base, full).split(path.sep).join('/')] = await fs.readFile(full, 'utf8');
  }
  return out;
}

async function packagePlugin() {
  const manifest = JSON.parse(await fs.readFile(path.join(PLUGIN_DIR, 'manifest.json'), 'utf8'));
  return { manifest, files: await collectFiles(PLUGIN_DIR) };
}

function proxyFor() {
  const raw = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || '';
  const match = /^(?:https?:\/\/)?([^:/\s]+):(\d{2,5})/.exec(raw);
  return match ? `PROXY ${match[1]}:${match[2]}` : 'DIRECT';
}

async function withPlugin(run, options = {}) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'wb-park-'));
  const registry = new Registry(path.join(base, 'packages'));
  await registry.init();
  await registry.install(await packagePlugin());
  const hosts = [];
  const manager = new BackendManager({
    registry,
    dataDir: path.join(base, 'data'),
    fork: nodeFork,
    host: async (id, method, args) => {
      hosts.push({ id, method, args });
      if (method === 'network.proxy') return proxyFor();
      return true;
    },
    requestTimeoutMs: options.timeoutMs || 120000,
  });
  try {
    return await run({ manager, registry, base, hosts });
  } finally {
    manager.dispose();
    await Promise.all([...manager.jobs.values()].map((job) => job.stopped));
    await fs.rm(base, { recursive: true, force: true });
  }
}

test('插件包通过宿主校验并带独立后台入口', async () => {
  const pack = await packagePlugin();
  const meta = validatePackage(pack);
  assert.equal(meta.id, 'park-sources');
  assert.equal(meta.apiVersion, 2);
  assert.equal(meta.backend, 'backend/index.cjs');
  assert.ok(pack.files['backend/index.cjs']);
  assert.ok(pack.files['index.html']);
  assert.ok(pack.files['sources/bundle.json']);
  assert.ok(meta.permissions.includes('native.backend'));
  assert.ok(meta.permissions.includes('network.proxy'));
  const total = Object.values(pack.files).reduce((sum, text) => sum + Buffer.byteLength(text), 0);
  assert.ok(total < 5 * 1024 * 1024, `资源总量 ${(total / 1048576).toFixed(2)} MiB 超过上限`);
  assert.ok(Object.keys(pack.files).length <= 100, `文件数量 ${Object.keys(pack.files).length} 超过上限`);
});

test('sources.list 列出全部站点源且字段完整', async () => {
  await withPlugin(async ({ manager }) => {
    const started = Date.now();
    const result = await manager.request('park-sources', 'sources.list', []);
    const sources = result.sources || result;
    assert.ok(Array.isArray(sources) && sources.length >= 90, `源数量 ${sources.length}`);
    const broken = sources.filter((item) => item.broken);
    assert.ok(broken.length <= 5, `损坏源 ${broken.map((item) => item.key).join(',')}`);
    for (const item of sources.slice(0, 20)) {
      assert.equal(typeof item.key, 'string');
      assert.equal(typeof item.name, 'string');
      assert.ok(!/^[a-z0-9_-]+$/i.test(item.name) || item.name.length > 0);
    }
    const nhentai = sources.find((item) => item.key === 'nhentai');
    assert.ok(nhentai, '缺少 nhentai 源');
    assert.ok(Array.isArray(nhentai.feeds) && nhentai.feeds.length > 0);
    assert.ok(Date.now() - started < 120000);
  });
});

test('信息流与搜索返回可渲染的 Page', async () => {
  await withPlugin(async ({ manager }) => {
    const listed = await manager.request('park-sources', 'sources.list', []);
    const sources = listed.sources || listed;
    const target = sources.find((item) => item.key === 'gelbooru') || sources.find((item) => item.key === 'danbooru');
    assert.ok(target, '缺少用于信息流测试的站点源');
    const feed = target.feeds[0].key;
    const page = await manager.request('park-sources', 'feed', [{ key: target.key, feed, page: 1 }]);
    assert.ok(Array.isArray(page.items) && page.items.length > 0, '信息流为空');
    const first = page.items[0];
    assert.equal(typeof first.id, 'string');
    assert.equal(typeof first.title, 'string');
    assert.match(first.cover, /^http:\/\/127\.0\.0\.1:\d+\/m\?/);
    assert.ok(page.items.length <= 60);
  }, { timeoutMs: 180000 });
});

test('本地媒体服务可代理封面图', async () => {
  await withPlugin(async ({ manager }) => {
    const info = await manager.request('park-sources', 'debug.info', []);
    assert.ok(info.port > 1024 && info.port < 65536);
    const health = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: info.port, path: '/health', timeout: 5000 }, (res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, body }));
      }).on('error', reject);
    });
    assert.equal(health.status, 200);
    const forbidden = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: info.port, path: '/m?k=nhentai&u=aHR0cHM6Ly9leGFtcGxlLmNvbS94LmpwZw&h=e30', timeout: 5000 }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      }).on('error', reject);
    });
    assert.ok([403, 404].includes(forbidden), `未签名图片应被拒绝，实际 ${forbidden}`);
  });
});

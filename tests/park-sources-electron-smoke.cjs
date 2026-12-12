// Electron end-to-end smoke for park-sources: CSP, image proxy, page rendering, backend requests.
// Run: electron.exe --no-sandbox tests/park-sources-electron-smoke.cjs
const { app, BrowserWindow, ipcMain, session, utilityProcess, protocol } = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { Registry } = require('../electron/plugin-registry.cjs');
const { BackendManager } = require('../electron/backend-manager.cjs');
const { CAPABILITIES, CAPABILITY_VERSIONS } = require('../electron/plugin-contracts.cjs');

const PLUGIN_ID = 'park-sources';
// Electron's os.tmpdir() points at a drive that does not exist here, and the sandbox blocks mkdir under
// C:\Users\<user>; keep the profile beside the repositories, outside any git work tree.
const tmp = path.join(process.env.PARK_E2E_DIR || path.join(__dirname, '..', '..', '.e2e-userdata'), String(process.pid));
fs.mkdirSync(tmp, { recursive: true });
app.setPath('userData', tmp);
protocol.registerSchemesAsPrivileged([{ scheme: 'wb-plugin', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

let sequence = 0;
const result = (fn) => async (...args) => {
  try { return { ok: true, data: await fn(...args) }; }
  catch (e) { return { ok: false, error: e.message, errorInfo: { code: e.code || 'INTERNAL_ERROR', requestId: String(++sequence) } }; }
};

const report = { stage: 'boot', consoleErrors: [] };
const traceFile = path.join(path.dirname(tmp), 'trace.log');
fs.writeFileSync(traceFile, '');
const T = (message) => { try { fs.appendFileSync(traceFile, `${Date.now() % 100000} ${message}\n`); } catch {} };

app.whenReady().then(async () => {
  T('ready');
  const registry = new Registry(path.join(tmp, 'plugins-v1'));
  await registry.init();
  const packages = (await fsp.readdir(path.join(__dirname, '..', 'plugin-packages')))
    .filter((name) => name.startsWith(`${PLUGIN_ID}-`) && name.endsWith('.wbplugin'))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const pkgFile = packages[packages.length - 1];
  const pkg = JSON.parse(await fsp.readFile(path.join(__dirname, '..', 'plugin-packages', pkgFile), 'utf8'));
  await registry.install(pkg);
  const entry = registry.get(PLUGIN_ID);
  T('installed ' + entry.entry);

  const backend = new BackendManager({
    registry,
    dataDir: path.join(tmp, 'plugin-data'),
    fork: (...args) => utilityProcess.fork(...args),
    host: async (id, method, target) => {
      if (method === 'network.proxy') return session.defaultSession.resolveProxy(new URL(target).href);
      return true;
    },
    requestTimeoutMs: 120000,
  });
  T('backend-ready');

  const ses = session.fromPartition('plugin:' + PLUGIN_ID);
  ses.setPermissionRequestHandler((wc, permission, callback) => callback(false));
  ses.webRequest.onBeforeRequest((details, callback) => callback({
    cancel: !details.url.startsWith(`wb-plugin://${PLUGIN_ID}/`)
      && !details.url.startsWith('data:image/')
      && !/^http:\/\/(127\.0\.0\.1|localhost):\d+\//.test(details.url),
  }));

  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
  const csp = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: http://127.0.0.1:* http://localhost:*; font-src 'self'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  ses.protocol.handle('wb-plugin', async (request) => {
    try {
      const url = new URL(request.url);
      if (url.hostname !== PLUGIN_ID || request.method !== 'GET') return new Response('', { status: 403 });
      const rel = decodeURIComponent(url.pathname.slice(1)) || entry.entry;
      const data = await registry.asset(PLUGIN_ID, rel);
      return new Response(data, { headers: { 'Content-Type': types[path.extname(rel)] || 'application/octet-stream', 'Content-Security-Policy': csp, 'X-Content-Type-Options': 'nosniff' } });
    } catch { return new Response('', { status: 404 }); }
  });

  const embeds = new Map();
  ipcMain.handle('plugin:request', result(async (event, method, args) => {
    const sameFrame = event.senderFrame && event.senderFrame === event.sender.mainFrame;
    if (!sameFrame || new URL(event.senderFrame.url).hostname !== PLUGIN_ID) throw Error('插件身份无效');
    switch (method) {
      case 'initial': return { theme: 'light', file: null, capabilities: CAPABILITIES, capabilityVersions: CAPABILITY_VERSIONS };
      case 'backend.request': return backend.request(PLUGIN_ID, args[0], args[1], args[2]);
      case 'backend.cancel': return backend.cancel(PLUGIN_ID, args[0]);
      case 'view.open': {
        const url = new URL(String(args[0]));
        if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw Error('只能嵌入本机地址');
        const view = new BrowserWindow({ width: 900, height: 700, show: false });
        embeds.set(PLUGIN_ID, view);
        await view.loadURL(url.href);
        return true;
      }
      case 'view.bounds': return true;
      case 'view.close': { const view = embeds.get(PLUGIN_ID); if (view) { embeds.delete(PLUGIN_ID); view.destroy(); } return true; }
      default: throw Error('未知操作');
    }
  }));

  const win = new BrowserWindow({
    width: 1320, height: 880, show: false,
    webPreferences: { preload: path.join(__dirname, '..', 'electron', 'plugin-preload.cjs'), session: ses, nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  win.webContents.on('console-message', (event) => {
    const level = event.level ?? 0;
    const message = event.message || '';
    if (level === 3) report.consoleErrors.push(message.slice(0, 300));
  });
  win.webContents.on('render-process-gone', () => { report.stage = 'renderer-gone'; });

  T('handlers-ready');
  await win.loadURL(`wb-plugin://${PLUGIN_ID}/${entry.entry}`);
  T('loaded');
  await new Promise((resolve) => setTimeout(resolve, 1500));
  T('waited');

  const before = await win.webContents.executeJavaScript(`({
    sources: document.querySelectorAll('.source').length,
    cards: document.querySelectorAll('.card').length,
    status: (document.querySelector('.status')?.textContent || '').trim().slice(0, 120)
  })`).catch((error) => ({ error: error.message }));

  // Pick a source that is reachable through the proxy, then let real data load.
  const clicked = await win.webContents.executeJavaScript(`(() => {
    const buttons = [...document.querySelectorAll('.source')];
    const target = buttons.find((b) => /Gelbooru|Danbooru|E-Hentai/i.test(b.textContent)) || buttons[0];
    if (!target) return null;
    target.click();
    return target.textContent.trim();
  })()`).catch(() => null);
  T('clicked ' + clicked);
  await new Promise((resolve) => setTimeout(resolve, 4000));
  // 滚动两屏触底，让惰性图片进入视口后再统计，避免把“还没开始请求”当成失败。
  for (const ratio of [0.5, 1]) {
    await win.webContents.executeJavaScript(`(() => {
      const pane = document.querySelector('.main') || document.scrollingElement;
      if (pane) pane.scrollTop = pane.scrollHeight * ${ratio};
    })()`).catch(() => null);
    await new Promise((resolve) => setTimeout(resolve, 2500));
  }
  await win.webContents.executeJavaScript(`(() => {
    const pane = document.querySelector('.main') || document.scrollingElement;
    if (pane) pane.scrollTop = 0;
  })()`).catch(() => null);
  await new Promise((resolve) => setTimeout(resolve, 2000));

  // 图片是惰性加载 + 代理拉取，统计要等它稳定下来，否则会把“还在传”算成没加载。
  let after = null;
  let previous = '';
  for (let round = 0; round < 24; round += 1) {
    after = await win.webContents.executeJavaScript(`(() => {
      const images = [...document.querySelectorAll('.card img, .detail-cover img')];
      const loaded = images.filter((img) => img.complete && img.naturalWidth > 0);
      const broken = images.filter((img) => img.complete && img.naturalWidth === 0);
      const first = images[0];
      return {
        cards: document.querySelectorAll('.card').length,
        titles: [...document.querySelectorAll('.card-title')].slice(0, 3).map((n) => n.textContent.trim()),
        images: images.length,
        loaded: loaded.length,
        broken: broken.length,
        firstSrc: first ? first.src.slice(0, 90) : null,
        status: (document.querySelector('.status')?.textContent || '').trim().slice(0, 200),
        tabs: [...document.querySelectorAll('.tab')].map((n) => n.textContent.trim()),
      };
    })()`).catch((error) => ({ error: error.message }));
    const signature = `${after.loaded}|${after.images}|${after.broken}`;
    if (signature === previous && round > 3) break;
    previous = signature;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  T('measured');

  const shot = path.join(tmp, 'park-sources.png');
  await win.capturePage().then((image) => fsp.writeFile(shot, image.toPNG()));
  T('shot');

  const backendInfo = await backend.request(PLUGIN_ID, 'debug.info', []).catch((e) => ({ error: e.message }));
  Object.assign(report, { stage: 'done', clicked, before, after, screenshot: shot, backend: backendInfo });
  fs.writeFileSync(path.join(tmp, 'report.json'), JSON.stringify(report, null, 2));
  T('reported');
  console.log('PARK_E2E ' + JSON.stringify(report));
  await backend.shutdown().catch(() => {});
  app.exit(after && after.cards > 0 && after.loaded > 0 ? 0 : 1);
}).catch((error) => {
  T('FAILED ' + error.message);
  try { fs.writeFileSync(path.join(tmp, 'error.json'), JSON.stringify({ stage: report.stage, error: error.message, stack: String(error.stack).split('\n').slice(0, 6) }, null, 2)); } catch {}
  console.log('PARK_E2E ' + JSON.stringify({ stage: 'failed', error: error.message, stack: String(error.stack).split('\n').slice(0, 4) }));
  app.exit(1);
});

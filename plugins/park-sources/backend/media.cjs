'use strict';
// 回环媒体服务：图片代理（/m）、阅读器页托管（/reader）、健康检查（/health）。
// 只绑定 127.0.0.1 的随机端口，所有图片地址带 HMAC 令牌，跨插件无法探测或复用。
const http = require('node:http');
const https = require('node:https');
const tls = require('node:tls');
const net = require('node:net');
const dns = require('node:dns/promises');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHmac, timingSafeEqual, randomBytes } = require('node:crypto');

const IMAGE_CACHE = 'public, max-age=86400';
const VIDEO_CACHE = 'public, max-age=3600';
const FAIL_CACHE = 'public, max-age=120';
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_VIDEO_BYTES = 4 * 1024 * 1024 * 1024;
const VIDEO_TIMEOUT = 300000;
const READER_TTL = 2 * 3600 * 1000;
const READER_LIMIT = 32;
const CSP = "default-src 'self'; img-src 'self' data:; media-src 'self'";
const PLACEHOLDER = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="220" viewBox="0 0 160 220" role="img" aria-label="图片不可用">'
  + '<rect width="160" height="220" fill="#1c1c1f"/><circle cx="56" cy="76" r="12" fill="#33333a"/>'
  + '<path d="M38 156l26-34 18 24 16-20 24 30z" fill="#33333a"/></svg>', 'utf8');

// 阅读器静态资源白名单：键是路由，值是相对插件根目录的文件。
const READER_ASSETS = {
  '/reader.js': { file: 'reader/reader.js', type: 'application/javascript; charset=utf-8' },
  '/reader.css': { file: 'reader/reader.css', type: 'text/css; charset=utf-8' },
  '/tokens.css': { file: 'design/tokens.css', type: 'text/css; charset=utf-8' },
};

function failure(message) {
  return Object.assign(new Error(message), { code: 'MEDIA' });
}

function base64url(text) {
  return Buffer.from(text, 'utf8').toString('base64url');
}

function fromBase64url(value) {
  return Buffer.from(String(value), 'base64url').toString('utf8');
}

function isLoopback(address) {
  const ip = String(address || '').replace(/^::ffff:/, '');
  return ip === '::1' || ip === '127.0.0.1' || /^127\./.test(ip);
}

// 媒体目标校验：只允许 http(s) 公网地址，禁止内网、非常规端口与带凭据的地址。
function mediaTarget(target, allowHttp) {
  if (typeof target !== 'string' || !target || target.length > 4096) return null;
  let parsed;
  try {
    parsed = new URL(target);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && !(allowHttp && parsed.protocol === 'http:')) return null;
  if (parsed.username || parsed.password) return null;
  const defaultPort = parsed.protocol === 'https:' ? '443' : '80';
  if (parsed.port && parsed.port !== defaultPort) return null;
  if (!publicHost(parsed.hostname)) return null;
  return parsed;
}

function publicHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host.length > 253) return false;
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return false;
  if (net.isIP(host)) return false;
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host);
}

function inDomains(host, domains) {
  const name = String(host || '').toLowerCase();
  return domains.some(domain => name === domain || name.endsWith('.' + domain));
}

// 直连时先解析再判断，避免站点把图片地址指到本机或内网服务。
function publicAddress(address) {
  const ip = String(address || '').replace(/^::ffff:/i, '');
  if (net.isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    return a < 224;
  }
  if (net.isIP(ip) === 6) {
    const value = ip.toLowerCase();
    if (value === '::' || value === '::1') return false;
    if (/^(fe80|fc|fd)/.test(value)) return false;
    if (/^ff/.test(value)) return false;
    return true;
  }
  return false;
}

async function resolvePublic(hostname) {
  let list;
  try {
    list = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw failure('图片地址无法解析');
  }
  const usable = list.filter(entry => publicAddress(entry.address));
  if (!usable.length) throw failure('图片地址指向内网，已拒绝');
  return usable[0];
}

// 把已校验的 IP 钉进连接：dns.lookup 的 all 形态（Node 默认 autoSelectFamily）也要回数组。
function pinnedLookup(resolved) {
  return (_name, options, callback) => {
    if (options && typeof options === 'object' && options.all) {
      callback(null, [{ address: resolved.address, family: resolved.family }]);
      return;
    }
    callback(null, resolved.address, resolved.family);
  };
}

// Electron 的代理串形如 "PROXY 127.0.0.1:7897; DIRECT"，只取第一个 PROXY。
function parseProxy(value) {
  for (const part of String(value || '').split(';')) {
    const match = /^\s*PROXY\s+(\[[^\]]+\]|[^:\s]+):(\d{1,5})\s*$/i.exec(part);
    if (!match) continue;
    const port = Number(match[2]);
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535) continue;
    return { host: match[1].replace(/^\[|\]$/g, ''), port };
  }
  return null;
}

function tunnel(proxy, host, port, timeout) {
  const fail = message => {
    const error = failure(message);
    error.viaProxy = true;
    return error;
  };
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: proxy.host, port: proxy.port });
    let received = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(fail('代理连接超时'));
    }, timeout);
    const finish = error => {
      clearTimeout(timer);
      socket.removeAllListeners('data');
      socket.removeAllListeners('connect');
      if (error) {
        socket.destroy();
        reject(error);
      } else resolve(socket);
    };
    socket.on('connect', () => {
      socket.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\nProxy-Connection: keep-alive\r\n\r\n`);
    });
    socket.on('data', chunk => {
      received += chunk.toString('latin1');
      const end = received.indexOf('\r\n\r\n');
      if (end < 0) {
        if (received.length > 8192) finish(fail('代理响应异常'));
        return;
      }
      const status = Number((received.slice(0, received.indexOf('\r\n')).split(' ')[1]) || 0);
      finish(status === 200 ? null : fail('代理拒绝连接'));
    });
    socket.on('error', () => finish(fail('代理连接失败')));
  });
}

// CONNECT 只建立了明文隧道，https.request 需要已握手的 TLSSocket，否则会把明文写进 443。
function secure(socket, hostname, timeout) {
  return new Promise((resolve, reject) => {
    const secureSocket = tls.connect({
      socket,
      servername: hostname,
      ALPNProtocols: ['http/1.1'],
      rejectUnauthorized: true,
    });
    const timer = setTimeout(() => {
      secureSocket.destroy();
      reject(Object.assign(failure('TLS 握手超时'), { viaProxy: true }));
    }, timeout);
    secureSocket.once('secureConnect', () => {
      clearTimeout(timer);
      secureSocket.removeAllListeners('error');
      resolve(secureSocket);
    });
    secureSocket.once('error', error => {
      clearTimeout(timer);
      secureSocket.destroy();
      reject(Object.assign(failure('TLS 握手失败'), { viaProxy: true, detail: (error && error.code) || '' }));
    });
  });
}

// 已经握过手的 TLS socket 要交给 http.Agent 直接复用，不能再让 https 模块包一层 TLS。
function agentOf(socket) {
  const agent = new http.Agent({ keepAlive: false, maxSockets: 1 });
  agent.createConnection = () => socket;
  return agent;
}

function requestOnce(target, headers, proxy, timeout, maxBytes, connection, address) {
  const transport = (message, error) => Object.assign(failure(message), {
    transport: true,
    detail: (error && (error.code || error.message)) || '',
  });
  return new Promise((resolve, reject) => {
    let settled = false;
    const proxyAgent = connection ? agentOf(connection) : null;
    const done = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (proxyAgent) {
        try {
          proxyAgent.destroy();
        } catch {
          // 忽略清理失败
        }
      }
      if (error) reject(error);
      else resolve(value);
    };
    const timer = setTimeout(() => {
      done(transport('图片请求超时', { code: 'TIMEOUT' }));
      request.destroy();
    }, timeout);
    // 走代理时 socket 已经握完 TLS，再交给 https 会被二次握手，所以用 http 模块写语义。
    const transportModule = connection ? http : https;
    // setHost: false 下必须自带 Host 头，否则源站返回 400。
    const outgoing = { ...headers };
    for (const name of Object.keys(outgoing)) {
      if (name.toLowerCase() === 'host') delete outgoing[name];
    }
    outgoing.host = target.hostname;
    const request = transportModule.request({
      host: target.hostname,
      port: 443,
      path: target.pathname + target.search,
      method: 'GET',
      headers: outgoing,
      agent: proxyAgent || false,
      setHost: false,
      ...(connection ? {} : { servername: target.hostname, ...(address ? { lookup: pinnedLookup(address) } : {}) }),
    }, response => {
      const chunks = [];
      let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > maxBytes) {
          done(failure('图片超过大小上限'));
          request.destroy();
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => done(null, {
        status: response.statusCode || 0,
        headers: response.headers,
        body: Buffer.concat(chunks),
      }));
      response.on('error', error => done(transport('图片获取失败', error)));
    });
    request.on('error', error => done(transport('图片获取失败', error)));
    request.end();
  });
}

async function fetchImage({ url, headers, proxy, timeout = 20000, maxBytes = MAX_IMAGE_BYTES, depth = 0, onProxyFail }) {
  if (depth > 5) throw failure('重定向次数过多');
  let target;
  try {
    target = new URL(url);
  } catch {
    throw failure('图片地址无效');
  }
  if (target.protocol !== 'https:' || target.username || target.password) throw failure('图片地址无效');
  if (target.port && target.port !== '443') throw failure('图片地址无效');
  if (!publicHost(target.hostname)) throw failure('图片地址无效');
  let response;
  try {
    const raw = proxy ? await tunnel(proxy, target.hostname, 443, Math.min(timeout, 15000)) : null;
    const connection = raw ? await secure(raw, target.hostname, Math.min(timeout, 15000)) : null;
    const address = connection ? null : await resolvePublic(target.hostname);
    response = await requestOnce(target, headers, proxy, timeout, maxBytes, connection, address);
  } catch (error) {
    // 代理不可用时退回直连：图片地址已校验为公网 https，直连不影响安全性。
    if (!proxy || !(error.viaProxy || error.transport)) throw error;
    if (typeof onProxyFail === 'function') onProxyFail(error);
    return fetchImage({ url, headers, proxy: null, timeout, maxBytes, depth, onProxyFail });
  }
  if ([301, 302, 303, 307, 308].includes(response.status) && response.headers.location) {
    let next;
    try {
      next = new URL(response.headers.location, target.href).href;
    } catch {
      throw failure('图片地址无效');
    }
    return fetchImage({ url: next, headers, proxy, timeout, maxBytes, depth: depth + 1, onProxyFail });
  }
  if (response.status !== 200) throw failure(`图片获取失败（HTTP ${response.status}）`);
  return response;
}

function sendPlaceholder(res) {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(200, {
    'Content-Type': 'image/svg+xml',
    'Content-Length': PLACEHOLDER.length,
    'Cache-Control': FAIL_CACHE,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Park-Placeholder': '1',
  });
  res.end(PLACEHOLDER);
}

function send(res, status, type, body, cache) {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(status, {
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': cache,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(body);
}

function text(res, status, message, cache = 'no-store') {
  send(res, status, 'text/plain; charset=utf-8', message, cache);
}

function json(res, status, data, cache = 'no-store') {
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(data), cache);
}

async function startMediaService(options = {}) {
  const { invoke, manifestOf, readings, log } = options;
  const secret = randomBytes(32);
  const sessions = readings instanceof Map ? readings : new Map();
  const stats = { requests: 0, images: 0, videos: 0, failures: 0, foreign: 0, lastError: '', startedAt: Date.now() };
  const inform = typeof log === 'function' ? log : () => {};
  let proxy = parseProxy(options.proxy);
  let proxyBad = false;

  function sign(key, u, h, r) {
    return createHmac('sha256', secret).update([key, u, h, r].join('\n'), 'utf8').digest('base64url');
  }

  function verified(key, u, h, r, token) {
    const expected = Buffer.from(sign(key, u, h, r));
    const given = Buffer.from(String(token || ''));
    return expected.length === given.length && timingSafeEqual(expected, given);
  }

  // host.manifest 是异步的：按 key 缓存，避免每张图片都重新问一次。
  const manifestCache = new Map();

  async function manifestFor(key) {
    if (manifestCache.has(key)) return manifestCache.get(key);
    let manifest = null;
    try {
      manifest = manifestOf ? await manifestOf(key) : null;
    } catch {
      manifest = null;
    }
    const value = manifest && typeof manifest === 'object' ? manifest : null;
    if (value) manifestCache.set(key, value);
    return value;
  }

  function domainsOf(manifest) {
    if (!manifest) return null;
    const domains = new Set();
    const add = value => {
      const host = String(value || '').toLowerCase().trim();
      if (host && publicHost(host)) domains.add(host);
    };
    for (const domain of manifest.domains || []) add(domain);
    for (const domain of manifest.imageNetwork?.domains || []) add(domain);
    for (const domain of manifest.media?.domains || []) add(domain);
    for (const origin of [manifest.homepage, manifest.imageNetwork?.origin, manifest.media?.origin]) {
      try {
        add(new URL(String(origin)).hostname);
      } catch {
        // 忽略无法解析的地址
      }
    }
    return domains;
  }

  const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
  // 部分图片 CDN（danbooru 一类）只放行非浏览器 UA，浏览器 UA 直接 403。
  const PARK_UA = 'HentaiPark (workbench image proxy)';

  function siteReferer(manifest) {
    const homepage = manifest && typeof manifest.homepage === 'string' ? manifest.homepage : '';
    try {
      const origin = homepage ? new URL(homepage).origin : '';
      if (origin && origin !== 'null') return origin + '/';
    } catch {
      // homepage 不可解析时退回声明域名
    }
    const domains = manifest && Array.isArray(manifest.domains) ? manifest.domains : [];
    const domain = domains.find(item => typeof item === 'string' && /^[a-z0-9.-]+$/i.test(item));
    return domain ? 'https://' + domain + '/' : '';
  }

  function imageHeadersOf(manifest, extra) {
    const headers = {};
    const merge = source => {
      if (!source || typeof source !== 'object') return;
      for (const [name, value] of Object.entries(source)) {
        if (!/^[a-z0-9-]{1,64}$/i.test(name)) continue;
        if (typeof value !== 'string' || value.length > 1024 || /[\r\n]/.test(value)) continue;
        headers[name] = value;
      }
    };
    merge({ 'user-agent': BROWSER_UA, accept: 'image/avif,image/webp,image/*,*/*;q=0.8' });
    merge(manifest?.imageHeaders);
    merge(extra);
    if (!Object.keys(headers).some(name => name.toLowerCase() === 'referer')) {
      const referer = siteReferer(manifest);
      if (referer) headers.referer = referer;
    }
    return headers;
  }

  let port = 0;

  function asset(key, target, headers) {
    if (typeof target !== 'string' || !target) return '';
    let parsed;
    try {
      parsed = new URL(target);
    } catch {
      return '';
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return '';
    if (parsed.port && parsed.port !== '443') return '';
    if (!publicHost(parsed.hostname)) return '';
    const u = base64url(parsed.href);
    const h = headers && Object.keys(headers).length ? base64url(JSON.stringify(headers)) : '';
    return `http://127.0.0.1:${port}/m?k=${encodeURIComponent(key)}&u=${u}${h ? '&h=' + h : ''}&s=${sign(key, u, h, '')}`;
  }

  // 延迟解析的图片（源 chapter 中的 {token}）：把解析参数签进令牌，/m 收到后再调用 resolveImage。
  function lazyAsset(key, payload) {
    const r = base64url(JSON.stringify(payload));
    return `http://127.0.0.1:${port}/m?k=${encodeURIComponent(key)}&u=&h=&r=${r}&s=${sign(key, '', '', r)}`;
  }

  // 视频直链走 /v：签名里带 'v' 标记，图片令牌无法复用。
  function videoAsset(key, target, headers) {
    const parsed = mediaTarget(target, true);
    if (!parsed) return '';
    const u = base64url(parsed.href);
    const h = headers && Object.keys(headers).length ? base64url(JSON.stringify(headers)) : '';
    return `http://127.0.0.1:${port}/v?k=${encodeURIComponent(key)}&u=${u}${h ? '&h=' + h : ''}&s=${sign(key, u, h, 'v')}`;
  }

  function register(payload) {
    const now = Date.now();
    for (const [id, entry] of sessions) if (entry.expires < now) sessions.delete(id);
    while (sessions.size >= READER_LIMIT) sessions.delete(sessions.keys().next().value);
    const id = randomBytes(18).toString('base64url');
    sessions.set(id, { ...payload, expires: now + READER_TTL });
    return id;
  }

  function reading(id) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(id)) return null;
    const entry = sessions.get(id);
    if (!entry) return null;
    if (entry.expires < Date.now()) {
      sessions.delete(id);
      return null;
    }
    return entry;
  }

  // 图片并发闸：clash 一类本地代理和 CDN 都对几十个并发敏感，超时后重试更容易连锁失败。
  // 最近取到的图留在内存里，滚动回去或重新进列表不再重复请求。
  const IMAGE_PARALLEL = 6;
  const IMAGE_CACHE_LIMIT = 240;
  const IMAGE_CACHE_TTL = 10 * 60 * 1000;
  const imageCache = new Map();
  let imageRunning = 0;
  const imageQueue = [];

  function imageSlot(task) {
    return new Promise((resolve, reject) => {
      const release = () => {
        const next = imageQueue.shift();
        if (next) next();
      };
      const start = () => {
        imageRunning++;
        Promise.resolve().then(task).then(
          value => {
            imageRunning--;
            release();
            resolve(value);
          },
          error => {
            imageRunning--;
            release();
            reject(error);
          },
        );
      };
      if (imageRunning < IMAGE_PARALLEL) start();
      else imageQueue.push(start);
    });
  }

  function imageCached(cacheKey) {
    const hit = imageCache.get(cacheKey);
    if (!hit) return null;
    if (hit.expires < Date.now()) {
      imageCache.delete(cacheKey);
      return null;
    }
    return hit;
  }

  function imageRemember(cacheKey, entry) {
    if (imageCache.size >= IMAGE_CACHE_LIMIT) imageCache.delete(imageCache.keys().next().value);
    imageCache.set(cacheKey, { type: entry.type, body: entry.body, expires: Date.now() + IMAGE_CACHE_TTL });
  }

  async function serveImage(key, u, h, r, res) {
    stats.images++;
    let target = '';
    let extra = null;
    if (u) {
      try {
        target = fromBase64url(u);
      } catch {
        target = '';
      }
    } else if (r) {
      let payload = null;
      try {
        payload = JSON.parse(fromBase64url(r));
      } catch {
        payload = null;
      }
      if (!payload || typeof payload !== 'object') {
        text(res, 400, '图片参数无效');
        return;
      }
      const value = await invoke(key, 'resolveImage', [payload]);
      if (!value || value.ok !== true) {
        stats.failures++;
        stats.lastError = '延迟解析图片失败';
        sendPlaceholder(res);
        return;
      }
      const resolved = value.value || {};
      target = typeof resolved.url === 'string' ? resolved.url : '';
      extra = resolved.headers && typeof resolved.headers === 'object' ? resolved.headers : null;
    }
    if (!target) {
      text(res, 400, '图片参数无效');
      return;
    }
    let parsed = null;
    try {
      parsed = new URL(target);
    } catch {
      parsed = null;
    }
    if (!parsed || !publicHost(parsed.hostname)) {
      text(res, 403, '图片地址不允许');
      return;
    }
    const manifest = await manifestFor(key);
    const declared = domainsOf(manifest);
    if (declared && declared.size && !inDomains(parsed.hostname, [...declared])) stats.foreign++;
    let given = null;
    if (h) {
      try {
        given = JSON.parse(fromBase64url(h) || '{}');
      } catch {
        given = null;
      }
    }
    const headers = imageHeadersOf(manifest, { ...(given && typeof given === 'object' ? given : {}), ...(extra || {}) });
    const cacheKey = key + '\n' + target + '\n' + JSON.stringify(headers);
    const cachedImage = imageCached(cacheKey);
    if (cachedImage) {
      send(res, 200, cachedImage.type, cachedImage.body, IMAGE_CACHE);
      return;
    }
    const attempt = used => fetchImage({
      url: target,
      headers: used,
      proxy: proxyBad ? null : proxy,
      onProxyFail: error => {
        proxyBad = true;
        inform('[media] 代理不可用，改为直连：' + (error && error.message));
      },
    });
    const variants = [
      headers,
      { ...headers, 'accept-encoding': 'identity' },
      { ...headers, 'user-agent': PARK_UA, accept: '*/*', 'accept-encoding': 'identity' },
    ];
    let response = null;
    let firstError = null;
    for (let index = 0; index < variants.length; index += 1) {
      try {
        response = await imageSlot(() => attempt(variants[index]));
        break;
      } catch (error) {
        if (!firstError) firstError = error;
        if (index < variants.length - 1) await new Promise(resolve => setTimeout(resolve, 250));
      }
    }
    if (!response) {
      // 保留诊断信息，便于 debug.info 定位是哪个地址、哪组头被拒。
      stats.lastTarget = target;
      stats.lastHeaders = headers;
      throw firstError || failure('图片获取失败');
    }
    const type = String(response.headers['content-type'] || '').toLowerCase();
    if (!type.startsWith('image/')) {
      stats.failures++;
      stats.lastError = `图片返回非图片内容${type ? `（${type}）` : ''}`;
      send(res, 200, 'image/svg+xml', PLACEHOLDER, FAIL_CACHE);
      return;
    }
    imageRemember(cacheKey, { type, body: response.body });
    send(res, 200, type, response.body, IMAGE_CACHE);
  }

  // 视频流式代理：Range 透传、HEAD、未知长度走 chunked，单次 4 GiB 上限。
  async function serveVideo(key, u, h, req, res) {
    stats.videos++;
    let target = '';
    try {
      target = fromBase64url(u);
    } catch {
      target = '';
    }
    const parsed = mediaTarget(target, true);
    if (!parsed) {
      text(res, 403, '视频地址不允许');
      return;
    }
    const manifest = await manifestFor(key);
    const declared = domainsOf(manifest);
    if (declared && declared.size && !inDomains(parsed.hostname, [...declared])) {
      stats.foreign++;
      text(res, 403, '视频地址不在站点域名内');
      return;
    }
    let given = null;
    if (h) {
      try {
        given = JSON.parse(fromBase64url(h) || '{}');
      } catch {
        given = null;
      }
    }
    const headers = imageHeadersOf(manifest, { ...(given && typeof given === 'object' ? given : {}), accept: 'video/*,*/*;q=0.8' });
    if (typeof req.headers.range === 'string' && req.headers.range) headers.range = req.headers.range.slice(0, 200);
    await streamVideo({ target: parsed, headers, method: req.method === 'HEAD' ? 'HEAD' : 'GET', req, res });
  }

  async function connectVideo(target) {
    if (target.protocol !== 'https:') return { connection: null, address: null };
    if (proxy && !proxyBad) {
      try {
        const raw = await tunnel(proxy, target.hostname, 443, 8000);
        return { connection: await secure(raw, target.hostname, 8000), address: null };
      } catch (error) {
        proxyBad = true;
        inform('[media] 代理不可用，视频改为直连：' + (error && error.message));
      }
    }
    return { connection: null, address: await resolvePublic(target.hostname) };
  }

  // 最多跟随 3 次跳转，每跳重新选路（代理隧道或直连+已校验 IP）。
  async function streamVideo({ target, headers, method, req, res }) {
    let current = target;
    for (let hops = 0; hops <= 3; hops += 1) {
      const { connection, address } = await connectVideo(current);
      const outcome = await sendVideo({ target: current, headers, method, connection, address, req, res });
      if (outcome.done) return;
      const next = mediaTarget(outcome.redirect, true);
      if (!next) {
        if (!res.headersSent && !res.destroyed) text(res, 502, '视频跳转地址不允许');
        return;
      }
      if (hops === 3) {
        if (!res.headersSent && !res.destroyed) text(res, 502, '视频跳转过多');
        return;
      }
      current = next;
    }
  }

  function sendVideo({ target, headers, method, connection, address, req, res }) {
    const isTls = target.protocol === 'https:';
    const proxyAgent = connection && isTls ? agentOf(connection) : null;
    const transport = proxyAgent || !isTls ? http : https;
    const outgoing = { ...headers };
    if (proxyAgent) {
      for (const name of Object.keys(outgoing)) {
        if (name.toLowerCase() === 'host') delete outgoing[name];
      }
      outgoing.host = target.hostname;
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = value => {
        if (settled) return;
        settled = true;
        if (proxyAgent) {
          try {
            proxyAgent.destroy();
          } catch {
            // 忽略清理失败
          }
        }
        resolve(value || { done: true });
      };
      const request = transport.request({
        host: target.hostname,
        port: target.port || (isTls ? 443 : 80),
        path: target.pathname + target.search,
        method,
        headers: outgoing,
        agent: proxyAgent || false,
        setHost: !proxyAgent,
        ...(proxyAgent || !isTls ? {} : { servername: target.hostname }),
        ...(proxyAgent ? {} : (address ? { lookup: pinnedLookup(address) } : {})),
      }, response => {
        const status = response.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
          response.resume();
          finish({ redirect: new URL(response.headers.location, target).href });
          return;
        }
        const out = {
          'Content-Type': String(response.headers['content-type'] || 'application/octet-stream'),
          'Accept-Ranges': String(response.headers['accept-ranges'] || 'bytes'),
          'X-Content-Type-Options': 'nosniff',
        };
        out['Cache-Control'] = status === 200 || status === 206 ? VIDEO_CACHE : 'no-store';
        if (response.headers['content-length']) out['Content-Length'] = String(response.headers['content-length']);
        if (response.headers['content-range']) out['Content-Range'] = String(response.headers['content-range']);
        if (response.headers['last-modified']) out['Last-Modified'] = String(response.headers['last-modified']);
        if (response.headers.etag) out.ETag = String(response.headers.etag);
        const code = [200, 206, 416].includes(status) ? status : (status === 403 || status === 404 ? status : 502);
        if (code !== status) {
          stats.failures++;
          stats.lastError = `视频源返回 ${status}`;
          out['Content-Length'] = '0';
          delete out.Server;
        }
        res.writeHead(code, out);
        if (method === 'HEAD' || code !== status) {
          response.resume();
          res.end();
          finish();
          return;
        }
        let size = 0;
        let closed = false;
        const interrupt = () => {
          if (closed) return;
          closed = true;
          response.destroy();
          res.destroy();
          finish();
        };
        res.on('close', () => {
          if (!res.writableFinished) interrupt();
        });
        response.on('data', chunk => {
          if (closed) return;
          size += chunk.length;
          if (size > MAX_VIDEO_BYTES) {
            stats.failures++;
            stats.lastError = '视频超过单次上限';
            interrupt();
            return;
          }
          if (!res.write(chunk)) {
            response.pause();
            res.once('drain', () => response.resume());
          }
        });
        response.on('end', () => {
          if (closed) return;
          closed = true;
          res.end();
          finish();
        });
        response.on('error', interrupt);
      });
      request.setTimeout(VIDEO_TIMEOUT, () => {
        stats.failures++;
        stats.lastError = '视频请求超时';
        request.destroy();
      });
      request.on('error', error => {
        if (res.headersSent) {
          res.destroy();
          finish();
          return;
        }
        reject(Object.assign(failure('视频获取失败'), { detail: (error && error.code) || '' }));
      });
      res.on('close', () => {
        if (!res.writableFinished) request.destroy();
      });
      request.end();
    });
  }

  async function serveReaderFile(route, res) {
    const entry = READER_ASSETS[route];
    if (entry) {
      if (route === '/tokens.css') {
        for (const candidate of ['../../design/tokens.css', '../design/tokens.css']) {
          try {
            const body = await fs.readFile(path.join(__dirname, candidate));
            send(res, 200, entry.type, body, 'no-cache');
            return;
          } catch {
            // 继续尝试下一个位置
          }
        }
        text(res, 404, '样式文件不存在');
        return;
      }
      try {
        const body = await fs.readFile(path.join(__dirname, '..', entry.file));
        send(res, 200, entry.type, body, 'no-cache');
      } catch {
        text(res, 404, '阅读器文件不存在');
      }
      return;
    }
    text(res, 404, '不存在');
  }

  async function handle(req, res) {
    stats.requests++;
    if (!isLoopback(req.socket.remoteAddress)) {
      text(res, 403, '仅限本机访问');
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      text(res, 405, '只读服务');
      return;
    }
    let url;
    try {
      url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    } catch {
      text(res, 400, '地址无效');
      return;
    }
    const hostHeader = String(req.headers.host || '');
    if (hostHeader !== `127.0.0.1:${port}` && hostHeader !== `localhost:${port}`) {
      text(res, 403, '地址无效');
      return;
    }
    const route = url.pathname;
    if (route === '/health') {
      json(res, 200, { ok: true, port, ...stats });
      return;
    }
    if (route === '/m') {
      const key = url.searchParams.get('k') || '';
      const u = url.searchParams.get('u') || '';
      const h = url.searchParams.get('h') || '';
      const r = url.searchParams.get('r') || '';
      const token = url.searchParams.get('s') || '';
      if (!key || !verified(key, u, h, r, token)) {
        text(res, 403, '图片地址校验失败');
        return;
      }
      await serveImage(key, u, h, r, res);
      return;
    }
    if (route === '/v') {
      const key = url.searchParams.get('k') || '';
      const u = url.searchParams.get('u') || '';
      const h = url.searchParams.get('h') || '';
      const token = url.searchParams.get('s') || '';
      if (!key || !verified(key, u, h, 'v', token)) {
        text(res, 403, '视频地址校验失败');
        return;
      }
      await serveVideo(key, u, h, req, res);
      return;
    }
    if (route === '/reader' || route === '/reader/') {
      try {
        const body = await fs.readFile(path.join(__dirname, '..', 'reader', 'index.html'));
        if (res.writableEnded || res.destroyed) return;
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': body.length,
          'Cache-Control': 'no-store',
          'Content-Security-Policy': CSP,
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
        });
        res.end(req.method === 'HEAD' ? undefined : body);
      } catch {
        text(res, 404, '阅读器页面尚未就绪');
      }
      return;
    }
    if (route === '/reader/state') {
      const entry = reading(url.searchParams.get('s') || '');
      if (!entry) {
        json(res, 404, { error: '阅读会话已失效，请重新打开' });
        return;
      }
      json(res, 200, {
        key: entry.key,
        title: entry.title,
        index: entry.index,
        images: entry.images,
        referer: entry.referer,
        source: entry.source,
      });
      return;
    }
    if (route.startsWith('/reader/')) {
      await serveReaderFile(route.slice('/reader'.length), res);
      return;
    }
    text(res, 404, '不存在');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(error => {
      stats.failures++;
      stats.lastError = (error && error.message ? error.message : '图片服务异常') + (error && error.detail ? `（${error.detail}）` : '');
      inform(`media: ${stats.lastError}`);
      if (res.writableEnded || res.destroyed) return;
      if (String(req.url || '').startsWith('/v')) {
        text(res, 502, '视频获取失败');
        return;
      }
      if (req.url === '/health') {
        json(res, 500, { ok: false, error: '服务异常' });
        return;
      }
      send(res, 200, 'image/svg+xml', PLACEHOLDER, FAIL_CACHE);
    });
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 15000;
  server.maxHeadersCount = 40;
  server.on('clientError', (_error, socket) => socket.destroy());

  let bound = 0;
  for (let attempt = 0; attempt < 3 && bound < 1024; attempt += 1) {
    // 宿主 view.open 只接受 1024 以上的端口，低于时重新申请。
    bound = await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.removeAllListeners('error');
        const address = server.address();
        resolve(address && typeof address === 'object' ? address.port : 0);
      });
    }).catch(() => 0);
    if (bound >= 1024) break;
    await new Promise(resolve => server.close(resolve));
  }
  if (!bound) throw failure('媒体服务无法启动');
  port = bound;
  server.on('error', () => {});
  server.maxConnections = 64;

  return {
    port,
    readings: sessions,
    stats,
    asset,
    lazyAsset,
    videoUrl: videoAsset,
    register,
    url: target => `http://127.0.0.1:${port}${target.startsWith('/') ? target : '/' + target}`,
    setProxy: value => {
      proxy = parseProxy(value);
      proxyBad = false;
    },
    close: async () => {
      sessions.clear();
      server.closeAllConnections?.();
      await new Promise(resolve => server.close(resolve));
    },
  };
}

module.exports = { startMediaService, parseProxy, publicHost, PLACEHOLDER };

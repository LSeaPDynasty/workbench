'use strict';

// HTTP 传输层：HTTPS over CONNECT 隧道、Cookie jar、重定向、压缩解码、响应体上限。
// 语义照 hentai-park/tools/source-runner/network.mjs，区别是连接可以走系统代理。

const http = require('node:http');
const tls = require('node:tls');
const zlib = require('node:zlib');
const {lookup} = require('node:dns/promises');
const {isIP} = require('node:net');

const MAX_BODY = 32 * 1024 * 1024;
const MAX_REQUEST_BODY = 8 * 1024 * 1024;
const REDIRECT_LIMIT = 20;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const SENSITIVE_HEADERS = new Set(['cookie', 'authorization', 'proxy-authorization', 'x-api-key']);
// 跨域重定向只保留与身份无关的请求头（同 network.mjs 的 redirectHeaders）。
const CROSS_ORIGIN_HEADERS = new Set(['accept', 'accept-language', 'user-agent', 'range', 'cache-control', 'pragma']);
// 由传输层自己决定，源传来的同名头一律丢弃。
const MANAGED_HEADERS = new Set([
  'host', 'content-length', 'transfer-encoding', 'connection', 'upgrade', 'te', 'trailer', 'expect',
  'proxy-authorization', 'proxy-connection',
]);

const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

function failure(code, message, extra) {
  const error = new Error(message || code);
  error.code = code;
  if (extra) Object.assign(error, extra);
  return error;
}

function blocked(message) {
  return failure('BLOCKED', message || '访问受限');
}

function mapNetworkError(error, stage) {
  if (error && (error.code === 'BLOCKED' || error.code === 'TIMEOUT' || error.code === 'HTTP')) return error;
  const code = String((error && error.code) || '');
  if (/TIMEDOUT|ETIMEDOUT|ESOCKETTIMEDOUT|ERR_SOCKET_CONNECTION_TIMEOUT/.test(code)) {
    return failure('TIMEOUT', '请求超时');
  }
  const detail = (error && error.message) || code || '未知错误';
  return failure('NETWORK', (stage ? stage + '失败：' : '网络请求失败：') + detail, {reason: code || undefined});
}

// ── 地址与域名策略（照 network.mjs） ──────────────────────

function publicAddress(address, allowFakeIp = true) {
  const family = isIP(address);
  if (family === 4) {
    const [a, b, c] = address.split('.').map(Number);
    if (a === 198 && (b === 18 || b === 19)) return allowFakeIp;
    return a > 0 && a < 224 && a !== 10 && a !== 127 &&
      !(a === 100 && b >= 64 && b <= 127) && !(a === 169 && b === 254) &&
      !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && [0, 2, 168].includes(b)) &&
      !(a === 192 && b === 88 && c === 99) && !(a === 198 && b === 51 && c === 100) &&
      !(a === 203 && b === 0 && c === 113);
  }
  if (family !== 6 || address.includes('%')) return false;
  const parts = new URL('http://[' + address + ']/').hostname.slice(1, -1).split('::');
  const words = value => value ? value.split(':').map(word => parseInt(word, 16)) : [];
  const left = words(parts[0]);
  const right = words(parts[1]);
  const h = parts.length === 1 ? left : [...left, ...Array(8 - left.length - right.length).fill(0), ...right];
  const mapped = h.slice(0, 5).every(word => word === 0) && h[5] === 0xffff;
  const nat64 = h[0] === 0x64 && h[1] === 0xff9b && (h[2] === 1 || h.slice(2, 6).every(word => word === 0));
  if (mapped || nat64) {
    return publicAddress([h[6] >> 8, h[6] & 255, h[7] >> 8, h[7] & 255].join('.'), allowFakeIp);
  }
  if (h[0] === 0x2001 && h[1] === 2 && h[2] === 0) return allowFakeIp;
  return (h[0] & 0xe000) === 0x2000 && h[0] !== 0x2002 &&
    !(h[0] === 0x2001 && (h[1] < 0x200 || h[1] === 0xdb8));
}

const multiLabelSuffixes = new Set(['co.jp', 'ne.jp', 'or.jp', 'com.cn', 'net.cn', 'org.cn',
  'com.tw', 'net.tw', 'com.hk', 'co.kr', 'co.uk', 'com.au', 'com.br']);

/** 源声明的目的域：显式 domains 优先，否则从 homepage/account 推导。 */
function declaredDomains(source) {
  if (!source || typeof source !== 'object') return [];
  if (Array.isArray(source.domains) && source.domains.length) {
    return [...new Set(source.domains.filter(value => typeof value === 'string').map(value => value.trim().toLowerCase()).filter(Boolean))];
  }
  const result = new Set();
  for (const raw of [source.homepage, source.network && source.network.origin,
    source.account && source.account.cookieUrl, source.account && source.account.loginUrl]) {
    let host;
    try { host = new URL(raw).hostname.replace(/\.$/, ''); } catch { continue; }
    if (!host) continue;
    const labels = host.split('.');
    const keep = multiLabelSuffixes.has(labels.slice(-2).join('.')) ? 3 : 2;
    result.add(isIP(host.replace(/^\[|\]$/g, '')) ? host : labels.slice(-keep).join('.'));
  }
  return [...result];
}

function inDomains(host, domains) {
  const name = String(host || '').toLowerCase().replace(/\.$/, '');
  return (domains || []).some(raw => {
    const zone = String(raw).toLowerCase().replace(/^\*\./, '').replace(/\.$/, '');
    return !!zone && (name === zone || name.endsWith('.' + zone));
  });
}

/** https 资源地址校验：不接受 IP、端口、账号信息与声明之外的域。 */
function validateResource(raw, domains) {
  let url;
  try { url = new URL(String(raw)); } catch { throw blocked(); }
  if (url.protocol !== 'https:' || url.port || url.username || url.password ||
      isIP(url.hostname.replace(/^\[|\]$/g, '')) || !url.hostname.includes('.') ||
      /\.(?:localhost|local)\.?$/i.test(url.hostname) || (domains && domains.length && !inDomains(url.hostname, domains))) {
    throw blocked();
  }
  return url;
}

// ── 代理串解析 ────────────────────────────────────────────

function parseAuthority(value) {
  let text = String(value || '').trim();
  if (!text) return null;
  text = text.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  if (text.includes('@')) text = text.slice(text.lastIndexOf('@') + 1);
  const slash = text.indexOf('/');
  if (slash >= 0) text = text.slice(0, slash);
  const bracketed = /^\[([0-9a-f:.]+)\]:(\d{1,5})$/i.exec(text);
  let host = '';
  let port = 0;
  if (bracketed) {
    host = bracketed[1];
    port = Number(bracketed[2]);
  } else {
    const parts = text.split(':');
    if (parts.length !== 2) return null;
    host = parts[0];
    port = Number(parts[1]);
  }
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return {host, port};
}

/**
 * 'PROXY 127.0.0.1:7897' | 'http://127.0.0.1:7897' | '127.0.0.1:7897' -> {host, port}
 * 'DIRECT' / 空 / SOCKS（不支持）-> null
 */
function parseProxy(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return null;
  for (const piece of text.split(/[;,]/)) {
    const part = piece.trim();
    if (!part) continue;
    if (/^(DIRECT|NONE|NO_PROXY)$/i.test(part)) return null;
    const directive = /^(PROXY|HTTPS?|SOCKS[45]?H?|SOCKS[45]?)\s+(.+)$/i.exec(part);
    if (directive) {
      if (/^SOCKS/i.test(directive[1])) continue;
      const parsed = parseAuthority(directive[2]);
      if (parsed) return parsed;
      continue;
    }
    const parsed = parseAuthority(part);
    if (parsed) return parsed;
  }
  return null;
}

// ── 请求准备 ──────────────────────────────────────────────

function prepare(input) {
  if (!input || typeof input.url !== 'string' || !input.url) throw blocked('无效地址');
  let url;
  try { url = new URL(input.url); } catch { throw blocked('无效地址'); }
  url.hash = '';
  const method = String(input.method || 'GET').toUpperCase();
  let body = null;
  if (input.bodyBase64 != null) {
    if (typeof input.bodyBase64 !== 'string') throw blocked('无效请求体');
    body = Buffer.from(input.bodyBase64, 'base64');
  } else if (input.body != null) {
    body = Buffer.isBuffer(input.body) ? input.body : Buffer.from(String(input.body), 'utf8');
  }
  if (body && body.length > MAX_REQUEST_BODY) throw failure('BLOCKED', '请求体过大');
  const headers = new Map();
  for (const [name, value] of Object.entries(input.headers || {})) {
    if (value == null) continue;
    const key = String(name).toLowerCase();
    if (MANAGED_HEADERS.has(key)) continue;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      headers.set(key, String(value));
    }
  }
  const timeout = Number(input.timeout);
  return {
    url,
    method,
    body,
    headers,
    timeout: Number.isFinite(timeout) && timeout > 0 ? Math.min(Math.max(Math.round(timeout), 1000), 120000) : 30000,
    followRedirects: input.followRedirects !== false,
    responseType: input.responseType === 'base64' ? 'base64' : 'text',
    domains: Array.isArray(input.domains) ? input.domains.filter(value => typeof value === 'string' && value.trim()) : null,
    source: typeof input.source === 'string' ? input.source : '',
    proxySpec: typeof input.proxy === 'string' ? input.proxy : null,
    allowHttp: input.allowHttp === true,
  };
}

function checkTarget(url, spec) {
  const https = url.protocol === 'https:';
  const httpAllowed = spec.allowHttp && url.protocol === 'http:';
  if (!https && !httpAllowed) throw blocked('只允许 HTTPS 请求');
  if (url.username || url.password) throw blocked('地址不允许携带账号信息');
  if (url.port && !(https && url.port === '443') && !(httpAllowed && url.port === '80')) throw blocked('地址不允许指定端口');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host || isIP(host) || !host.includes('.') || /\.(?:localhost|local)\.?$/i.test(host)) throw blocked('地址不受支持');
  if (spec.domains && spec.domains.length && !inDomains(host, spec.domains)) {
    throw blocked('域名不在源站范围内：' + host);
  }
}

async function resolvePublic(host, timeoutMs) {
  let timer = null;
  const timeout = Math.max(500, Math.min(timeoutMs, 15000));
  let addresses;
  try {
    addresses = await Promise.race([
      lookup(host, {all: true, verbatim: true}),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(failure('TIMEOUT', '域名解析超时')), timeout);
      }),
    ]);
  } catch (error) {
    throw mapNetworkError(error, '域名解析');
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!Array.isArray(addresses) || !addresses.length) throw failure('NETWORK', '域名解析失败');
  for (const item of addresses) {
    // Fake-IP（198.18/198.19 等）来自本机代理的 DNS，仍然允许。
    if (!publicAddress(item.address, true)) throw blocked('地址指向内网：' + item.address);
  }
  return addresses;
}

function flattenHeaders(rawHeaders) {
  const headers = {};
  const setCookie = [];
  for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
    const name = String(rawHeaders[i]).toLowerCase();
    const value = String(rawHeaders[i + 1]);
    if (name === 'set-cookie') { setCookie.push(value); continue; }
    headers[name] = Object.prototype.hasOwnProperty.call(headers, name) ? headers[name] + ', ' + value : value;
  }
  if (setCookie.length) headers['set-cookie'] = setCookie;
  return {headers, setCookie};
}

function charsetOf(headers) {
  const type = String(headers['content-type'] || '');
  const match = /charset\s*=\s*"?([\w.:-]+)"?/i.exec(type);
  return match ? match[1].toLowerCase() : 'utf-8';
}

function decodeText(buffer, charset) {
  const label = charset && charset !== 'utf-8' ? charset : 'utf-8';
  try {
    return new TextDecoder(label).decode(buffer);
  } catch {
    return new TextDecoder('utf-8').decode(buffer);
  }
}

function buildHeaders({headers, jar, target, body, userAgent, responseType}) {
  const out = {};
  for (const [key, value] of headers) {
    if (!SENSITIVE_HEADERS.has(key)) out[key] = value;
  }
  // Host 显式给出裸域名：走隧道时 HTTP 层不知道 TLS SNI，交给它补端口会带出 :443。
  out.host = target.hostname;
  if (!out['user-agent'] && userAgent) out['user-agent'] = userAgent;
  if (!out['accept-encoding'] && responseType === 'text') out['accept-encoding'] = 'gzip, deflate, br';
  if (body != null) out['content-length'] = String(body.length);
  const cookieHeaders = {...out};
  if (jar && !cookieHeaders.cookie) {
    const line = jar.getCookieString(target.href);
    if (line) out.cookie = line;
  }
  return out;
}

// ── 连接 ──────────────────────────────────────────────────

function tunnelThroughProxy(target, proxy, timeout) {
  const port = Number(target.port || 443);
  const authority = target.hostname + ':' + port;
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = error => { if (!settled) { settled = true; reject(error); } };
    const req = http.request({
      host: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: authority,
      agent: false,
      headers: {host: authority, 'proxy-connection': 'keep-alive'},
    });
    req.setTimeout(timeout, () => req.destroy(failure('TIMEOUT', '代理连接超时')));
    req.once('error', error => fail(mapNetworkError(error, '代理连接')));
    req.once('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        fail(failure('NETWORK', '代理拒绝 CONNECT：' + res.statusCode));
        return;
      }
      const secure = tls.connect({
        socket,
        servername: target.hostname,
        ALPNProtocols: ['http/1.1'],
        rejectUnauthorized: true,
      });
      secure.setTimeout(timeout, () => secure.destroy(failure('TIMEOUT', 'TLS 握手超时')));
      secure.once('error', error => fail(mapNetworkError(error, 'TLS 握手')));
      secure.once('secureConnect', () => {
        if (settled) { secure.destroy(); return; }
        settled = true;
        secure.setTimeout(0);
        resolve(secure);
      });
    });
    req.end();
  });
}

function connectDirect(target, addresses, timeout) {
  const primary = addresses[0];
  const port = Number(target.port || 443);
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = error => { if (!settled) { settled = true; reject(error); } };
    const socket = tls.connect({
      host: primary.address,
      port,
      servername: target.hostname,
      ALPNProtocols: ['http/1.1'],
      rejectUnauthorized: true,
    });
    socket.setTimeout(timeout, () => socket.destroy(failure('TIMEOUT', '连接超时')));
    socket.once('error', error => fail(mapNetworkError(error, '连接')));
    socket.once('secureConnect', () => {
      if (settled) { socket.destroy(); return; }
      settled = true;
      socket.setTimeout(0);
      resolve(socket);
    });
  });
}

// ── 单跳传输 ──────────────────────────────────────────────

async function transmit({target, method, headers, body, timeout, addresses, proxy, readBody}) {
  const socket = proxy
    ? await tunnelThroughProxy(target, proxy, timeout)
    : await connectDirect(target, addresses, timeout);

  return new Promise((resolve, reject) => {
    let settled = false;
    const agent = new http.Agent({keepAlive: false, maxSockets: 1});
    agent.createConnection = () => socket;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { agent.destroy(); } catch { /* ignore */ }
      if (error) {
        try { socket.destroy(); } catch { /* ignore */ }
        reject(error);
      } else {
        resolve(value);
      }
    };
    const timer = setTimeout(() => finish(failure('TIMEOUT', '请求超时')), timeout);

    let req;
    try {
      req = http.request({
        host: target.hostname,
        port: Number(target.port || 443),
        method,
        path: (target.pathname || '/') + (target.search || ''),
        headers,
        agent,
        setHost: false,
      });
    } catch (error) {
      finish(mapNetworkError(error, '请求'));
      return;
    }

    req.once('error', error => finish(mapNetworkError(error)));
    req.once('response', res => {
      const status = res.statusCode || 0;
      const flat = flattenHeaders(res.rawHeaders);
      const empty = method === 'HEAD' || [204, 205, 304].includes(status);
      if (empty || !readBody(status)) {
        res.resume();
        res.once('error', () => finish(null, {status, headers: flat.headers, setCookie: flat.setCookie, body: Buffer.alloc(0)}));
        res.once('end', () => finish(null, {status, headers: flat.headers, setCookie: flat.setCookie, body: Buffer.alloc(0)}));
        return;
      }
      const encoding = String(flat.headers['content-encoding'] || '').split(',')[0].trim().toLowerCase();
      let source = res;
      if (encoding === 'gzip' || encoding === 'x-gzip') source = res.pipe(zlib.createGunzip());
      else if (encoding === 'deflate') source = res.pipe(zlib.createUnzip());
      else if (encoding === 'br') source = res.pipe(zlib.createBrotliDecompress());
      if (source !== res) res.once('error', error => source.destroy(error));

      const chunks = [];
      let size = 0;
      source.on('data', chunk => {
        size += chunk.length;
        if (size > MAX_BODY) {
          source.destroy();
          res.destroy();
          finish(failure('NETWORK', '响应体超过 32 MiB'));
          return;
        }
        chunks.push(chunk);
      });
      source.once('end', () => finish(null, {
        status,
        headers: flat.headers,
        setCookie: flat.setCookie,
        body: Buffer.concat(chunks, size),
      }));
      source.once('error', error => finish(mapNetworkError(error, '读取响应')));
    });

    req.end(body == null ? undefined : body);
  });
}

// ── 传输对外接口 ──────────────────────────────────────────

function createTransport(options = {}) {
  const resolver = typeof options.proxyResolver === 'function'
    ? options.proxyResolver
    : () => options.proxy;
  const userAgent = typeof options.userAgent === 'string' && options.userAgent ? options.userAgent : DEFAULT_UA;
  const log = typeof options.log === 'function' ? options.log : () => {};
  const jarFor = source => {
    const jar = options.jar;
    if (typeof jar === 'function') return jar(source) || null;
    return jar || null;
  };

  async function request(input) {
    const spec = prepare(input);
    const jar = jarFor(spec.source);
    const deadline = Date.now() + spec.timeout;
    let target = spec.url;
    let method = spec.method;
    let body = spec.body;
    let headers = spec.headers;
    const origin = target.origin;
    let proxy = spec.proxySpec != null ? parseProxy(spec.proxySpec) : undefined;

    for (let hop = 0; hop <= REDIRECT_LIMIT; hop++) {
      checkTarget(target, spec);

      const remaining = deadline - Date.now();
      if (remaining <= 0) throw failure('TIMEOUT', '请求超时');
      const addresses = await resolvePublic(target.hostname, remaining);
      if (proxy === undefined) {
        let resolved = '';
        try { resolved = await resolver(target.href); } catch { resolved = ''; }
        proxy = parseProxy(resolved);
        if (proxy) log('proxy', `使用代理 ${proxy.host}:${proxy.port}`);
      }
      const outgoing = buildHeaders({headers, jar, target, body, userAgent, responseType: spec.responseType});
      const res = await transmit({
        target,
        method,
        headers: outgoing,
        body,
        timeout: Math.max(1000, deadline - Date.now()),
        addresses,
        proxy,
        readBody: status => spec.followRedirects ? !REDIRECT_STATUS.has(status) : true,
      });

      if (jar && res.setCookie.length) {
        for (const line of res.setCookie) {
          try { jar.setCookie(line, target.href); } catch { /* 忽略非法 Cookie */ }
        }
      }

      const location = res.headers.location;
      if (!spec.followRedirects || !location || !REDIRECT_STATUS.has(res.status)) {
        return {
          status: res.status,
          headers: res.headers,
          body: spec.responseType === 'base64' ? res.body.toString('base64') : decodeText(res.body, charsetOf(res.headers)),
          url: target.href,
        };
      }

      let next;
      try { next = new URL(location, target); } catch { throw blocked('重定向地址无效'); }
      if (target.protocol === 'https:' && next.protocol !== 'https:') throw blocked('重定向到非 HTTPS');
      // 303 与 301/302 上的 POST 降级为 GET；307/308 保留方法与请求体。
      if ((res.status === 303 && method !== 'HEAD') || ((res.status === 301 || res.status === 302) && method === 'POST')) {
        method = 'GET';
        body = null;
        const kept = new Map();
        for (const [key, value] of headers) if (!key.startsWith('content-') && key !== 'digest') kept.set(key, value);
        headers = kept;
      }
      if (next.origin !== target.origin) {
        // 跨域跳转的请求体一律不允许（避免把凭据 POST 出去）。
        if (!(body == null && (method === 'GET' || method === 'HEAD'))) throw blocked('跨域重定向限制');
        const kept = new Map();
        for (const [key, value] of headers) if (CROSS_ORIGIN_HEADERS.has(key)) kept.set(key, value);
        headers = kept;
      }
      target = next;
    }
    throw blocked('重定向次数过多');
  }

  return {request, userAgent};
}

module.exports = {
  createTransport,
  parseProxy,
  inDomains,
  declaredDomains,
  publicAddress,
  validateResource,
  DEFAULT_UA,
  MAX_BODY,
};

'use strict';

// Cookie 容器：tough-cookie 语义的子集（不引入第三方包）。
// 只实现源脚本与传输层实际用到的部分：域/路径匹配、Secure、过期、per-source 隔离。

const {isIP} = require('node:net');

function canonicalHost(value) {
  return String(value || '').trim().toLowerCase().replace(/^\.+/, '').replace(/\.+$/, '');
}

/** host 是否属于 domain（含子域）；IP 字面量只允许完全一致。 */
function domainMatch(host, domain) {
  const name = canonicalHost(host);
  const zone = canonicalHost(domain);
  if (!name || !zone) return false;
  if (name === zone) return true;
  if (isIP(name) || isIP(zone)) return false;
  return name.length > zone.length + 1 && name.endsWith('.' + zone);
}

/** RFC 6265 §5.1.4 路径匹配。 */
function pathMatch(requestPath, cookiePath) {
  const req = requestPath || '/';
  const base = cookiePath || '/';
  if (req === base) return true;
  if (!req.startsWith(base)) return false;
  if (base.endsWith('/')) return true;
  return req.charAt(base.length) === '/';
}

/** RFC 6265 §5.1.4 默认路径：请求路径去掉最后一段。 */
function defaultPath(requestPath) {
  const value = requestPath || '/';
  if (value.charAt(0) !== '/') return '/';
  const index = value.lastIndexOf('/');
  if (index <= 0) return '/';
  return value.slice(0, index);
}

// 单标签域（"com"、"io"）不接受 Domain 属性，避免一个站给整片 TLD 写 Cookie。
function acceptableDomain(value) {
  const zone = canonicalHost(value);
  if (!zone) return null;
  if (zone === 'localhost') return zone;
  return zone.includes('.') ? zone : null;
}

function parseDate(text) {
  const value = String(text || '').trim();
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

/**
 * 解析一条 Set-Cookie。返回 null 表示语法无效。
 * cookie: {key,value,domain,path,hostOnly,secure,httpOnly,expires,created}
 */
function parseSetCookie(text, url) {
  const raw = String(text == null ? '' : text);
  if (!raw) return null;
  const parts = raw.split(';');
  const pair = parts.shift() || '';
  const eq = pair.indexOf('=');
  if (eq <= 0) return null;
  const key = pair.slice(0, eq).trim();
  const value = pair.slice(eq + 1).trim();
  if (!key) return null;

  const host = canonicalHost(url.hostname);
  const cookie = {
    key,
    value,
    domain: host,
    path: defaultPath(url.pathname),
    hostOnly: true,
    secure: false,
    httpOnly: false,
    expires: null,
    created: Date.now(),
  };

  for (const attr of parts) {
    const index = attr.indexOf('=');
    const name = (index < 0 ? attr : attr.slice(0, index)).trim().toLowerCase();
    const arg = index < 0 ? '' : attr.slice(index + 1).trim();
    if (name === 'domain' && arg) {
      const zone = acceptableDomain(arg);
      // 域属性覆盖不到请求主机时整条丢弃（与 tough-cookie 一致，不退化成 host-only）。
      if (!zone || !domainMatch(host, zone)) return null;
      cookie.domain = zone;
      cookie.hostOnly = false;
    } else if (name === 'path' && arg) {
      cookie.path = arg.charAt(0) === '/' ? arg : '/';
    } else if (name === 'expires') {
      const time = parseDate(arg);
      if (time != null) cookie.expires = time;
    } else if (name === 'max-age') {
      const seconds = Number(arg);
      if (Number.isFinite(seconds)) cookie.expires = Date.now() + Math.round(seconds * 1000);
    } else if (name === 'secure') {
      cookie.secure = true;
    } else if (name === 'httponly') {
      cookie.httpOnly = true;
    }
  }
  if (!cookie.path) cookie.path = defaultPath(url.pathname);
  return cookie;
}

function toUrl(value) {
  if (value && typeof value === 'object' && typeof value.href === 'string') return value;
  try { return new URL(String(value)); } catch { return null; }
}

function createCookieJar(initial) {
  let cookies = [];
  if (Array.isArray(initial)) {
    cookies = initial.filter(item => item && typeof item.key === 'string' && typeof item.domain === 'string')
      .map(item => ({
        key: String(item.key),
        value: String(item.value == null ? '' : item.value),
        domain: canonicalHost(item.domain),
        path: typeof item.path === 'string' && item.path ? item.path : '/',
        hostOnly: item.hostOnly !== false,
        secure: item.secure === true,
        httpOnly: item.httpOnly === true,
        expires: Number.isFinite(item.expires) ? item.expires : null,
        created: Number.isFinite(item.created) ? item.created : Date.now(),
      }));
  }

  function live(cookie, now) {
    return cookie.expires == null || cookie.expires > now;
  }

  function matches(cookie, url, now) {
    if (!live(cookie, now)) return false;
    if (!domainMatch(url.hostname, cookie.domain)) return false;
    if (!pathMatch(url.pathname || '/', cookie.path)) return false;
    if (cookie.secure && url.protocol !== 'https:') return false;
    return true;
  }

  function getCookies(value) {
    const url = toUrl(value);
    if (!url) return [];
    const now = Date.now();
    return cookies
      .filter(cookie => matches(cookie, url, now))
      // 更具体的路径在前：HTTP 请求与 cookies.get 都优先取第一条。
      .sort((a, b) => b.path.length - a.path.length || a.created - b.created);
  }

  function getCookieString(value) {
    const seen = new Set();
    const out = [];
    for (const cookie of getCookies(value)) {
      if (seen.has(cookie.key)) continue;
      seen.add(cookie.key);
      out.push(cookie.key + '=' + cookie.value);
    }
    return out.join('; ');
  }

  function setCookie(text, value) {
    const url = toUrl(value);
    if (!url) return null;
    const cookie = parseSetCookie(text, url);
    if (!cookie) return null;
    const expires = cookie.expires;
    if (expires != null && expires <= Date.now()) {
      // 过期时间已到：等于是删除同名 Cookie。
      cookies = cookies.filter(item => !(
        item.key === cookie.key && item.domain === cookie.domain && item.path === cookie.path && item.hostOnly === cookie.hostOnly));
      return cookie;
    }
    const index = cookies.findIndex(item => (
      item.key === cookie.key && item.domain === cookie.domain && item.path === cookie.path &&
      item.hostOnly === cookie.hostOnly));
    if (index >= 0) {
      cookie.created = cookies[index].created;
      cookies[index] = cookie;
    } else {
      cookies.push(cookie);
    }
    return cookie;
  }

  /** 源脚本直接写 Cookie（cookies.set）：路径固定为 /，安全位跟随 URL 协议。 */
  function set(key, value, url, extra) {
    const target = toUrl(url);
    if (!target) return null;
    const text = {
      key: String(key),
      value: String(value == null ? '' : value),
      domain: canonicalHost(target.hostname),
      path: (extra && typeof extra.path === 'string' && extra.path) || '/',
      hostOnly: true,
      secure: target.protocol === 'https:',
      httpOnly: false,
      expires: extra && Number.isFinite(extra.expires) ? extra.expires : null,
      created: Date.now(),
    };
    if (!text.key) return null;
    const index = cookies.findIndex(item => (
      item.key === text.key && item.domain === text.domain && item.path === text.path && item.hostOnly));
    if (index >= 0) {
      text.created = cookies[index].created;
      cookies[index] = text;
    } else {
      cookies.push(text);
    }
    return text;
  }

  /** 清掉该主机及其父域下的 Cookie（与 host.mjs 的 clear 语义一致）。 */
  function clear(value) {
    const url = toUrl(value);
    if (!url) return false;
    const host = canonicalHost(url.hostname);
    cookies = cookies.filter(cookie => {
      if (cookie.domain === host) return false;
      if (!cookie.hostOnly && domainMatch(host, cookie.domain)) return false;
      return true;
    });
    return true;
  }

  function removeAll() {
    cookies = [];
    return true;
  }

  function serialize() {
    return cookies.map(cookie => ({...cookie}));
  }

  function count() {
    return cookies.length;
  }

  return {getCookies, getCookieString, setCookie, set, clear, removeAll, serialize, count};
}

module.exports = {createCookieJar, domainMatch, pathMatch, parseSetCookie, defaultPath};

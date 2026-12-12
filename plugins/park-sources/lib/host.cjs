'use strict';

// Park 源宿主：一个 vm context 里同时承载 park_runtime.js 与全部源脚本，
// native 桥接（request / chatRequest / crypto / cookies / persist / log）在 Node 侧实现。
// 与官方 Node 蓝本（tools/source-runner/host.mjs）的差别只有两处：
//   1) 网络走 lib/net.cjs，可以经系统代理的 CONNECT 隧道；
//   2) 状态落盘到 dataDir，而不是进程内存。

const path = require('node:path');
const vm = require('node:vm');
const nodeCrypto = require('node:crypto');

const {createTransport, declaredDomains, inDomains, DEFAULT_UA} = require('./net.cjs');
const {createCookieJar} = require('./cookies.cjs');
const {ensureDir, readJson, writeJson, safeName} = require('./store.cjs');

const SOURCE_TIMEOUT = 15000;
const RUNTIME_TIMEOUT = 20000;
const DEFAULT_TIMEOUT = 30000;

// 自动日志只允许结构化、非敏感字段（与 host.mjs 的 diagnosticMessage 一致）。
const ERROR_CODES = new Set(['NETWORK', 'TIMEOUT', 'AUTH', 'PARSE', 'CONFIG', 'UNSUPPORTED', 'HTTP',
  'CANCELLED', 'UNKNOWN', 'CONFIRM_REQUIRED', 'CLOUDFLARE', 'LOGIN_REQUIRED', 'NOT_FOUND', 'BLOCKED']);
const FAILURE_REASONS = new Set(['TLS_CERTIFICATE', 'TLS_HANDSHAKE_TERMINATED', 'TLS_HANDSHAKE',
  'CONNECT_TIMEOUT', 'RECEIVE_TIMEOUT', 'SEND_TIMEOUT', 'DNS', 'CONNECTION', 'RESPONSE_STREAM', 'NETWORK',
  'CANCELLED', 'UNKNOWN', 'UPSTREAM_EMPTY', 'NO_VIDEO', 'EMPTY_RESULT', 'CONTENT_FILTERED', 'SEARCH_ONLY']);

function diagnosticMessage(value) {
  if (!value || typeof value !== 'object') return 'event=message';
  const fields = ['event=source'];
  if (typeof value.action === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(value.action)) fields.push(`action=${value.action}`);
  if (ERROR_CODES.has(value.code)) fields.push(`code=${value.code}`);
  if (['native', 'browser'].includes(value.transport)) fields.push(`transport=${value.transport}`);
  if (FAILURE_REASONS.has(value.reason)) fields.push(`reason=${value.reason}`);
  if (typeof value.host === 'string' && value.host.length <= 253 && /^(?:[a-zA-Z0-9-]+\.)*[a-zA-Z0-9-]+$/.test(value.host)) {
    fields.push(`host=${value.host}`);
  }
  return fields.join(' ');
}

function clone(value) {
  if (value === undefined) return undefined;
  try { return JSON.parse(JSON.stringify(value)); } catch { return null; }
}

/** 跨界错误：Park 的 rethrowNative 只认 {code, message}，不要抛宿主 Error 实例。 */
function bridgeError(code, message, extra) {
  const error = {code, message: String(message || code)};
  if (extra && typeof extra === 'object') Object.assign(error, extra);
  return error;
}

function mapReason(code) {
  const text = String(code || '');
  if (/ENOTFOUND|EAI_AGAIN|EAI_FAIL|DNS/.test(text)) return 'DNS';
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS_CERT/.test(text)) return 'TLS_CERTIFICATE';
  if (/^ERR_TLS|TLSV|EPROTO|HANDSHAKE/.test(text)) return 'TLS_HANDSHAKE';
  if (/ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|EPIPE|ECONNABORTED|ECONNCLOSED/.test(text)) return 'CONNECTION';
  return 'NETWORK';
}

function diagnose(error, url) {
  const diagnostics = {transport: 'native'};
  try {
    diagnostics.host = new URL(url).hostname;
  } catch { /* ignore */ }
  const code = error && error.code;
  if (code === 'TIMEOUT') diagnostics.reason = 'CONNECT_TIMEOUT';
  else if (code === 'BLOCKED') diagnostics.reason = 'NETWORK';
  else diagnostics.reason = mapReason(error && error.reason);
  return diagnostics;
}

/** 把 lib/net.cjs 的错误翻成 Park 认识的 {code, message, status, url, diagnostics}。 */
function toBridgeError(error, url) {
  if (error && typeof error === 'object' && ERROR_CODES.has(error.code) && !(error instanceof Error)) return error;
  const code = error && error.code;
  const mapped = code === 'TIMEOUT' ? 'TIMEOUT' : code === 'BLOCKED' ? 'BLOCKED' : code === 'HTTP' ? 'HTTP' : 'NETWORK';
  const message = mapped === 'BLOCKED'
    ? String((error && error.message) || '访问受限')
    : mapped === 'TIMEOUT' ? '请求超时' : '站点请求失败';
  return bridgeError(mapped, message, {url, diagnostics: diagnose(error, url)});
}

function loadDom() {
  // lib/dom.cjs 可能还没就绪：缺 DOM 时仍要让不依赖 DOM 的源可用。
  try {
    const dom = require('./dom.cjs');
    if (dom && typeof dom.DOMParser === 'function') return {dom, error: null};
    return {dom: null, error: new Error('lib/dom.cjs 未导出 DOMParser')};
  } catch (error) {
    return {dom: null, error};
  }
}

function createHost(options = {}) {
  const bundle = options.bundle;
  if (!bundle || typeof bundle !== 'object') throw new Error('createHost: 缺少 bundle');
  if (typeof bundle.runtime !== 'string' || !bundle.runtime.trim()) throw new Error('createHost: bundle.runtime 无效');
  const sourcesBundle = bundle.sources && typeof bundle.sources === 'object' ? bundle.sources : {};
  const dataDir = path.resolve(String(options.dataDir || path.join(process.cwd(), '.park-data')));
  const stateDir = path.join(dataDir, 'state');
  const cookieDir = path.join(dataDir, 'cookies');
  const userAgent = typeof options.userAgent === 'string' && options.userAgent ? options.userAgent : DEFAULT_UA;
  const logSink = typeof options.log === 'function' ? options.log : () => {};
  const proxyOption = options.proxy;

  ensureDir(stateDir);
  ensureDir(cookieDir);

  const logs = [];
  const records = new Map();     // key -> {settings, data}
  const entries = new Map();     // key -> {key, bundleKey, def, manifest, domains, broken, error}
  const order = [];              // bundle 顺序，list() 输出用
  const jars = new Map();        // key -> jar
  const timers = new Set();
  const dom = loadDom();
  let disposed = false;
  let runtimeReady = false;
  let park = null;
  let sandbox = null;
  let context = null;

  function log(level, message, extra) {
    const line = `[park] ${String(message)}`;
    const record = {level, message: line, ...(extra || {})};
    logs.push(record);
    if (logs.length > 500) logs.shift();
    try { logSink(record); } catch { /* 日志失败不影响宿主 */ }
  }

  // ── 状态 ────────────────────────────────────────────────

  function stateFile(key) {
    const name = safeName(key);
    return name ? path.join(stateDir, name + '.json') : null;
  }

  function recordFor(key) {
    if (records.has(key)) return records.get(key);
    const file = stateFile(key);
    const raw = file ? readJson(file, null) : null;
    let record = {settings: {}, data: {}};
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      if (raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)) {
        record = {
          settings: raw.settings && typeof raw.settings === 'object' && !Array.isArray(raw.settings) ? raw.settings : {},
          data: raw.data,
        };
      } else {
        // 兼容早期只存 store 数据的文件。
        record = {settings: {}, data: raw};
      }
    }
    records.set(key, record);
    return record;
  }

  function persistRecord(key) {
    const record = recordFor(key);
    const file = stateFile(key);
    if (!file) { log('warn', `源 key 无法用作文件名：${key}`); return; }
    try { writeJson(file, record); } catch (error) { log('error', `状态写入失败 ${key}: ${error.message}`); }
  }

  // ── Cookie 分区 ─────────────────────────────────────────

  function cookieFile(key) {
    const name = safeName(key);
    return name ? path.join(cookieDir, name + '.json') : null;
  }

  function jarFor(key) {
    const name = String(key || '');
    if (jars.has(name)) return jars.get(name);
    const file = cookieFile(name);
    const saved = file ? readJson(file, null) : null;
    const jar = createCookieJar(Array.isArray(saved) ? saved : null);
    jars.set(name, jar);
    return jar;
  }

  function saveJar(key) {
    const file = cookieFile(key);
    const jar = jars.get(String(key || ''));
    if (!file || !jar) return;
    try { writeJson(file, jar.serialize()); } catch (error) { log('warn', `Cookie 写入失败 ${key}: ${error.message}`); }
  }

  // ── crypto 桥 ───────────────────────────────────────────

  function cryptoBridge(op, args) {
    const a = args && typeof args === 'object' ? args : {};
    switch (op) {
      case 'randomBytes':
        if (!Number.isInteger(a.length) || a.length < 1 || a.length > 65536) throw bridgeError('CONFIG', '随机字节长度无效');
        return Array.from(nodeCrypto.randomBytes(a.length));
      case 'digestBytes': {
        if (!['sha1', 'sha256'].includes(a.algorithm) || !Array.isArray(a.bytes) || a.bytes.length > 2097152 ||
            a.bytes.some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
          throw bridgeError('CONFIG', '摘要数据无效');
        }
        return Array.from(nodeCrypto.createHash(a.algorithm).update(Buffer.from(a.bytes)).digest());
      }
      case 'md5Hex':
        return Array.isArray(a.text)
          ? a.text.map(text => nodeCrypto.createHash('md5').update(String(text), 'utf8').digest('hex'))
          : nodeCrypto.createHash('md5').update(String(a.text == null ? '' : a.text), 'utf8').digest('hex');
      case 'sha256Hex':
        return nodeCrypto.createHash('sha256').update(String(a.text == null ? '' : a.text), 'utf8').digest('hex');
      case 'hmacSha256Hex':
        return nodeCrypto.createHmac('sha256', Buffer.from(String(a.key == null ? '' : a.key), 'utf8'))
          .update(String(a.text == null ? '' : a.text), 'utf8').digest('hex');
      case 'aesEcbDecrypt': {
        if (typeof a.base64 !== 'string' || typeof a.key !== 'string') throw bridgeError('CONFIG', 'AES 参数无效');
        const key = Buffer.from(a.key, 'utf8');
        if (![16, 24, 32].includes(key.length)) throw bridgeError('CONFIG', 'AES 密钥长度无效');
        const decipher = nodeCrypto.createDecipheriv(`aes-${key.length * 8}-ecb`, key, null);
        decipher.setAutoPadding(false);
        let out = Buffer.concat([decipher.update(Buffer.from(a.base64, 'base64')), decipher.final()]);
        const pad = out[out.length - 1];
        if (pad > 0 && pad <= 16) out = out.subarray(0, out.length - pad);
        return out.toString('utf8');
      }
      case 'aesGcmEncrypt':
      case 'aesGcmDecrypt': {
        const hex = (name, lengths, maximum = 4096, allowEmpty = false) => {
          const value = a[name];
          if (typeof value !== 'string' || value.length > maximum * 2 || value.length % 2 ||
              !(allowEmpty ? /^[0-9a-f]*$/i : /^[0-9a-f]+$/i).test(value) ||
              (lengths && !lengths.includes(value.length / 2))) throw bridgeError('CONFIG', 'AES-GCM 参数无效');
          return Buffer.from(value, 'hex');
        };
        const encrypt = op === 'aesGcmEncrypt';
        const key = hex('key', [16, 24, 32]);
        const iv = hex('iv', [12]);
        const data = hex(encrypt ? 'plaintext' : 'ciphertext', null, encrypt ? 4080 : 4096, encrypt);
        const aad = a.aad == null ? Buffer.alloc(0) : hex('aad', null, 4096, true);
        if (!encrypt && data.length < 16) throw bridgeError('CONFIG', 'AES-GCM 密文无效');
        const cipher = encrypt
          ? nodeCrypto.createCipheriv(`aes-${key.length * 8}-gcm`, key, iv)
          : nodeCrypto.createDecipheriv(`aes-${key.length * 8}-gcm`, key, iv);
        cipher.setAAD(aad);
        if (encrypt) return Array.from(Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]));
        cipher.setAuthTag(data.subarray(-16));
        return Array.from(Buffer.concat([cipher.update(data.subarray(0, -16)), cipher.final()]));
      }
      case 'uuid':
        return nodeCrypto.randomUUID();
      default:
        throw bridgeError('UNSUPPORTED', `不支持的 crypto 操作：${op}`);
    }
  }

  // ── 传输 ────────────────────────────────────────────────

  const transport = createTransport({
    userAgent,
    jar: key => jarFor(key),
    proxyResolver: typeof proxyOption === 'function' ? proxyOption : async () => proxyOption || '',
    log: (level, message) => log(level, message),
  });

  // site* 三项设置由宿主应用（runtime 会把它们从 def.settings_ 里摘掉）。
  const importedCookie = new Set();
  function siteHeaders(key) {
    const settings = recordFor(key).settings || {};
    const headers = {};
    if (typeof settings.siteRequestHeaders === 'string' && settings.siteRequestHeaders.trim()) {
      try {
        const parsed = JSON.parse(settings.siteRequestHeaders);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const [name, value] of Object.entries(parsed)) {
            if (typeof value === 'string' && /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/.test(name)) headers[name] = value;
          }
        }
      } catch { /* 非法 JSON 忽略 */ }
    }
    const ua = typeof settings.siteUserAgent === 'string' ? settings.siteUserAgent.trim() : '';
    if (ua) headers['user-agent'] = ua;
    if (typeof settings.siteCookieImport === 'string' && settings.siteCookieImport.trim()) {
      const stamp = key + '\u001f' + settings.siteCookieImport;
      if (!importedCookie.has(stamp)) {
        importedCookie.add(stamp);
        const jar = jarFor(key);
        const url = entryOf(key) && entryOf(key).manifest ? entryOf(key).manifest.homepage : '';
        for (const piece of settings.siteCookieImport.split(';')) {
          const index = piece.indexOf('=');
          if (index <= 0) continue;
          const name = piece.slice(0, index).trim();
          const value = piece.slice(index + 1).trim();
          if (!name || !url) continue;
          try { jar.set(name, value, url); } catch { /* 忽略非法条目 */ }
        }
        saveJar(key);
      }
    }
    return headers;
  }

  function checkBrowserScope(o, target, domains) {
    const page = new URL(o.origin || target.href);
    if (o.bodyBase64 != null || o.followRedirects === false || !inDomains(page.hostname, domains) ||
        !inDomains(target.hostname, domains) || page.username || page.password ||
        page.protocol !== target.protocol || page.port !== target.port) {
      throw bridgeError('CONFIG', '浏览器请求超出源站范围');
    }
  }

  async function performRequest(o) {
    if (!o || typeof o !== 'object' || typeof o.url !== 'string' || !o.url) throw bridgeError('CONFIG', '请求参数无效');
    const key = typeof o.source === 'string' ? o.source : '';
    const entry = entries.get(key);
    let domains = entry && Array.isArray(entry.domains) ? entry.domains.slice() : [];
    let target;
    try { target = new URL(o.url); } catch { throw bridgeError('CONFIG', '请求地址无效'); }
    if (!domains.length) {
      // 没声明目的域的源：退化成本域白名单，至少保证与请求地址一致。
      domains = [target.hostname];
      log('warn', `源未声明目的域，按请求地址放行 ${key || '(unknown)'}: ${target.hostname}`);
    }
    if (o.mode === 'browser') checkBrowserScope(o, target, domains);
    if (o.connectAddress != null && (!inDomains(target.hostname, domains) || o.mode === 'browser')) {
      throw bridgeError('CONFIG', '指定地址必须属于源站原生 HTTPS 请求');
    }

    const headers = {...(o.headers && typeof o.headers === 'object' ? o.headers : {}), ...siteHeaders(key)};
    if (!Object.keys(headers).some(name => name.toLowerCase() === 'user-agent')) headers['User-Agent'] = userAgent;
    const timeout = Number(o.timeout) > 0 ? Number(o.timeout) : DEFAULT_TIMEOUT;

    let response;
    try {
      response = await transport.request({
        url: target.href,
        method: o.method,
        headers,
        body: o.bodyBase64 === undefined ? o.body : undefined,
        bodyBase64: o.bodyBase64 === undefined ? undefined : o.bodyBase64,
        followRedirects: o.followRedirects,
        timeout,
        responseType: o.responseType === 'base64' ? 'base64' : 'text',
        domains,
        source: key,
      });
    } catch (error) {
      throw toBridgeError(error, target.href);
    }

    const body = response.body;
    const server = String(response.headers.server || '');
    if ((response.status === 403 || response.status === 503) && typeof body === 'string' &&
        /cloudflare|cf-ray|Just a moment/i.test(body.slice(0, 65536) + server)) {
      if (response.headers['cf-mitigated'] === 'challenge' || /Just a moment|Attention Required/i.test(body.slice(0, 65536))) {
        throw bridgeError('CLOUDFLARE', `Cloudflare 拦截：${target.href}`, {url: target.href, status: response.status});
      }
    }
    return {status: response.status, headers: response.headers, body, url: response.url};
  }

  // ── native 桥 ───────────────────────────────────────────

  const native = {
    async request(o) {
      return performRequest(o);
    },
    // createChatHttp 只读 status/body，错误由 runtime 统一转成「弹幕连接失败」。
    async chatRequest(o) {
      return performRequest(o);
    },
    crypto(op, args) {
      return Promise.resolve().then(() => cryptoBridge(op, args));
    },
    cookies(op, args) {
      return Promise.resolve().then(() => {
        const a = args && typeof args === 'object' ? args : {};
        const key = typeof a.source === 'string' ? a.source : '';
        const jar = jarFor(key);
        if (op === 'get') {
          const out = {};
          for (const cookie of jar.getCookies(a.url)) {
            if (!Object.prototype.hasOwnProperty.call(out, cookie.key)) {
              Object.defineProperty(out, cookie.key, {value: cookie.value, enumerable: true, configurable: true});
            }
          }
          return out;
        }
        if (op === 'set') {
          for (const [name, value] of Object.entries(a.cookies && typeof a.cookies === 'object' ? a.cookies : {})) {
            jar.set(name, String(value), a.url);
          }
          saveJar(key);
          return true;
        }
        if (op === 'clear') {
          jar.clear(a.url);
          saveJar(key);
          return true;
        }
        return null;
      });
    },
    persist(key, data, flush) {
      const name = String(key || '');
      const record = recordFor(name);
      record.data = data && typeof data === 'object' ? clone(data) || {} : {};
      try {
        persistRecord(name);
      } catch (error) {
        return Promise.reject(bridgeError('CONFIG', `状态写入失败：${error.message}`));
      }
      return Promise.resolve(flush === true);
    },
    log(key, level, message) {
      const tag = /^[A-Za-z0-9_-]{1,100}$/.test(String(key || '')) ? String(key) : 'source';
      log(String(level || 'info'), `[${tag}] ${diagnosticMessage(message)}`);
    },
  };

  // ── vm 环境 ─────────────────────────────────────────────

  function buildSandbox() {
    const quietConsole = {};
    for (const name of ['log', 'info', 'warn', 'error', 'debug', 'trace', 'dir', 'table', 'group', 'groupEnd', 'time', 'timeEnd']) {
      quietConsole[name] = (...args) => {
        if (name === 'error' || name === 'warn') {
          log(name, args.map(value => (typeof value === 'string' ? value : safeText(value))).join(' '));
        }
      };
    }
    const wrapTimer = (handler, delay, ...rest) => {
      const id = setTimeout(() => {
        timers.delete(id);
        try {
          if (typeof handler === 'function') handler(...rest);
        } catch (error) {
          log('error', `定时器异常：${error && error.message}`);
        }
      }, delay);
      timers.add(id);
      return id;
    };
    const wrapInterval = (handler, delay, ...rest) => {
      const id = setInterval(() => {
        try {
          if (typeof handler === 'function') handler(...rest);
        } catch (error) {
          log('error', `定时器异常：${error && error.message}`);
        }
      }, delay);
      timers.add(id);
      return id;
    };
    const DOMParser = dom.dom && dom.dom.DOMParser
      ? dom.dom.DOMParser
      : function DOMParser() {
        throw new Error('DOMParser 不可用：缺少 lib/dom.cjs');
      };

    const box = {
      console: quietConsole,
      URL,
      URLSearchParams,
      TextDecoder,
      TextEncoder,
      atob,
      btoa,
      DOMParser,
      setTimeout: wrapTimer,
      clearTimeout: id => { timers.delete(id); clearTimeout(id); },
      setInterval: wrapInterval,
      clearInterval: id => { timers.delete(id); clearInterval(id); },
      queueMicrotask,
      performance,
      AbortController,
      AbortSignal,
    };
    return box;
  }

  function safeText(value) {
    try {
      if (value instanceof Error) return value.message;
      return JSON.stringify(value);
    } catch { return String(value); }
  }

  function bootRuntime() {
    if (runtimeReady) return;
    sandbox = buildSandbox();
    // runtime 在定义时读 global.Park.__native，必须先挂上 native 桥。
    sandbox.Park = {__native: native};
    context = vm.createContext(sandbox, {name: 'park-sources', codeGeneration: {strings: true, wasm: false}});
    vm.runInContext('globalThis.global = globalThis;', context);
    try {
      new vm.Script(bundle.runtime, {filename: 'park_runtime.js'}).runInContext(context, {timeout: RUNTIME_TIMEOUT});
    } catch (error) {
      throw new Error(`park_runtime.js 载入失败：${error && error.message}`);
    }
    park = sandbox.Park;
    if (!park || typeof park.register !== 'function') throw new Error('park_runtime.js 未导出 Park');
    park.__native = native;
    if (!dom.dom) log('warn', `DOM 不可用（${dom.error && dom.error.message}）：依赖 DOMParser 的源无法解析`);
    runtimeReady = true;
  }

  function entryOf(key) {
    return entries.get(String(key || '')) || null;
  }

  function evaluateSource(bundleKey) {
    const raw = sourcesBundle[bundleKey];
    const code = typeof raw === 'string' ? raw : raw && typeof raw.code === 'string' ? raw.code : '';
    if (!code) return {key: bundleKey, bundleKey, broken: true, error: '源脚本为空'};
    const entry = {key: bundleKey, bundleKey, def: null, manifest: null, domains: [], broken: false, error: null};
    try {
      park.__pending = null;
      new vm.Script(code, {filename: bundleKey + '.js'}).runInContext(context, {timeout: SOURCE_TIMEOUT});
      const def = park.__pending;
      if (!def || typeof def.key !== 'string' || !def.key) {
        entry.broken = true;
        entry.error = '插件未注册有效定义';
        return entry;
      }
      entry.key = def.key;
      entry.def = def;
      entry.domains = declaredDomains(def);
      entry.manifest = clone(park.manifest(def.key));
      return entry;
    } catch (error) {
      entry.broken = true;
      entry.error = String((error && error.message) || error);
      return entry;
    }
  }

  function loadAll() {
    bootRuntime();
    if (order.length) return;
    for (const bundleKey of Object.keys(sourcesBundle)) {
      const entry = evaluateSource(bundleKey);
      if (entries.has(entry.key)) {
        log('warn', `源 key 重复：${entry.key}（${bundleKey}），保留先载入的定义`);
        continue;
      }
      order.push(entry.key);
      entries.set(entry.key, entry);
      if (entry.broken) log('warn', `源载入失败 ${bundleKey}: ${entry.error}`);
    }
  }

  async function setupSource(key) {
    const entry = entryOf(key);
    if (!entry || entry.broken) return null;
    if (entry.manifest && entry.setupDone) return entry.manifest;
    const record = recordFor(key);
    const state = {settings: clone(record.settings) || {}, data: clone(record.data) || {}};
    try {
      const manifest = await park.setup(key, state, {waitForInit: false});
      entry.manifest = clone(manifest) || entry.manifest;
      entry.domains = declaredDomains(manifest);
      entry.setupDone = true;
      return entry.manifest;
    } catch (error) {
      entry.broken = true;
      entry.error = `初始化失败：${(error && error.message) || error}`;
      log('warn', `源初始化失败 ${key}: ${entry.error}`);
      return null;
    }
  }

  function list() {
    loadAll();
    return order.map(key => {
      const entry = entryOf(key);
      const manifest = (entry && entry.manifest) || {};
      return {
        key,
        name: String(manifest.name || key),
        version: String(manifest.version || '0.0.0'),
        type: manifest.type || 'comic',
        category: manifest.category || 'other',
        homepage: manifest.homepage || '',
        color: manifest.color || '',
        description: manifest.description || '',
        feeds: Array.isArray(manifest.feeds) ? manifest.feeds : [],
        rankings: Array.isArray(manifest.rankings) ? manifest.rankings : [],
        capabilities: manifest.capabilities || {},
        account: manifest.account || null,
        settings: Array.isArray(manifest.settings) ? manifest.settings : [],
        broken: !!entry.broken,
        error: entry.error || undefined,
      };
    });
  }

  return {
    get dataDir() { return dataDir; },
    get logs() { return logs.slice(-200); },

    /** 载入 runtime 与全部源脚本（只做 eval，不做 init）。 */
    async ready() {
      const start = Date.now();
      loadAll();
      const broken = [...entries.values()].filter(entry => entry.broken).map(entry => ({key: entry.key, error: entry.error}));
      return {sources: entries.size, broken: broken.length, brokenList: broken, dom: !!dom.dom, ms: Date.now() - start};
    },

    list,

    async manifest(key) {
      loadAll();
      const entry = entryOf(key);
      if (!entry) return null;
      if (entry.broken) return {key: entry.key, broken: true, error: entry.error};
      // 清单在 eval 期就已生成，这里不再触发 setup（避免为了看清单去打网络请求）。
      return clone(entry.manifest) || null;
    },

    async invoke(key, method, args) {
      loadAll();
      const entry = entryOf(key);
      if (!entry) return {ok: false, error: {code: 'CONFIG', message: '站点未加载'}};
      if (entry.broken) return {ok: false, error: {code: 'CONFIG', message: entry.error || '源不可用'}};
      const manifest = await setupSource(key);
      if (!manifest) return {ok: false, error: {code: 'CONFIG', message: entry.error || '源初始化失败'}};
      try {
        const result = await park.invoke(key, method, Array.isArray(args) ? args : []);
        const value = clone(result);
        if (!value || typeof value !== 'object') return {ok: false, error: {code: 'PARSE', message: '调用结果无效'}};
        if (value.ok) return {ok: true, value: value.value === undefined ? null : value.value};
        const error = value.error && typeof value.error === 'object' ? value.error : {};
        return {
          ok: false,
          error: {
            code: String(error.code || 'PARSE'),
            message: String(error.message || '调用失败'),
            ...(error.params && typeof error.params === 'object' ? {params: error.params} : {}),
            ...(error.status !== undefined ? {status: error.status} : {}),
            ...(error.url ? {url: error.url} : {}),
            ...(error.diagnostics && typeof error.diagnostics === 'object' ? {diagnostics: error.diagnostics} : {}),
          },
        };
      } catch (error) {
        return {ok: false, error: {code: 'PARSE', message: String((error && error.message) || error)}};
      }
    },

    settings(key) {
      loadAll();
      const entry = entryOf(key);
      const record = recordFor(key);
      const defaults = {};
      for (const setting of (entry && entry.manifest && entry.manifest.settings) || []) {
        if (setting && typeof setting.key === 'string') defaults[setting.key] = setting.default;
      }
      return {...defaults, ...(clone(record.settings) || {})};
    },

    saveSettings(key, patch) {
      loadAll();
      const record = recordFor(key);
      const next = {...record.settings, ...(clone(patch) || {})};
      record.settings = next;
      persistRecord(key);
      if (park && entryOf(key) && !entryOf(key).broken) {
        try { park.updateSettings(key, clone(next) || {}); } catch (error) { log('warn', `设置应用失败 ${key}: ${error.message}`); }
      }
      return next;
    },

    state(key) {
      loadAll();
      return clone(recordFor(key).data) || {};
    },

    saveState(key, data) {
      loadAll();
      const record = recordFor(key);
      record.data = data && typeof data === 'object' ? clone(data) || {} : {};
      persistRecord(key);
      log('info', `状态已写入 ${key}（下次 ready 生效）`);
      return true;
    },

    /** 宿主的 cookie 分区（导入/导出登录态用）。 */
    cookies(key) {
      return clone(jarFor(key).serialize()) || [];
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      for (const id of timers) {
        try { clearTimeout(id); clearInterval(id); } catch { /* ignore */ }
      }
      timers.clear();
      for (const key of jars.keys()) saveJar(key);
      jars.clear();
      records.clear();
      entries.clear();
      park = null;
      sandbox = null;
      context = null;
      runtimeReady = false;
    },
  };
}

module.exports = {createHost, diagnosticMessage, DEFAULT_UA};

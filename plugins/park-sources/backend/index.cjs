'use strict';
// 后台入口：方法分发 + 媒体服务装配。
// 启动失败不抛出，保留 debug.info，其余方法返回可读的中文错误。
const fs = require('node:fs/promises');
const path = require('node:path');
const { startMediaService } = require('./media.cjs');

const PAGE_SIZE = 24;
const PAGE_SIZE_MAX = 60;
const MULTI_LIMIT = 100;
const SOFT_LIMIT = 6 * 1024 * 1024;
const PAGE_POOL = 24;
const PAGE_KEEP = 6;

let bundleCache = null;
const paging = new Map();
const manifestCache = new Map();

async function loadBundle() {
  if (bundleCache) return bundleCache;
  const file = path.join(__dirname, '..', 'sources', 'bundle.json');
  let raw;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch {
    throw new Error('未找到站点源数据（sources/bundle.json），请先生成后再使用');
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error('站点源数据格式无效（sources/bundle.json）');
  }
  if (!data || typeof data !== 'object' || !data.sources || typeof data.sources !== 'object') {
    throw new Error('站点源数据缺少 sources 字段');
  }
  bundleCache = data;
  return data;
}

function describe(error) {
  if (!error) return '站点返回错误';
  let message = typeof error.message === 'string' ? error.message : String(error.message || error);
  const params = error.params && typeof error.params === 'object' ? error.params : null;
  if (params) {
    message = message.replace(/\{(\w+)\}/g, (all, name) => (Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : all));
  }
  return message || '站点返回错误';
}

function tooLarge(label) {
  return Object.assign(new Error(`${label}数据超过 6 MiB，已拒绝返回；请缩小范围或分页重试`), { code: 'RESULT_TOO_LARGE' });
}

function trim(value, limit) {
  const text = String(value == null ? '' : value).trim();
  return text.length > limit ? text.slice(0, limit) : text;
}

function finite(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function pageSizeOf(value) {
  const size = Number(value);
  if (!Number.isSafeInteger(size) || size < 1) return PAGE_SIZE;
  return Math.min(size, PAGE_SIZE_MAX);
}

// 设置项与筛选项按清单声明归一化：multi 统一成字符串数组（页面可能按逗号串提交）。
function coerceValue(def, value) {
  const type = def && typeof def === 'object' ? def.type : '';
  if (type === 'multi') {
    const list = Array.isArray(value)
      ? value
      : typeof value === 'string'
        ? value.split(',')
        : value == null
          ? []
          : [value];
    const out = [];
    for (const item of list) {
      const text = trim(item, 80);
      if (text && !out.includes(text)) out.push(text);
      if (out.length >= MULTI_LIMIT) break;
    }
    return out;
  }
  if (type === 'switch') return value === true || value === 'true' || value === '1' || value === 'on';
  if (type === 'number') {
    const number = finite(value);
    return number === undefined ? value : number;
  }
  return value;
}

function coerceFields(defs, values) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) return undefined;
  const list = Array.isArray(defs) ? defs : [];
  if (!list.length) return values;
  const types = new Map();
  for (const def of list) if (def && typeof def.key === 'string') types.set(def.key, def);
  const out = {};
  for (const [name, value] of Object.entries(values)) {
    const def = types.get(name);
    out[name] = def ? coerceValue(def, value) : value;
  }
  return out;
}

function textOf(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.filter(item => typeof item === 'string').join(' ');
  return '';
}

function tagsOf(item) {
  const source = Array.isArray(item.tags) ? item.tags : [];
  const tags = [];
  for (const entry of source) {
    const name = typeof entry === 'string' ? entry : entry && typeof entry.name === 'string' ? entry.name : '';
    const tag = trim(name, 40);
    if (tag && !tags.includes(tag)) tags.push(tag);
    if (tags.length >= 12) break;
  }
  return tags;
}

function fitPage(page) {
  let bytes = Buffer.byteLength(JSON.stringify(page));
  while (bytes > SOFT_LIMIT && page.items.length > 1) {
    page.items.length = Math.ceil(page.items.length / 2);
    page.truncated = true;
    bytes = Buffer.byteLength(JSON.stringify(page));
  }
  if (bytes > SOFT_LIMIT) throw tooLarge('列表');
  return page;
}

function guard(value, label) {
  const text = JSON.stringify(value);
  if (text === undefined) return null;
  if (Buffer.byteLength(text) > SOFT_LIMIT) throw tooLarge(label);
  return value;
}

function pageState(signature) {
  let state = paging.get(signature);
  if (!state) {
    state = { size: 0, pages: new Map() };
    paging.set(signature, state);
    while (paging.size > PAGE_POOL) paging.delete(paging.keys().next().value);
  }
  return state;
}

function rememberPage(state, index, value) {
  state.pages.set(index, value);
  while (state.pages.size > PAGE_KEEP) {
    const first = state.pages.keys().next().value;
    if (first === index) break;
    state.pages.delete(first);
  }
}

// 源的单页条数不受我们控制：用已观察到的页大小把「我们的窗口」映射到源页窗口，
// 源页不足一屏时继续向下一页取，直到凑满当前页或源已到末尾。
// 源自身的翻页边界偶尔会重复一条，重复项只从窗口头部剔除并顺延补足，避免错位。
async function windowed(fetchPage, signature, page, size, seed) {
  const state = pageState(signature);
  const guess = state.size || size;
  const start = (page - 1) * size;
  const first = Math.floor(start / guess) + 1;
  const offset = start - (first - 1) * guess;
  const budget = PAGE_KEEP - 2;
  if (offset + size > budget * guess) return single(fetchPage, signature, page, size);
  if (state.emittedPage === page) state.emitted = new Set();
  const emitted = state.emitted instanceof Set ? state.emitted : new Set();
  const items = [];
  const seen = new Set();
  let total;
  let hasNext = false;
  let index = first;
  let fetched = 0;
  let skipped = 0;

  const load = async () => {
    let value = state.pages.get(index);
    if (!value) {
      if (seed && seed.index === index) value = seed.value;
      else value = await fetchPage(index);
      rememberPage(state, index, value);
    }
    const list = Array.isArray(value.items) ? value.items : [];
    if (list.length > state.size) state.size = list.length;
    let fresh = 0;
    for (const item of list) {
      const id = item && item.id != null ? String(item.id) : '';
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      items.push(item);
      fresh += 1;
    }
    if (Number.isFinite(Number(value.total))) total = Number(value.total);
    hasNext = value.hasNext === true;
    index += 1;
    fetched += 1;
    return { size: list.length, fresh };
  };

  for (let pass = 0; pass < 2; pass += 1) {
    const target = offset + skipped + size;
    while (fetched < budget && items.length < target) {
      const info = await load();
      if (info.size === 0) break;
      // 源不认页码（每页都是同一批）时不能继续拼页，退回单页模式。
      if (fetched > 1 && info.fresh === 0) {
        state.stalled = true;
        break;
      }
      if (!hasNext) break;
    }
    const head = items.slice(offset + skipped, offset + skipped + size);
    let overlap = 0;
    while (overlap < head.length) {
      const id = head[overlap] && head[overlap].id != null ? String(head[overlap].id) : '';
      if (id && emitted.has(id)) overlap += 1;
      else break;
    }
    skipped += overlap;
    if (!overlap || state.stalled || fetched >= budget) break;
  }

  const visible = items.slice(offset + skipped, offset + skipped + size);
  state.emittedPage = page;
  state.emitted = new Set();
  for (const item of visible) {
    if (item && item.id != null) state.emitted.add(String(item.id));
  }
  const result = { items: visible, page, hasNext: hasNext || items.length > offset + skipped + size };
  if (total !== undefined) result.total = total;
  return result;
}

async function single(fetchPage, signature, page, size) {
  const state = pageState(signature);
  const value = await fetchPage(page);
  if (value && typeof value === 'object') rememberPage(state, page, value);
  const items = Array.isArray(value && value.items) ? value.items : [];
  if (items.length > state.size) state.size = items.length;
  const overflow = items.length > size;
  const result = {
    items: overflow ? items.slice(0, size) : items,
    page: Number.isFinite(Number(value && value.page)) && Number(value.page) > 0 ? Number(value.page) : page,
    hasNext: (value && value.hasNext) === true || overflow,
  };
  if (Number.isFinite(Number(value && value.total))) result.total = Number(value.total);
  if (typeof (value && value.cursor) === 'string' && value.cursor) result.cursor = value.cursor;
  if (overflow) result.truncated = true;
  return result;
}

exports.create = async context => {
  const runtime = {
    closing: false,
    host: null,
    media: null,
    bundle: null,
    proxy: '',
    error: '',
    active: 0,
  };
  const started = Date.now();

  const init = (async () => {
    try {
      runtime.bundle = await loadBundle();
      try {
        const value = await context.host('network.proxy', 'https://example.com');
        runtime.proxy = typeof value === 'string' ? value : '';
      } catch {
        runtime.proxy = '';
      }
      // lib/host.cjs 由 [host-runtime] 交付，缺失时只让本插件降级。
      const { createHost } = require('../lib/host.cjs');
      const host = createHost({ bundle: runtime.bundle, dataDir: context.dataDir, proxy: runtime.proxy, log: () => {} });
      await host.ready();
      runtime.host = host;
      runtime.media = await startMediaService({
        invoke: (key, method, args) => call(host, key, method, args),
        manifestOf: key => loadManifest(host, key),
        bundle: runtime.bundle,
        readings: new Map(),
        proxy: runtime.proxy,
        log: message => {
          runtime.lastLog = String(message || '').slice(0, 200);
        },
      });
    } catch (error) {
      runtime.error = error && error.message ? error.message : '后台初始化失败';
    }
  })();

  // host.manifest 是异步的，按 key 缓存，后续同步读取。
  async function loadManifest(host, key) {
    if (manifestCache.has(key)) return manifestCache.get(key);
    let manifest = null;
    try {
      const value = await host.manifest(key);
      manifest = value && typeof value === 'object' && value.broken !== true && !(value instanceof Promise) ? value : null;
    } catch {
      manifest = null;
    }
    // 只在解析成功时缓存：源还没 setup 完时拿到 null，不该把失败固化。
    if (manifest) manifestCache.set(key, manifest);
    return manifest;
  }

  function manifestOf(key) {
    return manifestCache.get(key) || null;
  }

  async function call(host, key, method, args) {
    const result = await host.invoke(key, method, args);
    if (!result || result.ok !== true) {
      const detail = result && result.error ? result.error : {};
      const error = new Error(describe(detail) || `站点未返回 ${method} 结果`);
      if (detail.code) error.code = detail.code;
      if (detail.status) error.status = detail.status;
      throw error;
    }
    return result.value;
  }

  function ready() {
    if (runtime.error) throw new Error(`站点源后台不可用：${runtime.error}`);
    if (!runtime.host || !runtime.media) throw new Error('站点源后台仍在初始化');
    return { host: runtime.host, media: runtime.media };
  }

  function keyOf(value) {
    const key = typeof value === 'string' ? value.trim() : '';
    if (!key) throw new Error('缺少站点标识');
    if (!runtime.bundle || !Object.prototype.hasOwnProperty.call(runtime.bundle.sources, key)) {
      throw new Error('未知站点');
    }
    return key;
  }

  async function imageHeaders(key) {
    const manifest = await loadManifest(runtime.host, key);
    const headers = manifest && manifest.imageHeaders && typeof manifest.imageHeaders === 'object' ? manifest.imageHeaders : null;
    return headers ? { ...headers } : {};
  }

  function coverOf(media, key, raw, headers) {
    const url = typeof raw === 'string' ? raw : typeof raw === 'object' && raw && typeof raw.url === 'string' ? raw.url : '';
    if (!url) return { cover: '' };
    const local = media.asset(key, url, headers);
    return local ? { cover: local, coverRaw: url } : { cover: '', coverRaw: url };
  }

  function mapItem(media, key, item, headers, kind) {
    if (!item || typeof item !== 'object') return null;
    const id = trim(item.id != null ? item.id : item.workId, 200);
    if (!id) return null;
    const value = { id, title: trim(item.title || item.name || id, 300) };
    const cover = coverOf(media, key, item.cover, headers);
    value.cover = cover.cover;
    if (cover.coverRaw) value.coverRaw = cover.coverRaw;
    const subtitle = trim(item.subtitle || item.description, 400);
    if (subtitle) value.subtitle = subtitle;
    const rating = finite(item.rating);
    if (rating !== undefined) value.rating = rating;
    const tags = tagsOf(item);
    if (tags.length) value.tags = tags;
    const type = typeof item.mediaKind === 'string' ? item.mediaKind : typeof item.kind === 'string' ? item.kind : kind;
    if (type) value.kind = type;
    const rank = finite(item.rank);
    if (rank !== undefined && Number.isSafeInteger(rank)) value.rank = rank;
    const workId = trim(item.workId, 200);
    if (workId) value.workId = workId;
    const aspect = finite(item.coverAspect ?? item.aspect);
    if (aspect !== undefined && aspect > 0) value.aspect = aspect;
    return value;
  }

  function mapPage(media, key, value, page, size, headers, kind) {
    if (!value || typeof value !== 'object') throw new Error('站点返回数据无效');
    const source = Array.isArray(value.items)
      ? value.items
      : Array.isArray(value.sections)
        ? value.sections.flatMap(section => (section && Array.isArray(section.items) ? section.items : []))
        : [];
    const items = [];
    for (const item of source) {
      const mapped = mapItem(media, key, item, headers, kind);
      if (mapped) items.push(mapped);
    }
    const visible = items.length > size ? items.slice(0, size) : items;
    const result = {
      items: visible,
      page: page,
      hasNext: value.hasNext === true || items.length > size,
    };
    if (Number.isFinite(Number(value.total))) result.total = Number(value.total);
    if (typeof value.cursor === 'string' && value.cursor) result.cursor = value.cursor;
    if (items.length > size) result.truncated = true;
    return result;
  }

  function sourceKind(key) {
    const manifest = manifestOf(key);
    return manifest && typeof manifest.type === 'string' ? manifest.type : '';
  }

  function signatureOf(key, method, params) {
    return `${method}|${key}|${JSON.stringify(params).slice(0, 400)}`;
  }

  async function paged(host, media, key, method, fetchPage, params, page, size, ranked) {
    const headers = await imageHeaders(key);
    const kind = sourceKind(key);
    const signature = signatureOf(key, method, params);
    const state = pageState(signature);
    if (state.stalled) {
      const value = await fetchPage(page);
      const mapped = mapPage(media, key, value, page, size, headers, kind);
      return fitPage(ranked ? withRanks(mapped, page, size) : mapped);
    }
    let seed;
    if (!state.size) seed = { index: page, value: await fetchPage(page) };
    const window = await windowed(fetchPage, signature, page, size, seed);
    if (state.stalled) {
      const value = await fetchPage(page);
      const mapped = mapPage(media, key, value, page, size, headers, kind);
      return fitPage(ranked ? withRanks(mapped, page, size) : mapped);
    }
    const items = [];
    for (const item of window.items || []) {
      const mapped = mapItem(media, key, item, headers, kind);
      if (mapped) items.push(mapped);
    }
    if (ranked) {
      items.forEach((item, index) => {
        if (!Number.isFinite(Number(item.rank))) item.rank = (page - 1) * size + index + 1;
      });
    }
    const result = { items, page, hasNext: window.hasNext === true };
    if (window.total !== undefined) result.total = window.total;
    if (window.cursor) result.cursor = window.cursor;
    if (window.truncated) result.truncated = true;
    return fitPage(result);
  }

  function withRanks(value, page, size) {
    if (!value || !Array.isArray(value.items)) return value;
    value.items.forEach((item, index) => {
      if (!Number.isFinite(Number(item.rank))) item.rank = (page - 1) * size + index + 1;
    });
    return value;
  }

  async function readerPayload(media, key, ctx) {
    if (!ctx || typeof ctx !== 'object') throw new Error('阅读参数无效');
    const source = Array.isArray(ctx.pages) ? ctx.pages : Array.isArray(ctx.images) ? ctx.images : [];
    if (!source.length) throw new Error('本章没有可显示的图片');
    if (source.length > 2000) throw new Error('本章图片过多');
    const headers = await imageHeaders(key);
    const images = [];
    for (let index = 0; index < source.length; index += 1) {
      const page = source[index];
      if (!page) continue;
      if (typeof page === 'string') {
        const local = media.asset(key, page, headers);
        if (local) images.push({ url: local });
        continue;
      }
      if (typeof page !== 'object') continue;
      const pageHeaders = page.headers && typeof page.headers === 'object' ? { ...headers, ...page.headers } : headers;
      let local = typeof page.url === 'string' && page.url ? media.asset(key, page.url, pageHeaders) : '';
      if (!local && page.token != null) {
        local = media.lazyAsset(key, {
          id: ctx.id != null ? String(ctx.id) : '',
          chapterId: ctx.chapterId != null ? String(ctx.chapterId) : '',
          index,
          token: String(page.token),
          retry: 0,
        });
      }
      if (!local) continue;
      const entry = { url: local };
      const width = finite(page.width);
      const height = finite(page.height);
      if (width && height) {
        entry.width = width;
        entry.height = height;
      }
      images.push(entry);
    }
    if (!images.length) throw new Error('本章没有可显示的图片');
    const manifest = manifestOf(key);
    return {
      key,
      title: trim(ctx.title || ctx.chapterTitle || '', 200),
      index: Number.isSafeInteger(Number(ctx.index)) && Number(ctx.index) >= 0 ? Number(ctx.index) : 0,
      images,
      referer: headers.Referer || headers.referer || (manifest && manifest.homepage) || '',
      source: {
        id: ctx.id != null ? String(ctx.id) : '',
        chapterId: ctx.chapterId != null ? String(ctx.chapterId) : '',
      },
    };
  }

  async function dispatch(method, args) {
    await init;
    if (runtime.closing) throw new Error('站点源后台已停止');
    if (method === 'debug.info') {
      const sources = runtime.bundle ? Object.keys(runtime.bundle.sources) : [];
      return {
        ok: !runtime.error,
        port: runtime.media ? runtime.media.port : 0,
        sources: sources.length,
        active: sources,
        proxy: maskProxy(runtime.proxy),
        error: runtime.error || '',
        media: runtime.media ? { ...runtime.media.stats, sessions: runtime.media.readings.size } : null,
        uptime: Math.round((Date.now() - started) / 1000),
      };
    }
    const { host, media } = ready();
    switch (method) {
      case 'sources.list': {
        const list = host.list();
        if (!Array.isArray(list)) throw new Error('站点列表读取失败');
        return { sources: list.map(item => ({
          key: item.key,
          name: item.name,
          version: item.version,
          type: item.type,
          category: item.category,
          homepage: item.homepage,
          color: item.color,
          description: item.description,
          feeds: Array.isArray(item.feeds) ? item.feeds : [],
          rankings: Array.isArray(item.rankings) ? item.rankings : [],
          capabilities: item.capabilities && typeof item.capabilities === 'object' ? item.capabilities : {},
          account: item.account || null,
          settings: Array.isArray(item.settings) ? item.settings : [],
        })) };
      }
      case 'source.manifest': {
        const key = keyOf(args[0]);
        const manifest = await loadManifest(host, key);
        if (!manifest) throw new Error('站点清单不存在');
        return manifest;
      }
      case 'settings.get': {
        const key = keyOf(args[0]);
        return { values: host.settings(key) || {} };
      }
      case 'settings.set': {
        const key = keyOf(args[0]);
        const raw = args[1] && typeof args[1] === 'object' && !Array.isArray(args[1]) ? args[1] : {};
        const manifest = await loadManifest(host, key);
        const patch = coerceFields(manifest && manifest.settings, raw) || {};
        const saved = await host.saveSettings(key, patch);
        const values = saved && typeof saved === 'object' && saved.values && typeof saved.values === 'object'
          ? saved.values
          : saved && typeof saved === 'object' && Object.keys(saved).length
            ? saved
            : host.settings(key) || {};
        return { values };
      }
      case 'feed': {
        const request = args[0] && typeof args[0] === 'object' ? args[0] : {};
        const key = keyOf(request.key);
        if (typeof request.feed !== 'string' || !request.feed) throw new Error('缺少列表标识');
        const page = Math.max(1, Math.floor(Number(request.page) || 1));
        const size = pageSizeOf(request.pageSize);
        const common = request.common && typeof request.common === 'object' ? request.common : undefined;
        const manifest = await loadManifest(host, key);
        const feedDef = manifest && Array.isArray(manifest.feeds) ? manifest.feeds.find(item => item && item.key === request.feed) : null;
        const options = coerceFields(feedDef && feedDef.options, request.filters) || undefined;
        const fetchPage = async index => {
          const value = await call(host, key, 'feed', [request.feed, { page: index, options, common }]);
          return value && typeof value === 'object' ? value : { items: [], hasNext: false };
        };
        return paged(host, media, key, 'feed', fetchPage, { feed: request.feed, options, common }, page, size);
      }
      case 'search': {
        const request = args[0] && typeof args[0] === 'object' ? args[0] : {};
        const key = keyOf(request.key);
        const keyword = trim(request.keyword, 200);
        if (!keyword) throw new Error('请输入搜索词');
        const page = Math.max(1, Math.floor(Number(request.page) || 1));
        const size = pageSizeOf(request.pageSize);
        const filters = coerceFields((await loadManifest(host, key))?.searchFilters, request.filters) || undefined;
        const common = request.common && typeof request.common === 'object' ? request.common : undefined;
        const fetchPage = async index => {
          const value = await call(host, key, 'search', [{ keyword, page: index, filters, common }]);
          return value && typeof value === 'object' ? value : { items: [], hasNext: false };
        };
        return paged(host, media, key, 'search', fetchPage, { keyword, filters, common }, page, size);
      }
      case 'ranking': {
        const request = args[0] && typeof args[0] === 'object' ? args[0] : {};
        const key = keyOf(request.key);
        if (typeof request.board !== 'string' || !request.board) throw new Error('缺少榜单标识');
        const page = Math.max(1, Math.floor(Number(request.page) || 1));
        const size = pageSizeOf(request.pageSize);
        const manifest = await loadManifest(host, key);
        const boardDef = manifest && Array.isArray(manifest.rankings) ? manifest.rankings.find(item => item && item.key === request.board) : null;
        let defs = boardDef && Array.isArray(boardDef.options) ? boardDef.options : undefined;
        if (!defs && boardDef && boardDef.feed && manifest && Array.isArray(manifest.feeds)) {
          const inherited = manifest.feeds.find(item => item && item.key === boardDef.feed);
          defs = inherited && Array.isArray(inherited.options) ? inherited.options : undefined;
        }
        const options = coerceFields(defs, request.options) || undefined;
        const common = request.common && typeof request.common === 'object' ? request.common : undefined;
        const fetchPage = async index => {
          const value = await call(host, key, 'ranking', [request.board, { page: index, options, common }]);
          return value && typeof value === 'object' ? value : { items: [], hasNext: false };
        };
        return paged(host, media, key, 'ranking', fetchPage, { board: request.board, options, common }, page, size, true);
      }
      case 'detail': {
        const key = keyOf(args[0]);
        const id = trim(args[1], 300);
        if (!id) throw new Error('缺少作品标识');
        const value = await call(host, key, 'detail', [id, null]);
        if (value && typeof value === 'object') await localizeDetail(media, key, value);
        return guard({ ok: true, value: value == null ? null : value }, '详情');
      }
      case 'chapter': {
        const key = keyOf(args[0]);
        const id = trim(args[1], 300);
        if (!id) throw new Error('缺少作品标识');
        const value = await call(host, key, 'chapter', [id, args[2] == null ? null : String(args[2])]);
        return guard(value == null ? null : value, '章节');
      }
      case 'resolveImage': {
        const key = keyOf(args[0]);
        const payload = args[1] && typeof args[1] === 'object' ? args[1] : {};
        return guard(await call(host, key, 'resolveImage', [payload]) ?? null, '图片');
      }
      case 'videos': {
        const key = keyOf(args[0]);
        return guard(await call(host, key, 'videos', [String(args[1] ?? ''), args[2] == null ? '_' : String(args[2])]) ?? null, '视频');
      }
      case 'webVideo': {
        const key = keyOf(args[0]);
        return guard(await call(host, key, 'webVideo', [String(args[1] ?? ''), args[2] == null ? '_' : String(args[2])]) ?? null, '网页视频');
      }
      case 'textChapter': {
        const key = keyOf(args[0]);
        return guard(await call(host, key, 'textChapter', [String(args[1] ?? ''), args[2] == null ? null : String(args[2])]) ?? null, '正文');
      }
      case 'call': {
        const key = keyOf(args[0]);
        const target = trim(args[1], 120);
        if (!target || !/^[A-Za-z][\w.]{0,119}$/.test(target)) throw new Error('方法名无效');
        const list = Array.isArray(args[2]) ? args[2] : [];
        return guard(await call(host, key, target, list) ?? null, '结果');
      }
      case 'media.url': {
        const key = keyOf(args[0]);
        const target = typeof args[1] === 'string' ? args[1].trim() : '';
        if (!target) throw new Error('缺少图片地址');
        const given = args[2] && typeof args[2] === 'object' && !Array.isArray(args[2]) ? args[2] : {};
        const headers = await imageHeaders(key);
        const url = media.asset(key, target, { ...headers, ...given });
        if (!url) throw new Error('图片地址无效');
        return { url };
      }
      case 'media.videoUrl': {
        const key = keyOf(args[0]);
        const target = typeof args[1] === 'string' ? args[1].trim() : '';
        if (!target) throw new Error('缺少视频地址');
        const given = args[2] && typeof args[2] === 'object' && !Array.isArray(args[2]) ? args[2] : {};
        const headers = await imageHeaders(key);
        const url = media.videoUrl(key, target, { ...headers, ...given });
        if (!url) throw new Error('视频地址无效');
        return { url };
      }
      case 'reader.open': {
        const key = keyOf(args[0]);
        const payload = await readerPayload(media, key, args[1]);
        const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
        const url = encoded.length <= 1200
          ? media.url(`/reader#d=${encoded}`)
          : media.url(`/reader#s=${media.register(payload)}`);
        return { url, images: payload.images.length, inline: encoded.length <= 1200 };
      }
      default:
        throw new Error(`未知操作：${method}`);
    }
  }

  async function localizeDetail(media, key, value) {
    const headers = await imageHeaders(key);
    if (typeof value.cover === 'string' && value.cover) {
      const local = media.asset(key, value.cover, headers);
      if (local) {
        value.coverRaw = value.cover;
        value.cover = local;
      }
    }
    const fix = list => {
      if (!Array.isArray(list)) return;
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        if (typeof item.cover === 'string' && item.cover) {
          const local = media.asset(key, item.cover, headers);
          if (local) {
            item.coverRaw = item.cover;
            item.cover = local;
          }
        }
      }
    };
    fix(value.related);
    if (Array.isArray(value.relatedSections)) for (const section of value.relatedSections) fix(section && section.items);
  }

  return {
    async request(method, args) {
      if (typeof method !== 'string' || !method) throw new Error('缺少方法名');
      if (args != null && !Array.isArray(args)) throw new Error('参数必须是数组');
      runtime.active += 1;
      try {
        return await dispatch(method, args || []);
      } finally {
        runtime.active -= 1;
      }
    },
    async dispose() {
      runtime.closing = true;
      try {
        await init;
      } catch {
        // 初始化失败时没有可释放的资源
      }
      if (runtime.media) {
        try {
          await runtime.media.close();
        } catch {
          // 关闭失败不影响退出
        }
        runtime.media = null;
      }
      if (runtime.host) {
        try {
          await runtime.host.dispose();
        } catch {
          // 同上
        }
        runtime.host = null;
      }
    },
  };
};

function maskProxy(value) {
  const text = String(value || '');
  if (!text) return '';
  return text.replace(/\/\/[^/@\s]+@/g, '//***@').replace(/(PROXY\s+)[^\s;]+/gi, (all, head) => head + all.slice(head.length).replace(/\/\/[^@]*@/, '//***@'));
}

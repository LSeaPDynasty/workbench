(function () {
  'use strict';

  var core = window.workbench;
  var runtime = window.PluginRuntime.createClient(core);
  var $ = function (id) { return document.getElementById(id); };
  var MOCK = new URLSearchParams(location.search).get('mock') === '1' || !core;
  var TYPES = { comic: '漫画', video: '视频', voice: '音声', novel: '小说', tavern: '角色卡', game: '游戏', article: '图文' };
  var TYPE_ORDER = ['漫画', '视频', '音声', '小说', '角色卡', '游戏', '图文', '其他'];
  var ERROR_TEXT = {
    NETWORK: '网络连接失败，请检查网络或代理设置',
    TIMEOUT: '请求超时，站点响应过慢',
    BLOCKED: '请求被站点拦截，可能需要先在站点完成验证',
    HTTP: '站点返回错误，请稍后重试',
    CONFIRM_REQUIRED: '该站点需要先完成年龄确认或登录',
    UNSUPPORTED: '此站点不支持该操作'
  };
  var LOCAL_URL = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+/i;

  var sources = [];
  var summaries = new Map();
  var manifest = null;
  var currentKey = '';
  var view = 'feed';
  var feedKey = '';
  var boardKey = '';
  var boardOptions = {};
  var keyword = '';
  var pageNo = 0;
  var hasNext = false;
  var items = [];
  var loading = false;
  var generation = 0;
  var detailItem = null;
  var detailSeq = 0;
  var detailReturnFocus = null;
  var settingsFields = [];
  var reading = false;
  var boundsFrame = 0;
  var noticeTimer = 0;

  var main = $('main');

  function el(tag, props) {
    var node = document.createElement(tag);
    if (props) Object.keys(props).forEach(function (name) {
      var value = props[name];
      if (value === null || value === undefined || value === false) return;
      if (name === 'class') node.className = value;
      else if (name === 'text') node.textContent = value;
      else if (name === 'dataset') Object.assign(node.dataset, value);
      else if (name.slice(0, 2) === 'on' && typeof value === 'function') node.addEventListener(name.slice(2), value);
      else node.setAttribute(name, value === true ? '' : String(value));
    });
    for (var i = 2; i < arguments.length; i += 1) append(node, arguments[i]);
    return node;
  }

  function append(node, child) {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) { child.forEach(function (item) { append(node, item); }); return; }
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }

  function setSelectValue(select, value) {
    var text = value === undefined || value === null ? '' : String(value);
    var options = Array.prototype.slice.call(select.options || []);
    var hit = false;
    options.forEach(function (option) {
      var match = option.value === text;
      if (match) { option.selected = true; hit = true; } else { option.selected = false; }
    });
    if (!hit && options.length) options[0].selected = true;
  }

  function request(method) {
    var args = Array.prototype.slice.call(arguments, 1);
    if (MOCK) return mockRequest(method, args);
    return runtime.request(method, args);
  }

  function unwrap(value) {
    if (value && typeof value === 'object') {
      if (value.ok === false) {
        var detail = value.error || {};
        var error = new Error(detail.message || '操作失败');
        if (detail.code) error.code = detail.code;
        throw error;
      }
      if (value.ok === true && Object.prototype.hasOwnProperty.call(value, 'value')) return value.value;
    }
    return value;
  }

  function describe(error) {
    var code = error && error.code;
    if (code && ERROR_TEXT[code]) return ERROR_TEXT[code];
    var message = error && error.message ? String(error.message) : '';
    if (message) return message;
    return '操作失败，请重试';
  }

  function storageGet(name) { try { return localStorage.getItem('park-sources:' + name) || ''; } catch (error) { return ''; } }
  function storageSet(name, value) { try { localStorage.setItem('park-sources:' + name, value); } catch (error) { /* 忽略存储失败 */ } }

  function hostOf(url) {
    try { return new URL(String(url)).host || String(url); } catch (error) { return String(url).replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, ''); }
  }

  /* ---------- 状态提示 ---------- */

  function clearStatus() {
    if (noticeTimer) { clearTimeout(noticeTimer); noticeTimer = 0; }
    var status = $('status');
    status.hidden = true;
    status.className = 'status';
    status.replaceChildren();
  }

  function setNotice(text) {
    if (noticeTimer) { clearTimeout(noticeTimer); noticeTimer = 0; }
    var status = $('status');
    status.className = 'status';
    status.replaceChildren(el('span', { class: 'notice-text', text: text }));
    status.hidden = false;
    noticeTimer = setTimeout(function () { noticeTimer = 0; clearStatus(); }, 2800);
  }

  function showError(error, retry) {
    if (noticeTimer) { clearTimeout(noticeTimer); noticeTimer = 0; }
    var status = $('status');
    status.className = 'status error';
    var button = null;
    if (retry) {
      button = el('button', { type: 'button', class: 'quiet', text: '重试' });
      button.addEventListener('click', function () { clearStatus(); retry(); });
    }
    status.replaceChildren(el('span', { class: 'notice-text', text: describe(error) }), button);
    status.hidden = false;
  }

  function attempt(label, task) {
    setNotice(label);
    Promise.resolve().then(task).then(function () {
      clearStatus();
    }).catch(function (error) {
      showError(error, function () { attempt(label, task); });
    });
  }

  /* ---------- 站点列表 ---------- */

  function loadSources() {
    return request('sources.list').then(function (data) {
      var list = unwrap(data);
      sources = (Array.isArray(list) ? list : (list && list.sources) || []).filter(function (source) { return source && source.key; });
      summaries = new Map();
      sources.forEach(function (source) { summaries.set(source.key, source); });
      renderSources($('source-filter').value);
      if (!sources.length) { showEmpty('尚未安装站点源', '在插件设置里安装或启用站点后刷新'); return; }
      var saved = storageGet('key');
      var target = sources.filter(function (source) { return source.key === saved && !source.broken; })[0] ||
        sources.filter(function (source) { return !source.broken; })[0] || sources[0];
      return selectSource(target.key, target);
    });
  }

  function renderSources(filter) {
    var query = String(filter || '').trim().toLowerCase();
    var container = $('sources');
    container.replaceChildren();
    var matched = sources.filter(function (source) {
      if (!query) return true;
      var text = [source.name, source.description, source.key].filter(Boolean).join(' ').toLowerCase();
      return text.indexOf(query) >= 0;
    });
    $('sources-empty').hidden = !sources.length || matched.length > 0;
    var groups = new Map();
    matched.forEach(function (source) {
      var label = TYPES[source.type] || '其他';
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(source);
    });
    TYPE_ORDER.forEach(function (label) {
      var group = groups.get(label);
      if (!group || !group.length) return;
      container.append(el('p', { class: 'source-group', text: label }));
      group.forEach(function (source) { container.append(sourceRow(source)); });
    });
    $('source-count').textContent = sources.length ? sources.length + ' 个' : '';
  }

  function sourceRow(source) {
    var broken = source.broken === true;
    var row = el('button', {
      type: 'button',
      class: 'source' + (source.key === currentKey ? ' active' : '') + (broken ? ' broken' : ''),
      title: source.description || source.name || source.key,
      'aria-current': source.key === currentKey ? 'true' : null,
      'aria-disabled': broken ? 'true' : null
    }, el('span', { class: 'source-name', text: source.name || source.key }),
      el('span', { class: 'source-type', text: broken ? '加载失败' : (TYPES[source.type] || '站点') }));
    if (broken) row.disabled = true;
    else row.addEventListener('click', function () { selectSource(source.key, source); });
    return row;
  }

  /* ---------- 站点装配 ---------- */

  function selectSource(nextKey, summary) {
    if (nextKey === currentKey && manifest) return Promise.resolve();
    currentKey = nextKey;
    storageSet('key', nextKey);
    var fallback = summary || summaries.get(nextKey) || { key: nextKey, name: nextKey };
    manifest = null;
    resetSourceState(fallback);
    renderSourceHeader(fallback);
    view = pickView(fallback);
    renderTabs(fallback);
    showLoading();
    renderSources($('source-filter').value);
    return loadManifest(nextKey, fallback);
  }

  function loadManifest(nextKey, fallback) {
    return request('source.manifest', nextKey).then(function (data) {
      if (currentKey !== nextKey) return undefined;
      manifest = mergeManifest(fallback, unwrap(data));
      resetSourceState(manifest);
      view = pickView(manifest);
      renderSourceHeader(manifest);
      renderTabs(manifest);
      return loadList(true);
    }).catch(function (error) {
      if (currentKey !== nextKey) return undefined;
      manifest = null;
      renderSourceHeader(fallback);
      view = pickView(fallback);
      renderTabs(fallback);
      $('grid').replaceChildren();
      $('more').hidden = true;
      showError(error, function () { return loadManifest(nextKey, fallback); });
      return undefined;
    });
  }

  function mergeManifest(fallback, data) {
    var merged = Object.assign({}, fallback || {}, data && typeof data === 'object' ? data : {});
    if (!merged.key) merged.key = currentKey;
    if (!merged.name) merged.name = merged.key;
    return merged;
  }

  function resetSourceState(next) {
    var feeds = feedsOf(next);
    feedKey = next.defaultFeed && feeds.some(function (feed) { return feed.key === next.defaultFeed; }) ? next.defaultFeed : (feeds[0] ? feeds[0].key : '');
    var boards = rankingsOf(next);
    boardKey = boards[0] ? boards[0].key : '';
    boardOptions = {};
    if (boards[0]) boardOptionsOf(boards[0]).forEach(function (option) {
      var values = valuesOf(option);
      boardOptions[option.key] = option.default !== undefined ? option.default : (values[0] ? values[0].value : '');
    });
    keyword = '';
    pageNo = 0;
    items = [];
    hasNext = false;
    generation += 1;
    loading = false;
    view = '';
    $('keyword').value = '';
  }

  function feedsOf(next) {
    return Array.isArray(next && next.feeds) ? next.feeds.filter(function (feed) { return feed && feed.key; }) : [];
  }

  function rankingsOf(next) {
    return Array.isArray(next && next.rankings) ? next.rankings.filter(function (board) { return board && board.key; }) : [];
  }

  function boardOptionsOf(board) {
    return Array.isArray(board && board.options) ? board.options.filter(function (option) { return option && option.key; }) : [];
  }

  function valuesOf(option) {
    var list = (option && (option.values || option.options)) || [];
    return list.filter(function (entry) { return entry && entry.value !== undefined; });
  }

  function canSearch(next) {
    if (next && next.capabilities && typeof next.capabilities.search === 'boolean') return next.capabilities.search;
    return true;
  }

  function availableViews(next) {
    var list = [];
    if (feedsOf(next).length) list.push({ id: 'feed', label: '信息流' });
    if (canSearch(next)) list.push({ id: 'search', label: '搜索' });
    if (rankingsOf(next).length) list.push({ id: 'ranking', label: '榜单' });
    return list;
  }

  function pickView(next) {
    var list = availableViews(next);
    if (!list.length) return 'feed';
    var found = list.filter(function (entry) { return entry.id === view; })[0];
    return (found || list[0]).id;
  }

  function renderSourceHeader(next) {
    var name = next.name || next.key || '站点源';
    $('source-name').textContent = name;
    document.title = name;
    var badge = $('source-type');
    badge.textContent = TYPES[next.type] || '站点';
    badge.hidden = false;
    var home = $('source-home');
    if (next.homepage) {
      home.hidden = false;
      home.textContent = hostOf(next.homepage);
      home.title = '复制站点地址';
    } else {
      home.hidden = true;
    }
    $('settings-open').hidden = !(Array.isArray(next.settings) && next.settings.length);
  }

  /* ---------- 顶部切换与筛选 ---------- */

  function renderTabs(next) {
    var views = availableViews(next);
    var bar = $('tabs');
    bar.replaceChildren();
    bar.hidden = !views.length;
    bar.setAttribute('role', 'tablist');
    views.forEach(function (entry) {
      var button = el('button', {
        type: 'button',
        role: 'tab',
        class: 'tab' + (entry.id === view ? ' active' : ''),
        'aria-selected': entry.id === view ? 'true' : 'false',
        'data-view': entry.id
      }, entry.label);
      button.addEventListener('click', function () { switchView(entry.id); });
      bar.append(button);
    });
    renderFilters(next);
    $('searchbar').hidden = view !== 'search';
  }

  function renderFilters(next) {
    var box = $('filters');
    box.replaceChildren();
    box.hidden = true;
    if (view === 'feed') {
      var feeds = feedsOf(next);
      if (feeds.length > 1) {
        var select = el('select', { id: 'feed-select', 'aria-label': '频道' });
        feeds.forEach(function (feed) { select.append(el('option', { value: feed.key }, feed.label || feed.key)); });
        setSelectValue(select, feedKey);
        select.addEventListener('change', function () { feedKey = select.value; loadList(true); });
        box.append(el('label', { class: 'filter' }, el('span', { text: '频道' }), select));
        box.hidden = false;
      }
      return;
    }
    if (view !== 'ranking') return;
    var boards = rankingsOf(next);
    if (!boards.length) return;
    var boardSelect = el('select', { id: 'board-select', 'aria-label': '榜单' });
    boards.forEach(function (board) { boardSelect.append(el('option', { value: board.key }, board.label || board.key)); });
    setSelectValue(boardSelect, boardKey);
    boardSelect.addEventListener('change', function () {
      boardKey = boardSelect.value;
      var board = boards.filter(function (entry) { return entry.key === boardKey; })[0];
      boardOptions = {};
      if (board) boardOptionsOf(board).forEach(function (option) {
        var values = valuesOf(option);
        boardOptions[option.key] = option.default !== undefined ? option.default : (values[0] ? values[0].value : '');
      });
      renderFilters(next);
      loadList(true);
    });
    box.append(el('label', { class: 'filter' }, el('span', { text: '榜单' }), boardSelect));
    var board = boards.filter(function (entry) { return entry.key === boardKey; })[0];
    if (board) boardOptionsOf(board).forEach(function (option) {
      var values = valuesOf(option);
      if (!values.length) return;
      var select = el('select', { 'aria-label': option.label || option.key });
      values.forEach(function (entry) { select.append(el('option', { value: entry.value }, entry.label || String(entry.value))); });
      setSelectValue(select, boardOptions[option.key] !== undefined ? boardOptions[option.key] : values[0].value);
      select.addEventListener('change', function () { boardOptions[option.key] = select.value; loadList(true); });
      box.append(el('label', { class: 'filter' }, el('span', { text: option.label || option.key }), select));
    });
    box.hidden = false;
  }

  function switchView(nextView) {
    if (nextView === view) return;
    view = nextView;
    pageNo = 0;
    items = [];
    hasNext = false;
    generation += 1;
    loading = false;
    renderTabs(manifest || {});
    $('searchbar').hidden = view !== 'search';
    if (view === 'search') {
      $('grid').replaceChildren();
      $('more').hidden = true;
      clearStatus();
      showEmpty('输入关键词后开始搜索');
      $('keyword').focus();
      return;
    }
    loadList(true);
  }

  /* ---------- 列表 ---------- */

  function showLoading() {
    $('grid').setAttribute('aria-busy', 'true');
    $('grid').replaceChildren(el('div', { class: 'notice loading' }, '正在加载'));
    $('more').hidden = true;
  }

  function showEmpty(text, hint) {
    $('grid').setAttribute('aria-busy', 'false');
    $('grid').replaceChildren(el('div', { class: 'notice empty' }, el('p', { class: 'notice-title', text: text }), hint ? el('p', { class: 'notice-hint', text: hint }) : null));
  }

  function loadList(reset) {
    if (loading) return Promise.resolve();
    if (!currentKey) return Promise.resolve();
    if (!reset && !hasNext) return Promise.resolve();
    if (view === 'search' && !keyword) {
      showEmpty('输入关键词后开始搜索');
      return Promise.resolve();
    }
    if (view === 'feed' && !feedKey) return Promise.resolve();
    if (view === 'ranking' && !boardKey) return Promise.resolve();
    var run = generation;
    var target = reset ? 1 : pageNo + 1;
    if (reset) { pageNo = 0; items = []; hasNext = false; }
    loading = true;
    if (reset) showLoading(); else $('more').disabled = true;
    var promise;
    if (view === 'feed') promise = request('feed', { key: currentKey, feed: feedKey, page: target, filters: {}, common: {} });
    else if (view === 'search') promise = request('search', { key: currentKey, keyword: keyword, page: target, filters: {}, common: {} });
    else promise = request('ranking', { key: currentKey, board: boardKey, options: boardOptions, page: target });
    return promise.then(function (result) {
      if (run !== generation) return;
      clearStatus();
      var data = unwrap(result) || {};
      var fresh = normalizeItems(data);
      items = reset ? fresh : items.concat(fresh);
      pageNo = target;
      hasNext = data.hasNext === true;
      renderGrid();
      if (!items.length) showEmpty(view === 'search' ? '没有找到相关结果' : '暂无内容', view === 'search' ? '换个关键词再试' : null);
    }).catch(function (error) {
      if (run !== generation) return;
      if (reset) $('grid').replaceChildren();
      showError(error, function () { loadList(reset); });
    }).then(function () {
      if (run !== generation) return;
      loading = false;
      $('grid').setAttribute('aria-busy', 'false');
      $('more').disabled = false;
      $('more').hidden = !hasNext || view === 'ranking';
    });
  }

  function normalizeItems(data) {
    var source = data && Array.isArray(data.items) ? data.items : [];
    if (!source.length && data && Array.isArray(data.sections)) {
      data.sections.forEach(function (section) {
        if (section && Array.isArray(section.items)) source = source.concat(section.items);
      });
    }
    return source.filter(function (item) { return item && (item.id !== undefined && item.id !== null); });
  }

  function renderGrid() {
    var grid = $('grid');
    grid.replaceChildren();
    items.forEach(function (item, index) { grid.append(card(item, index)); });
  }

  function card(item, index) {
    var cover = el('span', { class: 'cover' });
    var position = Number.isFinite(index) ? index : 0;
    var aspect = Number(item.aspect);
    if (Number.isFinite(aspect) && aspect > 0) cover.style.aspectRatio = String(aspect);
    if (item.cover) {
      var image = el('img', {
        src: item.cover,
        alt: '',
        loading: position < 18 ? 'eager' : 'lazy',
        decoding: 'async',
        fetchpriority: position < 6 ? 'high' : 'auto'
      });
      image.addEventListener('error', function () {
        image.remove();
        cover.classList.add('blank');
        cover.append(fallbackMark(item.title));
      });
      cover.append(image);
    } else {
      cover.classList.add('blank');
      cover.append(fallbackMark(item.title));
    }
    if (item.rank) cover.append(el('span', { class: 'rank', text: String(item.rank) }));
    var node = el('button', { type: 'button', class: 'card', 'aria-label': item.title || '未命名作品' },
      cover,
      el('span', { class: 'card-title', text: item.title || '未命名作品' }));
    if (item.subtitle) node.append(el('span', { class: 'card-sub', text: item.subtitle }));
    var rating = Number(item.rating);
    if (Number.isFinite(rating) && rating > 0) node.append(el('span', { class: 'card-rating', text: '评分 ' + trimNumber(rating) }));
    node.addEventListener('click', function () { openDetail(item, node); });
    return node;
  }

  function trimNumber(value) {
    return String(Math.round(value * 10) / 10);
  }

  function fallbackMark(title) {
    var text = String(title || '?').trim();
    return el('span', { class: 'cover-mark', text: text.slice(0, 1) || '?' });
  }

  /* ---------- 详情 ---------- */

  function closeDetail() {
    if (!detailItem) return;
    detailItem = null;
    detailSeq += 1;
    $('detail').hidden = true;
    document.body.classList.remove('detail-open');
    if (detailReturnFocus && detailReturnFocus.isConnected) detailReturnFocus.focus();
    detailReturnFocus = null;
  }

  function openDetail(item, trigger) {
    detailItem = item;
    detailReturnFocus = trigger || null;
    var seq = ++detailSeq;
    $('detail').hidden = false;
    document.body.classList.add('detail-open');
    $('detail-title').textContent = item.title || '作品详情';
    $('detail-body').replaceChildren(el('div', { class: 'notice loading' }, '正在加载'));
    $('detail-close').focus();
    request('detail', currentKey, item.id).then(function (value) {
      if (seq !== detailSeq) return;
      var data = unwrap(value);
      renderDetail(data && typeof data === 'object' ? data : {}, item);
    }).catch(function (error) {
      if (seq !== detailSeq) return;
      var body = $('detail-body');
      body.replaceChildren(el('div', { class: 'notice error' }, el('p', { class: 'notice-title', text: describe(error) })));
      var retry = el('button', { type: 'button', text: '重试' });
      retry.addEventListener('click', function () { openDetail(item, trigger); });
      body.append(retry);
    });
  }

  function renderDetail(data, item) {
    var body = $('detail-body');
    body.replaceChildren();
    var coverWrap = el('div', { class: 'detail-cover' });
    var coverSrc = data.cover || item.cover || '';
    if (coverSrc) {
      var image = el('img', { src: coverSrc, alt: '', loading: 'eager', decoding: 'async' });
      image.addEventListener('error', function () { image.remove(); coverWrap.classList.add('blank'); coverWrap.append(fallbackMark(data.title || item.title)); });
      coverWrap.append(image);
    } else {
      coverWrap.classList.add('blank');
      coverWrap.append(fallbackMark(data.title || item.title));
    }
    body.append(coverWrap);

    var meta = el('div', { class: 'detail-meta' });
    if (data.subtitle || item.subtitle) meta.append(el('p', { class: 'detail-sub', text: data.subtitle || item.subtitle }));
    var stats = [];
    var rating = Number(data.rating);
    if (Number.isFinite(rating) && rating > 0) stats.push('评分 ' + trimNumber(rating));
    if (data.likes) stats.push('喜欢 ' + data.likes);
    if (data.views) stats.push('浏览 ' + data.views);
    if (stats.length) meta.append(el('p', { class: 'detail-stats', text: stats.join(' · ') }));
    if (meta.childNodes.length) body.append(meta);

    var chips = el('div', { class: 'chips' });
    (Array.isArray(data.tags) ? data.tags : []).forEach(function (group) {
      (group && Array.isArray(group.tags) ? group.tags : []).forEach(function (tag) {
        if (tag && tag.name) chips.append(el('span', { class: 'chip', text: tag.name }));
      });
    });
    if (chips.childNodes.length) body.append(chips);

    var mode = chapterMode(data);
    var chapters = Array.isArray(data.chapters) ? data.chapters.filter(function (chapter) { return chapter && chapter.id !== undefined; }) : [];
    if (chapters.length) {
      var list = el('ol', { class: 'chapters' });
      chapters.forEach(function (chapter, index) {
        var button = el('button', { type: 'button', class: 'chapter' },
          el('span', { class: 'chapter-title', text: chapter.title || '第 ' + (index + 1) + ' 章' }));
        button.addEventListener('click', function () { startChapter(data, chapter.id, chapter.title || '第 ' + (index + 1) + ' 章'); });
        list.append(el('li', null, button));
      });
      body.append(list);
    } else if (data.singleChapterId !== undefined && data.singleChapterId !== null) {
      var action = el('button', { type: 'button', class: 'primary detail-action', text: mode === 'play' ? '播放' : '开始阅读' });
      action.addEventListener('click', function () { startChapter(data, data.singleChapterId, data.title || item.title || ''); });
      body.append(action);
    } else if (data.url) {
      var open = el('button', { type: 'button', class: 'detail-action', text: '复制作品地址' });
      open.addEventListener('click', function () { copyText(data.url, '已复制作品地址'); });
      body.append(open);
    }

    if (data.description) body.append(el('p', { class: 'detail-desc', text: data.description }));
  }

  function chapterMode(data) {
    var type = (manifest && manifest.type) || '';
    if (type === 'video' || type === 'voice') return 'play';
    if (data && Array.isArray(data.videos) && data.videos.length) return 'play';
    return 'read';
  }

  function startChapter(data, chapterId, title) {
    attempt(title ? '正在打开：' + title : '正在打开', function () { return openChapter(data, chapterId, title); });
  }

  function openChapter(data, chapterId, title) {
    var type = (manifest && manifest.type) || '';
    var capabilities = (manifest && manifest.capabilities) || {};
    if (type === 'video' || type === 'voice' || capabilities.videos === true) return openVideo(chapterId, title, data);
    if (type === 'novel' || capabilities.textChapter === true) return openText(chapterId, title, data);
    return openComic(chapterId, title, data);
  }

  function openComic(chapterId, title, data) {
    var workId = (detailItem && detailItem.id) || data.id;
    return request('chapter', currentKey, workId, chapterId === undefined ? '_' : chapterId).then(function (result) {
      var payload = unwrap(result) || {};
      var pages = Array.isArray(payload.pages) ? payload.pages : [];
      if (!pages.length) throw new Error('该章节没有可显示的页面');
      return openReader({
        title: title || data.title || '',
        pages: pages,
        id: workId,
        chapterId: chapterId === undefined ? '_' : chapterId,
        referer: data.cover || data.url || ''
      }, title || data.title);
    });
  }

  function openText(chapterId, title, data) {
    var label = title || data.title || '';
    return request('textChapter', currentKey, (detailItem && detailItem.id) || data.id, chapterId === undefined ? '_' : chapterId).then(function (result) {
      var payload = unwrap(result) || {};
      var paragraphs = Array.isArray(payload.paragraphs) ? payload.paragraphs : [];
      if (!paragraphs.length) throw new Error('该章节没有正文');
      renderText(payload.title || label, paragraphs);
    });
  }

  function renderText(label, paragraphs) {
    reading = true;
    document.body.classList.add('reading');
    document.body.classList.add('reading-text');
    $('reader').hidden = false;
    $('reader-title').textContent = label || '正文';
    var box = $('text-view');
    box.replaceChildren();
    paragraphs.forEach(function (paragraph) {
      var text = String(paragraph == null ? '' : paragraph);
      if (!text.trim()) return;
      box.append(el('p', null, text));
    });
    box.hidden = false;
    box.scrollTop = 0;
    box.focus();
  }

  function openVideo(chapterId, title, data) {
    return request('videos', currentKey, (detailItem && detailItem.id) || data.id, chapterId === undefined ? '_' : chapterId).then(function (result) {
      var payload = unwrap(result);
      var list = Array.isArray(payload) ? payload : (payload && Array.isArray(payload.videos) ? payload.videos : []);
      var picked = list.filter(function (entry) { return entry && entry.url && entry.preferred; })[0] ||
        list.filter(function (entry) { return entry && entry.url; })[0];
      if (!picked) throw new Error('该章节没有可播放的视频');
      return request('media.url', currentKey, picked.url, picked.headers).then(function (value) {
        var local = unwrap(value) || {};
        var src = local.url || picked.url;
        if (!LOCAL_URL.test(String(src))) {
          setNotice('此站点视频暂不支持在工作台内播放');
          return undefined;
        }
        return openReader({ title: title || '', video: src, referer: '' }, title);
      });
    });
  }

  /* ---------- 内嵌阅读 ---------- */

  function frames(count) {
    return new Promise(function (resolve) {
      var left = Math.max(1, count);
      function step() {
        left -= 1;
        if (left <= 0) resolve();
        else requestAnimationFrame(step);
      }
      requestAnimationFrame(step);
    });
  }

  function stageRect() {
    var rect = $('stage').getBoundingClientRect();
    return { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) };
  }

  function enterReading(label) {
    reading = true;
    document.body.classList.add('reading');
    document.body.classList.remove('reading-text');
    $('text-view').hidden = true;
    $('text-view').replaceChildren();
    $('reader').hidden = false;
    $('reader-title').textContent = label || '阅读';
    $('reader-close').focus();
  }

  function resetReading() {
    reading = false;
    document.body.classList.remove('reading');
    document.body.classList.remove('reading-text');
    $('text-view').hidden = true;
    $('text-view').replaceChildren();
    $('reader').hidden = true;
  }

  function openReader(ctx, label) {
    if (MOCK) {
      setNotice('演示数据不加载阅读页');
      return Promise.resolve();
    }
    if (!core || !core.view || typeof core.view.open !== 'function') {
      setNotice('当前环境不支持页面内阅读');
      return Promise.resolve();
    }
    return request('reader.open', currentKey, ctx, stageRect()).then(function (value) {
      var payload = unwrap(value) || {};
      var url = payload.url || (typeof value === 'string' ? value : '');
      if (!url) throw new Error('阅读页地址无效');
      enterReading(label || ctx.title || '阅读');
      return frames(2).then(function () {
        return core.view.open(url, stageRect());
      }).catch(function (error) {
        resetReading();
        throw error;
      });
    });
  }

  function scheduleBounds() {
    if (!reading || !core || !core.view || typeof core.view.bounds !== 'function') return;
    cancelAnimationFrame(boundsFrame);
    boundsFrame = requestAnimationFrame(function () {
      if (!reading) return;
      try {
        var pending = core.view.bounds(stageRect());
        if (pending && typeof pending.catch === 'function') pending.catch(function () { /* 忽略 */ });
      } catch (error) { /* 忽略 */ }
    });
  }

  function closeReading() {
    resetReading();
    if (core && core.view && typeof core.view.close === 'function') {
      try {
        var pending = core.view.close();
        if (pending && typeof pending.catch === 'function') pending.catch(function () { /* 忽略 */ });
      } catch (error) { /* 忽略 */ }
    }
  }

  /* ---------- 设置 ---------- */

  function openSettings() {
    if (!manifest) return;
    var fields = Array.isArray(manifest.settings) ? manifest.settings.filter(function (field) { return field && field.key; }) : [];
    if (!fields.length) return;
    settingsFields = fields;
    $('settings-status').textContent = '';
    $('settings-fields').replaceChildren(el('div', { class: 'notice loading' }, '正在加载'));
    $('settings-dialog').showModal();
    request('settings.get', currentKey).then(function (value) {
      var payload = unwrap(value) || {};
      renderSettings(fields, payload.values || {});
    }).catch(function (error) {
      $('settings-fields').replaceChildren(el('p', { class: 'notice error' }, describe(error)));
    });
  }

  function renderSettings(fields, values) {
    var box = $('settings-fields');
    box.replaceChildren();
    fields.forEach(function (field, index) {
      var id = 'setting-' + index;
      var type = field.type || 'text';
      var control;
      if (type === 'switch') {
        control = el('input', { type: 'checkbox', id: id, role: 'switch' });
        control.checked = values[field.key] === undefined ? field.default === true : values[field.key] === true;
      } else if (type === 'select' || type === 'multi') {
        var options = valuesOf(field);
        if (!options.length) {
          control = el('input', { type: 'text', id: id });
          control.value = values[field.key] === undefined ? (field.default || '') : String(values[field.key]);
        } else {
          control = el('select', { id: id });
          if (type === 'multi') control.multiple = true;
          options.forEach(function (option) { control.append(el('option', { value: option.value }, option.label || String(option.value))); });
          if (type === 'multi') {
            var selected = Array.isArray(values[field.key]) ? values[field.key].map(String) : (Array.isArray(field.default) ? field.default.map(String) : []);
            Array.prototype.forEach.call(control.options, function (option) { option.selected = selected.indexOf(option.value) >= 0; });
          } else {
            setSelectValue(control, values[field.key] === undefined ? (field.default !== undefined ? field.default : options[0].value) : values[field.key]);
          }
        }
      } else if (type === 'password') {
        control = el('input', { type: 'password', id: id, autocomplete: 'off', spellcheck: 'false' });
        control.value = values[field.key] === undefined ? (field.default || '') : String(values[field.key]);
      } else if (type === 'number') {
        control = el('input', { type: 'number', id: id });
        if (Number.isFinite(Number(field.min))) control.min = String(field.min);
        if (Number.isFinite(Number(field.max))) control.max = String(field.max);
        control.value = values[field.key] === undefined ? (field.default !== undefined ? field.default : '') : values[field.key];
      } else {
        control = el('input', { type: 'text', id: id });
        control.value = values[field.key] === undefined ? (field.default || '') : String(values[field.key]);
      }
      control.dataset.type = type;
      var row = el('div', { class: 'field' });
      var label = el('label', { class: 'field-label', for: id }, field.label || field.key);
      if (type === 'switch') {
        var switchRow = el('div', { class: 'field-row' }, control, label);
        row.append(switchRow);
      } else {
        row.append(label);
        if (type === 'password') {
          var toggle = el('button', { type: 'button', class: 'quiet', text: '显示' });
          toggle.addEventListener('click', function () {
            var revealed = control.type === 'text';
            control.type = revealed ? 'password' : 'text';
            toggle.textContent = revealed ? '显示' : '隐藏';
            toggle.setAttribute('aria-pressed', revealed ? 'false' : 'true');
          });
          toggle.setAttribute('aria-pressed', 'false');
          row.append(el('div', { class: 'field-row' }, control, toggle));
        } else {
          row.append(control);
        }
      }
      if (field.description) row.append(el('p', { class: 'field-hint', text: field.description }));
      box.append(row);
    });
  }

  function collectSettings() {
    var patch = {};
    settingsFields.forEach(function (field, index) {
      var control = $('setting-' + index);
      if (!control) return;
      var type = field.type || 'text';
      if (type === 'switch') patch[field.key] = control.checked;
      else if (type === 'multi') patch[field.key] = Array.prototype.slice.call(control.selectedOptions || []).map(function (option) { return option.value; });
      else if (type === 'number') patch[field.key] = control.value === '' ? null : Number(control.value);
      else patch[field.key] = control.value;
    });
    return patch;
  }

  function saveSettings(event) {
    event.preventDefault();
    if (!manifest) return;
    var button = $('settings-save');
    button.disabled = true;
    $('settings-status').textContent = '正在保存';
    request('settings.set', currentKey, collectSettings()).then(function (value) {
      var payload = unwrap(value) || {};
      if (payload.values) renderSettings(settingsFields, payload.values);
      $('settings-status').textContent = '已保存';
    }).catch(function (error) {
      $('settings-status').textContent = describe(error);
    }).then(function () {
      button.disabled = false;
    });
  }

  /* ---------- 站点地址 ---------- */

  function copyText(text, notice) {
    var value = String(text || '');
    if (!value) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(value).then(function () { setNotice(notice); }).catch(function () { setNotice('站点地址：' + value); });
      return;
    }
    setNotice('站点地址：' + value);
  }

  /* ---------- 演示数据 ---------- */

  var MOCK_TITLES = ['夏日回声', '雨夜店铺', '夜行列车', '旧书午后', '海边集市', '无声的钟', '手记一卷', '远方来信', '灰色走廊', '屋顶天台', '纸灯与猫', '凌晨三点'];
  var MOCK_AUTHORS = ['小林', '阿岚', '佚名', '梅', '白鸟'];
  var MOCK_SETTINGS = { cookie: '', mirror: 'a', proxy: true, agent: '' };

  function mockCover(title, hue) {
    var text = String(title).replace(/[<>&"]/g, '');
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="480">' +
      '<rect width="360" height="480" fill="hsl(' + hue + ',24%,28%)"/>' +
      '<rect width="360" height="6" fill="hsl(' + hue + ',42%,54%)"/>' +
      '<text x="24" y="440" fill="#f2efe8" font-family="sans-serif" font-size="26">' + text + '</text></svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  var MOCK_SOURCES = [
    {
      key: 'mock-comic', name: '示例漫画站', version: '0.1.0', type: 'comic', homepage: 'https://example.com',
      description: '离线演示数据', defaultFeed: 'latest',
      feeds: [{ key: 'latest', label: '最新' }, { key: 'popular', label: '热门' }],
      rankings: [{ key: 'week', label: '周榜', metric: '评分', options: [{ key: 'period', label: '周期', default: 'week', values: [{ value: 'week', label: '本周' }, { value: 'month', label: '本月' }] }] }],
      capabilities: { search: true, rankings: true },
      settings: [
        { key: 'cookie', type: 'password', label: '登录 Cookie', description: '留空表示匿名访问' },
        { key: 'mirror', type: 'select', label: '线路', default: 'a', values: [{ value: 'a', label: '线路一' }, { value: 'b', label: '线路二' }] },
        { key: 'proxy', type: 'switch', label: '使用宿主代理', default: true },
        { key: 'agent', type: 'text', label: 'User-Agent', default: '' }
      ]
    },
    {
      key: 'mock-video', name: '示例视频站', version: '0.1.0', type: 'video', homepage: 'https://example.org',
      description: '离线演示数据', feeds: [{ key: 'latest', label: '最新' }],
      rankings: [{ key: 'hot', label: '热门' }], capabilities: { search: true, videos: true }, settings: []
    },
    {
      key: 'mock-novel', name: '示例小说站', version: '0.1.0', type: 'novel', homepage: 'https://example.net',
      description: '离线演示数据', feeds: [{ key: 'update', label: '更新' }], capabilities: { search: true, textChapter: true }, settings: []
    },
    { key: 'mock-broken', name: '失效站点', type: 'comic', broken: true }
  ];

  function mockItems(prefix, pageNumber) {
    var size = 12;
    var out = [];
    for (var i = 0; i < size; i += 1) {
      var n = (pageNumber - 1) * size + i + 1;
      var title = MOCK_TITLES[(n - 1) % MOCK_TITLES.length] + ' · ' + n;
      out.push({
        id: prefix + '-' + n,
        title: title,
        cover: mockCover(title, (n * 37) % 360),
        subtitle: '作者 ' + MOCK_AUTHORS[n % MOCK_AUTHORS.length],
        rating: 3 + (n % 4) * 0.5,
        tags: [{ namespace: 'tag', label: '标签', tags: [{ name: '示例' }, { name: '短篇' }] }],
        kind: prefix === 'v' ? 'video' : 'comic',
        rank: pageNumber === 1 && i < 3 ? i + 1 : null,
        aspect: 0.75
      });
    }
    return { items: out, page: pageNumber, hasNext: pageNumber < 2, total: size * 2 };
  }

  function mockPrefix(key) {
    if (key === 'mock-video') return 'v';
    if (key === 'mock-novel') return 'n';
    return 'c';
  }

  function mockDetail(id) {
    var n = Number(String(id).split('-').pop()) || 1;
    var title = MOCK_TITLES[(n - 1) % MOCK_TITLES.length] + ' · ' + n;
    return {
      id: id, title: title, url: 'https://example.com/item/' + n, cover: mockCover(title, (n * 37) % 360),
      subtitle: '作者 ' + MOCK_AUTHORS[n % MOCK_AUTHORS.length], rating: 4,
      description: '离线演示用的作品简介，用来检查详情面板的换行与间距。',
      tags: [{ namespace: 'tag', label: '标签', tags: [{ name: '示例' }, { name: '日常' }, { name: '短篇' }] }],
      chapters: [{ id: 'c1', title: '第 1 话' }, { id: 'c2', title: '第 2 话' }, { id: 'c3', title: '第 3 话' }],
      singleChapterId: 'single'
    };
  }

  function mockRequest(method, args) {
    return new Promise(function (resolve) { setTimeout(resolve, 120); }).then(function () { return mockCall(method, args); });
  }

  function mockCall(method, args) {
    var key = args[0];
    if (method === 'sources.list') return { sources: MOCK_SOURCES };    if (method === 'source.manifest') {
      var manifestData = MOCK_SOURCES.filter(function (entry) { return entry.key === key; })[0];
      if (!manifestData) {
        var missing = new Error('站点不存在');
        missing.code = 'UNSUPPORTED';
        throw missing;
      }
      return manifestData;
    }
    if (method === 'feed' || method === 'ranking') return mockItems(mockPrefix(args[0] && args[0].key), (args[0] && args[0].page) || 1);
    if (method === 'search') {
      var page = mockItems(mockPrefix(args[0] && args[0].key), (args[0] && args[0].page) || 1);
      var term = String((args[0] && args[0].keyword) || '').trim();
      if (!term) return { items: [], page: 1, hasNext: false, total: 0 };
      return page;
    }
    if (method === 'detail') return { ok: true, value: mockDetail(args[1]) };
    if (method === 'chapter') return { pages: [1, 2, 3, 4].map(function (index) { return { url: mockCover('第 ' + index + ' 页', (index * 70) % 360) }; }) };
    if (method === 'textChapter') return { title: '第 1 章', paragraphs: ['这是离线演示的第一段正文。', '第二段用于检查行距与段落间距。'] };
    if (method === 'videos') return [{ quality: '720p', label: '720P', url: 'https://example.com/demo.mp4', preferred: true }];
    if (method === 'media.url') return { url: args[1] };
    if (method === 'resolveImage') return { url: mockCover('解析图', 120) };
    if (method === 'reader.open') return { url: 'about:blank' };
    if (method === 'settings.get') return { values: Object.assign({}, MOCK_SETTINGS) };
    if (method === 'settings.set') { Object.assign(MOCK_SETTINGS, args[1] || {}); return { values: Object.assign({}, MOCK_SETTINGS) }; }
    var unsupported = new Error('演示数据不支持该操作');
    unsupported.code = 'UNSUPPORTED';
    throw unsupported;
  }

  /* ---------- 启动 ---------- */

  function bind() {
    $('source-filter').addEventListener('input', function () { renderSources($('source-filter').value); });
    $('source-home').addEventListener('click', function () {
      if (manifest && manifest.homepage) copyText(manifest.homepage, '已复制站点地址');
    });
    $('settings-open').addEventListener('click', openSettings);
    $('settings-cancel').addEventListener('click', function () { $('settings-dialog').close(); });
    $('settings-form').addEventListener('submit', saveSettings);
    $('search-submit').addEventListener('click', function () { runSearch(); });
    $('keyword').addEventListener('keydown', function (event) {
      if (event.key === 'Enter') { event.preventDefault(); runSearch(); }
    });
    $('more').addEventListener('click', function () { loadList(false); });
    $('detail-close').addEventListener('click', closeDetail);
    $('reader-close').addEventListener('click', closeReading);
    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape') return;
      var dialog = $('settings-dialog');
      if (dialog.open) return;
      if (detailItem) { event.preventDefault(); closeDetail(); }
    });
    window.addEventListener('resize', scheduleBounds);
    main.addEventListener('scroll', scheduleBounds, { passive: true });
    window.addEventListener('pagehide', function () {
      if (!reading || !core || !core.view) return;
      try {
        var pending = core.view.close();
        if (pending && typeof pending.catch === 'function') pending.catch(function () { /* 忽略 */ });
      } catch (error) { /* 忽略 */ }
    });
    if (core) {
      if (typeof core.onEmbedClosed === 'function') core.onEmbedClosed(function () { resetReading(); });
      if (typeof core.onEmbedError === 'function') core.onEmbedError(function (payload) {
        resetReading();
        var text = payload && (payload.message || payload.code);
        showError({ message: text || '阅读页加载失败' }, null);
      });
      if (typeof core.onTheme === 'function') core.onTheme(function (theme) { applyTheme(theme); });
    }
  }

  function runSearch() {
    var value = $('keyword').value.trim();
    if (!value) { setNotice('请输入关键词'); $('keyword').focus(); return; }
    keyword = value;
    clearStatus();
    loadList(true);
  }

  function applyTheme(theme) {
    if (theme === 'dark' || theme === 'light') document.documentElement.dataset.theme = theme;
  }

  function boot() {
    bind();
    if (MOCK) {
      return loadSources().catch(function (error) { showError(error, boot); });
    }
    return runtime.ready().then(function (initial) {
      applyTheme(initial && initial.theme);
      return loadSources();
    }).catch(function (error) { showError(error, function () { location.reload(); }); });
  }

  boot();
})();

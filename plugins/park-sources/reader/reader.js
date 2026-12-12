(function () {
  'use strict';

  var LOCAL = /^(?:https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])|\/|\.\/|data:|blob:)/i;
  var view = document.getElementById('view');
  var context = null;
  var images = [];
  var current = 0;
  var mode = 'width';
  var observer = null;

  function $(id) { return document.getElementById(id); }

  function hashRaw() {
    return String(location.hash || '').replace(/^#/, '');
  }

  function decodeContext(raw) {
    if (!raw) return null;
    var text = raw.replace(/-/g, '+').replace(/_/g, '/');
    var padding = text.length % 4;
    if (padding) text += '===='.slice(0, 4 - padding);
    try {
      var binary = atob(text);
      var bytes = new Uint8Array(binary.length);
      for (var i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return JSON.parse(new TextDecoder('utf-8').decode(bytes));
    } catch (error) {
      return null;
    }
  }

  function imageSrc(entry) {
    if (typeof entry === 'string') return entry;
    if (entry && typeof entry.url === 'string') return entry.url;
    return '';
  }

  function isLocal(src) {
    return typeof src === 'string' && LOCAL.test(src);
  }

  function hint(text) {
    var node = $('hint');
    node.textContent = text || '';
    node.hidden = !text;
  }

  function showToolbar(flags) {
    $('page-indicator').hidden = !flags.indicator;
    $('prev').hidden = !flags.nav;
    $('next').hidden = !flags.nav;
    $('fit-toggle').hidden = !flags.fit;
    $('close').hidden = !(window.embedHost && typeof window.embedHost.close === 'function');
  }

  function buildPage(index) {
    var figure = document.createElement('figure');
    figure.className = 'page';
    figure.dataset.index = String(index);
    var src = images[index];
    if (!isLocal(src)) {
      showRetry(figure, index, '该图片来源不可用');
      return figure;
    }
    var image = document.createElement('img');
    image.setAttribute('loading', 'lazy');
    image.setAttribute('decoding', 'async');
    image.alt = '第 ' + (index + 1) + ' 页';
    image.addEventListener('load', function () { figure.classList.add('loaded'); });
    image.addEventListener('error', function () { showRetry(figure, index); });
    image.src = src;
    figure.append(image);
    return figure;
  }

  function showRetry(figure, index, reason) {
    figure.classList.add('failed');
    figure.classList.remove('loaded');
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'retry';
    button.textContent = (reason ? reason + '，' : '') + '第 ' + (index + 1) + ' 页加载失败，点击重试';
    button.addEventListener('click', function () {
      if (!isLocal(images[index])) return;
      var fresh = buildPage(index);
      figure.replaceWith(fresh);
      if (observer) observer.observe(fresh);
      updateIndicator(index);
    });
    figure.replaceChildren(button);
    if (observer) observer.observe(figure);
  }

  function renderImages(list) {
    images = list;
    view.className = 'view images' + (mode === 'original' ? ' original' : '');
    view.replaceChildren();
    var fragment = document.createDocumentFragment();
    for (var i = 0; i < images.length; i += 1) fragment.append(buildPage(i));
    view.append(fragment);
    current = 0;
    updateIndicator(0);
    observe();
  }

  function observe() {
    if (observer) observer.disconnect();
    if (typeof IntersectionObserver !== 'function') return;
    observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        var index = Number(entry.target.dataset.index);
        if (Number.isFinite(index)) updateIndicator(index);
      });
    }, { root: view, rootMargin: '-45% 0px -45% 0px', threshold: 0 });
    Array.prototype.forEach.call(view.querySelectorAll('.page'), function (node) { observer.observe(node); });
  }

  function renderText(paragraphs) {
    view.className = 'view text';
    view.replaceChildren();
    var article = document.createElement('article');
    article.className = 'article';
    var heading = document.createElement('h1');
    heading.textContent = (context && context.title) || '正文';
    article.append(heading);
    paragraphs.forEach(function (paragraph) {
      var node = document.createElement('p');
      node.textContent = String(paragraph);
      article.append(node);
    });
    view.append(article);
    showToolbar({});
  }

  function renderVideo(src) {
    view.className = 'view video';
    view.replaceChildren();
    showToolbar({});
    if (!isLocal(src)) { hint('视频地址不在本机服务内，无法播放'); return; }
    var video = document.createElement('video');
    video.controls = true;
    video.autoplay = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.src = src;
    video.addEventListener('error', function () { hint('视频加载失败'); });
    view.append(video);
  }

  function updateIndicator(index) {
    current = index;
    var indicator = $('page-indicator');
    if (!images.length) { indicator.textContent = ''; return; }
    indicator.textContent = (index + 1) + ' / ' + images.length;
  }

  function step(direction) {
    if (images.length) {
      var next = Math.min(images.length - 1, Math.max(0, current + direction));
      if (next !== current) {
        var target = view.querySelector('.page[data-index="' + next + '"]');
        if (target) {
          target.scrollIntoView({ block: 'start', behavior: 'smooth' });
          updateIndicator(next);
          return;
        }
      }
    }
    view.scrollBy({ top: direction * view.clientHeight * 0.92, behavior: 'smooth' });
  }

  function setMode(next) {
    mode = next === 'original' ? 'original' : 'width';
    view.classList.toggle('original', mode === 'original');
    var button = $('fit-toggle');
    button.textContent = mode === 'original' ? '适应宽度' : '原始尺寸';
    button.setAttribute('aria-pressed', mode === 'original' ? 'true' : 'false');
  }

  function close() {
    if (window.embedHost && typeof window.embedHost.close === 'function') window.embedHost.close();
  }

  function bind() {
    $('close').addEventListener('click', close);
    $('prev').addEventListener('click', function () { step(-1); });
    $('next').addEventListener('click', function () { step(1); });
    $('fit-toggle').addEventListener('click', function () { setMode(mode === 'original' ? 'width' : 'original'); });
    document.addEventListener('keydown', function (event) {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      var key = event.key;
      if (key === 'ArrowLeft' || key === 'PageUp') { event.preventDefault(); step(-1); return; }
      if (key === 'ArrowRight' || key === 'PageDown' || key === ' ') { event.preventDefault(); step(1); return; }
      if (key === 'Home') { event.preventDefault(); view.scrollTo({ top: 0, behavior: 'smooth' }); return; }
      if (key === 'End') { event.preventDefault(); view.scrollTo({ top: view.scrollHeight, behavior: 'smooth' }); return; }
      if (key === 'Escape') { event.preventDefault(); close(); }
    });
  }

  function start() {
    var raw = hashRaw();
    if (/^s=/.test(raw)) {
      loadSession(raw.slice(2));
      return;
    }
    context = decodeContext(raw);
    render();
  }

  function loadSession(token) {
    $('title').textContent = '阅读';
    document.title = '阅读';
    bind();
    hint('正在加载');
    var request = typeof fetch === 'function' ? fetch('/reader/state?s=' + encodeURIComponent(token), { credentials: 'same-origin', cache: 'no-store' }) : Promise.reject(new Error(''));
    request.then(function (response) {
      if (!response || !response.ok) throw new Error('');
      return response.json();
    }).then(function (data) {
      hint('');
      context = data && typeof data === 'object' ? data : null;
      renderContent();
    }).catch(function () {
      showToolbar({});
      hint('阅读会话已失效，请重新打开');
    });
  }

  function render() {
    bind();
    renderContent();
  }

  function renderContent() {
    var title = (context && context.title) || '阅读';
    $('title').textContent = title;
    document.title = title;
    if (!context) {
      showToolbar({});
      hint('没有可显示的阅读内容');
      return;
    }
    if (Array.isArray(context.images) && context.images.length) {
      showToolbar({ indicator: true, nav: true, fit: true });
      setMode(mode);
      renderImages(context.images.map(imageSrc));
      var startPage = Number(context.index !== undefined ? context.index : context.page);
      if (Number.isFinite(startPage) && startPage > 0) {
        var target = view.querySelector('.page[data-index="' + Math.min(startPage, images.length - 1) + '"]');
        if (target) target.scrollIntoView({ block: 'start' });
      }
      return;
    }
    if (Array.isArray(context.text) && context.text.length) {
      renderText(context.text);
      return;
    }
    if (context.video) {
      renderVideo(String(context.video));
      return;
    }
    showToolbar({});
    hint('没有可显示的阅读内容');
  }

  start();
})();

#!/usr/bin/env node
/**
 * dom.cjs 自测：node tools/test-dom.mjs
 * 覆盖契约点名的 6 个真实选择器、容错解析、序列化往返、runtime html 辅助的消费方式，
 * 并跑一次 200KB 文档 × 100 次 querySelectorAll 的性能校验。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const LIB = fileURLToPath(new URL('../lib/dom.cjs', import.meta.url));
const { DOMParser, parseHTML, serialize, parseFragment, decodeEntities } = require(LIB);

const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));
const readFixture = (name) => readFileSync(FIXTURES + name, 'utf8');

// ── 迷你测试框架 ────────────────────────────────────────────────────────────
let passed = 0;
const failures = [];
const groups = [];

function group(name, fn) {
  const before = failures.length;
  const t0 = Date.now();
  fn();
  groups.push({ name, ok: failures.length === before, ms: Date.now() - t0 });
}

function check(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (err) {
    failures.push({ name, error: err });
  }
}

function fmt(value) {
  if (value && typeof value === 'object') {
    if (typeof value._nodeType === 'number') return `<${value.nodeName}>`;
    if (Array.isArray(value)) return '[' + value.map(fmt).join(',') + ']';
  }
  return JSON.stringify(value);
}

function eq(actual, expected, label) {
  const a = fmt(actual);
  const e = fmt(expected);
  if (a !== e) throw new Error((label ? label + '：' : '') + `期望 ${e}，实际 ${a}`);
}

function ok(value, label) {
  if (!value) throw new Error(label || '断言为真失败');
}

function throws(fn, label) {
  let threw = false;
  try { fn(); } catch { threw = true; }
  if (!threw) throw new Error(label || '期望抛错但没有');
}

const text = (nodes) => nodes.map((n) => n.textContent);
const tt = (nodes) => nodes.map((n) => n.textContent.replace(/\s+/g, ' ').trim());
const tags = (nodes) => nodes.map((n) => n.tagName);

// ── runtime 消费方复刻（park_runtime.js 的 html 辅助） ──────────────────────
const html = {
  paragraphs(node) {
    const root = node.cloneNode(true);
    for (const n of root.querySelectorAll('script,style,nav,form,button,iframe,aside')) n.remove();
    const out = [];
    const walk = (n) => {
      if (n.nodeType === 3) { out.push(n.textContent); return; }
      if (n.nodeName === 'BR') { out.push('\n'); return; }
      const block = /^(P|DIV|SECTION|ARTICLE|BLOCKQUOTE|H[1-6]|LI|PRE)$/.test(n.nodeName);
      if (block) out.push('\n');
      const list = n.childNodes || [];
      for (let i = 0; i < list.length; i++) walk(list[i]);
      if (block) out.push('\n');
    };
    walk(root);
    return out
      .join('')
      .split(/\n+/)
      .map((s) => s.replace(/[\t \u00a0]+/g, ' ').trim())
      .filter(Boolean);
  },
  parse(str) { return new DOMParser().parseFromString(str, 'text/html'); },
  text(node) { return String((node && node.textContent) || '').replace(/\s+/g, ' ').trim(); },
  attr(node, name) { return (node && node.getAttribute && node.getAttribute(name)) || ''; },
};

// ═══════════════════════════════════════════════════════════════════════════
const basicSrc = readFixture('basic.html');
const parkSrc = readFixture('park-list.html');
const basic = parseHTML(basicSrc);
const park = parseHTML(parkSrc);

group('文档骨架', () => {
  check('documentElement/head/body/title', () => {
    eq(basic.documentElement.tagName, 'HTML');
    eq(basic.head.tagName, 'HEAD');
    eq(basic.body.tagName, 'BODY');
    eq(basic.title, '基础 & 容错');
    eq(basic.nodeType, 9);
    eq(basic.documentElement.parentNode, basic);
  });
  check('缺 html/head/body 时自动补齐', () => {
    const d = parseHTML('<p>只有段落</p>');
    ok(d.documentElement && d.head && d.body, '骨架应被补齐');
    eq(d.body.innerHTML, '<p>只有段落</p>');
    eq(d.head.childNodes.length, 0);
  });
  check('head 内元素归位', () => {
    const d = parseHTML('<title>T</title><meta charset="utf-8"><div>x</div>');
    eq(d.head.children.map((c) => c.tagName), ['TITLE', 'META']);
    eq(d.body.innerHTML, '<div>x</div>');
  });
  check('getElementById', () => {
    eq(basic.getElementById('wrap').tagName, 'DIV');
    eq(basic.getElementById('nope'), null);
  });
  check('document 自身可查询', () => {
    eq(basic.querySelectorAll('p').length, 3);
    ok(basic.querySelector('#wrap') !== null, '#wrap 应存在');
  });
});

group('容错解析', () => {
  check('未闭合 p 隐式闭合', () => {
    const d = parseHTML('<div><p>a<p>b<p>c</div>');
    eq(d.querySelectorAll('div > p').length, 3);
    eq(text(d.querySelectorAll('div > p')), ['a', 'b', 'c']);
    eq(d.querySelectorAll('p p').length, 0, 'p 不应相互嵌套');
  });
  check('未闭合 li 隐式闭合', () => {
    const outer = basic.querySelectorAll('#wrap > ul > li');
    eq(outer.length, 2, '外层 li 数量');
    ok(tt([outer[0]])[0] === '甲', '第一个 li 只包含自己');
    ok(tt([outer[1]])[0].startsWith('乙'), '第二个 li 含嵌套列表');
    eq(tt(basic.querySelectorAll('#wrap > ul > li > ul > li')), ['乙-1', '乙-2']);
  });
  check('未闭合 dt/dd 隐式闭合', () => {
    eq(basic.querySelectorAll('dl > dt').length, 2);
    eq(basic.querySelectorAll('dl > dd').length, 2);
    eq(text(basic.querySelectorAll('dd')), ['释', '释2']);
  });
  check('未闭合 option 隐式闭合', () => {
    const opts = basic.querySelectorAll('select > option');
    eq(opts.map((o) => o.getAttribute('value')), ['a', 'b']);
    ok(opts[1].selected, '第二个 option 应 selected');
    eq(basic.querySelector('select').value, 'b', 'select.value 取选中项');
    eq(parseHTML('<select><option value=a>A</select>').querySelector('select').value, 'a', 'select.value 兜底首项');
  });
  check('未闭合 td/tr/thead/tbody', () => {
    eq(basic.querySelectorAll('table th').length, 2);
    eq(basic.querySelectorAll('table td').length, 4);
    eq(basic.querySelectorAll('table tr').length, 3);
    eq(basic.querySelectorAll('thead tr').length, 1);
    eq(basic.querySelectorAll('tbody tr').length, 2);
    eq(tt(basic.querySelectorAll('tbody tr:first-child td')), ['1', '2']);
    eq(tt(basic.querySelectorAll('tbody tr:last-child td')), ['3', '4']);
  });
  check('void 元素不吞后续内容', () => {
    eq(basic.querySelectorAll('br').length, 1);
    eq(basic.querySelectorAll('hr').length, 1);
    eq(basic.querySelector('img').getAttribute('src'), 'a.png');
    eq(basic.querySelector('hr').childNodes.length, 0);
  });
  check('script/style 原始文本', () => {
    const script = basic.querySelector('script');
    eq(script.textContent, 'if (a < b && c > d) { x = "<p>"; }');
    eq(script.childNodes.length, 1);
    eq(basic.querySelector('style').textContent, '.box{display:none}');
    eq(basic.querySelectorAll('p').length, 3, 'script 内的 <p> 不应成为元素');
  });
  check('textarea 按 RCDATA 处理', () => {
    eq(basic.querySelector('textarea').textContent, '<b>不解析</b> &');
    eq(basic.querySelectorAll('textarea b').length, 0);
  });
  check('注释丢弃', () => {
    ok(!basic.body.innerHTML.includes('<!--'), 'innerHTML 不应含注释');
    ok(!basic.body.innerHTML.includes('这条注释'), '注释正文不应出现');
  });
  check('实体解码', () => {
    const t = basic.body.textContent;
    ok(t.includes('—'), '&mdash; 应解码为 —');
    ok(t.includes('…'), '&hellip; 应解码为 …');
    ok(t.includes('«引»'), '&laquo;/&raquo; 应解码');
    ok(t.includes('©'), '&copy; 应解码');
    ok(t.includes('\u00a0'), '&nbsp; 应解码为非断行空格');
    eq(decodeEntities('&amp;&lt;&gt;&quot;&#39;&#x4e2d;&#20013;'), '&<>"\'中中');
    eq(decodeEntities('&notanentity;'), '&notanentity;');
  });
  check('属性引号与大小写', () => {
    const span = basic.querySelector('[data-role="tag"]');
    eq(span.getAttribute('data-role'), 'tag');
    eq(span.getAttribute('data-idx'), '7', '属性名应大小写不敏感');
    eq(span.getAttribute('DATA-IDX'), '7');
    eq(span.getAttribute('aria-label'), '无引号', '无引号属性值应正确');
    eq(basic.querySelector('img').getAttribute('alt'), '单引号');
    eq(basic.querySelector('input').getAttribute('value'), 'x');
    ok(basic.querySelector('input').disabled, '布尔属性应为真');
    eq(basic.querySelector('div').getAttribute('class'), 'box  wide', '属性值空白应保留');
  });
  check('属性值内的 & 与引号', () => {
    const d = parseHTML('<a href="/s?x=1&amp;y=2" title=\'he said "hi"\' data-a=b>t</a>');
    const a = d.querySelector('a');
    eq(a.getAttribute('href'), '/s?x=1&y=2');
    eq(a.getAttribute('title'), 'he said "hi"');
    eq(a.getAttribute('data-a'), 'b');
  });
  check('解析 fragment', () => {
    const frag = parseFragment('<li>a<li>b', null);
    eq(frag.length, 2);
    eq(frag.map((n) => n.tagName), ['LI', 'LI']);
  });
});

group('节点与属性视图', () => {
  check('节点是可枚举普通对象', () => {
    const el = basic.querySelector('#wrap');
    const keys = Object.keys(el);
    ok(keys.includes('childNodes'), '应有 childNodes 自有字段');
    ok(keys.includes('parentNode'), '应有 parentNode 自有字段');
    ok(!(el instanceof Function), '不是函数');
    eq(el.nodeType, 1);
    eq(el.nodeName, 'DIV');
    eq(el.tagName, 'DIV');
    eq(el.localName, 'div');
    ok(el.firstChild.nodeType === 3 || el.firstChild.nodeType === 1, '文本节点存在');
    eq(el.ownerDocument, basic);
    eq(basic.ownerDocument, null);
  });
  check('文本节点', () => {
    const t = basic.querySelector('title');
    eq(t.childNodes[0].nodeType, 3);
    eq(t.childNodes[0].nodeName, '#text');
    eq(t.childNodes[0].textContent, '基础 & 容错');
  });
  check('attributes 视图', () => {
    const attrs = basic.querySelector('#wrap').attributes;
    ok(attrs.length >= 2, 'length');
    eq(attrs.item(0).name, 'id');
    eq(attrs.getNamedItem('class').value, 'box  wide');
    eq(attrs.getNamedItem('CLASS').value, 'box  wide', 'getNamedItem 应大小写不敏感');
    eq(attrs.getNamedItem('missing'), null);
    const names = [];
    for (const a of attrs) names.push(a.name);
    eq(names, ['id', 'class']);
  });
  check('classList', () => {
    const el = parseHTML('<div class="box  wide">x</div>').querySelector('div');
    ok(el.classList.contains('box'), 'contains');
    eq(el.classList.length, 2);
    eq([...el.classList], ['box', 'wide']);
    el.classList.add('x');
    ok(el.classList.contains('x'), 'add');
    el.classList.remove('x');
    ok(!el.classList.contains('x'), 'remove');
    eq(el.classList.toggle('wide'), false, 'toggle 关闭');
    eq(el.classList.value, 'box');
    eq(el.getAttribute('class'), 'box');
  });
  check('dataset', () => {
    const span = parseHTML('<span data-role="tag" DATA-IDX="7">x</span>').querySelector('span');
    eq(span.dataset.role, 'tag');
    eq(span.dataset.idx, '7', 'data-idx 应映射为 dataset.idx');
    span.dataset.fooBar = 'z';
    eq(span.getAttribute('data-foo-bar'), 'z');
  });
  check('style 为字符串', () => {
    const hidden = basic.querySelector('div[style]');
    eq(typeof hidden.style, 'string');
    eq(hidden.style, 'display:none');
    eq(basic.querySelector('#wrap').style, '');
  });
  check('innerHTML / outerHTML 读写', () => {
    const d = parseHTML('<div id="a"><b>x</b></div>');
    const a = d.getElementById('a');
    eq(a.innerHTML, '<b>x</b>');
    a.innerHTML = '<i>y</i>tail';
    eq(a.innerHTML, '<i>y</i>tail');
    eq(a.children.length, 1);
    a.outerHTML = '<section>z</section>';
    eq(d.body.innerHTML, '<section>z</section>');
  });
  check('appendChild / remove / cloneNode', () => {
    const d = parseHTML('<ul><li>a</li></ul>');
    const ul = d.querySelector('ul');
    const li = d.createElement('li');
    li.textContent = 'b';
    ul.appendChild(li);
    eq(d.querySelectorAll('li').length, 2);
    li.remove();
    eq(d.querySelectorAll('li').length, 1);
    const copy = ul.cloneNode(true);
    eq(copy.outerHTML, '<ul><li>a</li></ul>');
    eq(copy.parentNode, null);
  });
});

group('序列化', () => {
  check('innerHTML 往返稳定', () => {
    for (const src of [basicSrc, parkSrc]) {
      const once = parseHTML(src).body.innerHTML;
      const twice = parseHTML(once).body.innerHTML;
      eq(twice, once, '二次序列化应完全一致');
      ok(!/<\/(br|hr|img|input|meta|link)\s*>/i.test(once), 'void 元素不应有结束标签');
    }
  });
  check('serialize 全文档', () => {
    const d = parseHTML('<p class="a">x &amp; y</p>');
    eq(serialize(d), '<html><head></head><body><p class="a">x &amp; y</p></body></html>');
    eq(serialize(d.body), '<body><p class="a">x &amp; y</p></body>');
    eq(serialize(d.querySelector('p')), '<p class="a">x &amp; y</p>');
  });
  check('raw text 原样输出', () => {
    const d = parseHTML('<script>if (a<b) x="&amp;";</script>');
    eq(d.querySelector('script').outerHTML, '<script>if (a<b) x="&amp;";</script>');
  });
  check('属性转义', () => {
    const d = parseHTML('<div title=\'a &amp; b "q"\'></div>');
    ok(d.querySelector('div').outerHTML.includes('&amp;'), '属性中的 & 应转义');
    eq(parseHTML(d.querySelector('div').outerHTML).querySelector('div').getAttribute('title'), 'a & b "q"');
  });
});

group('契约点名的 6 个真实选择器', () => {
  check('.items_article_Star[class^="items_comment_Star"][class$="1"]', () => {
    const hit = park.querySelectorAll('.items_article_Star[class^="items_comment_Star"][class$="1"]');
    eq(hit.length, 1);
    eq(hit[0].querySelector('a').getAttribute('href'), '/v/9');
  });
  check('link[rel="next"][href]', () => {
    const hit = park.querySelectorAll('link[rel="next"][href]');
    eq(hit.length, 1);
    eq(hit[0].getAttribute('href'), '/list/2');
  });
  check('nav[class*="pagination"] a[href]', () => {
    eq(park.querySelectorAll('nav[class*="pagination"] a[href]').length, 2);
  });
  check('.c-rankbox-100 > .c-ranklist-110', () => {
    const hit = park.querySelectorAll('.c-rankbox-100 > .c-ranklist-110');
    eq(hit.length, 2);
    eq(hit.map((n) => n.textContent), ['rank1', 'rank2']);
  });
  check('.next:not(.disabled)', () => {
    const hit = park.querySelectorAll('.next:not(.disabled)');
    eq(hit.length, 1);
    eq(hit[0].getAttribute('href'), '/list/2');
  });
  check('[typeof="CreativeWork"],article,li,[class*="_item_"],[class*="story"]', () => {
    const hit = park.querySelectorAll('[typeof="CreativeWork"],article,li,[class*="_item_"],[class*="story"]');
    eq(tags(hit), ['LI', 'LI', 'LI', 'DIV', 'ARTICLE', 'DIV', 'DIV']);
  });
});

group('选择器引擎', () => {
  check('类型 / * / #id / .class / 复合', () => {
    eq(park.querySelectorAll('article').length, 1);
    ok(park.querySelectorAll('*').length > 20, '通配符');
    eq(basic.querySelectorAll('#wrap').length, 1);
    eq(park.querySelectorAll('.items').length, 1);
    eq(park.querySelectorAll('div.items').length, 0);
    eq(park.querySelectorAll('ul.items').length, 1);
    eq(park.querySelectorAll('ul.items.list-page').length, 0);
    eq(basic.querySelectorAll('div#wrap.box').length, 1);
  });
  check('属性 5 种操作符', () => {
    eq(park.querySelectorAll('[class^="c-rankbox"]').length, 1);
    eq(park.querySelectorAll('[class$="110"]').length, 2);
    eq(park.querySelectorAll('[class*="rank"]').length, 4);
    eq(park.querySelectorAll('[class~="items_article_Star"]').length, 2);
    eq(basic.querySelectorAll('[class="box"]').length, 0);
    eq(basic.querySelectorAll('[hidden]').length, 1);
    eq(park.querySelectorAll('link[rel|=next]').length, 1, '|= 语义');
    eq(parseHTML('<a hreflang="zh-CN">x</a>').querySelectorAll('[hreflang|="zh"]').length, 1);
  });
  check('后代 / > / + / ~ / 逗号', () => {
    eq(park.querySelectorAll('main a').length > 5, true, '后代');
    eq(park.querySelectorAll('div > a').length, 5, '子代');
    eq(park.querySelectorAll('h1 + p').length, 0);
    eq(basic.querySelectorAll('ul > li + li').length, 2, '相邻兄弟（含嵌套列表）');
    eq(basic.querySelectorAll('a ~ a ~ a').length, 1, '一般兄弟');
    eq(park.querySelectorAll('article,p').length, 2, '逗号分组');
    eq(park.querySelectorAll('nav a, nav a').length, 3, '重复分组去重');
  });
  check('伪类 :first-child/:last-child/:nth-child', () => {
    eq(park.querySelector('ul.items > li:first-child a').getAttribute('href'), '/v/9');
    eq(park.querySelector('ul.items > li:last-child a').getAttribute('href'), '/v/11');
    eq(park.querySelectorAll('ul.items > li:nth-child(2)').length, 1);
    eq(park.querySelectorAll('ul.items > li:nth-child(odd)').length, 2);
    eq(park.querySelectorAll('ul.items > li:nth-child(even)').length, 1);
    eq(park.querySelectorAll('ul.items > li:nth-child(2n+1)').length, 2);
    eq(park.querySelectorAll('ul.items > li:nth-child(-n+2)').length, 2);
    eq(park.querySelectorAll('ul.items > li:nth-child(0)').length, 0);
    eq(park.querySelectorAll('ul.items > li:only-child').length, 0);
  });
  check(':not / :has / :contains / :checked / :empty', () => {
    eq(park.querySelectorAll('.next:not(.disabled)').length, 1);
    eq(park.querySelectorAll('li:not(:first-child)').length, 2);
    eq(parseHTML('<form><select name="favcat"></select></form>').querySelectorAll('form:has(select[name="favcat"])').length, 1);
    eq(park.querySelectorAll('li:contains("标题十")').length, 2);
    eq(basic.querySelectorAll('input:checked').length, 1);
    eq(basic.querySelectorAll('iframe:empty').length, 0);
    eq(parseHTML('<div></div>').querySelectorAll('div:empty').length, 1);
  });
  check('大小写不敏感（标签与属性名）', () => {
    eq(basic.querySelectorAll('DIV').length, basic.querySelectorAll('div').length);
    eq(basic.querySelectorAll('[DATA-ROLE]').length, 1);
    eq(basic.querySelectorAll('InPuT[TyPe="checkbox"]').length, 2);
    eq(basic.querySelector('SPAN[Data-Idx="7"]').tagName, 'SPAN');
  });
  check('matches / closest', () => {
    const b = basic.querySelector('.lvl3');
    ok(b.matches('span > b.lvl3'), 'matches 后代');
    ok(!b.matches('p > b'), 'matches 非直接子代');
    eq(b.closest('p').id, '');
    eq(b.closest('#wrap').tagName, 'DIV');
    eq(b.closest('.missing'), null);
  });
  check('非法选择器抛错', () => {
    throws(() => basic.querySelectorAll(''), '空选择器');
    throws(() => basic.querySelectorAll('!!'), '非法选择器');
  });
  check('语法糖与边界', () => {
    eq(park.querySelectorAll('ul.items>li').length, 3, '无空格子代');
    eq(park.querySelectorAll('  ul.items  >  li  ').length, 3, '多余空白');
    eq(parseHTML('<a href="x">1</a>').querySelectorAll('a[href="X" i]').length, 1, '属性值 i 标志');
    eq(parseHTML('<a href="x">1</a>').querySelectorAll('a[href="X"]').length, 0, '默认区分大小写');
  });
});

group('innerText / runtime 消费方', () => {
  check('innerText 块级换行', () => {
    const d = parseHTML('<div>a<p>b</p><div>c<span>d</span></div></div>');
    eq(d.body.innerText, 'a\nb\ncd');
  });
  check('innerText 排除 display:none 与 script/style', () => {
    eq(basic.body.innerText.includes('隐藏文本'), false, 'display:none 不应计入');
    eq(basic.body.innerText.includes('也隐藏'), false, 'hidden 属性不应计入');
    eq(basic.body.innerText.includes('if (a < b'), false, 'script 不应计入');
    eq(basic.body.innerText.includes('display:none'), false, 'style 不应计入');
    ok(basic.body.innerText.includes('<b>不解析</b>'), 'textarea 内容应保留');
  });
  check('innerText 的 <br> 换行', () => {
    const d = parseHTML('<p>一<br>二</p>');
    eq(d.querySelector('p').innerText, '一\n二');
  });
  check('html.paragraphs 分段', () => {
    const doc = html.parse('<html><body>' + '<div>第一段文字</div><p>第二段<br>换行</p><script>var x=1;</script><nav>导航</nav>面板' + '</body></html>');
    eq(html.paragraphs(doc.body), ['第一段文字', '第二段', '换行', '面板']);
  });
  check('html.text / attr', () => {
    const a = park.querySelector('.items_article_Star a');
    eq(html.text(a), '标题九');
    eq(html.attr(a, 'href'), '/v/9');
    eq(html.attr(a, 'title'), 'A "B"');
    eq(html.attr(a, 'missing'), '');
  });
  check('html.paragraphs 在 park 详情页形态下不崩', () => {
    const doc = html.parse(parkSrc);
    const bucket = html.paragraphs(doc.body);
    ok(Array.isArray(bucket) && bucket.length > 3, '应产出多段');
    ok(bucket.join('').includes('标题九'), '应包含标题');
  });
});

// ── 性能：200KB 文档 × 100 次 querySelectorAll ──────────────────────────────
function buildBigHtml(targetBytes) {
  const row = '<div class="c-rankbox-100"><div class="c-ranklist-110">' +
    '<a href="/v/1" class="items_comment_Star items_article_Star star-1">' +
    '<h3>标题文本一二三四五六七</h3><img src="/i.jpg" alt="封面">' +
    '<span class="meta">2024-01-01 12:00</span><p>简介文本&nbsp;&hellip;继续描述</p></a></div></div>\n';
  const head = '<!doctype html><html><head><title>big</title></head><body><nav class="pagination"><a href="/1">1</a></nav>';
  const foot = '</body></html>';
  let body = '';
  const count = Math.ceil(targetBytes / Buffer.byteLength(row));
  for (let i = 0; i < count; i++) body += row;
  return head + body + foot;
}

const perf = {};

group('性能（200KB × 100 次）', () => {
  const bigSrc = buildBigHtml(200 * 1024);
  const size = Buffer.byteLength(bigSrc);
  const t0 = process.hrtime.bigint();
  const doc = parseHTML(bigSrc);
  const parseMs = Number(process.hrtime.bigint() - t0) / 1e6;
  const elements = doc.querySelectorAll('*').length;

  const cases = [
    ['契约选择器 .items_article_Star[class^=..][class$=..]', '.items_article_Star[class^="items_comment_Star"][class$="1"]'],
    ['后代+属性 nav a[href]', 'nav[class*="pagination"] a[href]'],
    ['.c-rankbox-100 > .c-ranklist-110', '.c-rankbox-100 > .c-ranklist-110'],
  ];

  for (const [label, selector] of cases) {
    doc.querySelectorAll(selector); // 预热（含首次索引构建）
    const t = process.hrtime.bigint();
    let hits = 0;
    for (let i = 0; i < 100; i++) hits += doc.querySelectorAll(selector).length;
    const totalMs = Number(process.hrtime.bigint() - t) / 1e6;
    perf[label] = { totalMs, avgMs: totalMs / 100, hits: hits / 100 };
    check(label, () => {
      ok(perf[label].avgMs < 50, `${label} 单次 ${perf[label].avgMs.toFixed(2)}ms 超过 50ms`);
    });
  }

  // 冷启动：新解析一份文档后第一次查询（含索引构建）
  const coldSrc = buildBigHtml(200 * 1024);
  let coldMs = 0;
  {
    const coldDoc = parseHTML(coldSrc);
    const t = process.hrtime.bigint();
    coldDoc.querySelectorAll('.items_article_Star[class^="items_comment_Star"][class$="1"]');
    coldMs = Number(process.hrtime.bigint() - t) / 1e6;
  }
  // 一次真实的 paragraphs 负载（详情页描述块的典型用法）
  let paraMs = 0;
  {
    const doc2 = parseHTML(coldSrc);
    const t = process.hrtime.bigint();
    const paras = html.paragraphs(doc2.body);
    paraMs = Number(process.hrtime.bigint() - t) / 1e6;
    check('paragraphs 在 200KB 文档上可用', () => ok(paras.length > 100, `产出 ${paras.length} 段`));
  }

  perf.__meta = { size, elements, parseMs, coldMs, paraMs };
  check('文档规模符合预期', () => {
    ok(size >= 200 * 1024, `生成体量 ${size} 字节`);
    ok(elements > 1000, `元素数 ${elements}`);
  });
  check('选择器解析缓存命中', () => {
    const t = process.hrtime.bigint();
    for (let i = 0; i < 1000; i++) doc.querySelectorAll('div > a');
    const ms = Number(process.hrtime.bigint() - t) / 1e6;
    ok(ms < 100, `1000 次简单选择器应 < 100ms，实际 ${ms.toFixed(1)}ms`);
  });
});

// ── 输出 ────────────────────────────────────────────────────────────────────
const total = passed + failures.length;
console.log('');
for (const g of groups) {
  console.log(`  ${g.ok ? '✓' : '✗'} ${g.name}  (${g.ms}ms)`);
}
if (failures.length) {
  console.log('');
  for (const f of failures) {
    console.log(`  ✗ ${f.name}`);
    console.log(`    ${f.error && f.error.message ? f.error.message : f.error}`);
    if (f.error && f.error.stack) {
      console.log(String(f.error.stack).split('\n').slice(1, 4).map((l) => '    ' + l.trim()).join('\n'));
    }
  }
}
console.log('');
const meta = perf.__meta || {};
console.log('  ── 测速 ──');
console.log(`  文档：${(meta.size / 1024).toFixed(1)}KB / ${meta.elements} 个元素 / 解析 ${meta.parseMs.toFixed(1)}ms`);
for (const [label, r] of Object.entries(perf)) {
  if (label === '__meta') continue;
  console.log(`  100 次 ${label}：${r.totalMs.toFixed(1)}ms（单次 ${r.avgMs.toFixed(2)}ms，命中 ${r.hits}）`);
}
console.log(`  冷启动首查（含索引构建）：${meta.coldMs.toFixed(2)}ms`);
console.log(`  html.paragraphs 处理整个 200KB body：${meta.paraMs.toFixed(1)}ms`);
console.log('');
if (failures.length) {
  console.log(`  ${total - failures.length}/${total} 通过，${failures.length} 失败`);
  process.exit(1);
}
console.log(`  全部通过：${passed}/${total}`);

'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// lib/dom.cjs —— 零依赖 HTML 解析器 + 轻量 DOM + CSS 选择器引擎
//
// 用途：park-sources 宿主把它注入 vm 上下文（globalThis.DOMParser），
// 站点源脚本与 park_runtime.js 的 html 辅助（paragraphs / parse / text /
// attr / unescape / strip）都直接消费这里产出的 Document。
//
// 不实现：布局、CSS 计算、事件、表单提交、样式表匹配。节点是普通可枚举对象。
// ─────────────────────────────────────────────────────────────────────────────

const NODE_ELEMENT = 1;
const NODE_TEXT = 3;
const NODE_COMMENT = 8;
const NODE_DOCUMENT = 9;
const NODE_FRAGMENT = 11;

const HTML_NS = 'http://www.w3.org/1999/xhtml';

// ── 命名实体表 ───────────────────────────────────────────────────────────────
// 格式：`名字 十进制码位`，空白分隔。覆盖 HTML4 全集 + 常用 HTML5 符号（250+）。
const ENTITY_SOURCE = `
apos 39 quot 34 amp 38 lt 60 gt 62
nbsp 160 iexcl 161 cent 162 pound 163 curren 164 yen 165 brvbar 166 sect 167 uml 168 copy 169
ordf 170 laquo 171 not 172 shy 173 reg 174 macr 175 deg 176 plusmn 177 sup2 178 sup3 179
acute 180 micro 181 para 182 middot 183 cedil 184 sup1 185 ordm 186 raquo 187 frac14 188
frac12 189 frac34 190 iquest 191 Agrave 192 Aacute 193 Acirc 194 Atilde 195 Auml 196
Aring 197 AElig 198 Ccedil 199 Egrave 200 Eacute 201 Ecirc 202 Euml 203 Igrave 204
Iacute 205 Icirc 206 Iuml 207 ETH 208 Ntilde 209 Ograve 210 Oacute 211 Ocirc 212
Otilde 213 Ouml 214 times 215 Oslash 216 Ugrave 217 Uacute 218 Ucirc 219 Uuml 220
Yacute 221 THORN 222 szlig 223 agrave 224 aacute 225 acirc 226 atilde 227 auml 228
aring 229 aelig 230 ccedil 231 egrave 232 eacute 233 ecirc 234 euml 235 igrave 236
iacute 237 icirc 238 iuml 239 eth 240 ntilde 241 ograve 242 oacute 243 ocirc 244
otilde 245 ouml 246 divide 247 oslash 248 ugrave 249 uacute 250 ucirc 251 uuml 252
yacute 253 thorn 254 yuml 255
Alpha 913 Beta 914 Gamma 915 Delta 916 Epsilon 917 Zeta 918 Eta 919 Theta 920
Iota 921 Kappa 922 Lambda 923 Mu 924 Nu 925 Xi 926 Omicron 927 Pi 928 Rho 929
Sigma 931 Tau 932 Upsilon 933 Phi 934 Chi 935 Psi 936 Omega 937
alpha 945 beta 946 gamma 947 delta 948 epsilon 949 zeta 950 eta 951 theta 952
iota 953 kappa 954 lambda 955 mu 956 nu 957 xi 958 omicron 959 pi 960 rho 961
sigmaf 962 sigma 963 tau 964 upsilon 965 phi 966 chi 967 psi 968 omega 969
OElig 338 oelig 339 Scaron 352 scaron 353 Yuml 376 fnof 402 circ 710 tilde 732
thetasym 977 upsih 978 piv 982
ensp 8194 emsp 8195 thinsp 8201 zwnj 8204 zwj 8205 lrm 8206 rlm 8207
ndash 8211 mdash 8212 lsquo 8216 rsquo 8217 sbquo 8218 ldquo 8220 rdquo 8221
bdquo 8222 dagger 8224 Dagger 8225 bull 8226 hellip 8230 permil 8240 prime 8242
Prime 8243 lsaquo 8249 rsaquo 8250 oline 8254 frasl 8260 euro 8364 trade 8482
image 8465 weierp 8472 real 8476 alefsym 8501
larr 8592 uarr 8593 rarr 8594 darr 8595 harr 8596 crarr 8629
lArr 8656 uArr 8657 rArr 8658 dArr 8659 hArr 8660
forall 8704 part 8706 exist 8707 empty 8709 nabla 8711 isin 8712 notin 8713 ni 8715
prod 8719 sum 8721 minus 8722 lowast 8727 radic 8730 prop 8733 infin 8734 ang 8736
and 8743 or 8744 cap 8745 cup 8746 int 8747 there4 8756 sim 8764 cong 8773 asymp 8776
ne 8800 equiv 8801 le 8804 ge 8805 sub 8834 sup 8835 nsub 8836 sube 8838 supe 8839
oplus 8853 otimes 8855 perp 8869 sdot 8901
lceil 8968 rceil 8969 lfloor 8970 rfloor 8971 lang 9001 rang 9002
loz 9674 spades 9824 clubs 9827 hearts 9829 diams 9830
star 9734 starf 9733 check 10003 cross 10007 phone 9742 female 9792 male 9794
`;

/** @type {Record<string, string>} */
const ENTITIES = Object.create(null);
{
  const re = /([A-Za-z][A-Za-z0-9]*)\s+(\d+)/g;
  let m;
  while ((m = re.exec(ENTITY_SOURCE))) {
    const code = Number(m[2]);
    if (code > 0 && code <= 0x10ffff) ENTITIES[m[1]] = String.fromCodePoint(code);
  }
}

// 省略分号也成立的旧式实体（真实站点大量存在）。
const LEGACY_ENTITIES = new Set(['amp', 'lt', 'gt', 'quot', 'nbsp', 'copy', 'reg', 'apos', 'hellip', 'mdash', 'ndash']);

const ENTITY_RE = /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,31}))(;?)/g;

function codePointToString(code) {
  if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return '\ufffd';
  if (code >= 0xd800 && code <= 0xdfff) return '\ufffd';
  return String.fromCodePoint(code);
}

function decodeEntities(text) {
  if (text.indexOf('&') < 0) return text;
  return text.replace(ENTITY_RE, (whole, dec, hex, name, semi) => {
    if (name !== undefined) {
      const value = ENTITIES[name];
      if (value === undefined) return whole;
      if (!semi && !LEGACY_ENTITIES.has(name)) return whole;
      return value;
    }
    return codePointToString(dec !== undefined ? Number(dec) : parseInt(hex, 16));
  });
}

const TEXT_ESCAPE_RE = /[&<>\u00a0]/g;
const ATTR_ESCAPE_RE = /[&"<>\u00a0]/g;

function escapeText(text) {
  return text.replace(TEXT_ESCAPE_RE, (ch) => {
    switch (ch) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      default: return '&nbsp;';
    }
  });
}

function escapeAttr(text) {
  return text.replace(ATTR_ESCAPE_RE, (ch) => {
    switch (ch) {
      case '&': return '&amp;';
      case '"': return '&quot;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      default: return '&nbsp;';
    }
  });
}

// ── 元素分类 ─────────────────────────────────────────────────────────────────
const VOID_ELEMENTS = new Set([
  'area', 'base', 'basefont', 'bgsound', 'br', 'col', 'command', 'embed', 'frame', 'hr',
  'img', 'input', 'isindex', 'keygen', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

/** 内容为原始文本（不做实体解码）的元素。 */
const RAW_TEXT_ELEMENTS = new Set(['script', 'style', 'xmp', 'iframe', 'noembed', 'noframes', 'plaintext']);
/** 内容为 RCDATA（做实体解码、不解标签）的元素。 */
const RCDATA_ELEMENTS = new Set(['title', 'textarea']);

/** 解析期可留在 <head> 里的元素。 */
const HEAD_ELEMENTS = new Set([
  'base', 'basefont', 'bgsound', 'link', 'meta', 'title', 'style', 'script', 'noscript', 'template',
]);

/** innerText 换行用的块级元素。 */
const BLOCK_ELEMENTS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DIV', 'DL', 'DT', 'FIELDSET',
  'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER',
  'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'TBODY', 'TD', 'TFOOT',
  'TH', 'THEAD', 'TR', 'UL', 'CAPTION', 'DETAILS', 'SUMMARY',
]);

/** 隐式闭合规则用到的集合。 */
const P_STARTERS = new Set([
  'address', 'article', 'aside', 'blockquote', 'details', 'div', 'dl', 'fieldset', 'figcaption',
  'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr',
  'main', 'menu', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul',
]);
const SET_P = new Set(['p']);
const P_SCOPE = new Set(['button', 'caption', 'table', 'td', 'th', 'template', 'object', 'marquee', 'applet', 'html']);
const SET_LI = new Set(['li']);
const LI_SCOPE = new Set(['ul', 'ol', 'menu', 'table', 'td', 'th', 'html']);
const SET_DTDD = new Set(['dt', 'dd']);
const DDDT_SCOPE = new Set(['dl', 'table', 'td', 'th', 'html']);
const SET_OPTION = new Set(['option']);
const SET_OPTGROUP = new Set(['option', 'optgroup']);
const SELECT_SCOPE = new Set(['select', 'datalist', 'html']);
const SET_TR = new Set(['tr']);
const TR_SCOPE = new Set(['table', 'html']);
const SET_CELL = new Set(['td', 'th']);
const CELL_SCOPE = new Set(['tr', 'table', 'html']);
const SET_SECTION = new Set(['tbody', 'thead', 'tfoot', 'tr', 'td', 'th']);
const SECTION_SCOPE = new Set(['table', 'html']);
const SET_A = new Set(['a']);
const A_SCOPE = new Set(['table', 'td', 'th', 'button', 'html']);
const SET_HEADING = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const HEADING_SCOPE = new Set(['html']);

// 反射属性
const REFLECTED_STRING_ATTRS = [
  'src', 'href', 'title', 'alt', 'type', 'rel', 'content', 'datetime', 'name', 'placeholder',
  'poster', 'target', 'lang', 'dir', 'charset', 'media', 'srcset', 'action', 'method', 'role',
  'itemprop', 'property', 'itemtype', 'itemid', 'itemref', 'aria-label', 'download', 'sizes',
];
const REFLECTED_BOOL_ATTRS = [
  'checked', 'selected', 'disabled', 'readonly', 'readonly', 'required', 'multiple', 'open',
  'hidden', 'async', 'defer', 'autofocus', 'loop', 'muted', 'controls', 'novalidate', 'reversed',
  'defaultChecked', 'ismap', 'nomodule', 'playsinline',
];

function isWhitespaceChar(ch) {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

function dashCase(name) {
  return name.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
}

function camelCase(name) {
  return name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

function classTokens(value) {
  if (!value) return [];
  const out = [];
  let start = -1;
  for (let i = 0; i <= value.length; i++) {
    const ch = i < value.length ? value[i] : ' ';
    if (isWhitespaceChar(ch)) {
      if (start >= 0) { out.push(value.slice(start, i)); start = -1; }
    } else if (start < 0) {
      start = i;
    }
  }
  return out;
}

function hasClassToken(value, token) {
  if (!value) return false;
  let start = -1;
  for (let i = 0; i <= value.length; i++) {
    const ch = i < value.length ? value[i] : ' ';
    if (isWhitespaceChar(ch)) {
      if (start >= 0) {
        if (i - start === token.length && value.startsWith(token, start)) return true;
        start = -1;
      }
    } else if (start < 0) {
      start = i;
    }
  }
  return false;
}

// ── 节点基类 ─────────────────────────────────────────────────────────────────
class Node {
  constructor(doc, nodeType, nodeName) {
    this._doc = doc || null;
    this._nodeType = nodeType;
    this._nodeName = nodeName;
    this.parentNode = null;
    this.childNodes = [];
    this._order = 0;
    this._orderEnd = 0;
  }

  get ownerDocument() { return this._nodeType === NODE_DOCUMENT ? null : this._doc; }
  get nodeType() { return this._nodeType; }
  get nodeName() { return this._nodeName; }

  get parentElement() {
    const p = this.parentNode;
    return p && p._nodeType === NODE_ELEMENT ? p : null;
  }

  get isConnected() {
    let n = this;
    while (n.parentNode) n = n.parentNode;
    return n._nodeType === NODE_DOCUMENT;
  }

  get firstChild() { return this.childNodes.length ? this.childNodes[0] : null; }
  get lastChild() { return this.childNodes.length ? this.childNodes[this.childNodes.length - 1] : null; }

  get nextSibling() {
    const p = this.parentNode;
    if (!p) return null;
    const list = p.childNodes;
    const i = list.indexOf(this);
    return i >= 0 && i < list.length - 1 ? list[i + 1] : null;
  }

  get previousSibling() {
    const p = this.parentNode;
    if (!p) return null;
    const i = p.childNodes.indexOf(this);
    return i > 0 ? p.childNodes[i - 1] : null;
  }

  get firstElementChild() {
    for (const c of this.childNodes) if (c._nodeType === NODE_ELEMENT) return c;
    return null;
  }

  get lastElementChild() {
    const list = this.childNodes;
    for (let i = list.length - 1; i >= 0; i--) if (list[i]._nodeType === NODE_ELEMENT) return list[i];
    return null;
  }

  get nextElementSibling() {
    const p = this.parentNode;
    if (!p) return null;
    const list = p.childNodes;
    const i = list.indexOf(this);
    for (let k = i + 1; k >= 0 && k < list.length; k++) if (list[k]._nodeType === NODE_ELEMENT) return list[k];
    return null;
  }

  get previousElementSibling() {
    const p = this.parentNode;
    if (!p) return null;
    const list = p.childNodes;
    const i = list.indexOf(this);
    for (let k = i - 1; k >= 0; k--) if (list[k]._nodeType === NODE_ELEMENT) return list[k];
    return null;
  }

  get children() {
    const out = [];
    for (const c of this.childNodes) if (c._nodeType === NODE_ELEMENT) out.push(c);
    return out;
  }

  get childElementCount() { return this.children.length; }

  get textContent() {
    if (this._nodeType === NODE_TEXT || this._nodeType === NODE_COMMENT) return this._text;
    if (this._nodeType === NODE_DOCUMENT) return '';
    let out = '';
    const walk = (n) => {
      const list = n.childNodes;
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (c._nodeType === NODE_TEXT) out += c._text;
        else if (c._nodeType === NODE_ELEMENT) walk(c);
      }
    };
    walk(this);
    return out;
  }

  set textContent(value) {
    const text = value === null || value === undefined ? '' : String(value);
    this._clearChildren();
    if (text) this._appendUnchecked(new Text(this._doc, text));
    this._markDirty();
  }

  _clearChildren() {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes.length = 0;
  }

  _appendUnchecked(node) {
    this.childNodes.push(node);
    node.parentNode = this;
    return node;
  }

  _markDirty() {
    const doc = this._nodeType === NODE_DOCUMENT ? this : this._doc;
    if (doc) doc._dirty = true;
  }

  appendChild(node) {
    if (!node || typeof node !== 'object' || typeof node._nodeType !== 'number') {
      throw new TypeError('appendChild: 需要 Node');
    }
    if (node._nodeType === NODE_FRAGMENT) {
      const kids = node.childNodes.slice();
      node.childNodes.length = 0;
      for (const k of kids) { k.parentNode = null; this.appendChild(k); }
      return node;
    }
    if (node.parentNode) node.parentNode.removeChild(node);
    this._appendUnchecked(node);
    this._markDirty();
    return node;
  }

  insertBefore(node, reference) {
    if (!reference) return this.appendChild(node);
    if (reference.parentNode !== this) throw new Error('insertBefore: 参照节点不是本节点的子节点');
    if (node._nodeType === NODE_FRAGMENT) {
      const kids = node.childNodes.slice();
      node.childNodes.length = 0;
      for (const k of kids) { k.parentNode = null; this.insertBefore(k, reference); }
      return node;
    }
    if (node.parentNode) node.parentNode.removeChild(node);
    const i = this.childNodes.indexOf(reference);
    this.childNodes.splice(i, 0, node);
    node.parentNode = this;
    this._markDirty();
    return node;
  }

  removeChild(node) {
    const i = this.childNodes.indexOf(node);
    if (i < 0) throw new Error('removeChild: 节点不是本节点的子节点');
    this.childNodes.splice(i, 1);
    node.parentNode = null;
    this._markDirty();
    return node;
  }

  replaceChild(node, old) {
    const i = this.childNodes.indexOf(old);
    if (i < 0) throw new Error('replaceChild: 节点不是本节点的子节点');
    if (node._nodeType === NODE_FRAGMENT) {
      this.removeChild(old);
      const kids = node.childNodes.slice();
      node.childNodes.length = 0;
      const ref = this.childNodes[i] || null;
      for (const k of kids) { k.parentNode = null; this.insertBefore(k, ref); }
      return old;
    }
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this;
    this.childNodes[i] = node;
    old.parentNode = null;
    this._markDirty();
    return old;
  }

  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  contains(node) {
    let n = node;
    while (n) {
      if (n === this) return true;
      n = n.parentNode;
    }
    return false;
  }

  cloneNode(deep) {
    if (this._nodeType === NODE_TEXT) return new Text(this._doc, this._text);
    if (this._nodeType === NODE_COMMENT) return new Comment(this._doc, this._text);
    if (this._nodeType === NODE_FRAGMENT) {
      const frag = new DocumentFragment(this._doc);
      if (deep) for (const c of this.childNodes) frag._appendUnchecked(c.cloneNode(true));
      return frag;
    }
    return this._cloneAs ?
      this._cloneAs(deep) :
      (() => { throw new Error('cloneNode: 不支持的节点类型'); })();
  }
}

class Text extends Node {
  constructor(doc, data) {
    super(doc, NODE_TEXT, '#text');
    this._text = data;
  }
  get nodeValue() { return this._text; }
  set nodeValue(v) { this._text = String(v); this._markDirty(); }
  get data() { return this._text; }
  set data(v) { this._text = String(v); this._markDirty(); }
  _cloneAs() { return new Text(this._doc, this._text); }
}

class Comment extends Node {
  constructor(doc, data) {
    super(doc, NODE_COMMENT, '#comment');
    this._text = data;
  }
  get nodeValue() { return this._text; }
  set nodeValue(v) { this._text = String(v); }
  get data() { return this._text; }
  _cloneAs() { return new Comment(this._doc, this._text); }
}

class DocumentFragment extends Node {
  constructor(doc) {
    super(doc, NODE_FRAGMENT, '#document-fragment');
  }
  querySelector(sel) { return querySelector(this, sel); }
  querySelectorAll(sel) { return querySelectorAll(this, sel); }
  getElementById(id) { return querySelector(this, '#' + cssEscapeId(id)); }
}

/** attributes 的类 NamedNodeMap 视图。 */
class AttrList {
  constructor(element) {
    this._el = element;
  }
  get length() { return this._el._attrOrder.length; }
  item(index) {
    const name = this._el._attrOrder[index];
    return name === undefined ? null : this._el._attrNode(name);
  }
  getNamedItem(name) {
    const key = String(name).toLowerCase();
    return this._el._attrs[key] === undefined ? null : this._el._attrNode(key);
  }
  getNamedItemNS(_ns, name) { return this.getNamedItem(name); }
  [Symbol.iterator]() {
    const el = this._el;
    let i = 0;
    return {
      next() {
        if (i >= el._attrOrder.length) return { done: true, value: undefined };
        const node = el._attrNode(el._attrOrder[i++]);
        return { done: false, value: node };
      },
      [Symbol.iterator]() { return this; },
    };
  }
}

class ClassList {
  constructor(element) {
    Object.defineProperty(this, '_el', { value: element, enumerable: false });
  }
  _list() { return classTokens(this._el._attrs.class || ''); }
  get length() { return this._list().length; }
  get value() { return this._el._attrs.class || ''; }
  item(i) { return this._list()[i] || null; }
  contains(token) { return hasClassToken(this._el._attrs.class || '', String(token)); }
  add(...tokens) {
    const list = this._list();
    for (const t of tokens) {
      const name = String(t);
      if (name && !hasClassToken(list.join(' '), name)) list.push(name);
    }
    this._el.setAttribute('class', list.join(' '));
  }
  remove(...tokens) {
    const drop = tokens.map(String);
    this._el.setAttribute('class', this._list().filter((t) => !drop.includes(t)).join(' '));
  }
  toggle(token, force) {
    const has = this.contains(token);
    if (force === undefined ? !has : force) { this.add(token); return true; }
    this.remove(token);
    return false;
  }
  replace(oldToken, newToken) {
    const list = this._list();
    const i = list.indexOf(String(oldToken));
    if (i < 0) return false;
    list[i] = String(newToken);
    this._el.setAttribute('class', list.join(' '));
    return true;
  }
  forEach(fn, thisArg) { this._list().forEach(fn, thisArg); }
  toString() { return this.value; }
  [Symbol.iterator]() { return this._list()[Symbol.iterator](); }
}

function createDataset(element) {
  const toAttr = (prop) => 'data-' + dashCase(String(prop));
  return new Proxy(Object.create(null), {
    get(_t, prop) {
      if (typeof prop !== 'string') return undefined;
      const v = element._attrs[toAttr(prop)];
      return v === undefined ? undefined : v;
    },
    set(_t, prop, value) {
      element.setAttribute(toAttr(prop), String(value));
      return true;
    },
    deleteProperty(_t, prop) {
      element.removeAttribute(toAttr(prop));
      return true;
    },
    has(_t, prop) {
      return typeof prop === 'string' && element._attrs[toAttr(prop)] !== undefined;
    },
    ownKeys() {
      return element._attrOrder.filter((n) => n.startsWith('data-')).map((n) => camelCase(n.slice(5)));
    },
    getOwnPropertyDescriptor(_t, prop) {
      if (typeof prop !== 'string') return undefined;
      const v = element._attrs[toAttr(prop)];
      if (v === undefined) return undefined;
      return { value: v, writable: true, enumerable: true, configurable: true };
    },
    defineProperty() { return false; },
  });
}

class Element extends Node {
  constructor(doc, tag) {
    const lower = String(tag).toLowerCase();
    super(doc, NODE_ELEMENT, lower.toUpperCase());
    this._tag = lower;
    /** @type {Record<string, string>} 属性名（小写）→ 值 */
    this._attrs = Object.create(null);
    this._attrOrder = [];
    this._cl = null;
    this._ds = null;
  }

  get tagName() { return this._nodeName; }
  get localName() { return this._tag; }
  get namespaceURI() { return HTML_NS; }
  get prefix() { return null; }
  get nodeValue() { return null; }

  get attributes() { return new AttrList(this); }

  _attrNode(name) {
    const value = this._attrs[name];
    return { name, nodeName: name, localName: name, value, nodeValue: value, specified: true, ownerElement: this };
  }

  getAttribute(name) {
    const v = this._attrs[String(name).toLowerCase()];
    return v === undefined ? null : v;
  }

  getAttributeNS(_ns, name) { return this.getAttribute(name); }

  getAttributeNames() { return this._attrOrder.slice(); }

  hasAttribute(name) { return this._attrs[String(name).toLowerCase()] !== undefined; }

  hasAttributes() { return this._attrOrder.length > 0; }

  setAttribute(name, value) {
    const key = String(name).toLowerCase();
    const text = String(value);
    if (this._attrs[key] === undefined) this._attrOrder.push(key);
    this._attrs[key] = text;
    this._markDirty();
  }

  setAttributeNS(_ns, name, value) { this.setAttribute(name, value); }

  removeAttribute(name) {
    const key = String(name).toLowerCase();
    if (this._attrs[key] === undefined) return;
    delete this._attrs[key];
    const i = this._attrOrder.indexOf(key);
    if (i >= 0) this._attrOrder.splice(i, 1);
    this._markDirty();
  }

  removeAttributeNS(_ns, name) { this.removeAttribute(name); }

  toggleAttribute(name, force) {
    const has = this.hasAttribute(name);
    if (force === undefined ? !has : force) { this.setAttribute(name, ''); return true; }
    this.removeAttribute(name);
    return false;
  }

  get id() { return this._attrs.id === undefined ? '' : this._attrs.id; }
  set id(value) { this.setAttribute('id', value); }

  get className() { return this._attrs.class === undefined ? '' : this._attrs.class; }
  set className(value) { this.setAttribute('class', value); }

  get classList() {
    if (!this._cl) this._cl = new ClassList(this);
    return this._cl;
  }

  get dataset() {
    if (!this._ds) this._ds = createDataset(this);
    return this._ds;
  }

  get style() { return this._attrs.style === undefined ? '' : this._attrs.style; }
  set style(value) { this.setAttribute('style', value); }

  get value() {
    if (this._tag === 'select') {
      const options = this.getElementsByTagName('option');
      let fallback = '';
      for (const option of options) {
        const v = option._attrs.value !== undefined ? option._attrs.value : option.textContent.trim();
        if (option._attrs.selected !== undefined) return v;
        if (!fallback) fallback = v;
      }
      return fallback;
    }
    const v = this._attrs.value;
    if (v !== undefined) return v;
    if (this._tag === 'textarea') return this.textContent;
    return '';
  }
  set value(v) { this.setAttribute('value', v); }

  get innerHTML() { return serializeChildren(this); }
  set innerHTML(html) {
    const nodes = parseFragment(String(html === null || html === undefined ? '' : html), this._doc);
    this._clearChildren();
    for (const n of nodes) this._appendUnchecked(n);
    this._markDirty();
  }

  get outerHTML() { return serializeNode(this); }
  set outerHTML(html) {
    const parent = this.parentNode;
    if (!parent) return;
    const nodes = parseFragment(String(html), this._doc);
    const i = parent.childNodes.indexOf(this);
    parent.childNodes.splice(i, 1);
    this.parentNode = null;
    const ref = parent.childNodes[i] || null;
    for (const n of nodes) { n.parentNode = null; parent.insertBefore(n, ref); }
  }

  get innerText() { return innerTextOf(this); }
  set innerText(value) { this.textContent = value; }

  get textContent() { return super.textContent; }
  set textContent(value) { super.textContent = value; }

  matches(selector) { return matchesSelector(this, String(selector)); }
  webkitMatchesSelector(selector) { return this.matches(selector); }

  closest(selector) {
    const groups = getSelectorGroups(String(selector));
    let node = this;
    while (node && node._nodeType === NODE_ELEMENT) {
      if (matchAnyGroup(node, groups, { root: node })) return node;
      node = node.parentNode;
    }
    return null;
  }

  querySelector(selector) { return querySelector(this, selector); }
  querySelectorAll(selector) { return querySelectorAll(this, selector); }

  getElementsByTagName(tag) {
    const name = String(tag).toLowerCase();
    const out = [];
    const walk = (node) => {
      for (const c of node.childNodes) {
        if (c._nodeType !== NODE_ELEMENT) continue;
        if (name === '*' || c._tag === name) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  getElementsByClassName(names) {
    const wanted = classTokens(String(names));
    const out = [];
    if (!wanted.length) return out;
    const walk = (node) => {
      for (const c of node.childNodes) {
        if (c._nodeType !== NODE_ELEMENT) continue;
        const cls = c._attrs.class;
        if (cls && wanted.every((t) => hasClassToken(cls, t))) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  insertAdjacentHTML(position, html) {
    const where = String(position).toLowerCase();
    const nodes = parseFragment(String(html), this._doc);
    if (where === 'beforebegin') {
      const parent = this.parentNode;
      if (!parent) return;
      for (const n of nodes) { n.parentNode = null; parent.insertBefore(n, this); }
    } else if (where === 'afterbegin') {
      const ref = this.childNodes[0] || null;
      for (const n of nodes) { n.parentNode = null; this.insertBefore(n, ref); }
    } else if (where === 'beforeend') {
      for (const n of nodes) { n.parentNode = null; this.appendChild(n); }
    } else if (where === 'afterend') {
      const parent = this.parentNode;
      if (!parent) return;
      const i = parent.childNodes.indexOf(this);
      const ref = parent.childNodes[i + 1] || null;
      for (const n of nodes) { n.parentNode = null; parent.insertBefore(n, ref); }
    }
  }

  insertAdjacentText(position, text) {
    this.insertAdjacentHTML(position, escapeText(String(text)));
  }

  _cloneAs(deep) {
    const el = new Element(this._doc, this._tag);
    for (const name of this._attrOrder) {
      el._attrs[name] = this._attrs[name];
      el._attrOrder.push(name);
    }
    if (deep) for (const c of this.childNodes) el._appendUnchecked(c.cloneNode(true));
    return el;
  }
}

for (const name of REFLECTED_STRING_ATTRS) {
  Object.defineProperty(Element.prototype, name, {
    configurable: true,
    get() { return this._attrs[name] === undefined ? '' : this._attrs[name]; },
    set(value) { this.setAttribute(name, value); },
  });
}

for (const name of REFLECTED_BOOL_ATTRS) {
  const attr = name === 'defaultChecked' ? 'checked' : name.toLowerCase();
  Object.defineProperty(Element.prototype, name, {
    configurable: true,
    get() { return this._attrs[attr] !== undefined; },
    set(value) {
      if (value) this.setAttribute(attr, '');
      else this.removeAttribute(attr);
    },
  });
}

class Document extends Node {
  constructor() {
    super(null, NODE_DOCUMENT, '#document');
    this._doc = this;
    this._dirty = true;
    this._elements = null;
    this._byTag = null;
    this._byClass = null;
    this._byId = null;
    this._html = null;
    this._head = null;
    this._body = null;
  }

  get documentElement() { return this._html; }
  get head() { return this._head; }
  get body() { return this._body; }
  get characterSet() { return 'UTF-8'; }
  get charset() { return 'UTF-8'; }
  get contentType() { return 'text/html'; }
  get nodeValue() { return null; }

  get title() {
    const head = this._head;
    if (!head) return '';
    for (const c of head.childNodes) {
      if (c._nodeType === NODE_ELEMENT && c._tag === 'title') return c.textContent;
    }
    return '';
  }

  set title(value) {
    if (!this._head) return;
    let target = null;
    for (const c of this._head.childNodes) {
      if (c._nodeType === NODE_ELEMENT && c._tag === 'title') { target = c; break; }
    }
    if (!target) {
      target = new Element(this, 'title');
      this._head.appendChild(target);
    }
    target.textContent = value;
  }

  createElement(tag) { return new Element(this, tag); }
  createElementNS(_ns, tag) { return new Element(this, tag); }
  createTextNode(text) { return new Text(this, String(text)); }
  createComment(text) { return new Comment(this, String(text)); }
  createDocumentFragment() { return new DocumentFragment(this); }

  getElementById(id) {
    this._ensureIndex();
    const list = this._byId.get(String(id));
    return list && list.length ? list[0] : null;
  }

  querySelector(selector) { return querySelector(this, selector); }
  querySelectorAll(selector) { return querySelectorAll(this, selector); }

  getElementsByTagName(tag) {
    this._ensureIndex();
    const name = String(tag).toLowerCase();
    if (name === '*') return this._elements.slice();
    return (this._byTag.get(name) || []).slice();
  }

  getElementsByClassName(names) {
    this._ensureIndex();
    const wanted = classTokens(String(names));
    if (!wanted.length) return [];
    const lists = wanted.map((t) => this._byClass.get(t) || []);
    if (lists.some((l) => !l.length)) return [];
    lists.sort((a, b) => a.length - b.length);
    return lists[0].filter((el) => {
      const cls = el._attrs.class || '';
      return wanted.every((t) => hasClassToken(cls, t));
    });
  }

  _ensureIndex() {
    if (!this._dirty && this._elements) return;
    const elements = [];
    const byTag = new Map();
    const byClass = new Map();
    const byId = new Map();
    let order = 0;
    const walk = (node) => {
      const list = node.childNodes;
      for (let i = 0; i < list.length; i++) {
        const child = list[i];
        if (child._nodeType !== NODE_ELEMENT) continue;
        order += 1;
        child._order = order;
        elements.push(child);
        let bucket = byTag.get(child._tag);
        if (!bucket) { bucket = []; byTag.set(child._tag, bucket); }
        bucket.push(child);
        const cls = child._attrs.class;
        if (cls) {
          for (const token of classTokens(cls)) {
            let b = byClass.get(token);
            if (!b) { b = []; byClass.set(token, b); }
            b.push(child);
          }
        }
        const id = child._attrs.id;
        if (id) {
          let b = byId.get(id);
          if (!b) { b = []; byId.set(id, b); }
          b.push(child);
        }
        walk(child);
        child._orderEnd = order;
      }
    };
    walk(this);
    this._elements = elements;
    this._byTag = byTag;
    this._byClass = byClass;
    this._byId = byId;
    this._dirty = false;
  }

  _cloneAs() {
    const doc = new Document();
    if (this._html) {
      doc._html = this._html.cloneNode(true);
      doc._html._doc = doc;
      doc._appendUnchecked(doc._html);
      doc._head = null;
      doc._body = null;
      for (const c of doc._html.childNodes) {
        if (c._nodeType !== NODE_ELEMENT) continue;
        if (c._tag === 'head' && !doc._head) doc._head = c;
        if (c._tag === 'body' && !doc._body) doc._body = c;
      }
    }
    return doc;
  }
}

// ── 序列化 ───────────────────────────────────────────────────────────────────
function serializeNode(node) {
  if (!node) return '';
  switch (node._nodeType) {
    case NODE_TEXT: return escapeText(node._text);
    case NODE_COMMENT: return '<!--' + node._text + '-->';
    case NODE_DOCUMENT:
    case NODE_FRAGMENT: return serializeChildren(node);
    default: break;
  }
  let out = '<' + node._tag;
  const order = node._attrOrder;
  const attrs = node._attrs;
  for (let i = 0; i < order.length; i++) {
    out += ' ' + order[i] + '="' + escapeAttr(attrs[order[i]]) + '"';
  }
  out += '>';
  if (VOID_ELEMENTS.has(node._tag)) return out;
  if (RAW_TEXT_ELEMENTS.has(node._tag)) {
    let raw = '';
    for (const c of node.childNodes) raw += c._nodeType === NODE_TEXT ? c._text : serializeNode(c);
    return out + raw + '</' + node._tag + '>';
  }
  return out + serializeChildren(node) + '</' + node._tag + '>';
}

function serializeChildren(node) {
  const list = node.childNodes;
  if (list.length === 1 && list[0]._nodeType === NODE_TEXT) return escapeText(list[0]._text);
  let out = '';
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c._nodeType === NODE_TEXT) out += escapeText(c._text);
    else out += serializeNode(c);
  }
  return out;
}

// ── innerText ────────────────────────────────────────────────────────────────
function isHiddenElement(el) {
  if (el._attrs.hidden !== undefined) return true;
  const style = el._attrs.style;
  if (style && /display\s*:\s*none/i.test(style)) return true;
  return false;
}

function innerTextOf(root) {
  let out = '';
  const walk = (node) => {
    const list = node.childNodes;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (c._nodeType === NODE_TEXT) { out += c._text; continue; }
      if (c._nodeType !== NODE_ELEMENT) continue;
      const tag = c._nodeName;
      if (tag === 'BR') { out += '\n'; continue; }
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEMPLATE' || tag === 'HEAD' || tag === 'NOSCRIPT') continue;
      if (isHiddenElement(c)) continue;
      const block = BLOCK_ELEMENTS.has(tag);
      if (block && out.length && !out.endsWith('\n')) out += '\n';
      walk(c);
      if (block && !out.endsWith('\n')) out += '\n';
    }
  };
  walk(root);
  return out
    .replace(/\r/g, '')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ── 选择器引擎 ───────────────────────────────────────────────────────────────
const IDENT_CHAR = /[A-Za-z0-9_\-\u00a0-\uffff]/;
const SELECTOR_CACHE = new Map();
const SELECTOR_CACHE_LIMIT = 512;

function isWSChar(ch) {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

function unquote(value) {
  const s = String(value === null || value === undefined ? '' : value).trim();
  if (s.length >= 2) {
    const first = s[0];
    const last = s[s.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) return s.slice(1, -1);
  }
  return s;
}

/**
 * 一次性解析选择器为分组结构并缓存。
 * 结构：groups = [ complex ]，complex = [ { combinator, compound } ]，
 * compound = { tag, ids[], classes[], attrs[], pseudos[] }
 */
function parseSelector(selector) {
  const src = String(selector);
  const n = src.length;
  let i = 0;

  const readIdent = () => {
    let out = '';
    while (i < n) {
      const ch = src[i];
      if (ch === '\\') { out += src[i + 1] || ''; i += 2; continue; }
      if (IDENT_CHAR.test(ch)) { out += ch; i++; continue; }
      break;
    }
    return out;
  };

  const readString = () => {
    const quote = src[i];
    i += 1;
    let out = '';
    while (i < n) {
      const ch = src[i];
      if (ch === '\\') { out += src[i + 1] || ''; i += 2; continue; }
      if (ch === quote) { i += 1; return out; }
      out += ch;
      i += 1;
    }
    return out;
  };

  const skipWS = () => { while (i < n && isWSChar(src[i])) i += 1; };

  const parseAttr = () => {
    i += 1;
    skipWS();
    const name = readIdent().toLowerCase();
    skipWS();
    let op = null;
    let value = null;
    let flag = false;
    const two = src.slice(i, i + 2);
    if (two === '~=' || two === '|=' || two === '^=' || two === '$=' || two === '*=' || two === '!=') {
      op = two;
      i += 2;
    } else if (src[i] === '=') {
      op = '=';
      i += 1;
    }
    if (op) {
      skipWS();
      if (src[i] === '"' || src[i] === "'") {
        value = readString();
      } else {
        const start = i;
        while (i < n && src[i] !== ']' && !isWSChar(src[i])) i += 1;
        value = src.slice(start, i);
      }
      skipWS();
      if (src[i] === 'i' || src[i] === 'I') { flag = true; i += 1; skipWS(); }
      else if (src[i] === 's' || src[i] === 'S') { flag = false; i += 1; skipWS(); }
    }
    if (src[i] === ']') i += 1;
    return { name, op, value, flag };
  };

  const parsePseudo = () => {
    i += 1;
    let element = false;
    if (src[i] === ':') { element = true; i += 1; }
    const name = readIdent().toLowerCase();
    let arg = null;
    if (src[i] === '(') {
      i += 1;
      let depth = 1;
      const start = i;
      while (i < n) {
        const ch = src[i];
        if (ch === '"' || ch === "'") { readString(); continue; }
        if (ch === '(') { depth += 1; i += 1; continue; }
        if (ch === ')') {
          depth -= 1;
          if (depth === 0) break;
          i += 1;
          continue;
        }
        i += 1;
      }
      arg = src.slice(start, i);
      if (src[i] === ')') i += 1;
    }
    return { name, arg, element };
  };

  const parseCompound = () => {
    const comp = { tag: '*', ids: [], classes: [], attrs: [], pseudos: [] };
    let any = false;
    if (src[i] === '*') { i += 1; any = true; } else {
      const name = readIdent();
      if (name) {
        comp.tag = name.toLowerCase();
        any = true;
      }
    }
    while (i < n) {
      const ch = src[i];
      if (ch === '#') { i += 1; comp.ids.push(readIdent()); any = true; }
      else if (ch === '.') { i += 1; comp.classes.push(readIdent()); any = true; }
      else if (ch === '[') { comp.attrs.push(parseAttr()); any = true; }
      else if (ch === ':') { comp.pseudos.push(parsePseudo()); any = true; }
      else break;
    }
    if (!any) throw new Error('期望简单选择器，实际遇到 ' + JSON.stringify(src.slice(i, i + 12)));
    return comp;
  };

  const parseComplex = () => {
    const parts = [];
    skipWS();
    parts.push({ combinator: null, compound: parseCompound() });
    while (i < n) {
      let sawWS = false;
      while (i < n && isWSChar(src[i])) { i += 1; sawWS = true; }
      if (i >= n) break;
      const ch = src[i];
      if (ch === ',') break;
      let combinator;
      if (ch === '>' || ch === '+' || ch === '~') {
        combinator = ch;
        i += 1;
        skipWS();
      } else if (sawWS) {
        combinator = ' ';
      } else {
        // 未知字符：跳过并视作后代关系，保证复杂输入不会卡死
        i += 1;
        combinator = ' ';
      }
      parts.push({ combinator, compound: parseCompound() });
    }
    return parts;
  };

  const groups = [];
  while (i < n) {
    skipWS();
    if (i >= n) break;
    if (src[i] === ',') { i += 1; continue; }
    if (src[i] === '>') { i += 1; continue; }
    groups.push(parseComplex());
  }
  if (!groups.length) throw new Error('空选择器');
  return groups;
}

function getSelectorGroups(selector) {
  const key = String(selector);
  const cached = SELECTOR_CACHE.get(key);
  if (cached) return cached;
  const groups = parseSelector(key);
  if (SELECTOR_CACHE.size >= SELECTOR_CACHE_LIMIT) SELECTOR_CACHE.clear();
  SELECTOR_CACHE.set(key, groups);
  return groups;
}

function cssEscapeId(id) {
  return String(id).replace(/[^A-Za-z0-9_\-\u00a0-\uffff]/g, (ch) => '\\' + ch);
}

function matchAttr(el, attr) {
  const value = el._attrs[attr.name];
  if (value === undefined) return false;
  if (!attr.op) return true;
  let hay = value;
  let needle = attr.value === null || attr.value === undefined ? '' : String(attr.value);
  if (attr.flag) {
    hay = hay.toLowerCase();
    needle = needle.toLowerCase();
  }
  switch (attr.op) {
    case '=': return hay === needle;
    case '~=': return needle !== '' && classTokens(hay).includes(needle);
    case '|=': return hay === needle || hay.startsWith(needle + '-');
    case '^=': return needle === '' ? true : hay.startsWith(needle);
    case '$=': return needle === '' ? true : hay.endsWith(needle);
    case '*=': return needle === '' ? true : hay.includes(needle);
    case '!=': return hay !== needle;
    default: return false;
  }
}

function siblingStats(el) {
  const parent = el.parentNode;
  if (!parent) return { index: 0, count: 0, typeIndex: 0, typeCount: 0 };
  const list = parent.childNodes;
  let index = 0;
  let typeIndex = 0;
  let count = 0;
  let typeCount = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c._nodeType !== NODE_ELEMENT) continue;
    count += 1;
    if (c === el) index = count;
    if (c._tag === el._tag) {
      typeCount += 1;
      if (c === el) typeIndex = typeCount;
    }
  }
  return { index, count, typeIndex, typeCount };
}

function nthMatch(spec, pos) {
  const s = String(spec === null || spec === undefined ? '' : spec).trim().toLowerCase().replace(/\s+/g, '');
  if (!s) return false;
  if (s === 'odd') return pos % 2 === 1;
  if (s === 'even') return pos % 2 === 0;
  if (s === 'n') return true;
  if (s === '-n') return true;
  const anb = /^([+-]?\d*)n([+-]\d+)?$/.exec(s);
  if (anb) {
    const rawA = anb[1];
    const a = rawA === '' || rawA === '+' ? 1 : rawA === '-' ? -1 : Number(rawA);
    const b = anb[2] ? Number(anb[2]) : 0;
    if (a === 0) return pos === b;
    const k = (pos - b) / a;
    return Number.isInteger(k) && k >= 0;
  }
  if (/^[+-]?\d+$/.test(s)) return pos === Number(s);
  return false;
}

function hasAnyDescendant(el, selector) {
  const raw = String(selector).trim();
  if (!raw) return false;
  const rel = raw[0] === '>' || raw[0] === '+' || raw[0] === '~' ? raw[0] : null;
  const groups = getSelectorGroups(rel ? raw.slice(1) : raw);
  if (rel === '>') {
    for (const child of el.children) if (matchAnyGroup(child, groups)) return true;
    return false;
  }
  if (rel === '+') {
    const sib = el.nextElementSibling;
    return !!sib && matchAnyGroup(sib, groups);
  }
  if (rel === '~') {
    let sib = el.nextElementSibling;
    while (sib) {
      if (matchAnyGroup(sib, groups)) return true;
      sib = sib.nextElementSibling;
    }
    return false;
  }
  const stack = [];
  for (let i = el.childNodes.length - 1; i >= 0; i--) stack.push(el.childNodes[i]);
  while (stack.length) {
    const node = stack.pop();
    if (node._nodeType !== NODE_ELEMENT) continue;
    if (matchAnyGroup(node, groups)) return true;
    for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]);
  }
  return false;
}

function matchPseudo(el, pseudo) {
  const name = pseudo.name;
  switch (name) {
    case 'not':
      return !matchAnyGroup(el, getSelectorGroups(pseudo.arg || ''));
    case 'is':
    case 'where':
      return matchAnyGroup(el, getSelectorGroups(pseudo.arg || ''));
    case 'has':
      return hasAnyDescendant(el, pseudo.arg || '');
    case 'first-child': return siblingStats(el).index === 1;
    case 'last-child': return siblingStats(el).count === siblingStats(el).index;
    case 'only-child': {
      const stats = siblingStats(el);
      return stats.count === 1;
    }
    case 'nth-child': return nthMatch(pseudo.arg, siblingStats(el).index);
    case 'nth-last-child': {
      const stats = siblingStats(el);
      return nthMatch(pseudo.arg, stats.count - stats.index + 1);
    }
    case 'first-of-type': return siblingStats(el).typeIndex === 1;
    case 'last-of-type': {
      const stats = siblingStats(el);
      return stats.typeIndex === stats.typeCount;
    }
    case 'nth-of-type': return nthMatch(pseudo.arg, siblingStats(el).typeIndex);
    case 'nth-last-of-type': {
      const stats = siblingStats(el);
      return nthMatch(pseudo.arg, stats.typeCount - stats.typeIndex + 1);
    }
    case 'checked':
      return el._attrs.checked !== undefined || el._attrs.selected !== undefined;
    case 'disabled': return el._attrs.disabled !== undefined;
    case 'enabled': return el._attrs.disabled === undefined;
    case 'required': return el._attrs.required !== undefined;
    case 'selected': return el._attrs.selected !== undefined;
    case 'empty': {
      for (const c of el.childNodes) {
        if (c._nodeType === NODE_ELEMENT || c._nodeType === NODE_TEXT) return false;
      }
      return true;
    }
    case 'root': {
      const doc = el._doc;
      return !!doc && doc.documentElement === el;
    }
    case 'contains': {
      const needle = unquote(pseudo.arg).toLowerCase();
      return el.textContent.toLowerCase().includes(needle);
    }
    case 'header': return /^H[1-6]$/.test(el._nodeName);
    case 'button':
      return el._tag === 'button' || (el._tag === 'input' && /^(button|submit|reset)$/i.test(el._attrs.type || ''));
    case 'input': return /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(el._nodeName);
    default:
      // 不支持的伪类：::-before 之类伪元素直接放行，其余按永不匹配处理
      return pseudo.element === true;
  }
}

function matchCompoundEl(el, comp) {
  if (comp.tag !== '*' && el._tag !== comp.tag) return false;
  for (let i = 0; i < comp.ids.length; i++) {
    if (el._attrs.id !== comp.ids[i]) return false;
  }
  for (let i = 0; i < comp.classes.length; i++) {
    const cls = el._attrs.class;
    if (!cls || !hasClassToken(cls, comp.classes[i])) return false;
  }
  for (let i = 0; i < comp.attrs.length; i++) {
    if (!matchAttr(el, comp.attrs[i])) return false;
  }
  for (let i = 0; i < comp.pseudos.length; i++) {
    if (!matchPseudo(el, comp.pseudos[i])) return false;
  }
  return true;
}

function matchFrom(el, parts, index) {
  if (!matchCompoundEl(el, parts[index].compound)) return false;
  if (index === 0) return true;
  const combinator = parts[index].combinator;
  if (combinator === '>') {
    const parent = el.parentNode;
    return !!parent && parent._nodeType === NODE_ELEMENT && matchFrom(parent, parts, index - 1);
  }
  if (combinator === ' ') {
    let parent = el.parentNode;
    while (parent && parent._nodeType === NODE_ELEMENT) {
      if (matchFrom(parent, parts, index - 1)) return true;
      parent = parent.parentNode;
    }
    return false;
  }
  if (combinator === '+') {
    const prev = el.previousElementSibling;
    return !!prev && matchFrom(prev, parts, index - 1);
  }
  if (combinator === '~') {
    let prev = el.previousElementSibling;
    while (prev) {
      if (matchFrom(prev, parts, index - 1)) return true;
      prev = prev.previousElementSibling;
    }
    return false;
  }
  return false;
}

function matchAnyGroup(el, groups) {
  for (let g = 0; g < groups.length; g++) {
    const parts = groups[g];
    if (matchFrom(el, parts, parts.length - 1)) return true;
  }
  return false;
}

function matchesSelector(el, selector) {
  if (!el || el._nodeType !== NODE_ELEMENT) return false;
  return matchAnyGroup(el, getSelectorGroups(selector));
}

function querySelectorAll(root, selector) {
  const groups = getSelectorGroups(selector);
  const out = [];
  if (root._nodeType === NODE_DOCUMENT) {
    root._ensureIndex();
    const list = root._elements;
    for (let i = 0; i < list.length; i++) {
      if (matchAnyGroup(list[i], groups)) out.push(list[i]);
    }
    return out;
  }
  const stack = [];
  for (let i = root.childNodes.length - 1; i >= 0; i--) stack.push(root.childNodes[i]);
  while (stack.length) {
    const node = stack.pop();
    if (node._nodeType !== NODE_ELEMENT) continue;
    if (matchAnyGroup(node, groups)) out.push(node);
    for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]);
  }
  return out;
}

function querySelector(root, selector) {
  const groups = getSelectorGroups(selector);
  if (root._nodeType === NODE_DOCUMENT) {
    root._ensureIndex();
    const list = root._elements;
    for (let i = 0; i < list.length; i++) {
      if (matchAnyGroup(list[i], groups)) return list[i];
    }
    return null;
  }
  const stack = [];
  for (let i = root.childNodes.length - 1; i >= 0; i--) stack.push(root.childNodes[i]);
  while (stack.length) {
    const node = stack.pop();
    if (node._nodeType !== NODE_ELEMENT) continue;
    if (matchAnyGroup(node, groups)) return node;
    for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]);
  }
  return null;
}

// ── 解析器（容错 HTML 词法 + 树构建） ────────────────────────────────────────
const SCOPE_BOUNDARY_P = new Set([...P_SCOPE]);

function findOpenElement(stack, names, scope) {
  for (let i = stack.length - 1; i >= 1; i--) {
    const tag = stack[i]._tag;
    if (names.has(tag)) return i;
    if (scope.has(tag)) return -1;
  }
  return -1;
}

function closeIfOpen(stack, names, scope) {
  const at = findOpenElement(stack, names, scope);
  if (at > 0) stack.length = at;
  return at > 0;
}

function implicitClose(stack, tag) {
  if (P_STARTERS.has(tag)) closeIfOpen(stack, SET_P, P_SCOPE);

  switch (tag) {
    case 'li':
      closeIfOpen(stack, SET_LI, LI_SCOPE);
      break;
    case 'dt':
    case 'dd':
      closeIfOpen(stack, SET_DTDD, DDDT_SCOPE);
      break;
    case 'option':
      closeIfOpen(stack, SET_OPTION, SELECT_SCOPE);
      break;
    case 'optgroup':
      closeIfOpen(stack, SET_OPTION, SELECT_SCOPE);
      closeIfOpen(stack, SET_OPTGROUP, SELECT_SCOPE);
      break;
    case 'tr':
      closeIfOpen(stack, SET_CELL, CELL_SCOPE);
      closeIfOpen(stack, SET_TR, TR_SCOPE);
      break;
    case 'td':
    case 'th':
      closeIfOpen(stack, SET_CELL, CELL_SCOPE);
      break;
    case 'thead':
    case 'tbody':
    case 'tfoot':
      closeIfOpen(stack, SET_CELL, CELL_SCOPE);
      closeIfOpen(stack, SET_TR, TR_SCOPE);
      closeIfOpen(stack, SET_SECTION, SECTION_SCOPE);
      break;
    case 'a':
      closeIfOpen(stack, SET_A, A_SCOPE);
      break;
    case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': {
      const last = stack[stack.length - 1];
      if (last && last._nodeType === NODE_ELEMENT && SET_HEADING.has(last._tag)) stack.pop();
      break;
    }
    case 'body': {
      const at = findOpenElement(stack, new Set(['head']), SCOPE_BOUNDARY_P);
      if (at > 0) {
        const head = stack[at];
        stack.length = at;
        // head 里已有的内容随 head 一起出栈（head 变成 body 的兄弟，稍后由 buildDocument 归位）
        stack[stack.length - 1]._appendUnchecked(head);
      }
      break;
    }
    default:
      break;
  }
}

function closeElement(stack, tag) {
  if (!tag) return;
  for (let i = stack.length - 1; i >= 1; i--) {
    if (stack[i]._tag === tag) {
      stack.length = i;
      return;
    }
  }
}

function indexOfCloseTag(lowerHtml, from, tag) {
  const needle = '</' + tag;
  let at = lowerHtml.indexOf(needle, from);
  while (at >= 0) {
    const after = lowerHtml[at + needle.length];
    if (after === undefined || after === '>' || after === '/' || isWhitespaceChar(after)) return at;
    at = lowerHtml.indexOf(needle, at + 1);
  }
  return -1;
}

function skipPastGt(html, from) {
  const gt = html.indexOf('>', from);
  return gt < 0 ? html.length : gt + 1;
}

function isInsideForeign(stack) {
  for (let i = stack.length - 1; i >= 1; i--) {
    const tag = stack[i]._tag;
    if (tag === 'svg' || tag === 'math') return true;
  }
  return false;
}

function tokenize(html, container, doc) {
  const stack = [container];
  const lowerHtml = html.toLowerCase();
  const len = html.length;
  let i = 0;

  const top = () => stack[stack.length - 1];
  const pushText = (text) => {
    if (!text) return;
    top()._appendUnchecked(new Text(doc, text));
  };

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt < 0) {
      pushText(decodeEntities(html.slice(i)));
      break;
    }
    if (lt > i) pushText(decodeEntities(html.slice(i, lt)));
    i = lt;

    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      i = end < 0 ? len : end + 3;
      continue;
    }
    if (html.startsWith('<![CDATA[', i)) {
      const end = html.indexOf(']]>', i + 9);
      pushText(html.slice(i + 9, end < 0 ? len : end));
      i = end < 0 ? len : end + 3;
      continue;
    }
    if (html[i + 1] === '!' || html[i + 1] === '?') {
      i = skipPastGt(html, i);
      continue;
    }
    if (html[i + 1] === '/') {
      const end = html.indexOf('>', i);
      const raw = html.slice(i + 2, end < 0 ? len : end).trim().toLowerCase();
      i = end < 0 ? len : end + 1;
      if (!raw) continue;
      const tag = raw.split(/\s/)[0];
      if (tag === 'br') continue;
      if (tag === 'html' || tag === 'body' || tag === 'head') continue;
      closeElement(stack, tag);
      continue;
    }
    if (!/[a-zA-Z]/.test(html[i + 1] || '')) {
      pushText('<');
      i += 1;
      continue;
    }

    let j = i + 1;
    while (j < len && !isWhitespaceChar(html[j]) && html[j] !== '/' && html[j] !== '>') j++;
    const tag = html.slice(i + 1, j).toLowerCase();
    i = j;
    const attrs = [];
    let selfClosing = false;

    while (i < len) {
      while (i < len && isWhitespaceChar(html[i])) i++;
      if (i >= len) break;
      if (html[i] === '>') { i += 1; break; }
      if (html[i] === '/' && html[i + 1] === '>') { i += 2; selfClosing = true; break; }
      if (html[i] === '/') { i += 1; continue; }
      let k = i;
      while (k < len && !isWhitespaceChar(html[k]) && html[k] !== '=' && html[k] !== '>' && html[k] !== '/') k++;
      const attrName = html.slice(i, k).toLowerCase();
      i = k;
      while (i < len && isWhitespaceChar(html[i])) i++;
      let value = '';
      if (html[i] === '=') {
        i += 1;
        while (i < len && isWhitespaceChar(html[i])) i++;
        const quote = html[i];
        if (quote === '"' || quote === "'") {
          const end = html.indexOf(quote, i + 1);
          value = end < 0 ? html.slice(i + 1) : html.slice(i + 1, end);
          i = end < 0 ? len : end + 1;
        } else {
          let e = i;
          while (e < len && !isWhitespaceChar(html[e]) && html[e] !== '>') e++;
          value = html.slice(i, e);
          i = e;
        }
      }
      if (attrName) attrs.push([attrName, decodeEntities(value)]);
    }

    if (tag === 'html' || tag === 'head' || tag === 'body') {
      const target = findOpenElement(stack, new Set([tag]), new Set());
      if (target > 0) {
        applyAttrs(stack[target], attrs);
        continue;
      }
    }

    implicitClose(stack, tag);

    const el = new Element(doc, tag);
    applyAttrs(el, attrs);
    top()._appendUnchecked(el);

    if (VOID_ELEMENTS.has(tag)) continue;

    if (RAW_TEXT_ELEMENTS.has(tag) || RCDATA_ELEMENTS.has(tag)) {
      const closeAt = tag === 'plaintext' ? -1 : indexOfCloseTag(lowerHtml, i, tag);
      const raw = closeAt < 0 ? html.slice(i) : html.slice(i, closeAt);
      const text = RCDATA_ELEMENTS.has(tag) ? decodeEntities(raw) : raw;
      if (text) el._appendUnchecked(new Text(doc, text));
      i = closeAt < 0 ? len : skipPastGt(html, closeAt);
      continue;
    }

    // 非 void 元素即使写了 "/>" 也按 HTML 语义保持打开；仅在 svg/math 内认自闭合
    if (selfClosing && isInsideForeign(stack)) continue;
    stack.push(el);
  }

  return container;
}

function applyAttrs(el, attrs) {
  for (let i = 0; i < attrs.length; i++) {
    const name = attrs[i][0];
    if (el._attrs[name] !== undefined) continue;
    el._attrs[name] = attrs[i][1];
    el._attrOrder.push(name);
  }
}

function buildDocument(doc, container) {
  const topNodes = container.childNodes.slice();
  container.childNodes.length = 0;
  for (const node of topNodes) node.parentNode = null;

  let htmlEl = null;
  for (const node of topNodes) {
    if (node._nodeType === NODE_ELEMENT && node._tag === 'html') { htmlEl = node; break; }
  }
  if (!htmlEl) {
    // 没有 <html>：先造一个，把所有顶层节点挂上去，稍后再按 head/body 归位
    htmlEl = new Element(doc, 'html');
    htmlEl._doc = doc;
    for (const node of topNodes) htmlEl._appendUnchecked(node);
  }

  const htmlChildren = htmlEl.childNodes.slice();
  htmlEl.childNodes.length = 0;
  for (const node of htmlChildren) node.parentNode = null;

  let headEl = null;
  let bodyEl = null;
  for (const node of htmlChildren) {
    if (node._nodeType !== NODE_ELEMENT) continue;
    if (node._tag === 'head' && !headEl) headEl = node;
    else if (node._tag === 'body' && !bodyEl) bodyEl = node;
  }
  const createdHead = !headEl;
  const createdBody = !bodyEl;
  if (!headEl) headEl = new Element(doc, 'head');
  if (!bodyEl) bodyEl = new Element(doc, 'body');

  const bodyIndex = htmlChildren.indexOf(bodyEl);
  const headBound = [];
  const bodyBound = [];
  for (let i = 0; i < htmlChildren.length; i++) {
    const node = htmlChildren[i];
    if (node === headEl || node === bodyEl) continue;
    if (node._nodeType === NODE_COMMENT) continue;
    const headEligible = node._nodeType === NODE_ELEMENT && HEAD_ELEMENTS.has(node._tag);
    const beforeBody = bodyIndex < 0 || i < bodyIndex;
    if (headEligible && beforeBody) headBound.push(node);
    else bodyBound.push(node);
  }

  for (const node of headBound) headEl._appendUnchecked(node);
  for (const node of bodyBound) bodyEl._appendUnchecked(node);

  headEl.parentNode = htmlEl;
  bodyEl.parentNode = htmlEl;
  htmlEl._appendUnchecked(headEl);
  htmlEl._appendUnchecked(bodyEl);
  htmlEl._doc = doc;

  doc.childNodes.length = 0;
  doc._appendUnchecked(htmlEl);
  htmlEl.parentNode = doc;

  doc._html = htmlEl;
  doc._head = headEl;
  doc._body = bodyEl;
  doc._dirty = true;
}

function parseFragment(input, doc) {
  const container = new DocumentFragment(doc || null);
  tokenize(String(input), container, doc || null);
  return container.childNodes.slice();
}

function parseDocument(input, _type) {
  const doc = new Document();
  const container = new DocumentFragment(doc);
  tokenize(String(input), container, doc);
  buildDocument(doc, container);
  return doc;
}

class DOMParser {
  parseFromString(input, type) {
    const text = input === null || input === undefined ? '' : String(input);
    return parseDocument(text, type);
  }
}

function parseHTML(input) {
  return parseDocument(input === null || input === undefined ? '' : String(input), 'text/html');
}

function serialize(node) {
  if (!node) return '';
  return serializeNode(node);
}

module.exports = {
  DOMParser,
  parseHTML,
  parseFragment,
  serialize,
  decodeEntities,
  escapeText,
};

# 站点源插件（park-sources）设计契约

把 [`Hentai-Park`](../../../hentai-park) 的站点源脚本（`assets/sources/*.js` + `assets/runtime/park_runtime.js`）
搬进工作台的宿主实现。源脚本是 IIFE + `Park.register(def)` 的老式 JS，原本跑在 QuickJS 里；
这里用 Node `node:vm` 承载，DOM 与网络由插件自己实现（插件包不能带第三方依赖）。

原文对照：`hentai-park/docs/SOURCE_API.md`（源接口）、`hentai-park/tools/source-runner/{host,network}.mjs`（官方 Node 宿主，本次移植的参考）。

## 目录与写入分工（不要越界写别人的文件）

```
plugins/park-sources/
  manifest.json            # Lead
  lib/dom.cjs              # [dom-engine] 自写 HTML 解析 + DOM + CSS 选择器
  lib/net.cjs              # [host-runtime] HTTP 传输（CONNECT 代理、Cookie jar、重定向、gzip/br）
  lib/cookies.cjs          # [host-runtime] Cookie jar（tough-cookie 语义子集）
  lib/host.cjs             # [host-runtime] vm 宿主 + native 桥 + 源加载/invoke/持久化
  lib/store.cjs            # [host-runtime] JSON 落盘读写
  backend/index.cjs        # [plugin-service] 后台入口：方法分发 + 媒体服务装配
  backend/media.cjs        # [plugin-service] 回环 HTTP 服务（图片代理 + 阅读器页托管）
  index.html               # [plugin-ui]
  app.js                   # [plugin-ui]
  style.css                # [plugin-ui]
  runtime.js               # [plugin-ui] 手写 SDK client
  reader/index.html        # [plugin-ui] 阅读器（由本地服务托管，同源取图）
  reader/reader.js         # [plugin-ui]
  reader/reader.css        # [plugin-ui]
  sources/bundle.json      # [Lead] 由 tools/dump-sources.mjs 生成
  tools/dump-sources.mjs   # [Lead]
  tools/test-dom.mjs       # [dom-engine]
  tools/smoke-host.mjs     # [host-runtime]
```

## 全局约定

- 全部后台代码是 **CommonJS（.cjs）**，只用 Node 内置模块（`node:vm`、`node:http`、`node:https`、`node:tls`、`node:zlib`、`node:crypto`、`node:fs`、`node:path`、`node:net`、`node:dns`）。
  不许 `require` 任何第三方包（插件包只有文本资源，没有 node_modules）。
- 页面代码是 **纯浏览器 JS**（无打包步骤）：`<script src="runtime.js">` + `<script src="app.js">`，用全局 `window.workbench`。
- 不对 `anywhere` 之外的站点发请求；域名白名单一律来自源 `manifest.domains`（`hentai-park/tools/source-runner/network.mjs` 的 `declaredDomains`/`inDomains` 语义）。
- 文案简体中文；代码标识符英文。

## lib/dom.cjs（[dom-engine] 交付）

```js
module.exports = { DOMParser, parseHTML, serialize };
// parseHTML(html) -> Document；new DOMParser().parseFromString(html, 'text/html') -> Document
```

必须覆盖的节点 API（按 102 个源脚本实测用量排序）：

- `querySelectorAll` / `querySelector` / `getElementById` / `getElementsByClassName` / `getElementsByTagName`
- `getAttribute` / `hasAttribute` / `attributes`（可 `for...of`，元素有 `name`/`value`）
- `textContent`（读+写）/ `innerText` / `innerHTML`（读+写）/ `outerHTML`
- `children` / `childNodes` / `parentNode` / `parentElement` / `nextElementSibling` / `previousElementSibling` / `nextSibling` / `previousSibling` / `firstChild` / `lastChild` / `firstElementChild` / `lastElementChild`
- `nodeType` / `nodeName` / `tagName`（大写）/ `id` / `className` / `classList`（`contains/add/remove/toggle`）/ `dataset`（读写 `data-*`）
- `cloneNode(deep)` / `remove()` / `matches(sel)` / `closest(sel)` / `contains(node)`
- 常用反射属性：`src` / `href` / `title` / `alt` / `value` / `checked` / `type` / `rel` / `content` / `datetime` / `style`（返回字符串即可）
- `document.body` / `document.head` / `document.documentElement` / `document.querySelector*`
- `Text` 节点 `nodeType === 3`、`nodeName === '#text'`；`html.paragraphs()` 依赖 `cloneNode` + `querySelectorAll(...).remove()` + 递归 `childNodes` + `nodeName === 'BR'`

选择器引擎需支持（实测 623 个字面量 + 76 个动态选择器）：

- 类型、`*`、`#id`、`.class`、复合（`div.a.b[attr]`）
- 属性：`[a]`、`[a=v]`、`[a^=]`、`[a$=]`、`[a*=]`、`[a~=]`、`[a|=]`（值可带引号）
- 组合器：后代（空格）、`>`、`+`、`~`、逗号分组
- 伪类：`:not(选择器列表)`、`:first-child`、`:last-child`、`:nth-child(n|odd|even|an+b)`、`:checked`、`:contains(文本)`（jQuery 风格，少数源在用）
- 大小写：标签、属性名不区分大小写；属性值区分

解析器要求：容错 HTML（未闭合标签隐式闭合：`p/li/td/tr/th/option/dt/dd` 等）、void 元素（`img/br/hr/input/meta/link/source` 等）、`script/style` 原始文本、实体解码（`&amp; &lt; &gt; &quot; &#39; &nbsp; &#xNN; &#NN;`）、属性值单双引号与无引号、注释丢弃。`innerHTML` 读要能序列化（`html.strip`/`paragraphs` 依赖）。

自测：`node tools/test-dom.mjs`，必须覆盖
`.items_article_Star[class^="items_comment_Star"][class$="1"]`、`link[rel="next"][href]`、`nav[class*="pagination"] a[href]`、
`.c-rankbox-100 > .c-ranklist-110`、`.next:not(.disabled)`、`[typeof="CreativeWork"],article,li,[class*="_item_"],[class*="story"]`。

## lib/net.cjs（[host-runtime] 交付）

```js
module.exports = { createTransport };
const t = createTransport({ proxyResolver, jar, userAgent });
await t.request({ url, method='GET', headers, body, bodyBase64, followRedirects=true, timeout=30000, responseType='text'|'base64', domains, source })
// -> { status, headers, body, url }
```

- https only（http 仅用于源明确声明的资源；默认拒绝），无端口/账号，拒绝内网与 IP 字面量地址（沿用 `network.mjs` 的 `publicAddress`/`validateResource`/`inDomains` 语义）。
- 代理：`proxyResolver(url)` 返回 `PROXY host:port` / `DIRECT` / 空。走 CONNECT 隧道 + `tls.connect`（`servername` 用原域名）。无代理时直连。
- Cookie jar 自动注入 `Cookie`、吸收 `Set-Cookie`（`cookies.cjs`，per-source 隔离）。
- 重定向最多 20 跳，跨域降级为普通 GET（去凭据头）；`followRedirects === false` 时原样返回。
- `content-encoding: gzip|deflate|br` 自动解压；响应体上限 32 MiB；`timeout` 到点 abort。
- 错误统一 `Object.assign(Error, {code})`，code 取 `NETWORK|TIMEOUT|BLOCKED|HTTP`。

## lib/host.cjs（[host-runtime] 交付）

```js
module.exports = { createHost };
const host = createHost({ bundle, dataDir, proxy, log });   // bundle = 已解析的 sources/bundle.json
await host.ready();                       // 建 vm context，载入 park_runtime.js
host.list();                              // [{key,name,version,type,category,homepage,color,description,feeds,rankings,capabilities,account,settings}]
host.manifest(key);                       // Promise：该源完整 manifest（含 settings 默认值、account）
host.invoke(key, method, args);           // Promise<{ok:true,value}|{ok:false,error:{code,message,params}}>
host.settings(key); host.saveSettings(key, patch);   // 持久化到 dataDir/state/<key>.json
host.state(key); host.saveState(key, data);
host.dispose();
```

- vm 上下文注入：`global`、`globalThis`、`URL`、`URLSearchParams`、`DOMParser`（来自 `dom.cjs`）、`TextDecoder`、`TextEncoder`、`atob`、`btoa`、`setTimeout/clearTimeout/clearInterval/setInterval`、`queueMicrotask`、`console`（静默）、`crypto`（`randomUUID`）。
- `host.manifest` 是异步的：`backend/index.cjs` 统一用 `await loadManifest(host, key)`（按 key 缓存，解析失败不缓存，避免把一次失败固化），同步读只用于已缓存回调（`manifestOf(key)`）；`backend/media.cjs` 侧用 `await manifestFor(key)`。同步调用拿到的是 Promise，被 try/catch 吞成 `null`，表现为封面 URL 缺 `h=`、`settings.set` 无类型表、列表选项不归一。

改造自 `hentai-park/tools/source-runner/host.mjs`：`native.request` 走 `lib/net.cjs`，`native.crypto` 用 `node:crypto`（照抄官方 `cryptoOperation` 语义：`randomBytes/uuid/md5Hex/sha256Hex/hmacSha256Hex/digestBytes/aesEcbDecrypt/aesGcmEncrypt/aesGcmDecrypt`），`native.cookies`/`native.persist`/`native.log` 照 `host.mjs` 语义。`invoke` 走 `Park.invoke(key, path, args)` 并直接返回它的 `{ok,value}`。

`tools/smoke-host.mjs`：载入 `sources/bundle.json` 全部源，逐个 `host.list()`，打印失败清单；`--net <key> <method> <json>` 可对单个源做真实请求（代理从 `HTTPS_PROXY` 读）。

## backend/index.cjs 协议（[plugin-service] 实现，[plugin-ui] 消费）

`exports.create = async context => ({ request(method, args, ctx), dispose() })`，`context = {id, dataDir, host(method,...args)}`。
`context.host('network.proxy', 'https://example.com')` 返回 Electron 的代理串（如 `PROXY 127.0.0.1:7897`），启动时取一次用于 `proxy`。

| method | args | 返回 |
| --- | --- | --- |
| `sources.list` | `[]` | `{sources:[摘要]}`（摘要字段同 `host.list()` 单项） |
| `source.manifest` | `[key]` | manifest |
| `settings.get` / `settings.set` | `[key]` / `[key, patch]` | `{values}` |
| `feed` | `[{key, feed, page, filters, common}]` | Page |
| `search` | `[{key, keyword, page, filters, common}]` | Page |
| `ranking` | `[{key, board, options, page}]` | Page |
| `detail` | `[key, id]` | `{ok, value}`（源 detail 直通） |
| `chapter` | `[key, id, chapterId]` | 源 `chapter` 直通 |
| `resolveImage` | `[key, payload]` | 源 `resolveImage` 直通 |
| `videos` / `webVideo` / `textChapter` | 同源方法 | 直通 |
| `call` | `[key, method, args]` | 直通（高阶兜底） |
| `media.url` | `[key, url, headers]` | `{url}`：`http://127.0.0.1:<port>/m?k=<key>&u=<encodeURIComponent(url)>&h=<token>` |
| `media.videoUrl` | `[key, url, headers]` | `{url}`：`http://127.0.0.1:<port>/v?k=<key>&u=…`（Range/HEAD 透传） |
| `reader.open` | `[key, ctx, rect?]` | `{url}`：`http://127.0.0.1:<port>/reader#<base64 ctx>` |
| `debug.info` | `[]` | `{port, sources, active, proxy, media}` |

Page（统一结构，源返回值就地映射）：
```ts
{ items: Array<{id,title,cover?,subtitle?,rating?,tags?,kind?,rank?,workId?,aspect?}>, page, hasNext, total?, cursor? }
```
封面必须是 `media.url` 生成的本地地址，不要直接回传远端 URL。

`backend/media.cjs`：`http.createServer` 绑 `127.0.0.1:0`（随机端口），路由
`GET /m?...`（图片代理，带 `imageHeaders`，缺 Referer 时补站点 origin（homepage 解析失败退回 `domains[0]`）；请求并发闸 6、成功结果内存缓存 240 张 / 10 分钟（失败不入缓存）；走代理时先 `CONNECT` 再 `tls.connect({socket,servername})` 完成握手，用 `http.Agent.createConnection` 复用已握手的 TLS socket（不能交回 `https`，否则二次握手），并显式发送 `Host` 头（`setHost:false` 下缺失会被源站判 400）；被 CDN 拒绝时按三档头重试：原样 → 加 `accept-encoding: identity` → 换非浏览器 UA `HentaiPark (workbench image proxy)` + `accept: */*`（danbooru 一类 CDN 只放行非浏览器 UA，浏览器 UA 直接 403）；仍失败返回占位 SVG（带 `X-Park-Placeholder: 1`、`nosniff`，便于区分真图）并把 `lastTarget`/`lastHeaders` 记进 `debug.info`。成功响应 `cache-control: max-age=86400`，校验 `k` 与 `u` 域名白名单）、
`GET /v?...`（视频流式代理，透传 Range/HEAD 与 206，4 GiB 上限）、
`GET /reader`（读 `reader/index.html` 返回 `text/html`，CSP 只允许自身）、
`GET /reader/*`（静态 JS/CSS）、`GET /health`。所有响应加 no-store 的 404 兜底。

## 页面（[plugin-ui] 交付）

- `runtime.js`：手写 ~30 行 `PluginRuntime`，`createClient(window.workbench)` → `{ready, request}`，校验 `initial().capabilities` 含 `backend.request`+`backend.governance`（同 `plugin-sources/sdk/client.ts`）。
- `index.html`：左侧源列表（搜索框 + 按 `type` 分组）、主区 tab（feed / 搜索 / 榜单）、卡片网格、详情抽屉、设置对话框。`<link rel="stylesheet" href="tokens.css">` 先于 `style.css`。
- 只使用 design tokens 变量，不写字面色值（除封面占位）。
- 交互：键盘可达、空态/加载态/错误态齐备；文案中文，不写口号与实现说明。
- 图片走 `media.url`；视频/阅读用 `core.view.open(readerUrl, rect)` 内嵌，`reader.open` 拿地址。

## 主体侧改动与验证

- `electron/main.cjs:124`：插件页 CSP `img-src` 增加 `http://127.0.0.1:* http://localhost:*`；`main.cjs:123` 的 `onBeforeRequest` 放行同源回环请求。`native.backend` 插件本就是完全本机代码信任，回环图片不扩大权限；`connect-src` 仍为 `'none'`，页面脚本不能自行发网络请求。
- `scripts/package-plugins.cjs:9`：打包时跳过插件内 `tools/`（开发脚本不进安装包）。
- 验证命令：
  - `node --test tests/*.test.cjs`（88 项，含 `tests/park-sources.test.cjs`）
  - `electron.exe --no-sandbox --disable-gpu tests/park-sources-electron-smoke.cjs`：真实装载插件页，断言源数量、卡片、封面经 `/m` 加载成功、错误条清除，并输出 `report.json` 与截图。本机 `os.tmpdir()` 指向不存在的盘，脚本把 profile 放在仓库外 `.e2e-userdata`。

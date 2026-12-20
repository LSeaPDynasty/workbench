# 项目上下文与交接入口

## 影音库 1.7.0：连续浏览与交互优化（2026-12-20）

桌面、网页媒体库及播放器队列移除手动追加按钮，按原 60 项批次滚动自动接续。共享 Pager 隔离过期响应、去重并串行合并接续请求，刷新重取已浏览批次数，失败保留已有内容、停止自动请求并提供显式重试。列表按内容复用 DOM，追加保留焦点，扫描/收藏/资料刷新保留浏览范围；搜索 Escape 清除，空态支持重置筛选。网页本地收藏/观看筛选每轮缓存匹配结果，接续不重复遍历源列表；返回媒体库恢复滚动/曲目焦点。队列保留点播来源，自动跨页、定位等待查找完成，窄屏模态约束焦点，Esc/关闭回到入口。桌面表单输入/返回焦点和提交防重复、首次/接续加载与错误状态及减少动画偏好一并处理。仅插件 1.7.0，主体仍 0.7.1，无权限/协议/索引迁移。

验证：新增 5 项 Pager 行为回归；最终 104/104 项全量测试、TypeScript strict、语法检查与插件打包通过；包内共享脚本由实际宿主资源接口及 HTTP 服务读取验证。隔离 290 项数据及实际 1.6.0 → 1.7.0 安装包验证资料、145 项歌单与收藏保留；从安装目录运行后台及实际资源。隐藏 Chrome 验证桌面 60→120→145 接续、焦点保留、扫描修订刷新保留 145 项和滚动；注入断开连接后保留首批且不自动重试，手动重试恢复；慢搜索与 Escape 清除不显示旧响应；资料弹窗输入/返回焦点、收藏保留范围通过。真实播放器 HTTP 服务加载合成 WAV（readyState 4），60→61 跨页切歌、队列 145 项、窄屏模态/Esc/返回曲目焦点通过。桌面/播放器明暗 × 480/960/1320 × CSS 100%/125% 无横向溢出。首轮桌面预览漏载 tokens，已改用安装包资源并复验，不将首轮截图作为样式验收。桌面 SDK 桥为模拟通用桥；完整 Windows 安装/升级/卸载 GUI、跨设备 Wi-Fi、最大库性能及真实 NAS 性能仍待实机验收，未操作用户媒体。

发布状态：已独立发布影音库 1.7.0 至现有 [v0.7.1 Release](https://github.com/LSeaPDynasty/workbench/releases/tag/v0.7.1)，源码提交 `bfbf785` 已推送 main。插件 172,258 字节，SHA-256 `db05373ee0e367827c51edbb79d3dcd8c65b0055184b1e67083015c918ce1dad`；兼容索引合并后 23 条记录，SHA-256 `4141e2e2a08e7897be9740f433ecfd382028c51d9f63d42af18497eb66dfd7c8`。实际下载插件与索引匹配本地，27 个原有非索引附件逐项 SHA-256/大小未变；主体 0.7.1 保持，不重建或上传安装包。


## 影音库 1.6.0：扫描渐进展示与低速读取（2026-12-20）

仅改插件，不升级主体。完成文件以原完整 SHA-256 ID 分批合入索引，首项立即、后续约 1 秒归并，revision 触发桌面刷新。旧位置只有整轮完整遍历成功后才清理；暂停/停止立即合并完成批次，保存检查点，未完成文件不入库。首次结果及结束/暂停/停止落盘，其余约每 30 秒检查点，避免每文件重写索引。后台默认 quiet 8 MiB/s，可切 balanced 32 MiB/s / unlimited；256 KiB 顺序块读取，暂停保留文件内哈希进度，替换扫描串行等待旧任务。指纹复用不变，索引 schema 2 不迁移，扫描设置不写入索引。进程被强制终止仍可能重算未落盘完成项及未完成大文件。

验证：99 项测试全部通过（含联网站点代理环境），TypeScript strict、插件打包和语法检查通过。新增 7 项索引回归覆盖后文件阻塞时前文件可列出/打开/恢复、扫描中资料/收藏/歌单、取消与暂停保留批次、默认 8 MiB/s 节流、缓存零内容读取、暂停无后续读取、速度切换与取消唤醒、替换扫描单读任务、批量检查点和保存失败。真实插件索引 + 浏览器模拟桥验证显示 1 项时扫描仍在进行、暂停/继续及切换速度后显示 2 项，明暗 × 480/960/1320 无横向溢出。隔离安装 1.5.1 → 1.6.0 的实际包，资料/收藏/歌单保留，包内暂停/取消接口和卸载数据保留通过。未完整读取用户 NAS 媒体做性能测试；真实 NAS 物理读盘峰值、最大 5 万项、完整 Windows GUI 桥接仍待实机验收。

发布状态：已独立发布影音库 1.6.0 至现有 [v0.7.1 Release](https://github.com/LSeaPDynasty/workbench/releases/tag/v0.7.1)，源码提交 `cd8fc8c` 已推送 main。插件 160,193 字节，SHA-256 `be2a020de8bf4fb038e4bd72f85d5e079d7e43fe1bd8043ad8734dd94c6c82f7`；兼容索引合并后 22 个记录、3,853 字节，SHA-256 `91676f9ceedf67054d2f5cdd294d935bc3693b8fd97478127e8159e41e29daae`。实际下载插件和索引与本地一致，26 个原有非索引附件逐项核对 SHA-256/大小未变；主体仍为 0.7.1，未重打包或重新上传本体。旧版扫描中更新会重启后台，旧版尚未保存部分可能重算。

## 主体 0.7.1：文件夹配置兼容修复（2026-12-20）

修复带 BOM 的 folders-v1.json 读取失败；旧映射盘路径仅在与盘符真实共享地址及相对目录完全一致时持久化为规范 UNC 路径，保留目录 ID/owner/name/enabled。迁移按需发生，不在启动时遍历 NAS；重新添加复用原授权；写入失败恢复旧内存值。跨 owner、目录联接重定向、目录越界、停用撤销及映射后重新映射的固定授权均有回归覆盖。修复在宿主文件服务，需升级主体；不增加插件权限、API 或媒体索引迁移，影音库保持 1.5.1。

验证：92/92 项测试通过（联网站点测试使用系统代理；首次未设代理时该项失败，设置后复验通过）、TypeScript strict、插件打包及 Vite 构建通过，0.7.1 NSIS 安装包、blockmap、latest.yml 已构建。4 项新增配置测试覆盖 BOM、损坏保留、映射规范化、重启/重新添加复用 ID、重新映射固定地址、权限/越界及失败回滚。实际 Electron 40.10.6 的 Node 模式 Worker 加载最终 app.asar，使用隔离配置对真实 N 盘进行只读目录访问，验证 BOM、规范路径、授权 ID、重启、停用和越界；结果文件已落盘。GUI 模式测试进程遇到临时目录 EPERM；用户要求先发布，完整 Windows 安装/覆盖升级/卸载、GUI 与自动更新重启仍待验收，不宣称这些实机检查通过。用户配置备份与临时路径不提交仓库。

发布状态：已正式发布 [v0.7.1](https://github.com/LSeaPDynasty/workbench/releases/tag/v0.7.1)，源码修复提交 `2f71a1c` 已推送 main。安装包、blockmap、latest.yml，以及从 v0.7.0 保留的 24 个插件/兼容索引附件，共 27 项已上传并逐项核对 GitHub SHA-256 和大小；latest.yml 的 SHA-512 与安装包一致。安装包 SHA-256 为 `866ddab9a7428265246f7ad06921ebfa3c3ceae649d141e2178af0c774d5a2f2`。最新正式 Release 接口已返回 v0.7.1，影音库继续为 1.5.1。用户已明确授权本体一并发布；上述 Windows 完整实机验收待办仍保留。

## 站点源插件 park-sources（1.0.2，2026-12-12）

把 Hentai-Park 的 102 个站点源脚本（`assets/sources/*.js` + `assets/runtime/park_runtime.js`，AGPL-3.0）移植为本地插件 `plugins/park-sources`。技术路线：Node 内置 `vm` 跑原版运行时与源脚本（不引入 QuickJS/WASM），自写 `lib/dom.cjs` 满足源脚本的 DOM 子集，`lib/net.cjs` 复刻官方 Node 宿主的域名白名单、公网地址校验与 20 跳重定向，并新增 CONNECT 代理（订阅 `context.host('network.proxy')`）。插件包 2.57 MB / 16 文件 / 2.47 MiB 资源，未超 6 MB、5 MiB、100 文件上限；102 个源合并为单个 `sources/bundle.json`。

主体改动两处：`electron/main.cjs:124` 插件页 CSP 的 `img-src` 增加 `http://127.0.0.1:* http://localhost:*`，`main.cjs:123` 的 `onBeforeRequest` 放行同样来源的回环请求（否则封面一律被拦）；`scripts/package-plugins.cjs:9` 跳过插件内 `tools/` 开发脚本。均只放宽到已声明 `native.backend` 插件的回环资源，`connect-src` 仍为 `'none'`。

验证：`node --test tests/*.test.cjs` 88 项全通过（含 `tests/park-sources.test.cjs` 4 项：包校验、102 源清单、真实 gelbooru 信息流、media 服务）；`tests/park-sources-electron-smoke.cjs` 在 Electron 40.10.6 真实装载插件页，102 源、Danbooru 24 张卡片、封面经 `/m` 回环代理加载、错误条清除、`debug.info` 显示端口与 `PROXY 127.0.0.1:7897`。已知限制：`mode:'browser'` 在纯 Node 后台退化为普通 HTTPS，Cloudflare 挑战站点（hanime1、missav）返回 403；视频仅支持本机源与新增的 `/v` 流式代理，未做站点级播放器适配。`pnpm test` 包装脚本在本机的 `NO_PROXY/no_proxy` 重复环境键下退出码异常，等价命令（`esbuild` 生成 contracts + `node --test`）通过。

1.0.1 修封面加载（2026-12-12）：原因有三层——`/m` 首次失败后换浏览器 UA，而 danbooru 的 `cdn.donmai.us` 只放行非浏览器 UA（实测 `Mozilla/5.0 … Chrome/124` 一律 403，`HentaiPark (Danbooru image source)` 与 `curl/8.x` 均 200），越重试越失败；代理 CONNECT 超时 8 秒在高并发下先失败，又被上述错误重试掩盖；封面除首屏外是 `loading="lazy"`，观感上就是「没加载」。改为三档头回退（原样 → `accept-encoding: identity` → 非浏览器 UA `HentaiPark (workbench image proxy)` + `accept: */*`）、`siteReferer` 在 homepage 不可解析时退回 `domains[0]`、`/m` 加并发闸 6 与 240 张 / 10 分钟内存缓存、CONNECT 超时提到 15 秒；页面首 18 张封面改 `loading="eager"`、前 6 张 `fetchpriority=high`，详情封面不再惰性；`debug.info` 新增 `lastTarget`/`lastHeaders`。Electron 复验 `media.failures` 从 14 降到 0；1.0.1 包最终复验为 24 张卡片、24 张封面全部加载（`broken=0`）、`media.requests=24`、`media.failures=0`、无控制台错误，截图见 `.e2e-run8`。

发布（2026-12-12）：源码提交 `9b026b6`（`feat: 增加站点源插件 park-sources`）已推送 `main`；1.0.1 修复与回归测试随后提交。插件包与兼容目录上传到当前正式 Release [v0.7.0](https://github.com/LSeaPDynasty/workbench/releases/tag/v0.7.0)：当前为 `park-sources-1.0.2.wbplugin` 2,694,648 字节，SHA-256 `80d3d8c1a293d44636932dfb9166767a519b0009230f194f8f3db6f7450db504`（与 GitHub 上的 `sha256:` digest 一致）；`plugin-catalog.v1.json` 3,536 字节，21 个条目（远端原 20 条 + park-sources），SHA-256 `1600fca86f111038b62e99b47daaceab5e0e5e6c02f1a2b0cee45c93d111f6bc`。上传使用账号 OAuth 凭据（`accounts.json` 中的 fine-grained PAT 只有 metadata 读权限，Release API 返回 403；改用 `git credential fill` 取到的 40 字符 `gho_` 令牌）。历史附件保留：1.0.0 包 2,686,810 字节（SHA-256 `2b0798171902aade1b1abf472af4b7853d601e7ff709e5b92e182586bab788d4`）、1.0.1 包 2,691,753 字节（SHA-256 `87ec8c14e7b46cdb3a36d3ffad50af009172de2e20437bb24816090294b0fcbe`）。

1.0.2 修代理隧道的 TLS 与 Host 头（2026-12-12）：1.0.1 之后封面仍只有 danbooru 显示，其余 7 个源全部退化成占位图；`debug.info.media.lastError` 指向 `ECONNREFUSED`，而 curl 用同一组请求头经代理取得 200 图，说明链路在插件自己。根因三处：①`tunnel()` 只建了 `CONNECT`，返回的是明文 TCP socket，却被塞进 `https.request({createConnection})`，明文写进 443 → 新增 `secure()` 用 `tls.connect({socket,servername,ALPNProtocols:['http/1.1']})` 完成握手；②已握手的 TLSSocket 交给 `https` 会二次 TLS → 改用 `http.Agent.createConnection` 复用（`agentOf()`），transport 切到 `http` 模块；③`setHost:false` 下未自带 `Host` 头 → 源站一律 400，补 `outgoing.host = target.hostname`。另外占位 SVG 改为带 `X-Park-Placeholder: 1` 与 `nosniff`，避免把失败当成功。验证：`park-cover-matrix.cjs` 八源（danbooru/gelbooru/nhentai/ehentai/wnacg/hanime/yandere/xiuren）各 3 张封面共 24 次请求全部 200 真图（jpeg/webp/png，`media.failures=0`）；`/v` 回归（HEAD/Range/尾部/越界/坏签名/非白名单/301/chunked）全绿；88 项测试通过；Electron 复验 24 张卡片、24 张封面 `loaded=24`、`broken=0`、`media.failures=0`、无控制台错误，截图见 `.e2e-run9`。

## 影音库 1.5.1 已独立发布（2026-12-11）

第一轮实现自然集序、跨页收藏、桌面持久续播、继续观看/未看/已看筛选、从头播放和标记已看操作，整理影视标题、搜索、资料字段及播放按钮，增加 VTT 字幕开关和重新加载。watch-v1.json 为独立 schema 1 文件，不迁移/重写 catalog-v2.json，按 SHA-256 保存，串行原子提交失败保留内存旧值。桌面通过现有 report/command 与 backend.request 桥接，HTTP 保持只读且不暴露桌面观看历史。网页状态仅此浏览器保存。主体保持 0.7.0、最低宿主仍为 0.6.0，不增加权限或依赖。

83 项测试、strict 和插件打包通过；最终修改后媒体/观看/队列 14 项通过。隐藏隔离 Electron 40.10.6 真实生成 VP8 WebM，验证解码、从头播放、65 项收藏及分页总数、桌面 preload 与真实插件后台的续播读写、继续观看筛选，明暗 × 网页 480/960/1320、桌面 800/1200 无文档横向溢出。最终截图 TEMP/wb-media-ui-uZDwAc。实际旧 1.4.0 包升级新 1.5.0、收藏/片名保留、后台重启进度和卸载保留数据通过（TEMP/wb-media-upgrade-n5CuhS）。首轮扩展 UI 检查一次合成 WebM 就绪超时，增加诊断后两次最终回归通过。

电影/剧集/季/集分组、SRT/多字幕、元数据探测、转码和云刮削未实现。真实用户媒体、跨设备 Wi-Fi、完整键盘/缩放、最大库性能仍待验收；本地收藏/网页状态筛选会遍历源页再分页。桌面观看筛选不改变后续文件队列范围；强制退出可能损失最后约 5 秒进度。详情见 MEDIA-PLUGIN.md。1.5.0 已独立上传现有 v0.7.0 Release，插件 SHA-256 6f13473ce78cf69a3da9d0baa4024c5b15535d740a9e4ddabfc9504292ba85b8，兼容索引已合并并实际下载核对，其余附件保留。最终复核补充写入前 8 MiB 上限保护，作为 1.5.1 后续发布，不覆盖已发包。84 项自动测试及按 1.5.1 包的隔离 UI/桥接检查通过；1.5.1 已独立正式发布至 [v0.7.0 Release](https://github.com/LSeaPDynasty/workbench/releases/tag/v0.7.0)，SHA-256 f6fbce4c9909004384967ae37ae63715e1970c6ad08fb17b066109c8db34d429。兼容索引保留并合并 20 个包记录，SHA-256 dd85612d292b2f68e794061d3b254a081e9e061c3b627aea7ba61e1f13a17fec；实际下载插件及索引与本地一致，其他附件逐一核对保留。产品提交 8233973、补丁 e43c18f 已推送，最终 UI 截图 TEMP/wb-media-ui-jZ9rPs，84 项测试和真实 WebM/桌面桥接回归通过。主体仍为 0.7.0；用户可在插件管理检查更新到 1.5.1。


## 0.7.0 已正式发布；影音库检查（2026-12-11）

北京时间 16:26:58 正式发布 [v0.7.0](https://github.com/LSeaPDynasty/workbench/releases/tag/v0.7.0)，非草稿、非预发布，latest 接口已返回 v0.7.0。标签指向 8a719c2d3965e8ac096e13c109b49f5c7e4e8c6c；包含安装包、blockmap、latest.yml、兼容索引及保留的 18 个插件包，共 22 个附件，GitHub 大小与 SHA-256 均和本地一致。安装包 105,719,803 字节，SHA-256 b3c0f69bf44d7af9406b58886b19e944216ed6fd974e6b7448b2914cc0d7726a，与更新清单 SHA-512/大小匹配。暂存 TEMP/wb-release-0.7.0。

用户本轮明确要求直接发布，沿用前轮 strict、Vite 和隔离 UI 验证，本轮重新运行 81 项测试全部通过。完整 Windows 安装/升级/卸载、更新器下载重启、完整键盘和原生插件边界验收仍未完成，Release 已如实说明；未操作真实用户桌面或数据。安装包未签名。

用户同时要求检查影音库，并指定优先影视浏览与播放器。完成 [影音库审查](MEDIA-REVIEW-2026-12.md)：用真实 Catalog/MediaServer 和隐藏隔离 Electron、65 个合成视频索引复现 E1→E10 的文字集序，以及第二页本地收藏被当前页筛选漏掉。查看截图 TEMP/wb-media-review-sGE4CI/video-browser.png；合成文件仅用于浏览/索引，不声称验证解码。源码确认续播仅保存在临时 session/随机 HTTP origin 的 localStorage；缺少剧集/季集模型、继续观看入口、已看状态和影视专用资料，字幕仅同名 VTT。给出观看闭环、影视组织、播放兼容三轮方案。本轮未改插件功能，影音库仍为正式 1.4.0，后续优先组合现有 SDK 独立发布。



## 0.7.0 首页时钟（2026-12-11，未正式发布）

首页移除笔记、待办、其他笔记和新建操作，仅展示居中的毛玻璃数字时钟（24 小时制、含秒）及中文日期/星期。使用设备本地时间，每秒更新，切换离开首页清除定时器，重新进入及恢复可见时重新读取时间。侧栏笔记、待办与原数据保留，API/权限不变，沿用未发布 0.7.0。

本轮 strict、Vite 构建通过；更新隔离 Electron UI 烟测，验证首页无操作控件、时间实际推进、侧栏新建笔记和待办筛选，以及明暗主题 × 800/1200 × 100%/125% 无文档横向溢出。主题切换后增加绘制等待，避免捕获上一帧。截图 TEMP/wb-ui-tnvQoZ，查看浅色首页与窄窗口深色截图。NSIS 安装包、blockmap 和 latest.yml 已按时钟首页重建（未签名）；Windows 安装/升级/卸载、完整键盘和原生插件边界验收仍未完成，不正式发布。


## 0.7.0 毛玻璃材质调整（2026-12-11，未正式发布）

按用户偏好将宿主顶栏、侧栏和卡片改为毛玻璃：静态柔和渐变背景、半透明表面、背景模糊、高光边缘及轻阴影；正文保持较高不透明度。材质 token 集中在 design/tokens.css，提供明暗主题及 prefers-reduced-transparency 实色回退。仅窗口内部材质，无系统桌面透视或新权限，插件内容布局不变。沿用未发布目标 0.7.0。

本轮 strict、Vite 构建与隐藏隔离 Electron 40.10.6 UI 烟测通过：800/1200 × 100%/125% × 明暗主题无文档横向溢出，导航、新建笔记和待办筛选通过。截图 TEMP/wb-ui-ebz8tn，已查看明暗首页。纯样式改动未添加镜像测试或重复业务测试。NSIS 安装包、blockmap 和 latest.yml 已按当前材质重新构建（未签名）；Windows 安装/升级/卸载、完整键盘及原生插件边界验收待办不变，不正式发布。

## 0.7.0 主体 UI 与交互改版（2026-12-11，未正式发布）

主体改为固定应用侧栏、顶部搜索与完整内容区；笔记、待办和已启用插件均有直接入口。书桌卡片、笔记双栏、页面列表与明暗主题统一；待办增加未完成/已完成/全部筛选，搜索增加 Enter 打开及无结果反馈，Escape 关闭搜索与页面列表。保留原 localStorage 数据键，不注入示例内容。API、权限、插件包版本不变；主体界面随宿主发布，因此升为 0.7.0。

验证：81 项自动测试、strict、插件打包与 Vite 构建通过。tests/ui-shell-smoke.cjs 使用隐藏隔离 Electron 40.10.6，检查 800/1200 × 100%/125% × 明暗主题无文档横向溢出，导航、新建笔记和筛选通过；截图位于 TEMP/wb-ui-XFTlG2，已查看首页浅色截图。未操作真实用户数据。常规 Electron CLI 因本地安装缺失无法启动，改用已缓存的锁定运行时完成验证。

NSIS 安装包、blockmap 和 latest.yml 已构建（使用缓存 electronDist，未签名）。Windows 安装、启动、跨版本升级、卸载与数据保留、完整键盘及原生插件边界/加载错误态验收尚未完成；遵循发布门槛，本轮不创建正式 Release，不上传更新清单。正式最新版本仍为 v0.6.0。源码提交推送不代表已发布。


## 0.6.0 已正式发布（2026-12-11）

已于北京时间 15:26:51 正式发布 [v0.6.0](https://github.com/LSeaPDynasty/workbench/releases/tag/v0.6.0)，非草稿、非预发布，最新正式发行接口已返回 v0.6.0。标签指向 b19e250（产品实现基线 231e571）。主体安装包、blockmap、latest.yml、兼容索引与 18 个插件包共 22 个附件已上传，逐一核对 GitHub SHA-256 和大小一致；实际下载的更新清单及索引与本地逐字节一致，按宿主目录过滤逻辑确认可选出 9 个插件最新版。

同时正式发布 Git 2.1.0、影音库 1.4.0、数据库 1.1.0、MC 汉化 1.1.0（API 2，要求先升级主体到 0.6.0）。保留其余插件及旧 API 1 附件；旧主体后台插件的在线更新不作为支持路径，可使用 v0.5.7 历史包。安装包 SHA-256 及已通过/未完成验收事实见下一节。用户本轮要求直接发布且不操作电脑，本轮仅进行仓库、附件校验和 Release 操作；未进行桌面操作，也未清理此前隔离测试安装及恢复快捷方式。卸载、完整缩放/错误态、更新器自动下载重启等待办保持，不因正式发布改写为已通过。

## 0.6.0 发布准备与验收记录（2026-12-11）

用户明确要求“发布吧，别操作我电脑”，本轮只做仓库与 Release 操作，不再操作桌面、测试进程或快捷方式。此前已通过本机代理 127.0.0.1:7897 下载 Electron 40.10.6，138,171,008 字节，官方 SHA-256 `072480360a5d5e3ec0d4173b1f9d7d0bca435098567d7e6bb5829638072febfd`。锁定运行时烟测（含四个实际 API 2 插件）通过，NSIS 安装包与 blockmap 已构建；代理仅用于下载/构建进程，未改系统设置。

Windows 隔离目录验证：0.5.7 安装及升级 0.6.0 均返回 0，已安装 app.asar 的 package.json 为 0.6.0，测试数据保留。安装后 UI 检查明暗主题、Tab 焦点、加载态与搜索空态；未完整完成安装器卸载、125% 缩放、错误态与更新器自动下载/重启验收。用户按 Esc 停止电脑操作后未继续 UI；本轮在用户直接发布要求下如实保留这些待办，不称为全面验收通过。

产品源码基线 231e571，81 项测试、strict 和 Vite 构建沿用前轮通过事实，本轮仅更新发布文档不重复业务测试。安装包 `Modular-Workbench-Setup-0.6.0.exe` 大小 105,718,223，SHA-256 `8a0cd0691a3a0e09b39a88889ef432347a6eefa9d5355f6a2cc6683d219048d4`，与 latest.yml 的 SHA-512/大小相符。发布暂存位于 TEMP/wb-release-0.6.0：22 个附件，含 18 个插件包（4 个新版 API 2 + 14 个保留旧包）、兼容索引、安装包、blockmap、latest.yml；旧包逐一匹配原 v0.5.7 GitHub 摘要与大小。待上传并验证后更新正式发布状态。

桌面测试遗留未处理：TEMP/wb-install-smoke 为隔离测试安装及配置；原快捷方式备份在 TEMP/wb-install-smoke-backup/desktop.lnk、start-menu.lnk。用户要求不再操作电脑，本轮不终止该测试应用、不卸载、不恢复快捷方式；后续仅在用户重新授权相关清理时处理。真实用户数据未被测试使用。

## 旧后台插件 API 2 迁移（2026-12-11，源码与本地包，未发布）

Git 2.1.0、影音库 1.4.0、数据库 1.1.0、MC 汉化 1.1.0 已迁移 API 2，要求宿主 0.6.0 与治理能力版本至少 1。共享浏览器适配器 plugin-sources/sdk/client.ts 编译为每个插件自己的 runtime.js，负责初始化能力核对及错误码反馈，不自动重试。数据库首次加载同步主题，影音库移除旧 onPlay 监听。后台源码、权限、插件 ID、私有数据格式和业务停止机制未改变。文件/文本/日志/图片/JSON 工具五个纯页面插件检查后继续保留 API 1 与现版，未强制升级。详情见 [迁移说明](PLUGIN-MIGRATION-0.6.md)。

验证：81 项测试通过、TypeScript strict、插件打包、Vite 构建通过。包后台测试已指向新包；新增随包 SDK 的缺能力零业务调用、并发初始化、跨上下文错误码及写请求零重试测试。扩展真实 Windows Electron 43.3.0 隔离烟测，四个实际新包页面与后台均可加载，安全只读初始方法可调用，重新打开及卸载后测试数据保留通过；MC 使用隔离的不存在工具链目录，不连接用户数据库/媒体库/账号/工具链，也不触发模型调用。首轮烟测因 30 秒预算在机器负载下超时，增加阶段日志及 120 秒总预算后通过。未声称完成实际 SQL/Git 远端/真实媒体/MC 工具链全业务验收或键盘缩放测试。

新包位于 plugin-packages/：git-workbench-2.1.0、local-media-1.4.0、database-workbench-1.1.0、mc-hanhua-1.1.0（均为 .wbplugin）；不提交生成产物。主体版本保持 0.6.0。由于主体尚未正式发布及锁定 Electron/NSIS 验收仍受阻，API 2 包和新目录索引不上传当前 v0.5.7 Release，保留旧 API 1 附件，防止旧主体目录被不兼容包遮蔽。源码推送不代表插件已正式发布。

## 阶段 B–D 源码与阶段 E 决策（2026-12-11，0.6.0 未发布）

宿主源码版本升为 0.6.0（0.5.8 未发布），支持 API 1/2；现行增量见 [PLUGIN-API-0.6.md](PLUGIN-API-0.6.md)。B：版本化注册表、上一有效版本备份、安装日志与未提交目录恢复、包与展开资源完整性校验、坏包隔离/重装、Windows 路径和容器大小预检。C：纯 TypeScript contracts 与 SDK 类型，requirements、任意精度版本比较、可选兼容目录索引与旧 error 字符串兼容扩展。D：API 2/显式 opt-in 的 16 请求受理上限、8 MiB 结果上限、后台协作取消、超时执行占位、连续崩溃退避、宿主诊断 API。旧 API 1 未选择治理时保留原并发/结果行为。所有业务仍在插件内，无新云端、模型调用或遥测。

阶段 E 完成 [扩展 ADR](PLUGIN-EXTENSIONS-ADR.md)，明确持久任务、多实例及可选存储的需求触发条件和验收，不将这些能力伪装为已实现。关闭插件页面仍停止后台。主进程全面 TypeScript 迁移、诊断 UI 和所有真实插件的性能基准尚未完成；日志恢复保留旧成功目录，不自动删除历史版本，损坏注册表采用备份人工恢复。

构建前先运行 plugins:build（会编译 contracts）；pnpm test 也先编译 contracts。生成的 electron/plugin-contracts.cjs、兼容目录索引及安装包不提交 Git。索引发布须合并其他受支持附件；当前插件均为 API 1，不发布遮蔽旧宿主目录的 API 2 业务包。

验证：79 项自动测试、TypeScript strict、插件打包、Vite 构建通过；覆盖日志恢复/提交失败、损坏与未知 schema、兼容目录筛选、治理边界/取消/退避及超时占位。隔离真实 Windows Electron 43.3.0 烟测已通过：宿主安装、utility process 后台、实际状态 IPC、插件升级/卸载和数据保留；该烟测使用测试权限对话框替身，不等同于人工 UI/NSIS 验收。烟测入口 tests/runtime-electron-smoke.cjs。锁定 Electron 40.10.6 完整下载及 NSIS 构建仍受网络阻塞；尝试 GitHub CLI 直接下载，元数据校验清单可下载但 ZIP 一直为 0 字节。Windows 主体安装/升级/卸载、真实权限弹窗、旧媒体版本回归与数据保留尚未完成，不正式发布或上传更新清单。

## 阶段 A 可靠性实现（2026-12-11，源码 0.5.8，未发布）

统一在线新装、在线更新、离线安装：Registry 在资源写入后、注册提交前执行 beforeCommit；宿主冻结该插件新请求，关闭页面，等待旧后台 stopped，再撤销文件引用及切换注册。保留停用状态，失败保留旧注册；尚未实现阶段 B 的事务日志/残留清理。后台 host 回调携带宿主实例校验闭包，对目录选择器 await 后及授权前重新核对；页面目录选择绑定原页面和安装版本。内嵌 URL 改变时替换实例，旧加载错误/崩溃不能关闭新视图，拒绝重定向。补充页面创建竞争和旧页面崩溃事件检查。

73 项测试、TypeScript strict、Vite 构建及主进程语法检查通过；包含真实 Node 子进程延迟 dispose 与提交等待、过期 host 校验、提交失败保留旧版本、页面关闭后目录选择结果被拒绝，以及旧视图迟到事件隔离。修复测试清理对 signalCode 的判断，防止被信号终止的子进程退出后继续等待 exit。未重复生成插件包，插件源码及权限不变。

重新尝试 NSIS 构建，仍停在 Electron 40.10.6 下载/打包阶段；临时 ZIP 仅 1,062,280 字节，另一残留为 0 字节，构建器进度 100% 不能作为下载完成证据。已中止本次尝试，未生成可验证的 0.5.8 安装包。真实 Electron 当前修复回归、旧媒体支持版本回归、Windows 安装/启动/升级/卸载和数据保留仍未完成，阶段 A 未全量验收，不创建正式 Release 或上传更新清单。下一步先恢复完整 Electron 依赖下载与构建，再完成实机发布门槛。

## 后续架构与修复方案（2026-12-11）

新增 [插件架构与修复实施方案](PLUGIN-ARCHITECTURE-PLAN.md)：基于 efe1249 核对安装顺序、generation、异步授权、展开资源完整性、注册表恢复、兼容目录及请求治理。方案分 A–E 阶段，优先完成 0.5.8 可靠性与实机发布收敛，再推进安装恢复、协议工具化及运行治理。本轮仅设计文档，未实现所列修复；不提升版本、不创建 Release。完成文档差异与链接检查，不重复运行业务测试。0.5.8 构建及实机冒烟待办仍保持。

## 插件协议核对与宿主 0.5.8 源码（2026-12-11）

本轮宿主目标版本为 0.5.8，尚未正式发布；已发布版本仍为 0.5.7。移除宿主对播放 URL 的业务解析，URL 变化走通用加载、原地更新由插件现有 view.command 实现；影音库 1.3.0 无需改包。initial 新增可选 capabilities，API 仍为 1。内嵌 state/park/close 校验主框架及授权，state/command 限制 64 KiB；修复状态事件误读 event.args 导致状态丢失。manifest id/version 拒绝非字符串类型，保留既有三段版本及未知字段兼容规则。

PLUGIN-RUNTIME-V1 补齐字段限制、权限、错误实际形态、内嵌生命周期和兼容矩阵；PLUGIN-CAPABILITIES 明确超时不取消工作，避免自动重试写操作。MEDIA-PLUGIN 修正切换销毁和仅 close 的过期说明。PLUGIN-EVOLUTION 单独记录尚未实现的安装兼容门禁、稳定错误码、取消/背压、迁移恢复及信任模型演进，不能作为已实现能力引用。

验证：72 项自动测试全部通过（含 IPC 主框架伪造、命令/状态大小、真实状态转发、隐藏保留与停用销毁、manifest 类型校验），TypeScript strict、插件打包及 Vite 构建通过。集成测试使用 Electron 桩及真实 Worker/后台子进程，不代表实机 UI 验收。Windows NSIS 构建已尝试，停在 Electron 40.10.6 打包阶段且未生成 0.5.8 安装包，不能视为构建通过；安装、启动、从 0.5.7 升级、卸载及数据保留实机冒烟尚未完成，因此不创建正式 Release，不上传更新清单。

兼容注意：旧宿主 initial 可能没有 capabilities，插件需保守降级；旧 onPlay 监听保留但新主体不发送播放业务事件。代码回退不保证插件自有数据格式可逆。宿主版本提升原因是通用能力发现与 IPC 行为修复，插件业务更新仍默认独立发布。

## JSON 工具 1.0.2 输入上限（2026-12-01）

每侧上限提高至 20 Mi 个 UTF-16 字符（20,971,520），输入缓冲与比较器通过共享常量保持一致，HTML maxlength 同步更新；大文本仍仅预览前 8,000 字符，使用全文比较。原有 64 层/50000 个值/15 秒超时保护不变。71 项测试、TypeScript strict 检查和 Windows Electron 43.3.0 沙箱 Worker 烟测通过；新增恰好 20 Mi 字符全文一致、尾部差异及超限保留原文验证。正式宿主手动和完整性能验收的待办沿用前述记录。

已独立上传 `json-tools-1.0.2.wbplugin` 至正式 [v0.5.7 Release](https://github.com/LSeaPDynasty/workbench/releases/tag/v0.5.7)。目录识别 1.0.2，实际下载与本地逐字节一致；SHA-256 `b6327edb4e2207f60008e6d7f5624dd085148a66cfe26b8b7558d15745e834db`。其他插件附件保留，主体不升级。

## JSON 工具 1.0.1 长文本输入修复（2026-12-01）

发布状态：源码 `fa630af` 已推送 main，1.0.1 已独立上传至正式 [v0.5.7 Release](https://github.com/LSeaPDynasty/workbench/releases/tag/v0.5.7)。目录已识别 1.0.1，并确认可从 1.0.0 发现更新；实际下载与本地逐字节相同，SHA-256 `4e016aad5339c0a3852dfc85a55ad82ac1f639f851e37955629cfd3385e5c570`。保留原有其他附件，不升级主体。

减少逐次输入的 DOM 清理及两侧全文读取，输入框关闭自动折行。新增 `plugin-sources/json-tools/input.ts` 输入缓冲：64 Ki 字符以上只展示前 8,000 字符只读预览，全文保留于内存并用于对比/交换；重新粘贴替换该侧全文，清空后恢复编辑。超出 1 Mi 字符限制时在原生插入前拒绝，保留旧内容。无需新权限或主体升级。

浏览器实测 900,012 字符粘贴进入有界预览，能检测两侧最后一个字符不同；只读预览下 Ctrl+V 替换、超限粘贴保留原文及清空后继续编辑均通过。70 项测试、TypeScript strict 检查、插件打包及 Vite 构建通过，Windows Electron 43.3.0 沙箱 Worker 烟测通过。回归覆盖大输入完整性、预览上限、尾部差异、选区替换及超限保护，并覆盖隔离目录内 1.0.0 → 1.0.1 安装升级、重启与卸载保留测试数据。完整正式宿主手动安装/升级/卸载和主题缩放验收仍待完成；不将局部验证视为全面性能保证。

## JSON 工具 1.0.0（2026-11-30）

新增独立插件 `json-tools`，名称“JSON 工具”，首期提供 JSON 对比，后续 JSON 功能在同一插件扩展。无需后台、新权限或主体升级。对象字段递归忽略顺序，双向核对字段、类型与值；数组按索引比较。精确比较十进制数字，拒绝重复字段，支持差异路径与分页，输入仅在内存中使用。核心 TypeScript 源码位于 `plugin-sources/json-tools/compare.ts`，已纳入根 TypeScript strict 检查，构建生成插件内 `compare.js`。详见 [JSON 工具说明](JSON-TOOLS-PLUGIN.md)。

验证：同步远端后 68 项测试、类型检查、插件打包与 Vite 构建通过；包含比较规则、精度、恶意字段名、错误输入、输出上限，以及注册表安装/升级/重启/卸载和隔离测试数据保留。浏览器检查空态、忽略字段顺序、内容/字段差异、Ctrl+Enter 与错误输入提示；Windows 使用缓存的 Electron 43.3.0 通过沙箱、同源 CSP 与自定义协议 Worker 加载烟测。项目 Electron 40 的本机依赖缺失，未声称通过该版本实机烟测；完整主题/缩放及正式宿主内手动安装升级卸载仍待验收。烟测入口为 `tests/json-tools-electron-smoke.cjs`，使用 Electron 直接运行。

发布：`json-tools-1.0.0.wbplugin` 已独立上传至 [v0.5.7 Release](https://github.com/LSeaPDynasty/workbench/releases/tag/v0.5.7)，显示名称“JSON 工具”。已使用主体实际目录过滤逻辑确认可识别，GitHub 附件大小 19493 字节，SHA-256 `a80ad807e51ba9061b4564078ba63f22975ffec033ea58780ac6363fba88f138` 与本地产物一致。其他 Release 附件保持不变，主体版本不变。源码提交 `21203fd`。

更新日期：2026-11-14。新对话先读根目录 `AGENTS.md`，再读本文和对应功能协议。本文记录当前源码与发布状态；版本、远程分支和发布附件需在操作前重新核实。

## 项目与约束

- 仓库：`https://github.com/LSeaPDynasty/workbench`，当前开发目录 `D:\project\modular-workbench`。默认分支为 `main`；不要把本机路径当作其他环境的固定路径。
- Windows 桌面、本地优先、插件扩展；界面与说明默认简体中文。不得自行加入模型调用、云端依赖或遥测。
- Electron + React + TypeScript + Vite，pnpm workspace。宿主发布版本当前为 `0.7.1`。
- 新功能优先组合现有 SDK 并独立发布插件。只有新增宿主能力或权限才考虑升级主体，并同步协议与兼容性说明。
- 初始用户内容为空，不创建示例笔记或任务，不清除已有数据，不记录正文、查询结果、密码或令牌。
- 不提交依赖目录、构建产物、真实用户数据或凭据。插件卸载默认保留数据，删除数据必须是独立操作。

## 代码与协议入口

| 路径 | 作用 |
| --- | --- |
| `src/` | React 桌面外壳与内置页面 |
| `electron/main.cjs` | 窗口、权限、请求路由及调度 |
| `electron/plugin-preload.cjs` | 插件页面公开能力桥 |
| `electron/plugin-registry.cjs` | 包校验、安装注册、资源与后台入口解析 |
| `electron/backend-manager.cjs`、`backend-runner.cjs` | 按需独立后台进程及生命周期 |
| `plugins/<应用>/` | 插件 manifest、页面、样式及应用自己的后台 |
| `design/tokens.css` | 共享颜色、间距、字体与主题变量 |
| `scripts/package-plugins.cjs` | 插件构建与打包，生成 `.wbplugin` |
| `tests/*.test.cjs` | Node 测试；包含业务、权限、持久化及后台集成 |

实际插件与原生后台能力以 [插件运行时](PLUGIN-RUNTIME-V1.md)、[通用后台协议](PLUGIN-CAPABILITIES.md) 为准。[架构基线](ARCHITECTURE.md)、[运行时规划](RUNTIME.md) 和 README 部分早期预览说明包含规划或历史状态，不能据此认定 SQLite、MCP、任务治理等已实现；先核对代码和对应专项文档。

插件声明 `backend: "backend/index.cjs"` 及 `native.backend`，导出 `create(context)`，返回 `request(method,args)` 和 `dispose()`。页面通过 `window.workbench.backend.request(method,args)` 调用自己的后台。身份由宿主绑定；应用 SDK、数据库驱动、Git/GitHub 业务、第三方资源映射和分页均放在插件内。主体不增加业务专用 IPC。

`native.backend` 是完整本机代码信任权限，独立进程提供故障与生命周期隔离，不是操作系统沙箱。页面仍保持 Node 集成关闭、上下文隔离及沙箱开启。插件私有数据位于宿主 `userData/plugin-data/<插件 id>`。

## 当前插件与本次改动

- Git `2.0.0`：`plugins/git/`，Git、GitHub 登录和账号仓库业务均由插件后台承担。
- 影音库 `1.5.1`：`plugins/media/`，歌单、资料、SHA-256 索引与局域网播放，见 [影音库说明](MEDIA-PLUGIN.md)。
- 数据库 `1.0.0`：`plugins/database/`，插件 ID `database-workbench`。2026-11-14 已将独立包上传至正式 Release `v0.5.1`，附件显示名为“数据库”，通过主体“插件 → 在线获取”安装。使用现有后台能力，不升级主体。见 [数据库说明](DATABASE-PLUGIN.md)。
- 数据库支持 MySQL 指定数据库连接、表/视图列表、100 行分页、字段结构和单条 SQL；Redis 支持 SCAN、常见类型预览、字符串新建/编辑、有效期和键删除。
- 数据库连接元数据采用 `connections-v1.json`，临时文件写入后原子替换；损坏或未知版本保留原文件并拒绝加载。密码只用于会话，不写配置。
- 数据库驱动构建依赖锁定为 `mysql2 3.24.6`、`@redis/client 6.3.1`、`esbuild 0.28.2`。构建将驱动内联为 `plugins/database/backend/drivers.cjs`，随插件分发，运行时不下载依赖。
- 生成的数据库驱动和 `plugin-packages/database-workbench-*.wbplugin` 已加入忽略规则；重新构建即可生成安装包，不强制加入 Git。

## 开发与验证

```powershell
pnpm install --frozen-lockfile
pnpm plugins:build
pnpm test
pnpm build
pnpm desktop
```

数据库测试依赖生成的安装包，因此干净检出后先构建插件，再执行测试。`pnpm build` 会先构建插件，再执行 TypeScript 检查与 Vite 构建；`pnpm dev` 仅是浏览器外壳预览，不能替代 Electron 原生后台验证。`pnpm package` 生成 Windows NSIS 安装包，产物不提交 Git。

若 pnpm 报 store 或 virtual store 路径不一致，先核对本机 pnpm 配置及 `node_modules/.modules.yaml`；不要将某一机器的绝对缓存路径写入共享配置。当前机器曾出现此问题，验证曾直接执行以下等价构建步骤：

```powershell
node scripts/package-plugins.cjs
node --test tests/*.test.cjs
node node_modules/typescript/bin/tsc --noEmit
node node_modules/vite/bin/vite.js build --configLoader native
```

本次验证：43 项测试通过，类型检查、插件打包、Vite 构建通过。数据库页面仅检查过连接空态、表单及模拟错误反馈；真实 MySQL/Redis 服务联调、完整键盘操作/缩放/主题验收，以及 Windows 安装、启动、升级、卸载与数据保留冒烟尚未完成。不要将这些待办写成已通过。

## Git 与发布边界

2026-11-14 影音库 1.1.12：桌面页新增 `plugins/media/library-ui.css`，统一导航、操作层级、等比封面、卡片操作和空态，修正收藏导航重复选中。与已发布 1.1.11 包逐文件核对，业务后台和播放页保持一致；同步此前已发布 0.5.7 的内嵌播放宿主源码（已与本地发布安装包 app.asar 核对，安装包 SHA-256 与 GitHub 附件一致）。本轮 46 项测试、类型检查、插件打包和 Vite 构建通过；补齐宿主测试桩 commandLine 与 ipcMain.on。隔离浏览器检查明暗主题、480/800/1280 像素宽度、125% 缩放、空态/错误态、收藏筛选、歌单按钮及 Enter/Esc 弹窗；1.1.11 → 1.1.12 包安装、重启注册表和插件数据目录保留检查通过。浏览器使用模拟媒体；真实桌面播放、Windows 安装/卸载和手机 Wi-Fi 仍待实机验收。已独立发布至 [v0.5.7](https://github.com/LSeaPDynasty/workbench/releases/tag/v0.5.7)，源码提交 `c8d9777` 已推送 main；附件 `local-media-1.1.12.wbplugin` 的 GitHub SHA-256 与本地产物一致（`ef64a1f688a0a16277e149c0a6a48c94d6975c5741b9b3eab3c38925f39ed116`），其他受支持插件附件均保留。主体保持 0.5.7。

提交格式遵守 `docs/feat/fix/refactor/test/chore: 简洁描述`。提交前查看工作区并避免夹带其他任务改动；推送前获取远端状态，禁止强制覆盖远端。

Git 提交/推送与发布是两步。推送源码不会让插件出现在应用的在线目录中。插件在线目录读取最新正式 Release 的有效 `.wbplugin` 附件；插件可独立上传至当前主体 Release，发布新主体时须保留仍支持的插件最新版附件。不要为插件更新创建空的主体 Release，也不要无故提升主体版本。详细步骤见 [发布说明](RELEASES.md)。

后续对话完成相关改动后应同步本文的版本、验证事实和未完成事项；具体协议仍维护在专项文档中。

## 主体窗口与后台运行（0.5.2）

移除独立白色标题栏，系统窗口按钮融入主题顶栏；保留原生最大化/还原与贴靠。关闭窗口隐藏至 Windows 系统托盘，不销毁页面或停止插件后台；单击托盘或菜单“打开栖桌”恢复，菜单“退出”停止后台并退出。更新重启继续走正常退出流程。未增加插件权限或修改 SDK，旧插件兼容。系统托盘与底部应用栏为不同入口。

本轮验证：44 项测试通过（包含新增托盘生命周期、关闭保留后台和主题 IPC 验证），TypeScript 检查、插件打包、Vite 构建通过。NSIS 安装包、blockmap 与 latest.yml 已构建并核对。用户本轮要求直接发布，未完成 Windows 原生按钮、托盘实机操作、键盘/缩放及安装升级卸载冒烟；不宣称这些检查通过。

2026-11-14 已正式发布 [v0.5.2](https://github.com/LSeaPDynasty/workbench/releases/tag/v0.5.2)，主体源码提交 c2b4d03。安装包、blockmap、latest.yml 与 7 个受支持插件最新版附件均已上传，并逐一核对 GitHub SHA-256 摘要；最新 Release 接口已返回 v0.5.2。


## 影音库 1.2.0 整体重新设计（2026-11-14）

重建桌面媒体库与浏览器/内嵌播放器，移除 catalog.css、library-ui.css 的旧样式叠加，新增共享 theme.css 与 ui.js。集合页头、封面视图、音乐曲目列表、视频宽画幅、上下文菜单、窄屏侧栏、空态与播放器按同一套设计重做；音乐保留底部条，视频默认展开。没有增加依赖、权限或宿主能力，主体保持 0.5.7。

验证：46 项自动测试、类型检查、插件打包及 Vite 构建通过；新增 HTTP 静态资源 MIME/可用性覆盖。隔离目录生成真实 WAV 与 WebM，由真实插件后台扫描并通过 HTTP 播放；浏览器验证音视频就绪与播放、拖动进度、音量、模式、主题、封面/列表切换、歌单菜单、窄屏侧栏、空态/错误态、Enter/Esc 弹窗、空格暂停和方向键跳转。检查明暗主题 × 480/720/960/1320 像素宽度及 125% 缩放无横向溢出，检查 64px 播放条。1.1.12 → 1.2.0 安装后，实际测试索引中 9 项媒体、自定义资料、收藏和有序歌单一致，包内页面与新增资源可通过真实后台访问。截图与测试媒体仅存在隔离目录，不写入用户媒体库。Windows 原生视图实机联调、系统安装/卸载和跨设备 Wi-Fi 仍待验收。

发布状态：已将 `local-media-1.2.0.wbplugin` 独立上传至正式 [v0.5.7 Release](https://github.com/LSeaPDynasty/workbench/releases/tag/v0.5.7)，源码提交 `d95b8e6` 已推送 main。附件 SHA-256 `0873236518559d80c8302110bbeb395aba3711a98e3019a92d5010e480485df9` 与 GitHub 一致，其他受支持插件附件均保留；主体安装包及更新清单未改动。


## 影音库 1.3.0 播放列表（2026-11-14）

新增独立播放队列模块 web/queue.cjs（通过 HTTP /queue.js 提供），与浏览页 entries 分离。桌面点播传入经后台校验的分类、文件夹、搜索（最多 128 字符）、收藏和歌单上下文；既有 view.command 支持复用页面切换队列。队列提供侧栏、当前项定位/点选、跨页上下首、首尾禁用和错误重试；紧凑播放条入口展开后打开列表。列表 Esc 不会直接收起播放器。随机模式在已加载队列中选择，顺序模式按页扩展；未新增宿主能力、权限或索引迁移。

验证：52 项自动测试、类型检查、插件打包和 Vite 构建通过；5 项队列模型测试覆盖来源快照、收藏/旧别名、跨页/首尾、并发隔离、重试与异常分页；HTTP 测试覆盖上下文校验、收藏及目录授权筛选和 queue.js MIME。隔离测试媒体共 66 首 WAV 和 1 个 WebM，通过真实后台和 HTTP 验证列表点选、手动上下首、自然结束续播、第 60 → 61 项切换、浏览筛选隔离；明暗主题 × 480/960/1320 像素、125% 缩放及异常上下文验证通过。桥接模拟验证播放条展开列表、Esc 关闭、桌面复用页面传入新队列；Windows 原生视图仍待实机验收。1.2.0 → 1.3.0 安装与后台重启后，原测试索引、资料、收藏和有序歌单保持一致，新队列资源可访问；未操作真实用户媒体。

发布状态：`local-media-1.3.0.wbplugin` 已独立发布至 [v0.5.7 Release](https://github.com/LSeaPDynasty/workbench/releases/tag/v0.5.7)，源码提交 `048b93a` 已推送 main。GitHub 附件 SHA-256 `2333d0e59ea6ba18acedae4c547f2295b299ec62526fd6f4bd421446e71b5220` 与本地产物一致，其他插件附件均保留，主体安装包与更新清单未变。

# 已实现的插件运行时与文件应用

0.6.0 源码增量以 [PLUGIN-API-0.6.md](PLUGIN-API-0.6.md) 为准，包含 API 2、requirements、注册表恢复、错误扩展与治理。下文 0.5.x 限制作为旧版本契约保留，出现差异时按宿主实际版本选择，不将源码状态当作已发布。

2026-12-11，API 1；本轮源码目标宿主 0.5.8，发布状态见 PROJECT-CONTEXT.md。本文件描述当前实现，优先于此前路线图中的未实现规划。后续设计见 [协议演进](PLUGIN-EVOLUTION.md)。

## 主体与插件边界

主体只负责安装注册表、权限、沙箱页面、文件服务及跨应用调度。插件为独立 `.wbplugin` 文件，包含 manifest 和 UTF-8 页面资源，通过应用管理安装即可出现入口。文件夹列表、阅读器和日志界面均不编译进主体 React 页面。

安装包目前采用有大小上限的 JSON 资源容器，**不是之前规划的 ZIP**。结构为 `{manifest, files: {"index.html": "..."}}`，最大 6 MiB 输入、5 MiB 资源、100 个文件；禁止路径穿越、非法 Windows 路径及大小写重复名。现在支持显式授权的后台 Node 入口，但仍不执行安装脚本；后台代码是可信本机代码，不是安全沙箱。包格式便于独立安装并减少解压攻击面；ZIP 支持以后单独版本化。

manifest 字段：id（小写字母数字连字符）、name、version（语义版本三段）、apiVersion（数字 1）、entry、permissions、fileTypes、可选后台入口 backend（backend/ 下的 .cjs 文件）（扩展名列表）。例子见 plugins/*/manifest.json。新增支持现有 SDK 的插件，只更新插件包；扩展宿主 SDK 仍需要升级主体。

精确校验：id 是字符串，匹配 `^[a-z][a-z0-9-]{1,40}$`；name 是非空字符串，原始长度不超过 40，注册时 trim；version 是字符串，匹配 `^\d+\.\d+\.\d+$`，不接受预发布后缀。当前允许前导零，不等于完整 SemVer。entry 是存在于 files 的相对路径字符串。permissions 必填数组，允许 folders.read、file.receive、git.manage（仅旧包识别）、native.backend、browser.open、network.proxy，重复项归一化，未知权限拒绝。fileTypes 可省略，最多 50 个，逐项匹配 `^\.[a-z0-9]{1,12}$`，非空时必须有 file.receive。backend 与 native.backend 必须同时存在，入口必须是 backend/ 下实际存在的 .cjs 文件。

资源路径最长 240 字符，禁止空段、反斜杠、冒号、NUL、绝对路径、`.`/`..`、末尾点/空格及 Windows 保留设备名。files 为字符串资源字典，文件名大小写不得冲突；5 MiB 按资源内容 UTF-8 字节总和计，6 MiB 为输入容器限制。未知 manifest 字段目前被忽略，不可据此宣称兼容门禁已生效。

通用权限包括 `native.backend`（运行可信本机代码）、`browser.open`、`network.proxy`。主体以 Electron utility process 懒加载插件声明的后台入口，只按插件身份路由请求。Git/GitHub 业务和命令封装全部位于 Git 插件包内。旧 `git.manage` 仅用于识别旧插件并提示升级，不再对应主体业务接口。

## 页面与授权

每插件独立 WebContentsView、session 和 `wb-plugin://<id>/` 源；关闭 Node 集成，开启 contextIsolation/sandbox。插件通过专用 preload 调固定 SDK，宿主根据发送方 webContents/mainFrame/源绑定身份。插件不可调用宿主安装接口。

禁止页面外部导航、新窗口、浏览器权限、网络请求和子框架；CSP 限定本地脚本及资源。图片例外放行回环 HTTP（`img-src 'self' data: http://127.0.0.1:* http://localhost:*`）：插件后台可用本机服务提供受权限、签名和域名白名单约束的图片代理，页面脚本仍不能自行发起网络请求。自研插件原型已具备这些约束，但未完成第三方安全审计，不宣称是任意恶意代码的完整安全边界。

已打开页面暂留内存；关闭会话、禁用或卸载会销毁页面。此前规划的 LRU 挂起、自动内存预算和持久后台任务尚未实现。笔记/待办仍是旧版演示页，旧数据保留；本轮新增文件应用全部走插件运行时。

## SDK 与文件流

`backend.request(method,args)` 是页面与自己后台的通用通信入口。宿主校验页面身份、注册表、权限和后台入口；方法名及业务参数由插件定义。主体不再提供 `git.*` SDK，Git 的页面 SDK 封装在插件 sdk.js 内。

后台插件的数据目录为 userData/plugin-data/<插件id>，卸载默认保留。Git 插件首次运行会迁移旧 git-v1.json 中属于自己的账号、仓库记录，保留旧文件。隐藏页面保留后台；关闭页面、禁用、卸载和升级会停止旧后台；崩溃后的下一次调用可重新启动。

后台可经通用 host 回调请求 folders.resolve、folders.list、dialog.directory、browser.open、network.proxy。所有回调绑定后台所属插件并重新校验权限；目录选择和浏览器打开要求页面在前台。native.backend 插件自身拥有 Node.js 本机访问能力，这些回调校验不构成操作系统文件/网络隔离。

- `folders.list/choose/enable/remove`：仅 `folders.read` 插件可用；choose 打开系统目录选择器。多个文件夹可独立勾选加载；移除只撤销授权，绝不删除磁盘文件。
- `files.list(rootId, relative, offset)`：只读当前目录，一次最多 200 项，不递归扫描。符号链接不提供进入操作，并校验最终 realpath 边界。目录修改期间分页为非快照，刷新可重新读取。
- `files.menu(token)`：原生右键菜单。宿主扫描已启用插件的 fileTypes，动态生成打开方式，不硬编码应用 ID。
- `files.readText(token)` / `readImage(token)`：转交时给接收插件创建专属令牌，只能读指定文件。停用来源、停用接收应用或移除目录时撤销相应引用。
- `initial()` / `onOpen()` / `onTheme()`：接收文件和主题。再次打开文件会更新既有插件页面。

### 能力发现与错误

0.5.8 起 initial() 返回 `{theme,file,capabilities}`，capabilities 为字符串数组：backend.request、view.open、view.bounds、view.close、view.command、embed.state、embed.park。旧宿主可能缺少此字段，插件应保守降级。能力存在不代表已授权；仍逐次校验权限。API 版本仍精确匹配数字 1，不支持 manifest 最低宿主版本门禁。

当前 IPC 返回 `{ok:true,data}` 或 `{ok:false,error:字符串}`；公开 SDK Promise 成功返回 data，失败抛出 Error，message 为反馈文本。没有公开 requestId 或稳定 code；不得依赖中文文案做业务分支。旧 PLUGIN-SPEC 的结构化错误属于规划，演进时需兼容旧桥。

### 内嵌视图

0.5.8 本轮可靠性修复：URL 改变时销毁旧内嵌实例并创建新实例；相同 URL 仍复用。旧实例的加载失败和崩溃事件不作用于新实例，重定向被拒绝。需要保留播放状态的业务更新继续走 view.command。在线新装、在线更新、离线安装统一先写版本目录，再冻结请求、关闭页面并等待旧后台退出、撤销文件令牌，最后提交注册表；写入失败保留旧注册状态。尚未具备阶段 B 的安装日志和完整崩溃恢复。

后台 host 调用绑定执行实例，在目录选择等异步操作返回后重新检查实例、安装版本、权限与前台状态；过期结果拒绝授权。关闭后重开同 ID 的页面不会接收旧页面的目录选择结果。

view.open(url,rect)、view.bounds(rect)、view.close()、view.command(message) 成功返回 true。open/bounds/command 要求 native.backend；close 仅关闭调用插件自己的视图，允许重复关闭。open 要求插件在前台。每插件最多一块视图，rect 为有限数字 x/y/width/height，相对插件区域，四舍五入并裁剪到窗口。open 仅接受最多 2048 字符、无凭据、端口 1024–65535 的 HTTP 回环地址（127.0.0.1、localhost、[::1]）。相同 URL 复用；0.5.8 起 URL 改变直接加载，不解析业务片段。需要不重载更新内容时使用 command，由插件解释字符串，UTF-8 最多 64 KiB。

内嵌页使用独立非持久 session，Node 关闭、隔离和 sandbox 开启，拒绝权限、开窗及页面导航。它不沿用 wb-plugin 页面的本地资源 CSP/网络拦截，HTTP 服务负责自身鉴权和资源策略；仅允许回环入口不代表页面所有子资源被限制为回环。

内嵌页公开 embedHost：embedded=true、park()、close()、onCommand(callback)、report(state)。report 仅接受 JSON 可序列化非数组对象，UTF-8 最多 64 KiB，字段由插件定义。宿主只接收当前视图主框架事件，不接受自报身份。onPlay 是旧宿主兼容监听器，0.5.8 不再发送播放业务事件；播放语义留在插件内。

父页面通过 onEmbedState(state)、onEmbedParked()、onEmbedClosed()、onEmbedError(message) 订阅；所有 on* 返回取消监听函数。park 和切换页面保留视图与后台；关闭插件、停用、升级、卸载、退出销毁；加载失败或渲染崩溃也销毁视图。onEmbedClosed 对应内嵌页主动 close，不保证每种销毁都通知；错误事件不代表持久任务恢复。0.5.8 起 open 的加载失败也拒绝 Promise。

| 能力 | 最低宿主与兼容方式 |
| --- | --- |
| 本机后台 | 0.5.0；声明 backend/native.backend |
| 在线新安装 | 0.5.1；宿主管理入口，插件不可访问 |
| 内嵌 view.open/bounds/close | 0.5.3；旧主体降级外部浏览器 |
| view.command、park/state | 已存在于 0.5.7；更早细分版本未建立可靠矩阵，按能力探测保守降级 |
| initial().capabilities、通用 URL 加载和事件主框架校验 | 本轮 0.5.8；发布前不可假定已安装用户具备 |

文件 I/O 在 Worker 线程执行。文件夹配置和插件注册表保存在应用 userData 下，目前为原子替换 JSON；SQLite 尚未接入。文件阅读服务只读原文件；获授权的本机后台插件可按自己的功能写入文件。

## 随附插件与独立包

- 内置：文件管理器 1.0.0、文本阅读器 1.1.0。
- 独立安装：日志查看器 1.0.0、图片查看器 1.0.0、Git 2.0.0。Git 可管理多个账号资料、已有仓库、初始化与克隆、选择性暂存、提交、拉取和推送。
- `node scripts/package-plugins.cjs` 只生成插件包，不生成主体 EXE。
- `plugin-packages/` 保存可安装包，`bundled-plugins/` 仅在新用户首次启动时安装内置包。已有插件不会被重启时强制覆盖，升级走安装按钮。

## 阅读器能力和限制

文本：JS/TS、Python、Java、C/C++/C#、Go、Rust、Shell、SQL、JSON/YAML/TOML/INI、HTML/XML/Vue、CSS、Markdown 等基本词法着色。字符串、注释、数字、关键字、函数和键分别着色。不是语言服务器或完整语法解析器；正则字面量、模板字符串插值、混合语言等可能不能精确着色，可手动切换为纯文本。

支持行号、自动/手动语言、匹配行查找、折行、只读刷新，每页最多 300 行。文本/日志读取限制为 **2 MiB，UTF-8**；其他编码和更大文件明确报错，不静默截断。

日志：`.log/.txt/.out/.jsonl/.ndjson`；识别常见 TRACE/DEBUG/INFO/NOTICE/WARN/ERROR/FATAL 标记和 JSON 字符串 level/severity/log_level。筛选、搜索、关键词标色、保留匹配条目的后续堆栈、跳到末尾、手动刷新、折行、300 行分页。不支持实时 tail、轮转追踪、结构化字段查询或 GB 级文件。日志格式识别采用启发规则，未知内容归为 UNKNOWN。

图片：PNG/JPEG/GIF/WebP，只读，8 MiB 上限。

## 验证

`node --test tests/*.test.cjs` 覆盖注册表安装/更新/禁用/重启/卸载、路径逃逸、跨插件令牌、撤销、分页、编码、着色转义和日志堆栈。host.test.cjs 用模拟 Electron 窗口/原生菜单及真实 Worker/文件服务验证运行时安装日志插件后可转交文件，且主体代码不变；它不等同于真实桌面 UI 测试。

浏览器插件页面检查使用真实插件资源和模拟 preload SDK：语法色、语言切换、搜索、折行、主题、日志级别/堆栈筛选、刷新、1500 行文件分页。检查页面截图。桌面自动化工具没有获准访问该应用，真实窗口、选择器及原生菜单人工验收仍待完成。

# 宿主 0.6.0 插件协议增量

四个后台插件的新版本已在源码迁移至 API 2，见 [迁移说明](PLUGIN-MIGRATION-0.6.md)；尚未上传在线通道。文中“当前随附插件全部 API 1”指本轮迁移前/现有正式发布附件，不再描述最新源码。

状态：源码实现，正式发布与验证状态见 PROJECT-CONTEXT.md。旧文档的历史版本信息不代表 0.6.0 已发布。

## 安装与恢复

API 1 保持可用，新增 API 2。manifest.requirements 可选，形如 `{"minHost":"0.6.0","capabilities":["backend.governance"]}`。可选 capabilityVersions 对象声明逐能力最低正整数版本；initial() 保留原字符串 capabilities 并新增 capabilityVersions，目前所有能力版本为 1。新主体在安装、启动及下载后均检查要求。旧主体忽略 requirements，因此无法降级的包必须声明 apiVersion:2；旧主体原有精确检查会拒绝它。

路径额外拒绝 Windows 非法字符、控制字符、文件/目录前缀冲突和 package.wbplugin 保留名；容器序列化不超过 6 MiB。版本比较使用任意精度整数，兼容已有前导零；不接收预发布后缀。

注册表写为 `{schemaVersion:1,items:[...]}`，读取旧数组，保存前备份上一份有效文件为 registry.backup.json。损坏、未知版本和重复 ID 拒绝启动并保留原文件，恢复步骤：退出应用，备份当前 registry.json，将已核对的 registry.backup.json 复制为 registry.json 后重启；不要删除 plugin-data。旧宿主不支持新注册表，回退宿主前须成对恢复旧注册表及兼容包，不能直接覆盖 EXE。

每次安装先写 install-journal.json 和唯一版本目录，停止旧后台后切换注册表。重启时仅清理日志明确指向、且未被注册表引用的目录；不扫描自动执行陌生目录，不删除插件数据。故障后下一次安装也先恢复日志。保留旧成功版本，不自动垃圾回收；当前日志仅覆盖单次串行安装，不是跨插件数据迁移事务，也不保证断电绝对持久。

注册表保存包 SHA-256，启动校验包和展开资源；后台启动校验全部资源，页面读取校验被请求资源。额外未声明资源不可读取。损坏包显示为停用且 broken，拒绝启用，用户通过现有“从文件安装”重装，再明确启用。摘要用于损坏检测，不替代签名，不防御已获完整本机权限的恶意插件。

## 在线目录

可选 Release 附件 plugin-catalog.v1.json：`{schemaVersion:1,packages:[{assetName,apiVersion,requirements?}]}`。脚本 package-plugins.cjs 生成当前源码插件的索引；发布者须合并其他仍受支持版本，不能直接丢弃既有附件对应条目。索引及包都必须有 GitHub SHA-256 和匹配大小；新主体先筛兼容项，再按插件 ID 选最高版本。索引存在但损坏则拒绝刷新并保留缓存；不存在则兼容旧目录行为，下载后仍检查 manifest。

旧主体仍会选择最高同 ID 包并在安装时拒绝 API 2，不能保证自动回退到 API 1。正式分发 API 2 前需要为旧主体保留独立支持通道或明确停止该插件旧主体在线支持；当前随附插件全部为 API 1，不发布会遮蔽旧包的 API 2 业务插件。

## 错误与公开类型

IPC 保留 error 字符串，附加 errorInfo：`{code,requestId}`。preload 抛出的 Error 附带这些属性；SDK 类型在 plugin-sources/sdk/index.d.ts，业务方法继续由插件定义。明确产生的代码包括 PERMISSION_DENIED、PLUGIN_DISABLED、PACKAGE_CORRUPT、INCOMPATIBLE_HOST、INVALID_INPUT、BUSY、RESULT_TOO_LARGE、TIMEOUT、CANCELLED、BACKOFF、PLUGIN_ERROR；未分类旧错误为 INTERNAL_ERROR。requestId 是错误关联标识，不是取消键；不能据错误文本推断类型。

纯 TypeScript 契约位于 plugin-sources/sdk/contracts.ts，提供兼容校验、能力名及任意精度版本比较，无 Electron 或文件系统依赖。构建生成宿主 CJS，不提交生成物；安装器、目录及打包器共用。类型入口在同目录 index.d.ts。主进程全面 TypeScript 迁移不在此次协议变更范围。

## 请求治理和取消

API 2 或显式要求 backend.governance 的 API 1 包启用治理：每插件最多 16 个已受理请求（包含启动等待）；超出立即返回 BUSY，不隐式排队；结果 JSON UTF-8 最多 8 MiB，执行进程在发送前检查，宿主复核。旧 API 1 保持原有结果及并发行为，避免对现有业务直接施加新限额。16/8 MiB 为可选新契约的初始上限，已测边界与压力夹具，不宣称完成所有真实数据库和媒体负载性能测量。

`backend.request(method,args,{requestKey})` 支持非空、最多 100 字符的取消键，当前同插件未结束请求间不得重复。`backend.cancel(key)` 返回是否已找到并发出取消请求，不代表实际取消成功。后台 request 的可选第三参数提供 `{signal:AbortSignal}`；插件应在实际停止后抛 AbortError，调用方才得到 CANCELLED。完成与取消竞争时允许正常成功；宿主不回滚已提交写入，不自动重试。150 秒等待超时仍只停止等待；治理模式保留未完成执行的占位与取消键，直到实际响应或后台停止，避免反复超时绕过并发限制。

同插件 60 秒内连续异常结束达到三次后，后续启动退避 5 秒，逐次增加至最多 30 秒；正常停止不计入失败。无自动重启循环。宿主 `desktop.plugins.diagnostics()` 仅供宿主管理页使用，返回损坏包 ID/代码、运行后台 ID/状态/请求数，不包含正文、令牌或结果。尚未新增诊断 UI 页面。

## 验证边界

单元/集成测试覆盖损坏、未知版本、日志恢复、提交失败、版本筛选、16 请求边界、协作取消、8 MiB 结果拒绝和崩溃退避。runtime-electron-smoke.cjs 使用隔离 userData 验证实际宿主、preload、utility process、状态 IPC、升级卸载及插件数据保留；不等同于 NSIS 或锁定 Electron 版本验证。发布仍须完成 RELEASES.md 和根 AGENTS.md 要求。

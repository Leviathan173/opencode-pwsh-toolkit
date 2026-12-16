# Changelog

## 2026-12-16 清单热更新与完整输出托管文件

- 命令清单 `.opencode/pwsh-commands.json` 支持热更新：`fs.watchFile` 轮询 mtime/size/ctime，变化后串行重新加载并替换 `ctx.tool.transform` 注册；支持从无到有创建、修改、删除命令，插件卸载时停止监听并释放注册。
- 输出被 `maxOutputBytes` / `maxOutputLines` 截断时，把完整输出写入托管目录（默认 `~/.local/share/opencode/tool-output/pwsh/`，可用 `managedOutputDir` 配置），返回内容附加保存路径，`metadata.managedOutputPath` 同步给出路径；未截断不落盘。
- 新增插件选项 `managedOutputDir`、`maxCaptureBytes`（默认 20 MiB）。
- 测试增至 34 个，覆盖热更新（新建/修改/删除）、原始脚本与结构化命令的托管文件、未截断不落盘。
- 真实 OpenCode 会话验证：清单新增/删除工具实时出现在 Code Mode 目录；`process_list` 大输出被截断并生成 52 KB 完整托管文件。

## 2026-12-16 初版：结构化 PowerShell 执行器插件

- 新建 OpenCode V2 插件 `opencode-pwsh-toolkit`，通过 `@opencode/plugin` 的 `Plugin.define` 注册 `pwsh` 命名空间。
- 实现 `pwsh_run` 原始脚本执行器，以及 9 条内置结构化命令：`process_list`、`service_status`、`port_listen`、`eventlog_recent`、`disk_usage`、`dns_resolve`、`tcp_test`、`service_restart`、`process_stop`。
- 实现固定运行脚本 `pwsh/runner.ps1`：UTF-8 字节流读写、标准输入 JSON、参数白名单与 splatting 绑定、结果写入临时文件、退出码回传。
- 实现命令清单加载与校验、JSON Schema 生成、参数类型/枚举/范围校验。
- 实现权限分级：内置只读命令默认放行（`allowRead` 可关闭）、写/危险操作与自定义清单命令走 `ctx.permission.assert`（action `pwsh`）、越出项目目录走 `external_directory`。
- 实现超时与 AbortSignal 取消，Windows 下用 `taskkill /T /F` 清理进程树；输出按行数和字节数安全截断。
- `runner.ps1` 序列化前把输出对象清洗为简单 JSON（枚举转字符串、时间转 ISO 8601、跳过 `PS*`/`Cim*`/深层复杂对象），修复直接对 `FileInfo`、`Get-NetTCPConnection` 结果 `ConvertTo-Json` 卡死或输出臃肿的问题。
- 新增 29 个单元/集成测试，`npx tsc --noEmit` 通过。
- 接入本机全局配置 `~/.config/opencode/opencode.json` 的 `plugins`，在真实会话中验证只读命令、权限拒绝/放行与 `pwsh_run`。

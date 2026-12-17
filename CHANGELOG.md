# Changelog

## 2026-12-17 清除 ANSI 色码、首尾截断并下调默认输出上限

- 输出中的终端 ANSI 颜色/控制序列统一清除：`pwsh/runner.ps1` 设置 `$PSStyle.OutputRendering = 'PlainText'`，结构化结果里的字符串经 `Remove-Ansi` 清洗；`src/text.ts` 新增 `stripAnsi`，`pwsh_run` / `pwsh_exec` 及错误信息在 `executor.ts` 格式化前清洗。
- 截断策略从“只保留开头”改为“保留开头约 60% + 结尾约 40%，中间以 `...` 标记”；截断说明本身也计入 `maxOutputBytes` / `maxOutputLines` 上限，尾部错误不再直接被截掉。
- 默认 `maxOutputBytes` 从 `51200` 调到 `20480`（单个截断结果从约 5 万字符 / 1.4 万 token 降到约 2 万字符 / 5.7 千 token），仍可用插件选项覆盖。
- `timeoutMs` 校验失败（`validateCommandInput` / `validateRunInput` / `validateExecInput` / `validatePipelineInput`）新增提示：显示收到的值、单次最长秒数，并提示长任务拆分或在插件 options 中调大 `maxTimeoutMs`（此前 Agent 传 `900000` 只得到“1000-600000”的笼统报错）。
- README 同步截断与 ANSI 清洗说明、默认值表；测试增至 62 个（ANSI 清洗、首尾截断、字节安全、timeoutMs 报错提示）。

## 2026-12-16 降低返回内容体积与 token 开销

- `pwsh_pipeline` 不带 `select` 时改为按 PowerShell 默认显示字段返回（FileInfo 为 `LastWriteTime,Length,Name`），并在 `metadata.defaultSelect` 记录实际字段；实测 20 个文件从 36,912 字符降到 812 字符（原先比默认表格大 44 倍，现在与表格持平）。
- `ConvertTo-SimpleValue` 跳过 `VersionInfo`、`Directory`、`Parent`、`ResolvedTarget`、`LinkTarget`、`ModeWithoutHardLink` 及 `*Utc` 重复时间字段，嵌套深度上限从 3 降到 2，避免整棵对象树进入模型上下文。
- 日期时间统一输出 `yyyy-MM-dd HH:mm:ss`（原为带 7 位小数和时区的 ISO 8601），`process_list`、`eventlog_recent` 预设同步改用该格式。
- 压缩工具描述与参数说明：12 个工具定义从 8,947 字符降到 7,857 字符（约 −12%），参数含义不变。
- README 新增「输出大小与 token 开销」一节，写明 `content` 与 `metadata` 的区别、各工具相对原始 PowerShell 输出的实测差异、清洗规则和截断策略。
- 测试增至 58 个（新增默认字段精简、`select '*'` 噪声过滤、`metadata.defaultSelect` 三条）。

## 2026-12-16 试运行使用约定与 issue.md 问题记录

- 全局 `~/.config/opencode/AGENTS.md` 追加「Windows PowerShell 插件优先使用与试运行反馈」：Windows 下 PowerShell 操作优先用 `pwsh_*` 工具（预设 / `pwsh_pipeline` / `pwsh_exec` / `pwsh_run`），每次使用同时作为功能测试，发现插件问题追加到 `D:\workspace\myspace\opencode-pwsh-toolkit\issue.md`。
- 新增仓库根目录 `issue.md`：问题收集箱与追加模板（时间、会话/Agent、工具名、输入/命令、实际现象、期望行为；敏感信息脱敏）。
- 项目 `AGENTS.md`、`README.md` 同步试运行问题记录约定。

## 2026-12-16 新增调试日志（有上限 + 报错单独保留）

- 插件新增 `log`、`logDir`、`logMaxBytes`、`logMaxFiles` 选项；开启后无论哪个 Agent/项目调用任何插件工具，都记录 `ts/status/tool/sessionID/agent/messageID/callID/input/command/output/metadata/error/durationMs`。
- 日志分流：成功调用写入 `pwsh-toolkit.log`，按 `logMaxBytes`（默认 5 MB）轮转、保留 `logMaxFiles`（默认 2）个历史备份，总量默认不超过约 15 MB；报错调用（校验失败、权限被拒、命令失败、异常）写入 `pwsh-toolkit-errors.jsonl`，只追加不自动清理，直到手动删除。
- 用 `ToolLogger` 实现同步追加与轮转；`index.ts` 用统一包装记录成功/失败调用，失败（包括 permission.assert 抛出）向上抛出的同时记录。
- 本机全局配置开启 `log: true`，`logDir` 设为 `D:/opencode-pwsh-toolkit/logs`，`managedOutputDir` 设为 `D:/opencode-pwsh-toolkit/tool-output`（避免写 C 盘）；实测读写成功/报错日志文件正确。
- 测试增至 55 个（新增日志写入、成功日志轮转上限、错误日志不轮转、`maxFiles=0`、插件调用日志集成）。

## 2026-12-16 通用能力：管道、外部程序/NPM 工具与引擎修复

- 新增 `pwsh_pipeline`：`cmdlet` + `params`（splatting）→ 可选 `where`（eq/ne/gt/ge/lt/le/like/notlike/match/notmatch/contains/in，支持点号嵌套属性）→ `sort` → `select` → `limit`，返回简单 JSON；不限制 cmdlet 种类，走 `pwsh` 权限资源 `pipeline`。
- 新增 `pwsh_exec`：执行任意外部程序/CLI（node、npm、npx、tsc、git、自定义 exe/cmd/ps1），`args` 按独立 argv 传递，不需要 shell 引号转义；支持临时 `env`；权限资源 `exec`。
- 清单新增 `kind: "executable"`：`program` + `args`（字符串/`{param}`/`{param,prefix}`/boolean `{param,flag}`）+ `env`，经 PowerShell 调用外部程序，输出文本与退出码，复用权限/超时/取消/托管输出。
- 修复 Bun 运行时下 `pwsh` 探测失败静默回退 Windows PowerShell 5.1 的问题：用 `where.exe` 和常见路径补全，并把 WindowsApps 别名路径规范为正斜杠；`executable` 在 PowerShell 7 下启用 `PSNativeCommandArgumentPassing = 'Standard'`，引号、`$`、分号、中文、emoji 原样传给程序。
- 新增 `pwsh_run` 递归函数与 `$env:` 环境变量同调用内生效、跨调用不泄漏测试；测试增至 51 个；`npm test` 使用 `--timeout 60000`。
- 开放任务实测（`playground/OPEN_TASK.md`，不点名任何工具）：子代理 6/6 数据点都选用对应的 `pwsh_*` 结构化工具，生成完整中文健康检查报告。

## 2026-12-16 新增 Playground 实战评测

- 新增 `playground/`：给子代理的评测任务书 `TASK.md`、输入用例 `cases.json`、判分预期 `expected.json`、判分脚本 `grade.ts`、临时配置模板、审计插件与特殊文件名 fixtures。
- 覆盖 22 个用例：7 个特殊字符 `echo_text`（中文、单双引号、反引号、`$`、`${env:...}`、`$(...)`、分号、管道、`& > <`、反斜杠、emoji、换行/制表符、注入样式字面量）、1 个拼接调用、6 个特殊文件名读取（中文、空格、单引号、方括号、`$`、`#`、`&`、全角标点）、4 个 `pwsh_run` 原始脚本（变量拼接、按单引号筛选文件、单引号 here-string 原样输出、非零退出码）、4 个自然语言工具选择。
- `setup.ps1` 临时启用审计插件记录真实工具调用（工具名/输入/结果/会话/agent）；`teardown.ps1` 清理临时 `.opencode/`；`.opencode/`、`playground/out/`、`playground/audit.jsonl` 加入 `.gitignore`。
- 首次子代理实测（session `ses_d82e98b7effeWT1o8vcJoGfldq`）：22/22 通过，子代理全部使用 `pwsh_echo_text` / `pwsh_read_text` / `pwsh_run` / 对应结构化工具，未回退内置 shell 完成用例（仅用一次 shell 的 `node -e` 校验 report.json）。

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

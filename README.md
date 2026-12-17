# opencode-pwsh-toolkit

OpenCode V2 的结构化 PowerShell 执行器插件：把常用 Windows 运维命令封装成带类型参数的工具，同时提供一个受控的原始脚本兜底工具 `pwsh_run`。

## 环境要求

- OpenCode V2（已在 `opencode 2.5.1` 实测）
- PowerShell 7（`pwsh`）优先；找不到时在 Windows 上降级到 Windows PowerShell 5.1，并在元数据中体现实际引擎
- 内置预设命令面向 Windows（`Get-Service`、`Get-NetTCPConnection`、`Get-WinEvent` 等）；`pwsh_run` 在有 `pwsh` 的平台上均可运行

## 安装

在全局 `~/.config/opencode/opencode.json`（或项目级 `opencode.jsonc`）的 `plugins` 里加本地路径：

```jsonc
{
  "plugins": [
    {
      "package": "D:/workspace/myspace/opencode-pwsh-toolkit",
      "options": {
        "allowRead": true
      }
    }
  ],
}
```

保存后 OpenCode 会热重载插件。验证：

```powershell
opencode plugin list
```

应看到 `pwsh-toolkit`。插件在工具目录中注册 `pwsh` 命名空间（Code Mode 里调用形式为 `tools.pwsh.<命令>`，直接工具名为 `pwsh_<命令>`）。

## 内置工具

| 工具 | 风险 | 说明 |
|---|---|---|
| `pwsh_run` | 危险（默认询问） | 执行任意 PowerShell 脚本（函数/递归、变量、`$env:` 环境变量、任意管道、.NET），返回 stdout / stderr / 退出码；权限资源 `run` |
| `pwsh_pipeline` | 危险（默认询问） | 用任意 cmdlet 构造结构化管道：`cmdlet` + `params`（splatting）→ `where` 过滤 → `sort` → `select` → `limit`，返回简单 JSON；权限资源 `pipeline` |
| `pwsh_exec` | 危险（默认询问） | 执行任意外部程序 / NPM 工具（`node`、`npm`、`npx`、`tsc`、`git`、自定义 exe/cmd/ps1 等），`args` 按独立 argv 传递，不需要 shell 转义；支持临时 `env`；权限资源 `exec` |
| `pwsh_process_list` | 只读 | 列出进程（Id、进程名、CPU、内存 MB、启动时间） |
| `pwsh_service_status` | 只读 | 查询服务状态 |
| `pwsh_port_listen` | 只读 | 列出 Listen 状态的 TCP 端口与占用进程 |
| `pwsh_eventlog_recent` | 只读 | 读取最近事件日志 |
| `pwsh_disk_usage` | 只读 | 文件系统盘符容量与使用率 |
| `pwsh_dns_resolve` | 只读 | 解析 A/AAAA/CNAME/MX/TXT/NS 记录 |
| `pwsh_tcp_test` | 只读 | 测试 TCP 连通性 |
| `pwsh_service_restart` | 写（默认询问） | 重启服务 |
| `pwsh_process_stop` | 危险（默认询问） | 结束指定 PID 进程 |

所有结构化命令都支持额外公共参数：

- `workdir`：工作目录，可相对项目根目录；越出项目目录会触发 `external_directory` 权限检查
- `timeoutMs`：超时毫秒数（1000 到 `maxTimeoutMs`），不传则用命令自己的 `timeoutMs` 或 `defaultTimeoutMs`（`pwsh_run` / `pwsh_exec` 默认 120 秒）

`pwsh_pipeline`、`pwsh_exec` 同样支持 `workdir` 和 `timeoutMs`。

结构化预设命令返回紧凑 JSON 数组（如 `[{"Name":"wuauserv","Status":"Stopped",...}]`）；失败时返回 `执行失败: ...`。`pwsh_run` 和 `pwsh_exec` 返回原始 stdout / stderr，非零退出码在末尾给出 `[退出码 N]`。

### 输出大小与 token 开销

返回给模型的内容只有 `content`；`metadata`（命令、退出码、耗时、引擎、workdir 等）保存在会话记录里，不进入模型上下文。各工具与直接跑 PowerShell 的差别：

| 工具 | 返回内容 | 相对原始 PowerShell 输出 |
|---|---|---|
| `pwsh_run` / `pwsh_exec` | 原样 stdout / stderr | 基本一致：`\r\n` 归一为 `\n`、去掉末尾换行；有 stderr 才加 `[stderr]`；失败时末尾一行 `[退出码 N]` |
| 预设结构化命令 | 紧凑 JSON 数组 | 字段比默认表格多时略大（实测约 +58%），字段更少时更小（实测约 −16%） |
| `pwsh_pipeline` + `select` | 只含所选字段的 JSON | 20 条 × 3 字段约 800 字符，比表格多约 55%（JSON 每行重复键名） |
| `pwsh_pipeline` 不带 `select` | 按 PowerShell 默认显示字段精简的 JSON | 与默认表格基本持平（实测约 −2%） |

不带 `select` 时按对象类型的默认显示字段返回（文件为 `LastWriteTime,Length,Name`，进程为 `Id,Handles,CPU,SI,Name` 这类），不会再返回 `VersionInfo`、`Directory`、`*Utc` 等嵌套属性（此前单个文件约 1.8 KB、20 个文件 37 KB，约 1 万 token）。需要更多字段时显式传 `select`：`select: ["FullName","Length","LastWriteTime"]`，或 `select: ["*"]` 取全部简单属性。

清洗规则（`ConvertTo-SimpleValue`）：跳过 `PS*` / `Cim*`、`VersionInfo`、`Directory`、`Parent`、`ResolvedTarget`、`LinkTarget`、`ModeWithoutHardLink` 及以 `Utc` 结尾的重复时间字段；日期统一为 `yyyy-MM-dd HH:mm:ss`；嵌套深度最多 2 层。

单个结果超过 `maxOutputBytes`（默认 20,480 字节）或 `maxOutputLines`（默认 2,000 行）时截断并保留开头与结尾两段（中间以 `...` 分隔），完整内容写入托管文件并在 `content` 末尾给出提示。输出中的终端 ANSI 颜色/控制序列会被清除（PowerShell 侧设 `$PSStyle.OutputRendering = 'PlainText'`，插件侧统一 `stripAnsi`，结构化 JSON 里的字符串同样清洗）。工具目录本身也有固定开销：12 个工具定义约 7.8k 字符（约 2.2k–4.4k token），只要插件加载就常驻上下文。

## 不缩减 PowerShell 的灵活性

预设结构化命令只是便利层，不是能力边界：

- **任意脚本**：`pwsh_run` 执行完整 PowerShell 语言，支持自定义函数与递归、变量、设置 `$env:` 环境变量并在本次调用的函数/子进程中使用、任意管道、`.NET` 类型调用。每次调用是独立进程，环境变量和变量不会泄漏到下一次调用；需要跨步骤共享时写在同一段脚本里。
- **任意 cmdlet 管道**：`pwsh_pipeline` 不限制起始 cmdlet（任何 `Get-*` / `Remove-*` 等合法 cmdlet 都可以），提供结构化过滤/排序/选择/截断，避免拼接表达式和引号转义；更复杂的逻辑写进 `pwsh_run` 即可。
- **任意外部程序**：`pwsh_exec` 用 `args` 数组按独立 argv 传递参数，调用 `node`、`npm`、`npx`、`tsc`、`git` 或自定义脚本时不用手写 shell 转义，引号、空格、`$`、分号、中文、emoji 原样到达程序；可选 `env` 只作用于本次子进程。
- **可扩展清单**：`kind: "cmdlet"` / `"script"` / `"executable"` 三种清单命令可按需固化常用操作。

`pwsh_run`、`pwsh_pipeline`、`pwsh_exec` 都需要用户确认（权限动作 `pwsh`，资源分别为 `run` / `pipeline` / `exec`），防止模型未经许可执行任意命令或程序。

## 权限

插件使用权限动作 `pwsh`：

- 结构化命令：资源为命令名，例如 `service_status`
- 原始脚本：资源为 `run`
- 通用管道：资源为 `pipeline`
- 通用外部程序：资源为 `exec`

内置只读命令在 `allowRead: true`（默认）时直接执行，不进入权限询问；写操作、危险操作始终调用 `ctx.permission.assert`。**通过项目级清单新增的自定义命令一律调用权限检查**（即使声明 `risk: "read"`），避免不可信项目清单自封“只读”绕过确认。

在配置里用规则覆盖：

```jsonc
{
  "permissions": [
    // 原始脚本每次询问
    { "action": "pwsh", "resource": "run", "effect": "ask" },
    // 通用管道与外部程序也按需放行或禁止
    { "action": "pwsh", "resource": "pipeline", "effect": "ask" },
    { "action": "pwsh", "resource": "exec", "effect": "ask" },
    // 允许重启指定服务
    { "action": "pwsh", "resource": "service_restart", "effect": "allow" },
    // 彻底禁止结束进程
    { "action": "pwsh", "resource": "process_stop", "effect": "deny" }
  ],
}
```

如果要让所有只读命令也走权限系统（例如配合 deny 规则），设置 `allowRead: false`。

## 自定义命令清单

默认读取项目目录下的 `.opencode/pwsh-commands.json`（可用插件选项 `manifest` 改成别的路径，设为 `false` 关闭）。清单格式：

```json
{
  "commands": [
    {
      "name": "file_sha256",
      "description": "计算文件的 SHA256 哈希",
      "kind": "cmdlet",
      "cmdlet": "Get-FileHash",
      "fixed": { "Algorithm": "SHA256" },
      "risk": "read",
      "params": {
        "Path": { "type": "string", "required": true, "description": "文件路径" }
      }
    },
    {
      "name": "echo_text",
      "description": "回显文本",
      "kind": "script",
      "script": "./echo_text.ps1",
      "risk": "read",
      "timeoutMs": 10000,
      "params": {
        "Text": { "type": "string", "required": true, "description": "文本" },
        "Upper": { "type": "boolean", "default": false }
      }
    }
  ]
}
```

字段说明：

- `name`：`^[a-z][a-z0-9_]{0,47}$`，不能叫 `run`（保留给 `pwsh_run`），不能与内置命令重名
- `description`：给模型看的工具说明
- `kind`：`cmdlet`、`script` 或 `executable`
  - `cmdlet`：`cmdlet` 字段必须是合法 cmdlet 名（如 `Get-Service`）
  - `script`：`script` 字段是相对清单所在目录的 `.ps1` 路径，启动时校验文件存在
  - `executable`：`program` 是程序名或路径（如 `node`、`npm`、`npx`、`git`、脚本路径），`args` 是参数映射数组，详见下面“外部程序 / NPM 工具”
- `fixed`：固定传给 cmdlet / 脚本的参数，模型不可覆盖（适用于 `Get-NetTCPConnection -State Listen` 这类固定条件）；`executable` 不支持 `fixed`，固定值请用参数 `default`
- `params`：可传参数。参数名使用 PowerShell 参数名（`Name`、`MaxEvents`），支持：
  - `type`：`string` / `integer` / `number` / `boolean` / `string[]`
  - `description`、`required`、`default`（不能与 `required` 同时设置）
  - `enum`、`minimum` / `maximum`（仅数值类型）
- `risk`：`read` / `write` / `danger`，默认 `read`，用于权限提示中的元数据
- `timeoutMs`：可选，1000–600000

提示：`kind: "cmdlet"` 直接返回 cmdlet 的对象（经 `runner.ps1` 转成简单 JSON），像 `Get-ChildItem`、`Get-NetTCPConnection` 这类对象字段很多，输出会偏大；需要精简字段或加工计算时用 `kind: "script"` 写一个小预设脚本。

### 外部程序 / NPM 工具（`kind: "executable"`）

把 `node`、`npm`、`npx`、`tsc`、`prettier`、`git`、自定义 exe/cmd/ps1 等封装成结构化工具，参数按独立 argv 传递，不需要写 shell 引号转义：

```json
{
  "name": "node_print",
  "description": "用 Node.js 原样打印文本",
  "kind": "executable",
  "program": "node",
  "args": ["-e", "process.stdout.write(process.argv[1] ?? '')", { "param": "Text" }],
  "risk": "read",
  "params": {
    "Text": { "type": "string", "required": true, "description": "要打印的文本" }
  }
}
```

- `program`：程序名（通过 PowerShell 解析 PATH，支持 `.exe`、`.cmd`/`.bat` 如 `npm`/`npx`、`.ps1`）或带空格的完整路径。找不到时报 `找不到可执行程序: ...`。
- `args`：数组，按顺序组成传给程序的 argv；每个元素规则：
  - 字符串 `"--version"`：字面参数；`{ "const": "--json" }` 等价
  - `{ "param": "Text" }`：把参数值作为单个 argv 传入；可选参数未提供时跳过；`string[]` 会展开为多个 argv
  - `{ "param": "Target", "prefix": "--target=" }`：生成一个 `--target=<值>` 参数；`string[]` 会对每个元素重复生成
  - `{ "param": "Verbose", "flag": "--verbose" }`：仅用于 `boolean` 参数，值为 `true` 时追加该 flag，`false` 时省略
  - 引用了未声明参数、非 boolean 使用 `flag`、同一项同时写 `prefix` 和 `flag` 都会在加载清单时报错
- `env`（可选）：静态环境变量对象，只对本次子进程有效，例如 `{ "NODE_ENV": "test" }`
- `params`：与前两种命令相同的 schema；模型只需传结构化参数，插件负责拼 argv
- **输出**：返回 stdout / stderr 文本，非零退出码在末尾给 `[退出码 N]`；输出截断时完整输出保存到托管文件；支持 `timeoutMs` / `workdir` 和超时/取消清理进程树
- **权限**：清单命令（`executable` 属于自定义清单）始终走 `pwsh` 权限检查，资源为命令名
- **参数传递**：内部在 PowerShell 7（`PSNativeCommandArgumentPassing = 'Standard'`）下按标准参数传递，引号、空格、`$`、分号、中文、emoji 原样传给程序；Windows PowerShell 5.1 回退时受其旧式原生参数解析限制，建议保持 PowerShell 7

完整示例见 `examples/`：把 `examples/pwsh-commands.json` 和 `examples/echo_text.ps1` 一起复制到项目的 `.opencode/` 下即可生效。

**清单热更新**：插件会在后台轮询 `.opencode/pwsh-commands.json`（约 0.7 秒检查一次），文件新建、修改、删除都会自动重新加载并刷新工具列表，无需重启 OpenCode 或手动重载。重新加载时如果清单里有无效条目，会在日志里给出警告并跳过该条目；如果清单 JSON 整体损坏，则回退为只保留内置命令。

## 插件选项

| 选项 | 默认值 | 说明 |
|---|---|---|
| `pwshPath` | 自动探测 `pwsh`，Windows 上回退 `powershell` | 指定 PowerShell 可执行文件 |
| `defaultTimeoutMs` | `30000` | 结构化命令默认超时 |
| `runTimeoutMs` | `120000` | `pwsh_run` 默认超时 |
| `maxTimeoutMs` | `600000` | 允许调用方传入的最大超时 |
| `maxOutputBytes` | `20480` | 返回给模型的输出字节上限，超出部分截断（保留开头与结尾）并保存完整输出 |
| `maxOutputLines` | `2000` | 返回给模型的输出行数上限 |
| `maxCaptureBytes` | `20971520`（20 MiB） | 子进程 stdout/stderr 的内存采集上限；超过时元数据标记 truncated 并提示未捕获部分 |
| `managedOutputDir` | `~/.local/share/opencode/tool-output/pwsh` | 完整输出托管文件目录；相对路径按项目根目录解析 |
| `log` | `false` | 是否记录所有插件工具调用日志（参数、实际命令、输出、错误）；调试/测试版本建议开启 |
| `logDir` | `~/.local/share/opencode/pwsh-toolkit/logs` | 日志目录；相对路径按项目根目录解析。本机测试配置指向 `D:/opencode-pwsh-toolkit/logs` |
| `logMaxBytes` | `5000000` | 成功调用日志单个文件字节上限（10 KB–100 MB），超过后轮转 |
| `logMaxFiles` | `2` | 成功调用日志保留的历史备份数量（0–20）；总上限约为 `logMaxBytes × (logMaxFiles + 1)` |
| `allowRead` | `true` | 内置只读命令是否免确认 |
| `manifest` | `.opencode/pwsh-commands.json` | 项目清单路径（相对项目根目录）；`false` 关闭（同时关闭热更新监听） |

## 完整输出托管文件

当返回给模型的内容超过 `maxOutputBytes` 或 `maxOutputLines` 时：

- 完整输出（结构化命令的完整 JSON，或 `pwsh_run` 的 stdout/stderr/退出码说明）会以 UTF-8 写入托管目录，文件名格式为 `pwsh_<时间戳>_<命令名>_<随机后缀>.log`
- 返回内容会保留**开头与结尾**两段（开头约 60%、结尾约 40%，中间用单行 `...` 标记），避免关键错误落在尾部被截掉；截断说明本身也计入行数与字节上限
- 返回内容末尾会附上说明：`[输出已截断：保留开头与结尾；完整输出（共 N 行 / M 字节）已保存到: <绝对路径>]`
- 工具结果的 `metadata.managedOutputPath` 也会带上该路径
- 未截断时不写文件；托管文件会保留，由用户自行清理

默认目录是 `~/.local/share/opencode/tool-output/pwsh/`（与 OpenCode 自己的 `tool-output` 目录同级），可用插件选项 `managedOutputDir` 修改。

## 调试日志（Log）

在插件配置里设置 `"log": true` 后，**无论哪个 Agent / 项目**通过本插件调用任何工具，都会向日志目录追加一行 JSON。日志按结果分两类存放：

- **成功调用** → `pwsh-toolkit.log`（当前文件 + `pwsh-toolkit.1.log` … `pwsh-toolkit.<logMaxFiles>.log` 历史备份），**有上限**：活动文件超过 `logMaxBytes`（默认 5 MB）时轮转，最多保留 `logMaxFiles`（默认 2）个备份，总量默认不超过约 15 MB
- **报错调用**（校验失败、权限被拒、脚本/程序失败、异常等）→ `pwsh-toolkit-errors.jsonl`，**只追加、不自动轮转或删除，直到手动清理**，方便事后排查

```jsonc
{
  "plugins": [
    {
      "package": "D:/workspace/myspace/opencode-pwsh-toolkit",
      "options": {
        "log": true,
        "logDir": "D:/opencode-pwsh-toolkit/logs",
        "logMaxBytes": 5000000,
        "logMaxFiles": 2,
        "allowRead": true
      }
    }
  ]
}
```

每条记录包含：

- `ts`、`durationMs`、`status`（`ok` / `error`）
- `tool`：实际工具名，如 `pwsh_run`、`pwsh_pipeline`、`pwsh_exec`、`pwsh_service_status`
- `sessionID`、`agent`、`messageID`、`callID`：定位是哪次会话/哪个 Agent/哪次调用
- `input`：模型传入的原始参数
- `command`：实际执行的命令描述（完整脚本、管道定义、program + args + env，或清单命令的 kind / cmdlet / script / program / 固定参数）
- `output`：返回给模型的完整内容（被截断时 `metadata.managedOutputPath` 指向完整输出文件）
- `metadata`：执行结果元数据（ok、exitCode、workdir、engine、resolvedParams、truncated、managedOutputPath 等）
- `error`：权限被拒、取消或其他抛出的异常信息

默认写入 `~/.local/share/opencode/pwsh-toolkit/logs/`，可用 `logDir` 修改；本机测试配置写到 `D:/opencode-pwsh-toolkit/logs`。查看最近成功记录与全部报错：

```powershell
Get-Content "D:\opencode-pwsh-toolkit\logs\pwsh-toolkit.log" -Tail 20
Get-Content "D:\opencode-pwsh-toolkit\logs\pwsh-toolkit-errors.jsonl" -Tail 50   # 报错日志保留到手动清理
# 确认不再需要报错记录后手动清理：
Remove-Item "D:\opencode-pwsh-toolkit\logs\pwsh-toolkit-errors.jsonl" -Force
```

注意：日志包含完整参数与输出，可能含敏感信息，仅保存在本机，排查问题后请按需清理或脱敏后再分享。

## 安全与实现要点

- **不拼命令行**：TypeScript 侧只通过标准输入传 JSON；`pwsh/runner.ps1` 用 `ConvertFrom-Json` 读取，按白名单校验参数名后通过哈希表 splatting 绑定参数，模型给的字符串永远只作为参数值，不会被当成代码或命令文本。`pwsh_exec` 和 `executable` 命令的每个参数都是独立的 argv 元素。
- **引擎探测**：优先 `pwsh`（PowerShell 7）。在 Bun 运行时下直接 spawn `pwsh` 可能找不到 WindowsApps 的应用执行别名，探测时会用 `where.exe` 和常见安装路径补全并把路径规范为正斜杠，避免静默退化到 Windows PowerShell 5.1。
- **通用能力**：`pwsh_run` 支持任意脚本（含递归函数、`$env:` 环境变量、任意管道和 .NET）；`pwsh_pipeline` 接受任意合法 cmdlet；`pwsh_exec` 接受任意程序；三者默认都要用户确认（权限资源 `run` / `pipeline` / `exec`），也可在 `permissions` 中放行、询问或禁止。
- **固定参数不可覆盖**：`fixed` 与用户参数重名时启动校验报错；运行脚本里也拒绝覆盖固定参数和未声明参数。
- **UTF-8 字节流**：输入按 UTF-8 读取，结构化结果用 `[System.IO.File]::WriteAllText(..., UTF8Encoding(false))` 写入独立的临时结果文件，stdout 只承载原始脚本输出，不依赖控制台代码页；`PYTHONIOENCODING` / `PYTHONUTF8` 也设为 UTF-8。
- **尽量简单的 JSON**：序列化前把输出对象清洗成有序字典/数组/标量，跳过 `PS*`、`Cim*` 和深层复杂对象，枚举转字符串、时间转 ISO 8601；避免对 `FileInfo`、CIM 实例等复杂对象直接 `ConvertTo-Json` 造成卡死或超大输出。
- **不加载 profile**：统一 `-NoLogo -NoProfile -NonInteractive`，Windows 上加 `-ExecutionPolicy Bypass`。
- **超时与取消**：超过 `timeoutMs` 或收到 `context.signal` 取消时调用 `taskkill /PID <pid> /T /F` 清理进程树。
- **输出截断与托管**：按行数和 UTF-8 字节数截断并追加说明，不会截出半个中文字符；被截断的完整输出保存到 `managedOutputDir` 托管文件并在返回内容和 `metadata.managedOutputPath` 里给出路径。
- **清单热更新**：用 `fs.watchFile`（非持久轮询）监听项目清单的 mtime/size/ctime，变化后串行重新加载并替换 `ctx.tool.transform` 注册，支持新增、修改、删除命令；插件卸载时自动停止监听并释放注册。
- **独立进程**：每次调用起独立 `pwsh` 进程，当前目录、变量、已导入模块不跨调用保留。

## 开发与测试

```powershell
npm install
npm test        # bun test --timeout 60000（PowerShell 7 启动较慢，放宽单测试超时）
npx tsc --noEmit
```

目录结构：

```text
src/
  index.ts      OpenCode 插件入口与工具注册
  config.ts     插件选项解析
  manifest.ts   命令清单读取与校验
  schema.ts     JSON Schema 生成与输入校验
  runner.ts     PowerShell 探测、进程启动、超时/取消/截断
  executor.ts   权限检查、工作目录边界、结果格式化
  text.ts       输出截断
pwsh/
  runner.ps1    固定运行脚本
  commands.json 内置命令清单
  presets/      内置预设脚本
test/           bun test 测试
examples/       自定义清单示例
```

## Playground 实战评测

`playground/` 用来评估真实 agent 拿到插件后是否会正确选用并调用工具，详见 [playground/README.md](playground/README.md)。

- `playground/setup.ps1` 生成临时 `.opencode/` 配置、测试命令（`echo_text`、`read_text`）和审计插件
- `playground/TASK.md` 给子代理的 22 个用例（特殊字符/引号/中文/emoji/换行/注入字面量/特殊文件名/原始脚本/自然语言选工具）
- `playground/grade.ts` 根据审计日志逐项判分并输出工具调用统计
- `playground/teardown.ps1` 清理临时配置

## 试运行与问题反馈

插件当前处于试运行阶段，每次使用 `pwsh_*` 工具也是一次实战功能测试（参数原样传递、特殊字符/中文/emoji、超时、退出码、权限、workdir、托管输出与日志）。发现插件自身问题时，请按 [issue.md](issue.md) 开头的格式追加记录到仓库根目录 `issue.md`，由维护者统一查看处理；不要在问题记录里写入密钥、token、密码或未脱敏的敏感数据。

## 已知限制与后续

- 尚未发布到 npm；当前以本地目录或 GitHub 仓库地址接入
- 不做持久会话（如需保留变量/目录，后续可单独加通道）
- 子进程输出超过 `maxCaptureBytes`（默认 20 MiB）时超出部分不会进入托管文件，会在尾部注明
- 不带 `select` 时按 PowerShell 默认显示字段精简；没有默认显示属性集的对象（如 `Get-NetTCPConnection`）仍会返回全部简单属性，需要精确控制字段时请显式传 `select`
- 核心执行层与 OpenCode 胶水层分离，后续若要移植成 OpenCode 原生工具，`runner.ts` / `manifest.ts` / `runner.ps1` 可直接复用

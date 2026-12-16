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
| `pwsh_run` | 危险（默认询问） | 执行任意 PowerShell 脚本，返回 stdout / stderr / 退出码 |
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
- `timeoutMs`：超时毫秒数（1000 到 `maxTimeoutMs`），不传则用命令自己的 `timeoutMs` 或 `defaultTimeoutMs`（`pwsh_run` 默认 120 秒）

结构化命令返回紧凑 JSON 数组（如 `[{"Name":"wuauserv","Status":"Stopped",...}]`）；失败时返回 `执行失败: ...`。

## 权限

插件使用权限动作 `pwsh`：

- 结构化命令：资源为命令名，例如 `service_status`
- 原始脚本：资源为 `run`

内置只读命令在 `allowRead: true`（默认）时直接执行，不进入权限询问；写操作、危险操作始终调用 `ctx.permission.assert`。**通过项目级清单新增的自定义命令一律调用权限检查**（即使声明 `risk: "read"`），避免不可信项目清单自封“只读”绕过确认。

在配置里用规则覆盖：

```jsonc
{
  "permissions": [
    // 原始脚本每次询问
    { "action": "pwsh", "resource": "run", "effect": "ask" },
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
- `kind`：`cmdlet` 或 `script`
  - `cmdlet`：`cmdlet` 字段必须是合法 cmdlet 名（如 `Get-Service`）
  - `script`：`script` 字段是相对清单所在目录的 `.ps1` 路径，启动时校验文件存在
- `fixed`：固定传给 cmdlet / 脚本的参数，模型不可覆盖（适用于 `Get-NetTCPConnection -State Listen` 这类固定条件）
- `params`：可传参数。参数名使用 PowerShell 参数名（`Name`、`MaxEvents`），支持：
  - `type`：`string` / `integer` / `number` / `boolean` / `string[]`
  - `description`、`required`、`default`（不能与 `required` 同时设置）
  - `enum`、`minimum` / `maximum`（仅数值类型）
- `risk`：`read` / `write` / `danger`，默认 `read`，用于权限提示中的元数据
- `timeoutMs`：可选，1000–600000

提示：`kind: "cmdlet"` 直接返回 cmdlet 的对象（经 `runner.ps1` 转成简单 JSON），像 `Get-ChildItem`、`Get-NetTCPConnection` 这类对象字段很多，输出会偏大；需要精简字段或加工计算时用 `kind: "script"` 写一个小预设脚本。

完整示例见 `examples/`：把 `examples/pwsh-commands.json` 和 `examples/echo_text.ps1` 一起复制到项目的 `.opencode/` 下即可生效。

**清单热更新**：插件会在后台轮询 `.opencode/pwsh-commands.json`（约 0.7 秒检查一次），文件新建、修改、删除都会自动重新加载并刷新工具列表，无需重启 OpenCode 或手动重载。重新加载时如果清单里有无效条目，会在日志里给出警告并跳过该条目；如果清单 JSON 整体损坏，则回退为只保留内置命令。

## 插件选项

| 选项 | 默认值 | 说明 |
|---|---|---|
| `pwshPath` | 自动探测 `pwsh`，Windows 上回退 `powershell` | 指定 PowerShell 可执行文件 |
| `defaultTimeoutMs` | `30000` | 结构化命令默认超时 |
| `runTimeoutMs` | `120000` | `pwsh_run` 默认超时 |
| `maxTimeoutMs` | `600000` | 允许调用方传入的最大超时 |
| `maxOutputBytes` | `51200` | 返回给模型的输出字节上限，超出部分截断并保存完整输出 |
| `maxOutputLines` | `2000` | 返回给模型的输出行数上限 |
| `maxCaptureBytes` | `20971520`（20 MiB） | 子进程 stdout/stderr 的内存采集上限；超过时元数据标记 truncated 并提示未捕获部分 |
| `managedOutputDir` | `~/.local/share/opencode/tool-output/pwsh` | 完整输出托管文件目录；相对路径按项目根目录解析 |
| `allowRead` | `true` | 内置只读命令是否免确认 |
| `manifest` | `.opencode/pwsh-commands.json` | 项目清单路径（相对项目根目录）；`false` 关闭（同时关闭热更新监听） |

## 完整输出托管文件

当返回给模型的内容超过 `maxOutputBytes` 或 `maxOutputLines` 时：

- 完整输出（结构化命令的完整 JSON，或 `pwsh_run` 的 stdout/stderr/退出码说明）会以 UTF-8 写入托管目录，文件名格式为 `pwsh_<时间戳>_<命令名>_<随机后缀>.log`
- 返回内容末尾会附上说明：`[输出已截断：...；完整输出（共 N 行 / M 字节）已保存到: <绝对路径>]`
- 工具结果的 `metadata.managedOutputPath` 也会带上该路径
- 未截断时不写文件；托管文件会保留，由用户自行清理

默认目录是 `~/.local/share/opencode/tool-output/pwsh/`（与 OpenCode 自己的 `tool-output` 目录同级），可用插件选项 `managedOutputDir` 修改。

## 安全与实现要点

- **不拼命令行**：TypeScript 侧只通过标准输入传 JSON；`pwsh/runner.ps1` 用 `ConvertFrom-Json` 读取，按白名单校验参数名后通过哈希表 splatting 绑定参数，模型给的字符串永远只作为参数值，不会被当成代码或命令文本。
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
bun test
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

## 已知限制与后续

- 尚未发布到 npm；当前以本地目录或 GitHub 仓库地址接入
- 不做持久会话（如需保留变量/目录，后续可单独加通道）
- 子进程输出超过 `maxCaptureBytes`（默认 20 MiB）时超出部分不会进入托管文件，会在尾部注明
- 核心执行层与 OpenCode 胶水层分离，后续若要移植成 OpenCode 原生工具，`runner.ts` / `manifest.ts` / `runner.ps1` 可直接复用

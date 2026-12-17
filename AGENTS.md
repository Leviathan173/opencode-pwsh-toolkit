# AGENTS.md — opencode-pwsh-toolkit

## 用途
OpenCode V2 插件：提供 `pwsh` 命名空间下的结构化 PowerShell 工具（9 条内置预设）和受权限控制的原始脚本执行器 `pwsh_run`。

## 技术栈
- TypeScript（Bun 运行/测试，tsc 类型检查）
- `@opencode/plugin@2.5.1`（OpenCode V2 插件 API）
- PowerShell 7（`pwsh`，回退 Windows PowerShell 5.1）与 `pwsh/runner.ps1`

## 工具清单（默认 12 个）
- `pwsh_run`：任意 PowerShell 脚本（递归、`$env:`、任意管道/.NET），权限资源 `run`
- `pwsh_pipeline`：任意 cmdlet 的结构化管道（params splatting + where/sort/select/limit），权限资源 `pipeline`
- `pwsh_exec`：任意外部程序/NPM 工具（program + args argv 数组 + env），权限资源 `exec`
- 9 条内置预设命令（`process_list` 等），清单可热更新扩展 `cmdlet` / `script` / `executable` 命令

## 位置
- 本机 `D:\workspace\myspace\opencode-pwsh-toolkit`（git 仓库，远端 `origin`）
- 已接入全局 `~/.config/opencode/opencode.json` 的 `plugins`（`package` 指向本目录；本机测试配置：`allowRead=true`、`maxCaptureBytes=20971520`、`log=true`、`logDir=D:/opencode-pwsh-toolkit/logs`、`managedOutputDir=D:/opencode-pwsh-toolkit/tool-output`）
- 本机日志在 `D:\opencode-pwsh-toolkit\logs\`，托管完整输出在 `D:\opencode-pwsh-toolkit\tool-output\`（均不在仓库内）

## 运行
- 测试：`npm test`（即 `bun test --timeout 60000`，PowerShell 7 启动较慢）
- 类型检查：`npx tsc --noEmit`
- 插件加载：OpenCode 配置热重载；`opencode plugin list` 应显示 `pwsh-toolkit`
- 项目级自定义清单：`.opencode/pwsh-commands.json`（格式见 README 与 `examples/`），新建/修改/删除后约 1 秒内自动热更新，无需手动重载
- 完整输出托管目录：本机配置 `D:/opencode-pwsh-toolkit/tool-output`（插件选项 `managedOutputDir`，未配置时默认 `~/.local/share/opencode/tool-output/pwsh/`）
- 调试日志（`log: true`）：成功调用写滚动文件 `pwsh-toolkit.log`（超过 `logMaxBytes` 默认 5 MB 轮转到 `.1.log`…，最多 `logMaxFiles` 默认 2 个备份，总上限约 15 MB）；报错调用单独追加到 `pwsh-toolkit-errors.jsonl`，不自动轮转/删除，直到手动清理

## 部署
本地目录直接加载，未发布 npm。全局配置中 `plugins` 的对象形式传选项。

## 关键约定
- 模型输入只通过 stdin JSON 传入，禁止把参数值拼进命令行；`runner.ps1` 用白名单校验 + splatting 绑定
- `fixed` 参数模型不可覆盖；未声明参数一律拒绝
- 结果协议走独立临时结果文件（UTF-8 无 BOM），stdout 留给原始脚本
- 内置只读命令由 `allowRead`（默认 true）决定是否跳过 `ctx.permission.assert`；写/危险命令、所有自定义清单命令以及 `pwsh_run` / `pwsh_pipeline` / `pwsh_exec` 必须 assert，action 为 `pwsh`，资源为命令名或 `run` / `pipeline` / `exec`
- 不缩减 PowerShell 灵活性：`pwsh_run` 支持完整脚本（函数/递归/环境变量/任意管道/.NET）；`pwsh_pipeline` 不限制 cmdlet 种类；`pwsh_exec` 可执行任意程序；清单 `kind: "executable"` 用 `program` + `args`（字符串 / `{param}` / `{param,prefix}` / boolean `{param,flag}`）按独立 argv 传参，支持静态 `env`
- 引擎探测优先 `pwsh` 7；Bun 下 spawn WindowsApps 别名的反斜杠路径会误报 ENOENT，候选路径统一转正斜杠并用 `where.exe` 补全；`executable` 在 pwsh 7 下设置 `$PSNativeCommandArgumentPassing = 'Standard'` 保证引号原样
- 工作目录越出项目目录时必须先 assert `external_directory`
- 超时/取消用 `taskkill /T /F` 清理进程树；输出按行数和字节数截断
- 输出被截断时完整内容写入 `managedOutputDir` 托管文件（`pwsh_<时间戳>_<命令>_<随机>.log`），返回内容末尾和 `metadata.managedOutputPath` 给出路径；未截断不写文件
- 清单热更新用 `fs.watchFile` 非持久轮询（700ms），变化后串行重新加载并先 dispose 旧注册再注册新工具；setup 返回清理函数停止监听
- 核心逻辑（`src/runner.ts`、`src/manifest.ts`、`pwsh/runner.ps1`）与 OpenCode 胶水层分离，便于以后移植成原生工具

## 试运行问题记录（用户要求）
- 插件处于试运行阶段：每次实际使用 `pwsh_*` 工具都同时当作一次功能测试，留意参数是否原样传入、输出是否完整/乱码、特殊字符（引号/反引号/`$`/分号/中文/换行/emoji）、超时/退出码、权限、workdir、托管文件与日志是否正常
- 发现插件工具自身问题（含工具目录缺失）：不要修改插件源码，直接追加记录到本仓库根目录 `issue.md`（格式见文件头），附时间、会话/Agent、工具名、输入/命令、实际现象、期望行为；敏感信息先脱敏；普通任务失败不算
- 用户查看 `issue.md` 后再统一处理

## 当前状态
- 初版 + 热更新 + 托管输出 + 通用管道/外部程序 + 调试日志 + token 精简 + ANSI 清洗/首尾截断完成：12 个工具、`executable` 清单命令、权限、清单热更新、超时/取消、UTF-8、截断（默认 20 KB，保留首尾）、托管文件、输出清洗、62 个测试全部通过
- 开放任务实测（子代理 general，session `ses_d82db3ce9ffefOLXWQtNUzvxoP`）：6/6 数据点全部选用 `pwsh_*` 结构化工具，未用 `pwsh_run`，仅 1 次 shell 用于补充核对
- 已在真实 OpenCode 会话验证：只读命令、权限 deny/allow、`pwsh_run` 中文输出/退出码/超时/`workdir`、清单新增/删除工具实时生效、截断输出生成托管文件
- GitHub 公开仓库：`https://github.com/Leviathan173/opencode-pwsh-toolkit`

- Playground 评测：`pwsh -File playground/setup.ps1` 临时生成 `.opencode/`（项目权限放行 + echo_text/read_text 清单 + audit 插件），派发子代理按 `playground/TASK.md` 执行，`bun run playground/grade.ts --session <id>` 判分，`pwsh -File playground/teardown.ps1` 清理；临时 `.opencode/` 不进 git
- 最近一次 Playground 实测（2026-12-16，子代理 general）：22/22 通过，全部正确选用 pwsh 工具

## 下一步或未决
- 可选：发布 npm 包
- 可选：增加写/危险操作的权限弹窗类评测（当前 Playground 只放行 run/echo_text/read_text，未覆盖需要人工确认的用例）
- 以后视情况评估是否移植为 OpenCode 原生内置工具（先走上游 feature request 设计评审）

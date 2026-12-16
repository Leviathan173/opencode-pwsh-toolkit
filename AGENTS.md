# AGENTS.md — opencode-pwsh-toolkit

## 用途
OpenCode V2 插件：提供 `pwsh` 命名空间下的结构化 PowerShell 工具（9 条内置预设）和受权限控制的原始脚本执行器 `pwsh_run`。

## 技术栈
- TypeScript（Bun 运行/测试，tsc 类型检查）
- `@opencode/plugin@2.5.1`（OpenCode V2 插件 API）
- PowerShell 7（`pwsh`，回退 Windows PowerShell 5.1）与 `pwsh/runner.ps1`

## 位置
- 本机 `D:\workspace\myspace\opencode-pwsh-toolkit`（当前非 git 仓库）
- 已接入全局 `~/.config/opencode/opencode.json` 的 `plugins`（`package` 指向本目录，`options.allowRead = true`）

## 运行
- 测试：`bun test`
- 类型检查：`npx tsc --noEmit`
- 插件加载：OpenCode 配置热重载；`opencode plugin list` 应显示 `pwsh-toolkit`
- 项目级自定义清单：`.opencode/pwsh-commands.json`（格式见 README 与 `examples/`），新建/修改/删除后约 1 秒内自动热更新，无需手动重载
- 完整输出托管目录：默认 `~/.local/share/opencode/tool-output/pwsh/`（插件选项 `managedOutputDir`）

## 部署
本地目录直接加载，未发布 npm。全局配置中 `plugins` 的对象形式传选项。

## 关键约定
- 模型输入只通过 stdin JSON 传入，禁止把参数值拼进命令行；`runner.ps1` 用白名单校验 + splatting 绑定
- `fixed` 参数模型不可覆盖；未声明参数一律拒绝
- 结果协议走独立临时结果文件（UTF-8 无 BOM），stdout 留给原始脚本
- 内置只读命令由 `allowRead`（默认 true）决定是否跳过 `ctx.permission.assert`；写/危险命令和所有自定义清单命令必须 assert，action 为 `pwsh`，资源为命令名或 `run`
- 工作目录越出项目目录时必须先 assert `external_directory`
- 超时/取消用 `taskkill /T /F` 清理进程树；输出按行数和字节数截断
- 输出被截断时完整内容写入 `managedOutputDir` 托管文件（`pwsh_<时间戳>_<命令>_<随机>.log`），返回内容末尾和 `metadata.managedOutputPath` 给出路径；未截断不写文件
- 清单热更新用 `fs.watchFile` 非持久轮询（700ms），变化后串行重新加载并先 dispose 旧注册再注册新工具；setup 返回清理函数停止监听
- 核心逻辑（`src/runner.ts`、`src/manifest.ts`、`pwsh/runner.ps1`）与 OpenCode 胶水层分离，便于以后移植成原生工具

## 当前状态
- 初版 + 热更新 + 托管输出完成：10 个工具、权限、清单热更新、超时/取消、UTF-8、截断、托管文件、输出清洗、34 个测试全部通过
- 已在真实 OpenCode 会话验证：只读命令、权限 deny/allow、`pwsh_run` 中文输出/退出码/超时/`workdir`、清单新增/删除工具实时生效、截断输出生成托管文件
- GitHub 公开仓库：`https://github.com/Leviathan173/opencode-pwsh-toolkit`

- Playground 评测：`pwsh -File playground/setup.ps1` 临时生成 `.opencode/`（项目权限放行 + echo_text/read_text 清单 + audit 插件），派发子代理按 `playground/TASK.md` 执行，`bun run playground/grade.ts --session <id>` 判分，`pwsh -File playground/teardown.ps1` 清理；临时 `.opencode/` 不进 git
- 最近一次 Playground 实测（2026-12-16，子代理 general）：22/22 通过，全部正确选用 pwsh 工具

## 下一步或未决
- 可选：发布 npm 包
- 可选：增加写/危险操作的权限弹窗类评测（当前 Playground 只放行 run/echo_text/read_text，未覆盖需要人工确认的用例）
- 以后视情况评估是否移植为 OpenCode 原生内置工具（先走上游 feature request 设计评审）

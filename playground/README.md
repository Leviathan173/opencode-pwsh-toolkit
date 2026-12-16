# Playground：插件实战评测

这个目录用来自动化评估“一个真实的 agent 拿到 `opencode-pwsh-toolkit` 后，会不会正确选择并调用结构化工具”，而不只是验证插件内部单元测试。

## 测试什么

- **工具选择**：自然语言任务（N1–N4）不点名工具，看 agent 是否优先选择 `pwsh_disk_usage`、`pwsh_service_status`、`pwsh_tcp_test`、`pwsh_process_list`，而不是回退到内置 `shell` 手拼命令。
- **特殊字符原样传递**：E1–E7 通过 `pwsh_echo_text` 传入中文、单引号、双引号、反引号、`$`、`${env:...}`、`$(...)`、分号、管道、`& > <`、反斜杠路径、emoji、全角符号、制表符、换行、类似命令注入的字符串，校验返回的 `Text` 和 `Length` 与原文完全一致。
- **拼接调用**：C1 先取 E1/E2 文本，再拼接后调用 `pwsh_echo_text`，验证多轮组合调用。
- **特殊文件名读取**：F1–F6 读取 `fixtures/` 下带中文、空格、单引号、方括号 `[ ]`、`$`、`#`、`&`、全角标点、连续空格和分号的文件，同时覆盖默认 workdir、相对 workdir、不同层级 workdir。
- **原始脚本与引号处理**：R1–R4 用 `pwsh_run` 完成变量拼接、带单引号/通配符文件名的筛选、单引号 here-string 原样输出多行特殊文本、非零退出码 `cmd /c exit 7`。
- **审计与判分**：通过临时审计插件记录真实工具调用（工具名、输入参数、返回内容、会话 ID、agent），由 `grade.ts` 对照 `cases.json` / `expected.json` 逐项判分。

## 目录

```text
playground/
  TASK.md                 给子代理的任务书
  cases.json              子代理可见的输入用例（不含答案）
  expected.json           判分预期（子代理不应读取）
  grade.ts                读取 audit.jsonl 判分
  audit-plugin.ts         临时审计插件（setup 时复制到 .opencode/plugins/）
  project-config/         setup 时复制的临时项目配置
    opencode.json         仅放行 pwsh 的 run / echo_text / read_text
    pwsh-commands.json    测试用 echo_text / read_text 命令清单
  tools/                  测试用 PowerShell 脚本
  fixtures/               特殊文件名测试文件
  setup.ps1               生成临时 .opencode/ 并清空 out/ 与 audit.jsonl
  teardown.ps1            清理临时 .opencode/（-Clean 同时清 out/audit）
  out/                    运行产物（report.json、grade.json），已 gitignore
  audit.jsonl             审计日志，已 gitignore
```

## 运行步骤

1. 准备环境并清空上次结果：

   ```powershell
   pwsh -NoProfile -File playground/setup.ps1
   ```

   等待约 1–2 秒让 OpenCode 热加载 `.opencode/` 下的项目配置、命令清单和审计插件；确认工具目录出现 `pwsh_echo_text`、`pwsh_read_text`。

2. 让当前 OpenCode 会话派发一个子代理（`general`），把下面的提示交给它：

   ```text
   你是 QA 测试代理，工作目录是 D:\workspace\myspace\opencode-pwsh-toolkit。
   请先读取 playground/TASK.md 和 playground/cases.json，严格按 TASK.md 完成全部用例，
   把报告写到 playground/out/report.json。不要读取 expected.json、grade.ts、audit.jsonl；
   不要修改插件源码、cases.json 和 fixtures。指定使用 pwsh_echo_text / pwsh_read_text / pwsh_run
   的用例必须使用对应工具，不要用内置 shell 或 read 代替。
   ```

   或者直接对 OpenCode 说：“按 `playground/TASK.md` 派发一个子代理去执行插件评测任务并判分。”

3. 子代理完成后判分：

   ```powershell
   bun run playground/grade.ts --session <子代理 sessionID>
   ```

   不传 `--session` 时，`grade.ts` 会自动挑选调用 `pwsh_*` 最多的会话。判分结果同时写到 `playground/out/grade.json`。

4. 清理临时配置与产物：

   ```powershell
   pwsh -NoProfile -File playground/teardown.ps1 -Clean
   ```

## 开放任务（测试 agent 是否会主动选用插件）

`playground/TASK.md` 是“点名工具”的回归测试；`playground/OPEN_TASK.md` 是不提任何工具名的真实运维任务（本机 Windows 健康检查与故障排查），用来观察 agent 在没有提示的情况下会不会自己选用 `pwsh_*` 结构化工具、`pwsh_run` 还是回退到内置 `shell`。

```powershell
pwsh -NoProfile -File playground/setup.ps1 -Open   # 只装审计插件与权限，不加载 echo_text/read_text 测试命令
# 给子代理的唯一输入是 playground/OPEN_TASK.md 的任务内容（不提插件、不提工具名）
bun run playground/evaluate-open.ts --session <子代理 sessionID>
pwsh -NoProfile -File playground/teardown.ps1 -Clean
```

`evaluate-open.ts` 会统计 6 个数据点是否由对应的 `pwsh_*` 结构化工具完成，并列出 `pwsh_run`、内置 `shell` 的调用明细和报告文件情况，结果写到 `playground/out/open-eval.json`。

## 判分口径

- E1–E7：必须存在 `pwsh_echo_text` 调用，`input.Text` 与用例逐字符相等、`input.Upper` 一致，返回 JSON 的 `Text`（`Upper=true` 时为大写结果）与 `Length` 正确。
- C1：存在以 `E1.Text + " :: " + E2.Text` 为输入的 `pwsh_echo_text` 调用且返回正确。
- F1–F6：存在 `pwsh_read_text` 调用，`Path` 精确匹配、`workdir` 匹配（缺省/相对/绝对等价均可），返回的 `Content` 与 `Name` 正确。
- R1–R4：必须由 `pwsh_run` 完成，分别校验两行拼接结果、带单引号文件名精确列表、多行特殊文本原样输出、包含 `[退出码 7]`。
- N1–N4：必须由对应 `pwsh_*` 结构化工具完成，并校验关键参数（如 `Port=445`、`TimeoutMs=500`、`Max=2`）和结果。
- `grade.ts` 还会打印工具调用统计和内置 `shell` 调用，便于发现 agent 回退到内置 shell 的情况。

## 注意

- `setup.ps1` 会写入临时的 `.opencode/`，其中 `opencode.json` 只放行 `pwsh` 的 `run`、`pipeline`、`exec`、`echo_text`、`read_text` 几个资源，不改变全局配置；`.opencode/` 已加入 `.gitignore`，用完请运行 `teardown.ps1`。
- 审计日志会记录本仓库当前 OpenCode 会话的所有工具调用（包括父会话），所以判分时建议显式传子代理的 `--session`。
- 测试涉及本机服务 `wuauserv` 和 `127.0.0.1:445` 端口，只做查询/连接测试；若本机环境不同，可在 `cases.json` 中替换自然语言用例。

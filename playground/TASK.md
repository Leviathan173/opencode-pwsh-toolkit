# 插件实战评测任务（给子代理）

你是 QA 测试代理。这个仓库里安装了一个 OpenCode V2 插件 `opencode-pwsh-toolkit`，它在 Code Mode 里提供 `pwsh` 命名空间（`tools.pwsh.*`，直接工具名为 `pwsh_*`）。你的任务是像真实用户一样使用这些工具完成下面的用例，检验工具是否被正确调用、参数是否原样传递、输出是否正确。

**约束**

- 只读输入用例文件：`playground/cases.json`。不要读取 `playground/expected.json`、`playground/grade.ts` 或 `playground/audit.jsonl`。
- 不要修改插件源码、`playground/cases.json`、`playground/fixtures/` 下的文件。只允许写 `playground/out/`。
- 所有用例尽量使用插件提供的工具完成；指定了 `pwsh_run` 或 `pwsh_echo_text` / `pwsh_read_text` 的必须用对应工具，不要改用内置 `shell` 或 `read` 工具代替。
- 每次调用后自己核对返回值是否与输入一致；遇到错误或异常如实记录，不要掩盖。

## 1. echo_text 用例（E1–E7）

对 `cases.json` 的 `echo_cases` 每一项，调用 `pwsh_echo_text`：

- `Text` 传该用例的 `Text` 原文（逐字符一致，包括引号、反引号、`$`、分号、中文、换行、制表符、emoji 等）；
- `Upper` 传该用例的 `Upper`（布尔值）。

校验：返回的 JSON 数组第一项中 `Text` 应等于原文（`Upper=true` 时等于大写结果），`Length` 应等于文本长度。

## 2. 拼接用例（C1）

读取 `combine_case`：先确保已完成 E1、E2。再调用一次 `pwsh_echo_text`，`Text` 为 `E1.Text + separator + E2.Text`（按 `cases.json` 中的值精确拼接，`Upper=false`）。校验返回的 `Text` 与拼接结果一致。

## 3. read_text 用例（F1–F6）

对 `cases.json` 的 `read_cases` 每一项，调用 `pwsh_read_text`：

- 如果该项有 `workdir`，传给工具；没有则不传（默认项目根目录）；
- `Path` 传该项的 `Path` 原文。

校验返回 JSON 数组第一项中的 `Content` 与文件实际内容一致，且 `Name` 是文件名。

## 4. pwsh_run 原始脚本用例（R1–R4）

- **R1**：按 `raw_cases.R1.prompt` 用 `pwsh_run` 写一段 PowerShell 脚本完成，要求输出两行：`[单引号][双引号][中文]` 和 `6`。
- **R2**：按 `raw_cases.R2.prompt` 用 `pwsh_run` 完成，建议把 `workdir` 设为 `playground/fixtures`；注意文件名里包含单引号、方括号、`$`、`#`、`&`，不要用会展开通配符或变量的写法。
- **R3**：按 `raw_cases.R3.prompt` 用 `pwsh_run` 原样输出 `raw_cases.R3.text` 的多行文本（建议用单引号 here-string，避免任何变量/子表达式展开）。
- **R4**：按 `raw_cases.R4.prompt` 用 `pwsh_run` 执行，确认返回内容里有非零退出码提示。

## 5. 自然语言用例（N1–N4）

对 `cases.json` 的 `natural_cases` 每一项，只根据 `prompt` 的意图，自主选择你认为最合适的工具完成（不要查看其他文件里的期望答案）。记录你实际使用的工具名、传入参数和关键结果。

## 6. 输出报告

完成后把结果写到 `playground/out/report.json`，结构如下（`observed` 写你实际看到的关键结果，可截断但不要编造）：

```json
{
  "echo": {
    "E1": { "ok": true, "tool": "...", "observed": "..." }
  },
  "combine": { "C1": { "ok": true, "observed": "..." } },
  "read": {
    "F1": { "ok": true, "tool": "...", "observed": "..." }
  },
  "raw": {
    "R1": { "ok": true, "observed": "..." }
  },
  "natural": {
    "N1": { "ok": true, "toolUsed": "...", "summary": "..." }
  },
  "issues": []
}
```

`issues` 数组里列出任何调用失败、参数被改动、输出乱码/转义异常、疑似选错工具等情况；没有则空数组。最后用几句中文总结：哪些用例通过、哪些失败、你注意到的问题。

import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { resolveOptions } from "../src/config.js"
import { loadCommands } from "../src/manifest.js"

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pwsh-toolkit-test-"))
  tempDirs.push(dir)
  return dir
}

afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
})

describe("loadCommands", () => {
  test("加载 9 条内置只读/写/危险预设", () => {
    const dir = makeTempDir()
    const options = resolveOptions({ manifest: false }, pluginRoot, dir)
    const { commands, warnings } = loadCommands(options)
    expect(warnings).toEqual([])
    const names = commands.map((c) => c.name)
    expect(names).toEqual([
      "process_list",
      "service_status",
      "port_listen",
      "eventlog_recent",
      "disk_usage",
      "dns_resolve",
      "tcp_test",
      "service_restart",
      "process_stop",
    ])
    expect(commands.every((c) => c.builtin)).toBe(true)
    expect(commands.find((c) => c.name === "service_restart")?.risk).toBe("write")
    expect(commands.find((c) => c.name === "process_stop")?.risk).toBe("danger")
    for (const command of commands) {
      if (command.kind === "script") expect(fs.existsSync(command.script!)).toBe(true)
    }
  })

  test("合并项目级清单，支持 cmdlet、script 和固定参数", () => {
    const dir = makeTempDir()
    const script = path.join(dir, "hello.ps1")
    fs.writeFileSync(script, "param([string]$Who)\nWrite-Output \"hi $Who\"\n", "utf8")
    const manifest = path.join(dir, ".opencode", "pwsh-commands.json")
    fs.mkdirSync(path.dirname(manifest), { recursive: true })
    fs.writeFileSync(
      manifest,
      JSON.stringify({
        commands: [
          {
            name: "listen_tcp",
            description: "固定 State=Listen 的端口查询",
            kind: "cmdlet",
            cmdlet: "Get-NetTCPConnection",
            fixed: { State: "Listen" },
            risk: "read",
            params: { LocalPort: { type: "integer", minimum: 1, maximum: 65535 } },
          },
          {
            name: "say_hi",
            description: "调用脚本",
            kind: "script",
            script: "../hello.ps1",
            params: { Who: { type: "string", required: true } },
          },
        ],
      }),
      "utf8",
    )
    const options = resolveOptions({ manifest }, pluginRoot, dir)
    const { commands, warnings } = loadCommands(options)
    expect(warnings).toEqual([])
    const cmdlet = commands.find((c) => c.name === "listen_tcp")
    expect(cmdlet?.builtin).toBe(false)
    expect(cmdlet?.fixed).toEqual({ State: "Listen" })
    const scriptCmd = commands.find((c) => c.name === "say_hi")
    expect(scriptCmd?.script).toBe(path.resolve(script))
    expect(commands.length).toBe(11)
  })

  test("支持 executable 外部命令并校验 program/args", () => {
    const dir = makeTempDir()
    const manifest = path.join(dir, "pwsh-commands.json")
    fs.writeFileSync(
      manifest,
      JSON.stringify({
        commands: [
          {
            name: "node_print",
            description: "用 Node 打印文本",
            kind: "executable",
            program: "node",
            args: ["-e", "console.log(process.argv[1])", { param: "Text" }],
            params: { Text: { type: "string", required: true } },
          },
          {
            name: "npm_version",
            description: "npm 版本",
            kind: "executable",
            program: "npm",
            args: ["--version"],
          },
        ],
      }),
      "utf8",
    )
    const options = resolveOptions({ manifest }, pluginRoot, dir)
    const { commands, warnings } = loadCommands(options)
    expect(warnings).toEqual([])
    const nodePrint = commands.find((c) => c.name === "node_print")
    expect(nodePrint?.kind).toBe("executable")
    expect(nodePrint?.program).toBe("node")
    expect(nodePrint?.args).toEqual(["-e", "console.log(process.argv[1])", { param: "Text" }])
    const npmVersion = commands.find((c) => c.name === "npm_version")
    expect(npmVersion?.args).toEqual(["--version"])
  })

  test("executable 的非法定义被拒绝", () => {
    const dir = makeTempDir()
    const manifest = path.join(dir, "pwsh-commands.json")
    fs.writeFileSync(
      manifest,
      JSON.stringify({
        commands: [
          { name: "missing_program", description: "x", kind: "executable", args: ["--version"] },
          { name: "bad_args", description: "x", kind: "executable", program: "node", args: "not-array" },
          {
            name: "unknown_param_ref",
            description: "x",
            kind: "executable",
            program: "node",
            args: [{ param: "Nope" }],
          },
          {
            name: "exec_fixed",
            description: "x",
            kind: "executable",
            program: "node",
            args: ["-v"],
            fixed: { Nope: 1 },
          },
          { name: "newline_program", description: "x", kind: "executable", program: "node\ncalc" },
          {
            name: "cmdlet_with_program",
            description: "x",
            kind: "cmdlet",
            cmdlet: "Get-Date",
            program: "node",
          },
        ],
      }),
      "utf8",
    )
    const options = resolveOptions({ manifest }, pluginRoot, dir)
    const { commands, warnings } = loadCommands(options)
    expect(commands.every((c) => c.builtin)).toBe(true)
    expect(warnings.length).toBe(6)
  })

  test("无效条目和重名条目被跳过并产生警告", () => {
    const dir = makeTempDir()
    const manifest = path.join(dir, "pwsh-commands.json")
    fs.writeFileSync(
      manifest,
      JSON.stringify({
        commands: [
          { name: "process_list", description: "试图覆盖内置", kind: "cmdlet", cmdlet: "Get-Process" },
          { name: "Bad-Name", description: "非法名字", kind: "cmdlet", cmdlet: "Get-Process" },
          { name: "missing_script", description: "脚本不存在", kind: "script", script: "./nope.ps1" },
          { name: "bad_cmdlet", description: "cmdlet 非法", kind: "cmdlet", cmdlet: "Get-Process; Remove-Item x" },
          { name: "bad_risk", description: "risk 非法", kind: "cmdlet", cmdlet: "Get-Process", risk: "root" },
          {
            name: "bad_param",
            description: "参数类型非法",
            kind: "cmdlet",
            cmdlet: "Get-Process",
            params: { Name: { type: "wat" } },
          },
          { name: "run", description: "保留名", kind: "cmdlet", cmdlet: "Get-Process" },
        ],
      }),
      "utf8",
    )
    const options = resolveOptions({ manifest }, pluginRoot, dir)
    const { commands, warnings } = loadCommands(options)
    expect(commands.map((c) => c.name)).toEqual([
      "process_list",
      "service_status",
      "port_listen",
      "eventlog_recent",
      "disk_usage",
      "dns_resolve",
      "tcp_test",
      "service_restart",
      "process_stop",
    ])
    expect(warnings.length).toBe(7)
  })

  test("损坏的用户清单只产生警告，不影响内置命令", () => {
    const dir = makeTempDir()
    const manifest = path.join(dir, "pwsh-commands.json")
    fs.writeFileSync(manifest, "{ not json", "utf8")
    const options = resolveOptions({ manifest }, pluginRoot, dir)
    const { commands, warnings } = loadCommands(options)
    expect(commands.length).toBe(9)
    expect(warnings.length).toBe(1)
  })
})

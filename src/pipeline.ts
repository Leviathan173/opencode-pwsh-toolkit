import type { ResolvedOptions } from "./types.js"

export const PIPELINE_OPERATORS = [
  "eq",
  "ne",
  "gt",
  "ge",
  "lt",
  "le",
  "like",
  "notlike",
  "match",
  "notmatch",
  "contains",
  "in",
] as const

export type PipelineOperator = (typeof PIPELINE_OPERATORS)[number]

export interface PipelineFilter {
  property: string
  operator: PipelineOperator
  value: unknown
}

export interface PipelineSort {
  property: string
  descending: boolean
}

export interface ValidatedPipelineInput {
  cmdlet: string
  params: Record<string, unknown>
  where: PipelineFilter[]
  sort: PipelineSort[]
  select: string[]
  limit?: number
  workdir?: string
  timeoutMs?: number
}

const CMDLET_RE = /^(?:[A-Za-z0-9_.]+\\)?[A-Za-z][A-Za-z0-9]*-[A-Za-z][A-Za-z0-9]*$/
const PARAM_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

export const PIPELINE_INPUT_SCHEMA = {
  type: "object",
  properties: {
    cmdlet: {
      type: "string",
      description: "管道起始 cmdlet，例如 Get-ChildItem、Get-Process、Get-Service、Get-NetTCPConnection、Get-WinEvent、Get-PSDrive 等（也支持 Module\\Cmdlet 写法）。",
    },
    params: {
      type: "object",
      description:
        "传给起始 cmdlet 的参数键值对，如 {\"Path\":\".\",\"Recurse\":true,\"File\":true}。参数按键值 splatting 传递，不需要 shell 引号转义。",
      additionalProperties: true,
    },
    where: {
      type: "array",
      description: "按顺序追加 Where-Object 过滤条件（AND 关系），属性支持点号嵌套路径。",
      items: {
        type: "object",
        properties: {
          property: { type: "string", description: "属性名，如 Length、Name、LastWriteTime、Status、CPU。" },
          operator: {
            type: "string",
            enum: [...PIPELINE_OPERATORS],
            description: "比较操作符：eq/ne/gt/ge/lt/le/like/notlike/match/notmatch/contains/in。",
          },
          value: {
            description: "比较目标值；in 传数组，contains 判断字符串包含或集合包含。",
          },
        },
        required: ["property", "operator", "value"],
        additionalProperties: false,
      },
    },
    sort: {
      type: "array",
      description: "Sort-Object 排序条件，可给多个。",
      items: {
        type: "object",
        properties: {
          property: { type: "string", description: "排序属性名。" },
          descending: { type: "boolean", default: false, description: "是否降序，默认 false。" },
        },
        required: ["property"],
        additionalProperties: false,
      },
    },
    select: {
      type: "array",
      items: { type: "string" },
      description: "要保留的属性名列表（Select-Object -Property）；不传则返回完整对象（会清洗成简单 JSON）。",
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 1000,
      description: "最多返回的对象数量（Select-Object -First），在过滤/排序/选择之后应用。",
    },
    workdir: {
      type: "string",
      description: "执行管道的工作目录（绝对路径或相对当前项目根目录）。默认项目根目录，越出项目目录需要额外授权。",
    },
    timeoutMs: {
      type: "integer",
      minimum: 1000,
      description: "超时毫秒数，默认 30000。",
    },
  },
  required: ["cmdlet"],
  additionalProperties: false,
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isPrimitive(value: unknown): boolean {
  return value === null || ["string", "number", "boolean"].includes(typeof value)
}

export function validatePipelineInput(raw: unknown, options: ResolvedOptions): ValidatedPipelineInput {
  if (!isRecord(raw)) throw new Error("工具输入必须是对象")
  for (const key of Object.keys(raw)) {
    if (!["cmdlet", "params", "where", "sort", "select", "limit", "workdir", "timeoutMs"].includes(key)) {
      throw new Error(`未知参数: ${key}`)
    }
  }

  if (typeof raw.cmdlet !== "string" || !CMDLET_RE.test(raw.cmdlet)) {
    throw new Error("cmdlet 必须是合法的 PowerShell cmdlet 名（如 Get-ChildItem）")
  }
  const cmdlet = raw.cmdlet

  const params: Record<string, unknown> = {}
  if (raw.params !== undefined) {
    if (!isRecord(raw.params)) throw new Error("params 必须是对象")
    for (const [name, value] of Object.entries(raw.params)) {
      if (!PARAM_NAME_RE.test(name)) throw new Error(`参数名非法: ${name}`)
      if (Array.isArray(value)) {
        if (!value.every(isPrimitive)) throw new Error(`参数 ${name} 的数组元素必须是基本类型`)
      } else if (!isPrimitive(value)) {
        throw new Error(`参数 ${name} 的值必须是基本类型或基本类型数组`)
      }
      params[name] = value
    }
  }

  const where: PipelineFilter[] = []
  if (raw.where !== undefined) {
    if (!Array.isArray(raw.where)) throw new Error("where 必须是数组")
    for (const [index, item] of raw.where.entries()) {
      if (!isRecord(item)) throw new Error(`where[${index}] 必须是对象`)
      for (const key of Object.keys(item)) {
        if (!["property", "operator", "value"].includes(key)) throw new Error(`where[${index}] 含未知字段: ${key}`)
      }
      if (typeof item.property !== "string" || item.property.trim().length === 0) {
        throw new Error(`where[${index}].property 必须是非空字符串`)
      }
      if (typeof item.operator !== "string" || !(PIPELINE_OPERATORS as readonly string[]).includes(item.operator)) {
        throw new Error(`where[${index}].operator 必须是 ${PIPELINE_OPERATORS.join(" / ")}`)
      }
      if (!("value" in item)) throw new Error(`where[${index}] 缺少 value`)
      const operator = item.operator as PipelineOperator
      const value = item.value
      if (operator === "in") {
        if (!Array.isArray(value) || !value.every(isPrimitive)) {
          throw new Error(`where[${index}].value 在 in 操作符下必须是基本类型数组`)
        }
      } else if (operator === "like" || operator === "notlike" || operator === "match" || operator === "notmatch") {
        if (typeof value !== "string") throw new Error(`where[${index}].value 在 ${operator} 操作符下必须是字符串`)
      } else if (operator === "contains") {
        if (typeof value !== "string" && !isPrimitive(value)) {
          throw new Error(`where[${index}].value 在 contains 操作符下必须是字符串或基本类型`)
        }
      } else if (!isPrimitive(value)) {
        throw new Error(`where[${index}].value 必须是基本类型`)
      }
      where.push({ property: item.property, operator, value })
    }
  }

  const sort: PipelineSort[] = []
  if (raw.sort !== undefined) {
    if (!Array.isArray(raw.sort)) throw new Error("sort 必须是数组")
    for (const [index, item] of raw.sort.entries()) {
      if (!isRecord(item)) throw new Error(`sort[${index}] 必须是对象`)
      for (const key of Object.keys(item)) {
        if (!["property", "descending"].includes(key)) throw new Error(`sort[${index}] 含未知字段: ${key}`)
      }
      if (typeof item.property !== "string" || item.property.trim().length === 0) {
        throw new Error(`sort[${index}].property 必须是非空字符串`)
      }
      if (item.descending !== undefined && typeof item.descending !== "boolean") {
        throw new Error(`sort[${index}].descending 必须是布尔值`)
      }
      sort.push({ property: item.property, descending: item.descending === true })
    }
  }

  const select: string[] = []
  if (raw.select !== undefined) {
    if (!Array.isArray(raw.select) || !raw.select.every((item) => typeof item === "string" && item.length > 0)) {
      throw new Error("select 必须是非空字符串数组")
    }
    select.push(...(raw.select as string[]))
  }

  let limit: number | undefined
  if (raw.limit !== undefined) {
    if (typeof raw.limit !== "number" || !Number.isInteger(raw.limit) || raw.limit < 1 || raw.limit > 1000) {
      throw new Error("limit 必须是 1-1000 的整数")
    }
    limit = raw.limit
  }

  let workdir: string | undefined
  if (raw.workdir !== undefined) {
    if (typeof raw.workdir !== "string" || raw.workdir.trim().length === 0) throw new Error("workdir 必须是非空字符串")
    workdir = raw.workdir
  }

  let timeoutMs: number | undefined
  if (raw.timeoutMs !== undefined) {
    if (
      typeof raw.timeoutMs !== "number" ||
      !Number.isInteger(raw.timeoutMs) ||
      raw.timeoutMs < 1000 ||
      raw.timeoutMs > options.maxTimeoutMs
    ) {
      throw new Error(`timeoutMs 必须是 1000-${options.maxTimeoutMs} 之间的整数`)
    }
    timeoutMs = raw.timeoutMs
  }

  return { cmdlet, params, where, sort, select, limit, workdir, timeoutMs }
}

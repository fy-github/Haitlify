import { buildCurlCommand, type ExecutableRequest } from './apiExecution'
import { decodeRepeated, isSensitiveKey, redactInlineSecrets } from './automationReportExport'

export interface CurlContext {
  caseId: string
  title: string
  project: string
  module: string
  environment: string
  authHeader?: string
  hidePath: boolean
}

const masked = '[REDACTED]'
const credentialKey = (name: string) => {
  const key = decodeRepeated(name)
  return key === masked || isSensitiveKey(key) ||
    /(?:token|password|secret|credential|signature|sessionid|api_?key|authkey|cookie)/i.test(key)
}
export const containsCredentialPath = (params: Record<string, string>) =>
  Object.keys(params || {}).some(credentialKey)

function safeText(value: string) {
  // Preserve the original encoding when the export redactor finds nothing to hide.
  const result = redactInlineSecrets(value)
  if (result.includes(masked)) return masked
  const decoded = decodeRepeated(value)
  if (/\beyJ[\w-]+\.[\w-]+\.[\w-]+/.test(decoded)) return masked
  if (/(?:password|token|cookie|secret|authorization|api[-_]?key|credential|signature)["']?\s*[:=]/i.test(decoded)) return masked
  return value
}

function safeValue(value: unknown): unknown {
  if (typeof value === 'string') return safeText(value)
  if (Array.isArray(value)) return value.map(safeValue)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([name, v]) =>
    [name, credentialKey(name) ? masked : safeValue(v)]))
}

function safeUrl(raw: string, hidePath: boolean) {
  try {
    const url = new URL(raw)
    if (!['https:', 'http:'].includes(url.protocol)) return masked
    const params = new URLSearchParams()
    let changed = Boolean(url.username || url.password || url.hash || hidePath)
    url.username = url.password = url.hash = ''
    if (hidePath || safeText(url.pathname) === masked || /\/(?:tokens?|password|secret|api[-_]?key|auth)\//i.test(decodeRepeated(url.pathname))) {
      url.pathname = '/' + masked
      changed = true
    }
    for (const [name, value] of url.searchParams) {
      const clean = credentialKey(name) ? masked : safeText(value)
      params.append(name, clean)
      if (clean !== value) changed = true
    }
    if (!changed) return raw
    url.search = params.toString()
    return url.toString()
  } catch { return masked }
}

export function queryPairs(raw: string): [string, string][] {
  try { return Array.from(new URL(raw).searchParams.entries()) }
  catch { return [] }
}

export function maskedPreview(request: ExecutableRequest, context?: CurlContext) {
  const headers = Object.fromEntries(Object.entries(request.headers).map(([name, value]) => {
    const sensitive = credentialKey(name) || name.toLowerCase() === context?.authHeader?.trim().toLowerCase()
    const hidden = /^Bearer\s/i.test(value) ? 'Bearer <TOKEN>' : masked
    return [name, sensitive ? hidden : safeText(value)]
  }))
  const safe: ExecutableRequest = {
    ...request, url: safeUrl(request.url, !!context?.hidePath),
    headers, body: safeValue(request.body),
    assertions: (request.assertions || []).map(safeText)
  }
  return { request: safe, command: buildCurlCommand(safe) }
}

export function commandTokens(line: string) {
  const match = /^(\s*)(curl -X|--data|-H)(\s+)(.*)$/.exec(line)
  if (!match) return [{ text: line, tone: '' }]
  const [, indent, flag, space, value] = match
  const continuation = value.endsWith(' \\') ? ' \\' : ''
  const argument = value.slice(0, value.length - continuation.length)
  return [
    { text: indent + flag + space, tone: flag === 'curl -X' ? 'cmd' : 'flag' },
    ...argument.split(/(<TOKEN>|\[REDACTED\])/).map(text => ({
      text, tone: text === '<TOKEN>' || text === masked ? 'secret' : 'str'
    })),
    { text: continuation, tone: 'slash' }
  ]
}

import { describe, expect, it } from 'vitest'
import { buildCurlCommand, type ExecutableRequest } from './apiExecution'
import { commandTokens, containsCredentialPath, maskedPreview, queryPairs } from './curlPreview'

const request: ExecutableRequest = {
  method: 'POST', url: 'https://service.example.org/orders?tag=one&tag=two',
  headers: { Accept: 'application/json' }, body: { title: "O'Brien", count: 2 },
  assertions: ['status is ok'], expectedStatus: 200
}

describe('request projection', () => {
  it('keeps ordinary values, escaping, repeated names and the exact command intact', () => {
    const safe = maskedPreview(request)
    expect(safe.request).toEqual(request)
    expect(safe.command).toBe(buildCurlCommand(request))
    expect(queryPairs(safe.request.url)).toEqual([['tag', 'one'], ['tag', 'two']])
    for (const line of safe.command.split('\n')) {
      expect(commandTokens(line).map(token => token.text).join('')).toBe(line)
    }
  })
  it('masks auth, custom headers, cookies, embedded credentials, nested arrays and sensitive URL data', () => {
    const full = {
      ...request, url: 'https://user:sample-pass@example.org/list?tag=one&tag=two&access%255Ftoken=sample-query#sample-hash',
      headers: { AUTHORIZATION: 'Bearer sample-token', Cookie: 'SID=sample-cookie', 'x-team': 'sample-custom', 'X-Api-Key': 'sample-key' },
      body: { entries: [{ password: 'sample-pw', apiKey: 'sample-api' }], name: 'OK', nested: 'token=sample-nested' },
      assertions: ['Bearer sample-assertion']
    }
    const before = JSON.stringify(full)
    const safe = maskedPreview(full, { caseId: 'id', title: '', project: '', module: '', environment: '', authHeader: 'X-Team', hidePath: false })
    expect(JSON.stringify(safe)).not.toContain('sample-')
    expect(safe.command).toContain('Bearer <TOKEN>')
    expect(safe.command).toContain('OK')
    expect(queryPairs(safe.request.url).slice(0, 2)).toEqual([['tag', 'one'], ['tag', 'two']])
    expect(JSON.stringify(full)).toEqual(before)
  })
  it('withholds unsafe paths and malformed URLs without inventing a request body', () => {
    const context = { caseId: 'id', title: '', project: '', module: '', environment: '', hidePath: containsCredentialPath({ accessToken: 'sample' }) }
    const safe = maskedPreview({ ...request, method: 'GET', url: 'https://example.org/sample', body: undefined }, context)
    expect(safe.command).not.toContain('sample')
    expect(safe.command).not.toContain('--data')
    expect(maskedPreview({ ...request, url: 'invalid' }).request.url).toBe('[REDACTED]')
  })
})

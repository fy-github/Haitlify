#!/usr/bin/env node
// Shapes copied from pinned d923a5eb487a17c0a68801bba9ef0f56c81040a8:
// methods_session._resume_response, server._live_session_payload,
// methods_session._resume_live_unpersisted, and session.history {count,messages}.
import readline from 'node:readline'

const STORED = '20261201_120000_abc123'
const LIVE = 'f3c9a1d2'
const MODE = (process.argv.find((a) => a.startsWith('--mode=')) || '--mode=cold').slice(7)
const MESSAGES = [{ role: 'user', content: 'hello' }, { role: 'assistant', content: 'world' }]
const send = (message) => process.stdout.write(JSON.stringify(message) + '\n')
const rl = readline.createInterface({ input: process.stdin })

rl.on('line', (line) => {
  if (!line.trim()) return
  const request = JSON.parse(line)
  const { id, method, params } = request
  const ok = (result) => send({ jsonrpc: '2.0', id, result })
  const fail = (code, message) => send({ jsonrpc: '2.0', id, error: { code, message } })
  if (method === 'session.resume') {
    if (params?.session_id !== STORED) return fail(4007, 'session not found')
    if (MODE === 'cold') return ok({
      session_id: LIVE, resumed: STORED, message_count: MESSAGES.length, messages: MESSAGES,
      messages_omitted: false, info: {}, inflight: null, running: false, session_key: STORED, status: 'idle',
    })
    if (MODE === 'reuse-live') return ok({
      info: {}, message_count: MESSAGES.length, messages: MESSAGES, messages_omitted: false,
      running: false, session_id: LIVE, session_key: STORED, status: 'idle',
    })
    if (MODE === 'unpersisted') return ok({
      session_id: LIVE, stored_session_id: STORED, message_count: MESSAGES.length, messages: MESSAGES, info: {},
    })
    if (MODE === 'deferred') return ok({
      session_id: LIVE, resumed: STORED, message_count: MESSAGES.length, messages: [], hydrating: true,
      info: {}, inflight: null, running: false, session_key: STORED, status: 'resuming',
    })
  }
  if (method === 'prompt.submit') return ok({ status: 'streaming', user_row_id: 1 })
  if (method === 'session.history') return params?.session_id === LIVE
    ? ok({ count: MESSAGES.length, messages: MESSAGES }) : fail(4001, 'session not found')
  if (method === 'session.interrupt') return ok({ status: 'interrupted' })
  return fail(-32601, 'Method not found')
})

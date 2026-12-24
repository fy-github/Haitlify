import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const secrets = 'HAITLIFY_ISOLATED_MYSQL_ROOT_PASSWORD=test-root-password-0123456789\nHAITLIFY_ISOLATED_DB_PASSWORD=test-app-password-0123456789\nHAITLIFY_ISOLATED_SECRET_KEY=dGVzdC1zZWNyZXQta2V5LXZhbHVlLTMyLWJ5dGVzIQ==\nHAITLIFY_ISOLATED_ADMIN_PASSWORD=test-admin-password-0123456789\nHAITLIFY_HERMES_CONTROL_TOKEN=test-hermes-control-token-0123456789\nHAITLIFY_MAGPIE_KEY=test-magpie-caller-key-0123456789\nHAITLIFY_MODEL_BASE_URL=https://model.example.test/v1\n'
function fixture() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'haitlify-query-profile-'))
  for (const sub of ['scripts/preflight', 'deploy/isolated/query-gate', 'deploy/isolated/hermes', 'server/platform']) mkdirSync(path.join(dir, sub), { recursive: true })
  copyFileSync(path.join(root, 'scripts/preflight/environment-preflight.mjs'), path.join(dir, 'scripts/preflight/environment-preflight.mjs'))
  for (const sub of ['deploy/isolated/hermes', 'server/platform']) writeFileSync(path.join(dir, sub, 'Dockerfile'), 'FROM scratch\n')
  let compose = readFileSync(path.join(root, 'deploy/isolated/compose.yaml'), 'utf8')
    .replace(/\n  web-runner:\n[\s\S]*?(?=\n  hermes:)/, '')
    .replace(/\n  web:\n[\s\S]*?(?=\nnetworks:)/, '')
    .replaceAll('haitlify-isolated', 'haitlify-isolated-query-gate')
    .replace('APP_ENV_ID: haitlify-isolated-query-gate', 'APP_ENV_ID: haitlify-isolated')
    .replaceAll('isolated-preflight.json', 'query-gate-preflight.json')
    .replace('context: ../../server/platform', `context: ../../../server/platform\n      args:\n        JAVA_BASE_IMAGE: eclipse-temurin@sha256:${'b'.repeat(64)}`)
    .replace('context: ./hermes', 'context: ../hermes')
    .replace('APP_WEB_AUTOMATION_RUNNER_ENABLED: "true"', 'APP_WEB_AUTOMATION_RUNNER_ENABLED: "false"')
    // 真实 query compose 显式声明回复预算；fixture 从全栈模板派生，需补上同一键才能覆盖取值边界。
    .replace('      APP_ASSISTANT_CONVERSATION_ENABLED: "true"\n',
      '      APP_ASSISTANT_CONVERSATION_ENABLED: "true"\n      APP_ASSISTANT_CONVERSATION_REPLY_TIMEOUT_SECONDS: "240"\n')
    .replace('APP_ASSISTANT_CONVERSATION_MCP_LEASE_CONFIGURE_GATEWAY: "false"', 'APP_ASSISTANT_CONVERSATION_MCP_LEASE_CONFIGURE_GATEWAY: "true"')
    .replace('APP_ASSISTANT_CONVERSATION_MCP_LEASE_CONTROL_URL: ${APP_ASSISTANT_CONVERSATION_MCP_LEASE_CONTROL_URL:-}', 'APP_ASSISTANT_CONVERSATION_MCP_LEASE_CONTROL_URL: http://hermes:9421')
    .replace('APP_ASSISTANT_CONVERSATION_MCP_LEASE_CONTROL_TOKEN: ${HAITLIFY_HERMES_CONTROL_TOKEN:-}', 'APP_ASSISTANT_CONVERSATION_MCP_LEASE_CONTROL_TOKEN: ${HAITLIFY_HERMES_CONTROL_TOKEN:?required}')
    .replace('HERMES_CONTROL_TOKEN: ${HAITLIFY_HERMES_CONTROL_TOKEN:-}', 'HERMES_CONTROL_TOKEN: ${HAITLIFY_HERMES_CONTROL_TOKEN:?required}')
    .replace('HERMES_CONTROL_PORT: "0"', 'HERMES_CONTROL_PORT: "9421"')
    .replace('      HERMES_BRIDGE_PORT: "9420"\n',
      '      HERMES_BRIDGE_PORT: "9420"\n      OPENAI_BASE_URL: https://model.example.test/v1\n')
    .replace('      APP_WEB_AUTOMATION_RUNNER_BASE_URL: http://web-runner:9323\n', '')
    .replace('HAITLIFY_ISOLATED_HERMES_IMAGE:-haitlify-hermes:local', `HAITLIFY_ISOLATED_HERMES_IMAGE:-haitlify-hermes@sha256:${'a'.repeat(64)}`)
  const file = path.join(dir, 'deploy/isolated/query-gate/compose.yaml')
  writeFileSync(file, compose)
  writeFileSync(path.join(dir, 'deploy/isolated/query-gate/.env'), secrets)
  return { dir, file, compose }
}
function check(f, extra = [], profile = 'query-gate') {
  try {
    const stdout = execFileSync('node', ['scripts/preflight/environment-preflight.mjs', 'check', '--profile', profile,
      '--compose', f.file, '--env-file', 'deploy/isolated/query-gate/.env', '--out', 'deploy/isolated/query-gate/.preflight/query-gate-preflight.json',
      '--require-secrets', '--no-host-checks', ...extra], { cwd: f.dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { status: 0, stdout }
  } catch (e) { return { status: e.status, stdout: String(e.stdout) + String(e.stderr) } }
}

test('query-gate entry refuses destructive and unknown actions before docker access', () => {
  for (const action of ['down', 'prune', 'rm', 'runtime', 'start extra']) {
    let result
    try { execFileSync('bash', [path.join(root, 'scripts/preflight/start-query-gate.sh'), ...action.split(' ')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }
    catch (e) { result = e }
    assert.equal(result?.status, 2)
    assert.match(String(result.stderr), /只允许 check\|verify\|start\|status\|stop/)
  }
})

test('query-gate hash verification detects changed config and hash', () => {
  const f = fixture()
  assert.equal(check(f).status, 0)
  const p = JSON.parse(readFileSync(path.join(f.dir, 'deploy/isolated/query-gate/.preflight/query-gate-preflight.json')))
  assert.equal(check(f, ['--expect-hash', p.resolvedConfigHash]).status, 0)
  assert.match(check(f, ['--expect-hash', '0'.repeat(64)]).stdout, /\[FAIL\] config-hash:/)
  writeFileSync(f.file, f.compose.replace('127.0.0.1:38082', '127.0.0.1:38084'))
  assert.match(check(f, ['--expect-hash', p.resolvedConfigHash]).stdout, /\[FAIL\] config-hash:/)
})
test('query-gate is opt-in and rejects unknown policies or mount exceptions', () => {
  const f = fixture()
  assert.equal(check(f, [], 'full').status, 1)
  assert.equal(check(f, [], 'other').status, 2)
  assert.equal(check(f, ['--allow-mount-prefix', f.dir]).status, 2)
})
test('query-gate requires secrets from the private env', () => {
  const f = fixture()
  writeFileSync(path.join(f.dir, 'deploy/isolated/query-gate/.env'), secrets.replace(/HAITLIFY_ISOLATED_DB_PASSWORD=.*\n/, ''))
  assert.equal(check(f).status, 2)
})
test('checked-in query compose passes with test-only credentials', () => {
  const f = fixture()
  writeFileSync(f.file, readFileSync(path.join(root, 'deploy/isolated/query-gate/compose.yaml')))
  copyFileSync(path.join(root, 'deploy/isolated/query-gate/Dockerfile.platform'), path.join(f.dir, 'deploy/isolated/query-gate/Dockerfile.platform'))
  writeFileSync(path.join(f.dir, 'deploy/isolated/query-gate/.env'), secrets + `HAITLIFY_ISOLATED_HERMES_IMAGE=haitlify-hermes@sha256:${'a'.repeat(64)}\nHAITLIFY_QUERY_JAVA_IMAGE=eclipse-temurin@sha256:${'b'.repeat(64)}\n`)
  const r = check(f)
  assert.equal(r.status, 0, r.stdout)
})

test('query-gate MySQL healthcheck authenticates over the final TCP listener', () => {
  const compose = readFileSync(path.join(root, 'deploy/isolated/query-gate/compose.yaml'), 'utf8')
  assert.match(compose, /test: \["CMD-SHELL", "mysqladmin ping -h 127\.0\.0\.1 -P 3306 -u \\\"\$\$MYSQL_USER\\\" -p\\\"\$\$MYSQL_PASSWORD\\\""\]/)
})

const negatives = [
  ['mutable java base', c => c.replace(/eclipse-temurin@sha256:b{64}/, 'eclipse-temurin:21-jdk'), 'query-gate-contract'],
  ['missing container', c => c.replace('    container_name: haitlify-isolated-query-gate-platform\n', ''), 'query-gate-contract'],
  ['other query volume', c => c.replace('name: haitlify-isolated-query-gate-mysql-data', 'name: haitlify-isolated-query-gate-other'), 'query-gate-contract'],
  ['wrong result', c => c.replace('APP_ENV_PREFLIGHT_RESULT: /app/preflight/query-gate-preflight.json', 'APP_ENV_PREFLIGHT_RESULT: /app/preflight/isolated-preflight.json'), 'query-gate-contract'],
  ['missing db url', c => c.replace(/      APP_DB_URL:.*\n/, ''), 'query-gate-contract'],
  ['blank resolved password', c => c.replace(/      APP_DB_PASSWORD:.*\n/, '      APP_DB_PASSWORD: ""\n'), 'query-gate-contract'],
  ['mutable hermes base', c => c.replace(/haitlify-hermes@sha256:a{64}/, 'haitlify-hermes:latest'), 'query-gate-contract'],
  ['runner enabled', c => c.replace('APP_WEB_AUTOMATION_RUNNER_ENABLED: "false"', 'APP_WEB_AUTOMATION_RUNNER_ENABLED: "true"'), 'runner-egress-policy'],
  ['model base not http v1', c => c.replace('OPENAI_BASE_URL: https://model.example.test/v1', 'OPENAI_BASE_URL: ftp://model.example.test'), 'query-gate-contract'],
  ['reply budget too large', c => c.replace('APP_ASSISTANT_CONVERSATION_REPLY_TIMEOUT_SECONDS: "240"', 'APP_ASSISTANT_CONVERSATION_REPLY_TIMEOUT_SECONDS: "5000"'), 'query-gate-contract'],
  ['reply budget too small', c => c.replace('APP_ASSISTANT_CONVERSATION_REPLY_TIMEOUT_SECONDS: "240"', 'APP_ASSISTANT_CONVERSATION_REPLY_TIMEOUT_SECONDS: "5"'), 'query-gate-contract'],
  ['foreign project', c => c.replace('name: haitlify-isolated-query-gate\n', 'name: foreign\n'), 'project-name'],
  ['public port', c => c.replace('127.0.0.1:38082', '0.0.0.0:38082'), 'ports'],
  ['foreign database', c => c.replace('jdbc:mysql://mysql:3306/haitlify_isolated', 'jdbc:mysql://mysql:3306/foreign'), 'environment-values'],
  ['legacy database', c => c.replace('jdbc:mysql://mysql:3306/haitlify_isolated', 'jdbc:mysql://mysql:3306/' + ['ai', 'test', 'platform'].join('_')), 'environment-values'],
  ['extra service', c => c.replace('\nnetworks:', '\n  web:\n    image: nginx:1.27\n\nnetworks:'), 'env-file-sources'],
  ['wrong control URL', c => c.replace('APP_ASSISTANT_CONVERSATION_MCP_LEASE_CONTROL_URL: http://hermes:9421', 'APP_ASSISTANT_CONVERSATION_MCP_LEASE_CONTROL_URL: http://platform:9421'), 'query-gate-contract'],
  ['control token mismatch', c => c.replace('HERMES_CONTROL_TOKEN: ${HAITLIFY_HERMES_CONTROL_TOKEN:?required}', 'HERMES_CONTROL_TOKEN: another-control-token-012345678901234567890'), 'query-gate-contract'],
  ['control token missing', c => c.replace('APP_ASSISTANT_CONVERSATION_MCP_LEASE_CONTROL_TOKEN: ${HAITLIFY_HERMES_CONTROL_TOKEN:?required}', 'APP_ASSISTANT_CONVERSATION_MCP_LEASE_CONTROL_TOKEN: ""').replace('HERMES_CONTROL_TOKEN: ${HAITLIFY_HERMES_CONTROL_TOKEN:?required}', 'HERMES_CONTROL_TOKEN: ""'), 'query-gate-contract'],
]
for (const [name, mutate, id] of negatives) test(`query-gate rejects ${name}`, () => {
  const f = fixture()
  const changed = mutate(f.compose)
  assert.notEqual(changed, f.compose)
  writeFileSync(f.file, changed)
  const result = check(f)
  assert.equal(result.status, 1, result.stdout)
  assert.match(result.stdout, new RegExp(`\\[FAIL\\] ${id}:`))
})

test('query-gate accepts exactly mysql/platform/hermes with isolated identity and result', () => {
  const f = fixture()
  const result = check(f)
  assert.equal(result.status, 0, result.stdout)
  const payload = JSON.parse(readFileSync(path.join(f.dir, 'deploy/isolated/query-gate/.preflight/query-gate-preflight.json')))
  assert.equal(payload.profile, 'query-gate')
  assert.equal(payload.project, 'haitlify-isolated-query-gate')
  assert.equal(payload.verdict, 'PASS')
  assert.match(result.stdout, /query-gate.*Runner.*false/)
})

// 宿主半部回归测试：mock cordis ctx 调 apply()，再用 node:http 真打一遍端点。
import http from 'node:http'
import { pathToFileURL, fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const mod = await import(pathToFileURL(root + 'index.js').href)

const calls = []
let streamScript = 'ok'
let disposeRoute = null

const ctx = {
  webServer: {
    register({ kind, path, handler }) {
      calls.push({ kind, path })
      ctx._handler = handler
      return () => { ctx._handler = null }
    },
  },
  effect(setup) {
    const dispose = setup()
    if (typeof dispose === 'function') disposeRoute = dispose
    return dispose
  },
  llm: {
    async *stream(options) {
      calls.push({ stream: options })
      if (streamScript === 'error') {
        yield { type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMIT' } } }
        return
      }
      yield { type: 'text-delta', index: 0, text: '改写后的' }
      yield { type: 'text-delta', index: 0, text: '提示词正文' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  },
  agentDefaultModel: {
    currentSelection() {
      return { provider: 'deepseek-official', model: 'deepseek-flash' }
    },
  },
}

mod.apply(ctx, {})

const server = http.createServer((req, res) => ctx._handler(req, res))
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`

let pass = 0
let fail = 0
function check(name, ok, extra) {
  if (ok) { pass++; console.log(`  PASS  ${name}`) }
  else { fail++; console.log(`  FAIL  ${name}`, extra ?? '') }
}

console.log(`plugin: name=${mod.name} inject=${JSON.stringify(mod.inject)}`)
console.log(`routes: ${JSON.stringify(calls)}\n`)

let response = await fetch(`${base}/prompt-polish/optimize`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ text: '帮我把这个函数改快点' }),
})
let data = await response.json()
check('POST 正常改写 → 200', response.status === 200, data)
check('拼接所有 text-delta', data.text === '改写后的提示词正文', data)
check('返回实际使用的模型', data.model === 'deepseek-flash', data)

const streamCall = calls.find((c) => c.stream)
check('走 ctx.llm.stream', Boolean(streamCall))
check('带 system prompt', typeof streamCall?.stream?.system === 'string' && streamCall.stream.system.length > 30)
check(
  'messages 形状正确',
  streamCall?.stream?.messages?.[0]?.role === 'user' &&
    streamCall?.stream?.messages?.[0]?.content?.[0]?.type === 'text',
  streamCall?.stream?.messages
)
check('provider/model 来自 agentDefaultModel', streamCall?.stream?.provider === 'deepseek-official')

response = await fetch(`${base}/prompt-polish/optimize`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ text: '   ' }),
})
data = await response.json()
check('空草稿 → 400', response.status === 400, data)

check('GET optimize → 405', (await fetch(`${base}/prompt-polish/optimize`)).status === 405)

response = await fetch(`${base}/prompt-polish/optimize`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: 'http://evil.example' },
  body: JSON.stringify({ text: 'hi' }),
})
check('跨源 → 403', response.status === 403)

streamScript = 'error'
response = await fetch(`${base}/prompt-polish/optimize`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ text: 'hi' }),
})
data = await response.json()
check('模型失败 → 502 且带错误码', response.status === 502 && /RATE_LIMIT/.test(data.error || ''), data)

check('未知路径 → 404', (await fetch(`${base}/prompt-polish/other`)).status === 404)

response = await fetch(`${base}/prompt-polish/health`)
data = await response.json()
check('health → 200 且报告模型', response.status === 200 && data.ok === true && data.model === 'deepseek-flash', data)
check('路由经 ctx.effect 托管，可释放', typeof disposeRoute === 'function')
disposeRoute()
check('dispose 后路由已解除', ctx._handler === null)

server.close()
console.log(`\n结果: ${pass} passed, ${fail} failed`)
process.exitCode = fail === 0 ? 0 : 1

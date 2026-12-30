// dsh-prompt-polish — 宿主半部
//
// 职责：给浏览器半部提供一个同源 HTTP 端点，用 ctx.llm 走一次「一次性」模型调用，
//       把用户正在写的草稿提示词改写成更清晰、更可执行的版本。
//
// 依赖的 cordis 服务：
//   webServer        —— 把 /prompt-polish 挂到本机 Web 服务上
//   llm              —— ctx.llm.stream() 直接发起一次模型请求（不经过 Agent 回合）
//   agentDefaultModel—— currentSelection() 拿当前默认的 { provider, model, reasoningEffort? }
//
// 端点：POST /prompt-polish/optimize   body { text: string }   resp { text: string }

export const name = 'prompt-polish'
export const inject = ['webServer', 'llm', 'agentDefaultModel']

const ROUTE_PREFIX = '/prompt-polish'
const OPTIMIZE_PATH = `${ROUTE_PREFIX}/optimize`
const MAX_DRAFT_CHARS = 12000

const SYSTEM_PROMPT = `你是一位提示词工程师。用户会把正在编辑的一条草稿提示词交给你，你要把它改写成更好的提示词。

改写原则：
1. 保留原始意图、原始语言（中文草稿输出中文，英文草稿输出英文）和原始技术要求。
2. 补全真正缺失的部分：任务目标、执行步骤、约束边界、验收标准、输出格式。能从草稿合理推断的才补，不能推断的不要编造。
3. 把模糊表述改成具体、可执行的表述；删掉重复、口语填充和自相矛盾之处。
4. 绝不臆造文件路径、命令、API 名称、数值、版本号等不可推断的事实。
5. 草稿本身已经清晰时就只做轻微润色，不要为了变长而加长。
6. 保持结构易读：分点、分段、必要的标题都可以用。

输出要求：
只输出改写后的提示词正文。不要解释你做了什么，不要加任何前后缀，不要用 Markdown 代码块包裹，不要加引号。`

// 同源防护：这是本地写接口，浏览器里打开的任何外部网页都能向 127.0.0.1 发请求，
// 必须拒绝跨源来源。带 Origin 的请求要求其 host 与请求 Host 头完全一致
// （dsh 页面同源 fetch 天然满足）；无 Origin（curl、本机进程）放行。
function isSameOrigin(req) {
  const origin = req.headers['origin']
  if (!origin || origin === 'null') return true
  try {
    return new URL(origin).host === (req.headers['host'] || '')
  } catch {
    return false
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(body)
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let data = ''
    req.on('data', (chunk) => {
      data += chunk
      if (data.length > 1e6) {
        req.destroy()
        reject(new Error('body too large'))
      }
    })
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {})
      } catch (err) {
        reject(err)
      }
    })
    req.on('error', reject)
  })
}

// 模型偶尔仍会用 ``` 包裹正文；这里只剥掉「整块被围栏包住」的情况，
// 正文内部的代码块保持原样。
function stripOuterFence(value) {
  const text = String(value ?? '').trim()
  const fenced = /^```[a-zA-Z0-9_-]*\n([\s\S]*?)\n?```$/.exec(text)
  return fenced ? fenced[1].trim() : text
}

export function apply(ctx, config) {
  const temperature = Number.isFinite(config?.temperature) ? config.temperature : 0.2
  const maxTokens = Number.isFinite(config?.maxTokens) ? config.maxTokens : 2048

  async function handle(req, res) {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      if (url.pathname !== OPTIMIZE_PATH && url.pathname !== `${ROUTE_PREFIX}/health`) {
        sendJson(res, 404, { error: 'not found' })
        return
      }
      if (!isSameOrigin(req)) {
        sendJson(res, 403, { error: 'cross-origin request rejected' })
        return
      }

      // 健康检查：确认插件已加载、当前默认模型是什么（重启后用它判断是否生效）。
      if (url.pathname === `${ROUTE_PREFIX}/health`) {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'GET required' })
          return
        }
        const current = ctx.agentDefaultModel?.currentSelection?.()
        sendJson(res, 200, {
          ok: true,
          plugin: name,
          provider: current?.provider ?? null,
          model: current?.model ?? null,
          maxDraftChars: MAX_DRAFT_CHARS,
        })
        return
      }

      if (req.method !== 'POST') {
        sendJson(res, 405, { error: 'POST required' })
        return
      }

      const body = await readJsonBody(req)
      const source = typeof body?.text === 'string' ? body.text.trim() : ''
      if (source.length === 0) {
        sendJson(res, 400, { error: '草稿为空，没有可优化的内容' })
        return
      }
      if (source.length > MAX_DRAFT_CHARS) {
        sendJson(res, 413, { error: `草稿过长，上限 ${MAX_DRAFT_CHARS} 字符` })
        return
      }

      const selection = ctx.agentDefaultModel?.currentSelection?.()
      if (!selection?.provider || !selection?.model) {
        sendJson(res, 409, { error: '没有可用的默认模型，请先在设置里选择模型' })
        return
      }

      const request = {
        provider: selection.provider,
        model: selection.model,
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: [{ type: 'text', text: source }] }],
        temperature,
        maxTokens,
      }
      if (selection.reasoningEffort) request.reasoningEffort = selection.reasoningEffort

      let streamed = ''
      let failure = null
      for await (const chunk of ctx.llm.stream(request)) {
        if (chunk?.type === 'text-delta') {
          streamed += chunk.text ?? ''
        } else if (chunk?.type === 'finish') {
          const kind = chunk.reason?.kind
          if (kind === 'error' || kind === 'aborted') failure = chunk.reason.failure
        }
      }

      if (failure) {
        const code = failure?.code ?? 'unknown'
        sendJson(res, 502, { error: `模型调用失败（${code}）` })
        return
      }

      const polished = stripOuterFence(streamed)
      if (!polished) {
        sendJson(res, 502, { error: '模型没有返回内容，请重试' })
        return
      }

      sendJson(res, 200, { text: polished, provider: selection.provider, model: selection.model })
    } catch (err) {
      sendJson(res, 500, { error: err?.message ?? String(err) })
    }
  }

  // DSH 0.4 的 webServer.register 只返回 disposer；交给 ctx.effect 托管，
  // 让插件卸载/重载时释放路由，避免 duplicate route 阻断重挂载。
  const registerRoute = () => ctx.webServer.register({ kind: 'prefix', path: ROUTE_PREFIX, handler: handle })
  if (typeof ctx.effect === 'function') ctx.effect(() => registerRoute())
  else registerRoute()
}

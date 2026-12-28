// 浏览器半部回归测试：bundle 能被加载、注册到正确的槽、bundle id 与包名一致。
//
// 这里的核心断言不是「id 等于我写的那个字符串」，而是「id 等于 package.json 的 name」。
// 用硬编码字符串当期望值，等于把自己的假设固化成测试，错误会被测成通过。
import fs from 'node:fs'
import { pathToFileURL, fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

let captured = null
const fakeReact = {
  createElement() { return null },
  useState(initial) { return [initial, () => {}] },
  useRef(value) { return { current: value } },
  useEffect() {},
  useCallback(fn) { return fn },
}

globalThis.window = {
  __ModuleLoader__: {
    load(entry) {
      captured = entry
      captured.moduleExports = entry.factory((name) => {
        if (name === 'react') return fakeReact
        throw new Error(`unexpected require: ${name}`)
      })
    },
  },
}

await import(pathToFileURL(root + 'lib/client.js').href)

let pass = 0
let fail = 0
function check(name, ok, extra) {
  if (ok) { pass++; console.log(`  PASS  ${name}`) }
  else { fail++; console.log(`  FAIL  ${name}`, extra ?? '') }
}

check(
  'bundle id === package.json name（client-modules 硬要求）',
  captured?.id === pkg.name,
  `bundle="${captured?.id}" package="${pkg.name}" —— 不等会导致 duplicate factory registration，整个应用打不开`
)

const ex = captured?.moduleExports
check('导出 apply', typeof ex?.apply === 'function')
check('导出 inject = ["slots"]', Array.isArray(ex?.inject) && ex.inject.includes('slots'), ex?.inject)

const injects = []
const registers = []
const ctx = {
  slots: {
    inject(name, factory) { injects.push(name); return factory() },
    register(options, component) {
      registers.push({ options, component })
      return { dispose() {} }
    },
  },
}
ex.apply(ctx)

check('只注入 conversation.input.left', injects.length === 1 && injects[0] === 'conversation.input.left', injects)
check('注册同名槽', registers[0]?.options?.name === 'conversation.input.left', registers[0]?.options)
check('槽条目 id 稳定', registers[0]?.options?.id === 'prompt-polish')
check('order 为数字', typeof registers[0]?.options?.order === 'number')
check('组件是函数', typeof registers[0]?.component === 'function')

const Comp = registers[0].component
let crashed = null
let out
try { out = Comp({}) } catch (err) { crashed = err }
check('缺 useInput/inputActions 时安全不渲染', crashed === null && out === null, crashed?.message)

let survived = true
try {
  // 声明槽的 owner 尚未挂载时 inject 工厂可能抛错；这不是渲染期的
  // SlotOwnershipError，也不应拖垮整个客户端启动。
  ex.apply({ slots: { inject() { throw new Error('declared owner unavailable') }, register() { throw new Error('nope') } } })
} catch { survived = false }
check('槽注册失败被吞掉，不影响启动', survived)

console.log(`\n结果: ${pass} passed, ${fail} failed`)
process.exitCode = fail === 0 ? 0 : 1

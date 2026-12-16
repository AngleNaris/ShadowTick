import { run } from './runtime.mjs'

const [task, ...extra] = process.argv.slice(2)
if (!/^(local|shared):[0-9A-HJKMNP-TV-Z]{26}$/.test(task) || extra.length) {
  throw new Error('用法 npm run delivery:check -- <namespace:TaskRef>')
}
try {
  const readiness = run('workflow', 'delivery', task, 'check')
  if (readiness.delivery !== 'ready_for_complete') throw new Error('缺少正式交付许可')
  console.log(JSON.stringify(readiness))
} catch (error) {
  console.error(error.stdout || error.message)
  process.exitCode = 1
}

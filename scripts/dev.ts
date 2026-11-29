// Runs the relay server and the Vite dev server together; stops both on exit.
import { spawn } from 'node:child_process'

const procs = [
  spawn('node', ['--watch', '--env-file-if-exists=.env', 'server/main.ts'], { stdio: 'inherit', env: { ...process.env, PORT: '8790' } }),
  spawn('npx', ['vite', '--port', process.env.PORT ?? '5190', '--strictPort'], { stdio: 'inherit' }),
]
const stop = () => { for (const p of procs) p.kill(); process.exit() }
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
for (const p of procs) p.on('exit', stop)

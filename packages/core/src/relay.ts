// Run by the ACP agent. Forward bytes only: the host owns MCP, grants and storage.
import { connect } from 'node:net'

const socket = connect(process.argv[2])
process.stdin.pipe(socket).pipe(process.stdout)
socket.on('error', () => {
  process.exitCode = 1
})
process.stdin.on('error', () => socket.destroy())
process.stdout.on('error', () => socket.destroy())
socket.on('close', () => process.stdin.destroy())

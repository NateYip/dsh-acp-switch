import { cp } from 'node:fs/promises'

// The root remains the DSH distribution. Turbo builds its workspace inputs first.
await cp('packages/plugin-dsh/dist', 'dist', { recursive: true })

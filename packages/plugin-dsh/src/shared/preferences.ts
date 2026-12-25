import { z } from 'zod'

export const maxIdleMinutes = 1440

export const preferenceSchema = z.strictObject({
  defaultAgent: z.string().max(8192),
  follow: z.boolean(),
  showChildren: z.boolean(),
  showUsage: z.boolean(),
  syncSwitchContext: z.boolean(),
  shareToolDetails: z.boolean(),
  idleReleaseMinutes: z.number().int().min(0).max(maxIdleMinutes),
  gatewayPort: z.number().int().min(1024).max(65535),
})
export type Preferences = z.infer<typeof preferenceSchema>

export const defaults: Preferences = {
  defaultAgent: '',
  follow: false,
  showChildren: true,
  showUsage: true,
  syncSwitchContext: true,
  shareToolDetails: false,
  idleReleaseMinutes: 15,
  gatewayPort: 39100,
}

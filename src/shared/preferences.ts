import { z } from 'zod'

export const preferenceSchema = z.strictObject({
  defaultAgent: z.string().max(8192),
  follow: z.boolean(),
  showChildren: z.boolean(),
  showUsage: z.boolean(),
  gatewayPort: z.number().int().min(1024).max(65535),
})
export type Preferences = z.infer<typeof preferenceSchema>

export const defaults: Preferences = {
  defaultAgent: '',
  follow: false,
  showChildren: true,
  showUsage: true,
  gatewayPort: 39100,
}

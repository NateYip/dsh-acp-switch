import { isAbsolute } from 'node:path'
import { z } from 'zod'

const text = z
  .string()
  .min(1)
  .max(4096)
  .refine((v) => !v.includes('\0'))
const absolute = text.refine(isAbsolute)
export const key = z.string().regex(/^[A-Za-z_][A-Za-z_0-9]*$/)
const pair = z.object({ name: key, value: z.string() })
const server = z.union([
  z.object({
    name: text,
    command: text,
    args: z.array(text).default([]),
    env: z.array(pair).default([]),
  }),
  z.object({
    name: text,
    type: z.enum(['http', 'sse']),
    url: z.httpUrl(),
    headers: z.array(pair.extend({ name: text })).default([]),
  }),
])
const systemPrompt = z.object({
  mode: z.enum(['append', 'override']).default('append'),
  text: z
    .string()
    .trim()
    .min(1)
    .max(65536)
    .refine((v) => !v.includes('\0')),
})
export const config = z.object({
  registryId: text.optional(),
  name: text,
  command: text,
  args: z
    .array(
      z
        .string()
        .max(4096)
        .refine((s) => !s.includes('\0')),
    )
    .default([]),
  env: z.record(key, z.string()).default({}),
  additionalDirectories: z.array(absolute).default([]),
  mcpServers: z.array(server).default([]),
  systemPrompt: systemPrompt.optional(),
  localTools: z.boolean().default(false),
})

export const savedAgent = config.extend({
  id: text,
  secrets: z.array(key).default([]),
})
export type Agent = z.infer<typeof savedAgent>
export type AgentInput = z.input<typeof config>
export const file = z.object({
  path: text.optional(),
  name: text,
  kind: z.enum(['text', 'image', 'audio', 'binary', 'link']),
  mime: z.string().optional(),
  start: z.number().int().positive().optional(),
  end: z.number().int().positive().optional(),
})
export const draft = z.object({
  text: z.string(),
  refs: z.array(file.extend({ token: text })),
})
export const input = z.object({
  text: z.string(),
  refs: z
    .array(file.extend({ token: text, data: z.string().optional() }))
    .optional(),
})
export type Reference = NonNullable<z.infer<typeof input>['refs']>[number]
export const gatewayQuery = z.object({
  workspacePath: absolute,
  query: z.string().refine((v) => !!v.trim()),
})

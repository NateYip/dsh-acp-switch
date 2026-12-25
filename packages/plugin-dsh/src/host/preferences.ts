import Schema from '@deepseek-ai/schemastery'
import { check } from '../shared/check.js'
import {
  defaults,
  maxIdleMinutes,
  preferenceSchema,
  type Preferences,
} from '../shared/preferences.js'

// Only volatile fields: saving preferences must not dispose live ACP sessions.
export const Config = Schema.object({
  defaultAgent: Schema.string()
    .max(8192)
    .default(defaults.defaultAgent)
    .volatile(),
  follow: Schema.boolean().default(defaults.follow).volatile(),
  showChildren: Schema.boolean().default(defaults.showChildren).volatile(),
  showUsage: Schema.boolean().default(defaults.showUsage).volatile(),
  syncSwitchContext: Schema.boolean()
    .default(defaults.syncSwitchContext)
    .volatile(),
  shareToolDetails: Schema.boolean()
    .default(defaults.shareToolDetails)
    .volatile(),
  idleReleaseMinutes: Schema.number()
    .step(1)
    .min(0)
    .max(maxIdleMinutes)
    .default(defaults.idleReleaseMinutes)
    .volatile(),
  gatewayPort: Schema.number()
    .step(1)
    .min(1024)
    .max(65535)
    .default(defaults.gatewayPort)
    .volatile(),
})

type Raw = Record<string, unknown>
export interface PreferenceContext {
  fiber?: { entry?: object }
  get?(name: 'configEditor'):
    | {
        edit(
          entry: object,
          change: (current: Raw, inherited: Raw) => Raw,
        ): Promise<void>
      }
    | undefined
}
export interface PreferenceStore {
  get(): Preferences
  save(next: Preferences, previous: Preferences): Promise<void>
}

function snapshot(config: ReturnType<typeof Config>): Preferences {
  return {
    defaultAgent: config.defaultAgent.get(),
    follow: config.follow.get(),
    showChildren: config.showChildren.get(),
    showUsage: config.showUsage.get(),
    syncSwitchContext: config.syncSwitchContext.get(),
    shareToolDetails: config.shareToolDetails.get(),
    idleReleaseMinutes: config.idleReleaseMinutes.get(),
    gatewayPort: config.gatewayPort.get(),
  }
}

export function createPreferences(
  ctx: PreferenceContext,
  config: ReturnType<typeof Config>,
): PreferenceStore {
  return {
    get: () => snapshot(config),
    async save(next, previous) {
      const entry = ctx.fiber?.entry
      const editor = ctx.get?.('configEditor')
      check(entry && editor, 'error.preferenceUnavailable')
      const candidate = preferenceSchema.parse(next)
      const expected = preferenceSchema.parse(previous)
      await editor.edit(entry, (current) => {
        // The editor has now reconciled external changes and holds the write lock.
        const latest = snapshot(Config({ ...current }))
        const updated = { ...current }
        for (const field of Object.keys(defaults) as (keyof Preferences)[]) {
          check(latest[field] === expected[field], 'error.preferenceConflict')
          if (candidate[field] !== latest[field])
            updated[field] = candidate[field]
        }
        return updated
      })
    },
  }
}

import {
  RequestError,
  type ElicitationSchema,
  type ElicitationContentValue,
} from '@agentclientprotocol/sdk'
import { Ajv } from 'ajv'
import { fullFormats } from 'ajv-formats/dist/formats.js'
import { RE2JS } from 're2js'
import type { Form, FormField } from '../shared/events.js'

// Translate only ACP's flat field subset. Never compile an agent's arbitrary
// JSON Schema, references, defaults or executable JS regular expressions.
const ajv = new Ajv({ addUsedSchema: false, ownProperties: true })
for (const format of ['date', 'date-time', 'uri', 'email'] as const)
  ajv.addFormat(format, fullFormats[format])
ajv.addKeyword({
  keyword: 'acpPattern',
  type: 'string',
  schemaType: 'string',
  compile(pattern: string) {
    if (pattern.length > 4096) throw RequestError.invalidParams()
    const matcher = RE2JS.compile(pattern)
    return (value: string) => matcher.test(value)
  },
})
const sensitive =
  /password|api[-_ ]?key|secret|token|private[-_ ]?key|credit.?card|密码|密钥|口令|银行卡|验证码/i
function field(s: FormField): object {
  switch (s.type) {
    case 'boolean':
      return { type: s.type }
    case 'integer':
    case 'number':
      return {
        type: s.type,
        minimum: s.minimum ?? undefined,
        maximum: s.maximum ?? undefined,
      }
    case 'string':
      return {
        type: s.type,
        minLength: s.minLength ?? undefined,
        maxLength: s.maxLength ?? undefined,
        format: s.format ?? undefined,
        acpPattern: s.pattern ?? undefined,
        enum: s.enum ?? s.oneOf?.map((x) => x.const),
      }
    case 'array': {
      const values = s.items?.enum ?? s.items?.anyOf?.map((o) => o.const)
      if (!values) throw RequestError.invalidParams()
      return {
        type: 'array',
        uniqueItems: true,
        minItems: s.minItems ?? 0,
        maxItems: s.maxItems ?? 10000,
        items: { type: 'string', enum: values },
      }
    }
    default:
      throw RequestError.invalidParams()
  }
}
export function formSchema(schema: ElicitationSchema) {
  try {
    if (
      !schema.properties ||
      Array.isArray(schema.properties) ||
      !Array.isArray(schema.required ?? []) ||
      schema.required?.some((n) => !Object.hasOwn(schema.properties!, n))
    )
      throw RequestError.invalidParams()
    // SDK has parsed the wire fields. Reject unknown extension tags in field().
    const form: Form = {
      properties: schema.properties as Form['properties'],
      required: schema.required,
    }
    const properties = Object.create(null) as Record<string, object>
    for (const [name, s] of Object.entries(form.properties)) {
      if (
        name in Object.prototype ||
        sensitive.test([name, s.title, s.description].join(' '))
      )
        throw RequestError.invalidParams()
      properties[name] = field(s)
    }
    const validate = ajv.compile<Record<string, ElicitationContentValue>>({
      type: 'object',
      additionalProperties: false,
      required: form.required ?? [],
      properties,
    })
    return { form, validate }
  } catch {
    throw RequestError.invalidParams()
  }
}

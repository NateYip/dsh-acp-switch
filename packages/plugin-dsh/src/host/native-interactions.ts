import type { Agent as DshAgent } from '@deepseek-ai/dsh-agent'
import type { AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions'
import type { InteractionHandler, Reply } from '../core/interaction.js'
import type { Form, VisibleQuestion } from '../shared/events.js'
import { permissionChoices, questionSummary } from '../shared/permission.js'
import type { Agent, Host } from './dsh.js'
import type { TurnAccess } from '../infrastructure/acp/link.js'
import { check } from '../shared/check.js'

const cancel: Reply = { action: 'cancel' }

export function nativeTurn(
  ctx: Host,
  owner: Agent,
  turn: AbortSignal,
  current: () => boolean,
  english: boolean,
): TurnAccess {
  return {
    interact: nativeInteractions(ctx, owner, turn, current, english),
    local() {
      turn.throwIfAborted()
      check(
        ctx.agents.get(owner.id) === owner &&
          owner.session.header?.origin !== 'subagent' &&
          current(),
        'error.bindingChanged',
      )
      const subprocess = ctx.get?.('subprocess')
      return {
        fs: ctx.get?.('fs'),
        policy: () =>
          ctx
            .get?.('sandboxPolicy')
            ?.resolve({ session: (owner as Agent & DshAgent).session }),
        spawn: subprocess?.spawn?.bind(subprocess),
        signal: turn,
      }
    },
  }
}

// DSH answers with labels, ACP expects the schema's values. Keep the ACP form
// for fields that need a typed control, a default or interactive validation.
function projectForm(
  form: Form,
  message: string,
  scope: string,
  english: boolean,
) {
  const questions: AskUserQuestionItem[] = []
  const choices = new Map<string, Map<string, string | boolean>>()
  for (const [id, field] of Object.entries(form.properties)) {
    if (
      !id.trim() ||
      field.default != null ||
      field.format ||
      field.pattern ||
      field.minLength != null ||
      field.maxLength != null ||
      field.minItems != null ||
      field.maxItems != null ||
      field.type === 'number' ||
      field.type === 'integer'
    )
      return
    const multiple = field.type === 'array'
    const list = multiple ? field.items : field
    const options =
      field.type === 'boolean'
        ? [
            { title: english ? 'Yes' : '是', const: true },
            { title: english ? 'No' : '否', const: false },
          ]
        : (list?.oneOf ??
          list?.anyOf ??
          list?.enum?.map((value, i) => ({
            title: list.enumNames?.[i] || value,
            const: value,
          })))
    const question: AskUserQuestionItem = {
      id,
      header: scope,
      question: `${message}\n${field.title || id}${form.required?.includes(id) ? ' *' : ''}`,
      detail: [
        field.description,
        english
          ? 'Do not enter secrets or payment information.'
          : '请勿填写密码、支付信息或密钥。',
      ]
        .filter(Boolean)
        .join('\n'),
    }
    if (options) {
      const values = new Map<string, string | boolean>()
      question.options = []
      for (const option of options) {
        const label = option.title
        // DSH strips recommendation suffixes on submission.
        if (
          !label?.trim() ||
          label !== label.trim() ||
          values.has(label) ||
          /recommended|推荐/i.test(label)
        )
          return
        values.set(label, option.const)
        question.options.push({
          label,
          description:
            'description' in option && typeof option.description === 'string'
              ? option.description
              : undefined,
        })
      }
      if (!values.size) return
      choices.set(id, values)
      question.multiSelect = multiple
    } else if (multiple) return
    questions.push(question)
  }
  return questions.length ? { questions, choices } : undefined
}

function describe(q: VisibleQuestion, scope: string, english: boolean) {
  const { command, detail } = questionSummary(q)
  return [
    english ? 'Allow this ACP operation?' : '允许这次 ACP 操作？',
    scope,
    q.outsideRoot && (english ? 'Outside the workspace' : '目标路径超出工作区'),
    q.sensitiveTarget &&
      (english
        ? 'Sensitive configuration or executable hook'
        : '目标涉及敏感配置或可执行钩子文件'),
    command,
    detail,
  ]
    .filter(Boolean)
    .join('\n')
}

export function nativeInteractions(
  ctx: Host,
  owner: Agent,
  turn: AbortSignal,
  current: () => boolean,
  english: boolean,
): InteractionHandler {
  // The host adapter exposes only a subset of Agent. Forward the actual live
  // instance (never a projection) because DSH scopes requests by object identity.
  const agent = owner as Agent & DshAgent
  return (q, request) => {
    // The child owns the request lifetime, even on a native DSH card.
    // Local I/O still requires the live DSH turn and its sandbox.
    const independent = q.child !== undefined && q.kind !== 'local'
    const signal = independent ? request : AbortSignal.any([turn, request])
    const live = () =>
      !signal.aborted &&
      ctx.agents.get(owner.id) === owner &&
      owner.session.header?.origin !== 'subagent' &&
      current()
    if (!live()) return Promise.resolve(cancel)
    const scope = [q.agent, q.child, q.cwd].filter(Boolean).join(' · ')
    if (q.kind === 'elicitation') {
      if (q.params.mode !== 'form') return
      const service = ctx.get?.('userQuestions')
      if (!service) return
      const form = projectForm(
        q.params.requestedSchema,
        q.params.message,
        scope,
        english,
      )
      if (!form) return
      return service
        .ask({ agent, questions: form.questions, signal })
        .then(({ answers }): Reply => {
          if (!live() || answers.length !== form.questions.length) return cancel
          const byId = new Map(answers.map((answer) => [answer.id, answer]))
          const content: NonNullable<Reply['content']> = Object.create(null)
          for (const { id, multiSelect } of form.questions) {
            const answer = byId.get(id)
            if (!answer || !Array.isArray(answer.selected)) return cancel
            const { selected, custom } = answer
            if (!selected.length && !custom) continue
            const values = form.choices.get(id)
            if (!values) {
              if (selected.length || typeof custom !== 'string') return cancel
              content[id] = custom
            } else {
              if (custom || selected.some((label) => !values.has(label)))
                return cancel
              if (multiSelect)
                content[id] = selected.map((label) => String(values.get(label)))
              else if (selected.length === 1)
                content[id] = values.get(selected[0])!
              else return cancel
            }
          }
          // Interactions validates this against the original ACP schema.
          return Object.keys(content).length
            ? { action: 'accept', content }
            : { action: 'decline' }
        })
    }

    const approval = ctx.get?.('approval')
    const choices =
      q.kind === 'permission' ? permissionChoices(q.params) : undefined
    const policy = () =>
      approval?.overrideOf?.(agent.session) ?? approval?.config?.policy
    if (q.kind === 'permission' && (!choices || choices.remember)) {
      // A one-shot ApprovalService cannot grant persistent access. DSH's
      // dedicated blocking approval intent supports the exact four actions.
      if (policy() === 'never') return Promise.resolve(cancel)
      const service = ctx.get?.('userQuestions')
      if (!choices?.remember || !service) return
      const actions = new Map([
        ['allow_once', choices.approve],
        ['reject_once', choices.reject],
        ['allow_always', choices.remember.approve],
        ['reject_always', choices.remember.reject],
      ])
      return service
        .ask({
          agent,
          signal,
          questions: [
            {
              id: q.id,
              question: english
                ? 'Allow this ACP tool?'
                : '允许 Agent 使用工具？',
              detail: describe(q, scope, english),
              options: [...actions.keys()].map((label) => ({ label })),
              intent: {
                kind: 'approval',
                approve: 'allow_once',
                reject: 'reject_once',
                remember: { approve: 'allow_always', reject: 'reject_always' },
              },
            },
          ],
        })
        .then(({ answers }): Reply => {
          const [answer] = answers
          if (
            !live() ||
            policy() === 'never' ||
            answers.length !== 1 ||
            answer.id !== q.id ||
            answer.custom !== undefined ||
            answer.selected.length !== 1
          )
            return cancel
          const optionId = actions.get(answer.selected[0])
          return optionId ? { optionId } : cancel
        })
    }
    if (!approval) return
    // Command lines and environment values belong in the human-facing
    // description, not in the persistent approval/asked event.
    return approval
      .request({
        agent,
        signal,
        toolName:
          q.kind === 'local'
            ? `acp:${q.params.method}`
            : 'acp:session/request_permission',
        displayReason: {
          en: describe(q, scope, true),
          zh: describe(q, scope, false),
        },
      })
      .then((outcome): Reply => {
        if (!live() || (outcome !== 'allowed-once' && outcome !== 'rejected'))
          return cancel
        const allowed = outcome === 'allowed-once'
        return choices
          ? { optionId: allowed ? choices.approve : choices.reject }
          : { action: allowed ? 'accept' : 'decline' }
      })
  }
}

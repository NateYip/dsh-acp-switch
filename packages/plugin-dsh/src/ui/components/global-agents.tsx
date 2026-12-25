import React from 'react'
import {
  Button,
  Input,
  IconChevronLeftOutlineRegular as Back,
  IconChevronRightOutlineRegular as Next,
  IconPlusOutlineRegular as Plus,
  Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { formatCommand } from '../../shared/command.js'
import type { Agent } from '../../shared/schemas.js'
import type { Props } from '../types.js'
import { t } from '../locales/index.js'
import { Browse, Manual } from './browse.js'
import { AgentIcon } from './icon.js'

function AgentDetails({ s, bus, agent }: Props & { agent: Agent }) {
  const isDefault = s.preferences?.defaultAgent === agent.id
  return (
    <div className="acp-stack">
      <div className="acp-line">
        <AgentIcon
          registryId={agent.registryId}
          name={agent.name}
          size={32}
          boxed
        />
        <strong className="acp-grow">{agent.name}</strong>
        <Button
          variant="outline"
          size="sm"
          disabled={s.pending}
          onClick={() => bus.show('edit', agent.id)}
        >
          {t('settings.edit')}
        </Button>
      </div>
      <code className="acp-tint" dir="ltr">
        {formatCommand(agent)}
      </code>
      <p>{t('agents.disconnect')}</p>
      <section className="acp-group">
        <strong>{t('agents.keychain')}</strong>
        <small>{t('settings.credentials')}</small>
        {agent.secrets.map((name) => (
          <div className="acp-line" key={name}>
            <span className="acp-grow">{name}</span>
            <Button
              size="sm"
              disabled={s.pending}
              onClick={() => {
                if (confirm(t('settings.removeSecret', { name })))
                  void bus.run('secret', { agent: agent.id, name }, () =>
                    bus.update({
                      message: () => t('agents.keyRemoved', { name }),
                    }),
                  )
              }}
            >
              {t('settings.remove')}
            </Button>
          </div>
        ))}
        <form
          className="acp-global-credentials"
          onSubmit={(event) => {
            event.preventDefault()
            if (s.pending) return
            const form = event.currentTarget
            const field = form.elements.namedItem(
              'credential',
            ) as HTMLInputElement
            const name = (
              form.elements.namedItem('variable') as HTMLInputElement
            ).value.trim()
            const value = field.value
            field.value = ''
            void bus.run('secret', { agent: agent.id, name, value }, () => {
              form.reset()
              bus.update({ message: () => t('agents.keySaved', { name }) })
            })
          }}
        >
          <Input
            name="variable"
            required
            autoComplete="off"
            pattern="[A-Za-z_][A-Za-z_0-9]*"
            disabled={s.pending}
            aria-label={t('settings.variable')}
            placeholder={t('settings.variable')}
          />
          <Input
            name="credential"
            required
            autoComplete="new-password"
            type="password"
            disabled={s.pending}
            aria-label={t('settings.value')}
            placeholder={t('settings.value')}
          />
          <Button variant="outline" type="submit" disabled={s.pending}>
            {t('settings.saveKeychain')}
          </Button>
        </form>
      </section>
      <div className="acp-group">
        {isDefault && <small>{t('agents.changeDefault')}</small>}
        <Button
          className="acp-error"
          size="sm"
          disabled={s.pending || isDefault}
          onClick={() => {
            if (confirm(t('agents.remove', { name: agent.name })))
              void bus.run('removeAgent', { agent: agent.id }, bus.close)
          }}
        >
          {t('settings.removeAgent')}
        </Button>
      </div>
    </div>
  )
}

export function GlobalAgents({ s, bus }: Props) {
  const agent = s.agents.find(
    (a): a is Agent =>
      a.id === s.managed && !!a.command && Array.isArray(a.secrets),
  )
  const page = s.page
  return (
    <section
      className="acp-stack acp-global-agents"
      aria-label={t('agents.heading')}
    >
      <div className="acp-line">
        <strong className="acp-grow">
          {t(
            page === 'browse'
              ? 'menu.add'
              : page === 'manual'
                ? 'menu.manual'
                : page === 'edit'
                  ? 'menu.edit'
                  : 'agents.heading',
          )}
        </strong>
        {page ? (
          <Button size="sm" disabled={s.pending} onClick={bus.close}>
            <Back size={14} />
            {t('agents.back')}
          </Button>
        ) : (
          <Button
            variant="outline"
            size="sm"
            disabled={s.pending}
            onClick={() => bus.show('browse')}
          >
            <Plus size={14} />
            {t('menu.add')}
          </Button>
        )}
      </div>
      {page === 'browse' ? (
        <Browse s={s} bus={bus} configureOnly />
      ) : (page === 'edit' || page === 'manage') && !agent ? (
        <p role="status">
          {t(s.pending ? 'settings.reading' : 'agents.missing')}
        </p>
      ) : page === 'edit' || page === 'manual' ? (
        <>
          <p>{t(page === 'edit' ? 'agents.disconnect' : 'agents.saveOnly')}</p>
          <Manual key={agent?.id ?? 'manual'} s={s} bus={bus} configureOnly />
        </>
      ) : page === 'manage' && agent ? (
        <AgentDetails key={agent.id} agent={agent} s={s} bus={bus} />
      ) : (
        <>
          <p>{t(s.agents.length ? 'agents.saveOnly' : 'agents.empty')}</p>
          {!!s.agents.length && (
            <div className="acp-global-list">
              {s.agents.map((a) => (
                <button
                  type="button"
                  className="acp-item"
                  key={a.id}
                  disabled={s.pending}
                  onClick={() => bus.show('manage', a.id)}
                >
                  <AgentIcon
                    registryId={a.registryId}
                    name={a.name}
                    size={32}
                    boxed
                  />
                  <span className="acp-grow">
                    <strong>{a.name}</strong>
                    <small className="acp-cut" dir="ltr">
                      {a.command}
                    </small>
                  </span>
                  {a.id === s.preferences?.defaultAgent && (
                    <Tag>{t('agents.default')}</Tag>
                  )}
                  <Next size={14} />
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  )
}

import React, { useState, useEffect } from 'react'
import { t } from '../locales/index.js'
import {
  Button,
  Input,
  Switch,
  StateDot,
  Tag,
  IconRefreshOutlineRegular as Refresh,
  IconSearchOutlineRegular as Search,
  IconTerminalOutlineRegular as Terminal,
  IconChevronRightOutlineRegular as Next,
  IconChevronLeftOutlineRegular as Back,
  IconDownloadOutlineRegular as Download,
  IconLinkOutlineRegular as Link,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { parseCommand, formatCommand, search } from '../../shared/command.js'
import { localizedMessage } from '../api/channel.js'
import { problem } from '../../shared/check.js'
import { AgentIcon } from './icon.js'

import type { Preset } from '../../shared/events.js'
import type { Props } from '../types.js'
import type { AgentInput } from '../../shared/schemas.js'
type BrowseProps = Props & { configureOnly?: boolean }
function subtitle(a: Preset) {
  if (a.installed) return t('settings.installed')
  if (a.local) return formatCommand(a)
  if (a.base) return t('settings.adapter', { name: a.base })
  if (!a.runner || !a.command)
    return t('settings.install', { name: a.runner || a.bin[0] })
  return a.runner + ' · ' + a.pkg
}

function Review({
  bus,
  s,
  a,
  back,
  configureOnly,
}: BrowseProps & { a: Preset; back: () => void }) {
  const preset = { registryId: a.id, command: a.command!, args: a.args }
  const disabled = s.pending || s.busy
  return (
    <div className="acp-stack">
      <div className="acp-line">
        <Button size="sm" onClick={back} disabled={s.pending}>
          <Back size={14} />
          {t('settings.allAgents')}
        </Button>
      </div>
      <div className="acp-line">
        <AgentIcon registryId={a.id} name={a.name} size={36} boxed />
        <div className="acp-grow">
          <strong>{a.name}</strong>
          <small>
            {a.local
              ? t('settings.localCommand')
              : a.command
                ? t('settings.onDemand', { runner: a.runner ?? '' })
                : t('settings.localRequired')}
          </small>
        </div>
        <a target="_blank" rel="noopener noreferrer" href={a.url}>
          {t('settings.homepage')}
        </a>
      </div>
      <div className="acp-tint">
        <small>{t('settings.command')}</small>
        <code>
          {formatCommand(
            a.command ? a : { ...a, command: a.runner || a.bin[0] },
          )}
        </code>
        {a.env && (
          <small>
            {Object.entries(a.env)
              .map(([k, v]) => k + '=' + v)
              .join(' · ')}
          </small>
        )}
      </div>
      {a.command ? (
        <p>
          {a.local
            ? t('settings.executable')
            : t('settings.download', { runner: a.runner ?? '' })}{' '}
          {configureOnly
            ? t('agents.saveOnly')
            : t('settings.runAs', { cwd: s.cwd ?? '' })}
        </p>
      ) : (
        <p>{t('settings.installHint', { name: a.runner || a.bin[0] })}</p>
      )}
      {s.busy && <small>{t('settings.busy')}</small>}
      <div className="acp-actions">
        {a.command ? (
          <>
            <Button
              variant={configureOnly ? 'primary' : undefined}
              disabled={s.pending}
              onClick={() =>
                bus.run('addPreset', preset, (v) => bus.show('manage', v.id))
              }
            >
              {t('settings.addOnly')}
            </Button>
            {!configureOnly && (
              <Button
                variant="primary"
                disabled={disabled}
                onClick={() => bus.run('adopt', preset, bus.close)}
              >
                {a.local ? t('settings.addUse') : t('settings.downloadUse')}
              </Button>
            )}
          </>
        ) : (
          <>
            <Button
              onClick={() =>
                bus.show('manual', null, {
                  name: a.name,
                  command: a.bin[0],
                  args: a.runner
                    ? a.args.slice(a.runner === 'npx' ? 2 : 1)
                    : a.args,
                  env: a.env,
                })
              }
            >
              {t('settings.specifyPath')}
            </Button>
            <Button variant="primary" onClick={back}>
              {t('settings.rescan')}
            </Button>
          </>
        )}
      </div>
    </div>
  )
}
export function Browse({ s, bus, configureOnly }: BrowseProps) {
  const [items, set] = useState<Preset[] | null>(null),
    [failure, setFailure] = useState<Error | null>(null),
    [rev, rescan] = useState(0)
  const [query, filter] = useState(s.params.query || ''),
    [focus, select] = useState<string | null | undefined>(s.params.registryId)
  useEffect(() => {
    let alive = true
    setFailure(null)
    set(null)
    bus.request('discover').then(
      (list) => {
        if (!alive) return
        set(list)
        const candidates =
          rev === 0 && s.params.query ? search(list, s.params.query) : []
        const match =
          list.find((a) => a.id === focus) ||
          (candidates.length === 1 ? candidates[0] : null)
        if (match?.installed) bus.show('manage', match.installed)
        else if (match) select(match.id)
      },
      (e) => {
        if (alive) {
          set([])
          setFailure(e instanceof Error ? e : problem('error.unknown'))
        }
      },
    )
    return () => {
      alive = false
    }
  }, [rev])
  const item = items?.find((x) => x.id === focus)
  if (item && !item.installed)
    return (
      <Review
        configureOnly={configureOnly}
        a={item}
        bus={bus}
        s={s}
        back={() => {
          select(null)
          filter('')
          rescan(rev + 1)
        }}
      />
    )
  const matches = search(items || [], query, true)
  const groups: [string, Preset[]][] = [
    [t('settings.found'), matches.filter((a) => a.local && !a.installed)],
    ['ACP Registry', matches.filter((a) => !a.local && !a.installed)],
    [t('settings.added'), matches.filter((a) => a.installed)],
  ]
  return (
    <div className="acp-stack">
      <div className="acp-line">
        <Input
          data-modal-autofocus
          className="acp-grow"
          icon={<Search size={16} />}
          aria-label={t('settings.search')}
          placeholder={t('settings.searchHint')}
          value={query}
          onChange={(e) => filter(e.target.value)}
        />
        <Button
          title={t('settings.rescanLocal')}
          aria-label={t('settings.rescanLocal')}
          disabled={!items}
          onClick={() => rescan(rev + 1)}
        >
          <Refresh size={16} />
        </Button>
      </div>
      <div className="acp-list" aria-live="polite">
        {!items ? (
          <div className="acp-empty">
            <StateDot state="ongoing" /> {t('settings.scanning')}
          </div>
        ) : failure ? (
          <div className="acp-empty acp-error" role="alert">
            {localizedMessage(failure)}
          </div>
        ) : !matches.length ? (
          <div className="acp-empty">{t('settings.noMatch')}</div>
        ) : (
          groups.map(
            ([title, rows]) =>
              rows.length > 0 && (
                <section key={title}>
                  <div className="acp-heading">
                    {title} · {rows.length}
                  </div>
                  {rows.map((a) => (
                    <button
                      className="acp-item"
                      type="button"
                      key={a.id}
                      onClick={() =>
                        a.installed
                          ? bus.show('manage', a.installed)
                          : select(a.id)
                      }
                    >
                      <AgentIcon
                        registryId={a.id}
                        name={a.name}
                        size={32}
                        boxed
                      />
                      <span className="acp-grow">
                        <strong>{a.name}</strong>
                        <small className="acp-cut" title={subtitle(a)}>
                          {subtitle(a)}
                        </small>
                      </span>
                      {a.local && !a.installed ? (
                        <Tag tone="success">{t('settings.local')}</Tag>
                      ) : a.installed ? (
                        <Tag>{t('settings.manage')}</Tag>
                      ) : a.command ? (
                        <Download size={15} />
                      ) : (
                        <Link size={15} />
                      )}
                      <Next size={14} />
                    </button>
                  ))}
                </section>
              ),
          )
        )}
      </div>
      <div className="acp-line acp-footer">
        <small className="acp-grow">
          {t(configureOnly ? 'agents.saveOnly' : 'settings.chatHint')}
        </small>
        <Button
          size="sm"
          variant="outline"
          icon={<Terminal size={15} />}
          onClick={() => bus.show('manual', null, { name: query })}
        >
          {t('settings.addManually')}
        </Button>
      </div>
    </div>
  )
}

export function Manual({ s, bus, configureOnly }: BrowseProps) {
  const editing = s.page === 'edit',
    a = editing ? s.agents.find((a) => a.id === s.managed) : s.params
  const [localTools, allow] = useState(!!a?.localTools)
  if (!a) return null
  const { env, mcpServers, additionalDirectories, systemPrompt } = a
  const advanced =
    Object.keys(env || {}).length ||
    mcpServers?.length ||
    additionalDirectories?.length ||
    !!systemPrompt
  const read = (form: HTMLFormElement): AgentInput => {
    const f = new FormData(form)
    const { command, args } = parseCommand(String(f.get('command') ?? ''))
    let opts: unknown
    try {
      opts = JSON.parse(String(f.get('options') ?? '').trim() || '{}')
    } catch {
      throw problem('error.invalidJson')
    }
    if (
      !opts ||
      typeof opts !== 'object' ||
      Array.isArray(opts) ||
      Object.keys(opts).some(
        (k) =>
          ![
            'env',
            'mcpServers',
            'additionalDirectories',
            'systemPrompt',
          ].includes(k),
      )
    )
      throw problem('error.invalidField')
    return {
      ...opts,
      command,
      args,
      localTools,
      name: String(f.get('name') ?? '').trim() || command.split(/[\\/]/).pop()!,
    }
  }
  return (
    <form
      className="acp-stack"
      onSubmit={(e) => {
        e.preventDefault()
        const form = e.currentTarget
        bus.run(
          editing
            ? 'editAgent'
            : configureOnly ||
                (e.nativeEvent.submitter as HTMLButtonElement | null)?.value ===
                  'save'
              ? 'add'
              : 'adopt',
          () => read(form),
          (saved) =>
            saved.id && !('sid' in saved)
              ? bus.show('manage', saved.id)
              : bus.close(),
        )
      }}
    >
      <label>
        {t('settings.command')}
        <Input
          name="command"
          required
          data-modal-autofocus
          defaultValue={a.command ? formatCommand(a) : ''}
          placeholder="codebuddy --acp"
        />
      </label>
      <small>{t('settings.commandHelp')}</small>
      <details>
        <summary>{t('settings.advanced')}</summary>
        <label>
          {t('settings.displayName')}
          <Input
            name="name"
            defaultValue={a.name || ''}
            placeholder={t('settings.nameHint')}
          />
        </label>
        <label>
          {t('settings.env')}
          <textarea
            name="options"
            rows={5}
            spellCheck={false}
            defaultValue={
              advanced
                ? JSON.stringify(
                    {
                      env,
                      mcpServers,
                      additionalDirectories,
                      ...(systemPrompt ? { systemPrompt } : {}),
                    },
                    null,
                    2,
                  )
                : ''
            }
            placeholder='{"env":{},"mcpServers":[],"additionalDirectories":[],"systemPrompt":{"mode":"append","text":""}}'
          />
        </label>
        <div className="acp-line">
          <span className="acp-grow">
            {t('settings.allowTools')}
            <small>{t('settings.approval')}</small>
          </span>
          <Switch
            label={t('settings.tools')}
            checked={localTools}
            onChange={allow}
          />
        </div>
      </details>
      <small>{t('settings.secretWarning')}</small>
      <div className="acp-actions">
        <Button
          type="button"
          disabled={s.pending}
          onClick={() => bus.show(editing ? 'manage' : 'browse', s.managed)}
        >
          {t('settings.back')}
        </Button>
        {!editing && (
          <Button
            type="submit"
            value="save"
            variant={configureOnly ? 'primary' : undefined}
            disabled={s.pending}
          >
            {t('settings.addOnly')}
          </Button>
        )}
        {(editing || !configureOnly) && (
          <Button
            type="submit"
            value="use"
            variant="primary"
            disabled={s.pending || s.busy}
          >
            {editing ? t('settings.saveDisconnect') : t('settings.addUse')}
          </Button>
        )}
      </div>
    </form>
  )
}

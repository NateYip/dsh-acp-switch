import React, { useState, useEffect } from 'react'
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
import { AgentIcon } from './icon.js'

import type { Preset } from '../../shared/events.js'
import type { Props } from '../types.js'
import type { AgentInput } from '../../shared/schemas.js'
function subtitle(a: Preset) {
  if (a.installed) return '已添加到 DSH'
  if (a.local) return formatCommand(a)
  if (a.base) return '已找到 ' + a.base + ' · 还需 ACP 适配器'
  if (!a.runner) return '需要安装 ' + a.bin[0]
  if (!a.command) return '需要安装 ' + a.runner
  return a.runner + ' · ' + a.pkg
}

function Review({ bus, s, a, back }: Props & { a: Preset; back: () => void }) {
  const preset = { registryId: a.id, command: a.command!, args: a.args }
  const disabled = s.pending || s.busy
  return (
    <div className="acp-stack">
      <div className="acp-line">
        <Button size="sm" onClick={back}>
          <Back size={14} />
          全部 Agent
        </Button>
      </div>
      <div className="acp-line">
        <AgentIcon registryId={a.id} name={a.name} size={36} boxed />
        <div className="acp-grow">
          <strong>{a.name}</strong>
          <small>
            {a.local
              ? '本机命令'
              : a.command
                ? '通过 ' + a.runner + ' 按需运行'
                : '需要本机安装'}
          </small>
        </div>
        <a target="_blank" rel="noopener noreferrer" href={a.url}>
          项目主页 ↗
        </a>
      </div>
      <div className="acp-tint">
        <small>启动命令</small>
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
            ? '找到可执行文件。使用时会启动它并验证 ACP 连接。'
            : '首次使用时，' +
              a.runner +
              ' 可能联网下载并执行上面的第三方软件包。'}
          程序将以当前用户身份运行，工作目录为 {s.cwd}。
        </p>
      ) : (
        <p>
          请先安装 {a.runner || a.bin[0]}
          ，然后重新检测。已安装到其他位置时可以手动指定路径。
        </p>
      )}
      {s.busy && <small>本轮结束后即可切换。也可以先保存配置。</small>}
      <div className="acp-actions">
        {a.command ? (
          <>
            <Button
              disabled={s.pending}
              onClick={() =>
                bus.run('addPreset', preset, (v) => bus.show('manage', v.id))
              }
            >
              仅添加
            </Button>
            <Button
              variant="primary"
              disabled={disabled}
              onClick={() => bus.run('adopt', preset, bus.close)}
            >
              {a.local ? '添加并使用' : '下载并使用'}
            </Button>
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
              指定路径
            </Button>
            <Button variant="primary" onClick={back}>
              重新检测
            </Button>
          </>
        )}
      </div>
    </div>
  )
}
export function Browse({ s, bus }: Props) {
  const [items, set] = useState<Preset[] | null>(null),
    [rev, rescan] = useState(0)
  const [query, filter] = useState(s.params.query || ''),
    [focus, select] = useState<string | null | undefined>(s.params.registryId)
  useEffect(() => {
    let alive = true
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
          bus.update({ error: e.message })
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
    ['本机已找到', matches.filter((a) => a.local && !a.installed)],
    ['ACP Registry', matches.filter((a) => !a.local && !a.installed)],
    ['已添加', matches.filter((a) => a.installed)],
  ]
  return (
    <div className="acp-stack">
      <div className="acp-line">
        <Input
          data-modal-autofocus
          className="acp-grow"
          icon={<Search size={16} />}
          aria-label="搜索 Agent"
          placeholder="搜索 Agent 名称或命令"
          value={query}
          onChange={(e) => filter(e.target.value)}
        />
        <Button
          title="重新检测本机"
          aria-label="重新检测本机"
          disabled={!items}
          onClick={() => rescan(rev + 1)}
        >
          <Refresh size={16} />
        </Button>
      </div>
      <div className="acp-list" aria-live="polite">
        {!items ? (
          <div className="acp-empty">
            <StateDot state="ongoing" /> 正在检测本机命令…
          </div>
        ) : !matches.length ? (
          <div className="acp-empty">
            没有匹配的 Agent，可以手动填写启动命令。
          </div>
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
                      <AgentIcon registryId={a.id} name={a.name} size={32} boxed />
                      <span className="acp-grow">
                        <strong>{a.name}</strong>
                        <small className="acp-cut" title={subtitle(a)}>
                          {subtitle(a)}
                        </small>
                      </span>
                      {a.local && !a.installed ? (
                        <Tag tone="success">本机</Tag>
                      ) : a.installed ? (
                        <Tag>管理</Tag>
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
        <small className="acp-grow">也可以在对话中输入 /acp Codex</small>
        <Button
          size="sm"
          variant="outline"
          icon={<Terminal size={15} />}
          onClick={() => bus.show('manual', null, { name: query })}
        >
          手动添加
        </Button>
      </div>
    </div>
  )
}

export function Manual({ s, bus }: Props) {
  const editing = s.page === 'edit',
    a = editing ? s.agents.find((a) => a.id === s.managed) : s.params
  const [localTools, allow] = useState(!!a?.localTools)
  if (!a) return null
  const { env, mcpServers, additionalDirectories } = a
  const advanced =
    Object.keys(env || {}).length ||
    mcpServers?.length ||
    additionalDirectories?.length
  const read = (form: HTMLFormElement): AgentInput => {
    const f = new FormData(form)
    const { command, args } = parseCommand(String(f.get('command') ?? ''))
    let opts: unknown
    try {
      opts = JSON.parse(String(f.get('options') ?? '').trim() || '{}')
    } catch {
      throw Error('高级配置需要合法的 JSON 对象')
    }
    if (
      !opts ||
      typeof opts !== 'object' ||
      Array.isArray(opts) ||
      Object.keys(opts).some(
        (k) => !['env', 'mcpServers', 'additionalDirectories'].includes(k),
      )
    )
      throw Error('请检查高级选项中的字段名')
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
            : (e.nativeEvent.submitter as HTMLButtonElement | null)?.value ===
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
        启动命令
        <Input
          name="command"
          required
          data-modal-autofocus
          defaultValue={a.command ? formatCommand(a) : ''}
          placeholder="codebuddy --acp"
        />
      </label>
      <small>
        命令和参数写在同一行，含空格的路径用引号包住。只运行你信任的程序。
      </small>
      <details>
        <summary>高级选项</summary>
        <label>
          显示名称
          <Input
            name="name"
            defaultValue={a.name || ''}
            placeholder="默认使用命令名"
          />
        </label>
        <label>
          环境变量、MCP 与附加目录
          <textarea
            name="options"
            rows={5}
            spellCheck={false}
            defaultValue={
              advanced
                ? JSON.stringify(
                    { env, mcpServers, additionalDirectories },
                    null,
                    2,
                  )
                : ''
            }
            placeholder='{"env":{},"mcpServers":[],"additionalDirectories":[]}'
          />
        </label>
        <div className="acp-line">
          <span className="acp-grow">
            允许请求本机文件和终端操作<small>每次操作都需要单独批准</small>
          </span>
          <Switch label="本机工具" checked={localTools} onChange={allow} />
        </div>
      </details>
      <small>
        请勿在命令或 JSON 里填写凭据。可以先保存，再通过系统钥匙串设置。
      </small>
      <div className="acp-actions">
        <Button
          onClick={() => bus.show(editing ? 'manage' : 'browse', s.managed)}
        >
          返回
        </Button>
        {!editing && (
          <Button type="submit" value="save" disabled={s.pending}>
            仅添加
          </Button>
        )}
        <Button
          type="submit"
          value="use"
          variant="primary"
          disabled={s.pending || s.busy}
        >
          {editing ? '保存并断开连接' : '添加并使用'}
        </Button>
      </div>
    </form>
  )
}

import React from 'react'
import type { CSSProperties, FC, SVGProps } from 'react'
import { IconAgentPresetOutlineRegular as Agent } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { iconFor } from '../icon-data.js'

type Props = {
  registryId?: string | null
  name?: string | null
  size?: number
  boxed?: boolean
  className?: string
}

// Official icon when the agent came from the ACP Registry, otherwise the
// original DSH glyph or letter avatar. Manual agents have no registryId.
export function AgentIcon({
  registryId,
  name,
  size = 16,
  boxed = false,
  className,
}: Props) {
  const data = iconFor(registryId)
  const cls = className ? ' ' + className : ''
  const boxStyle = { '--acp-box': size + 'px' } as CSSProperties
  if (!data)
    return boxed ? (
      <span
        className={'acp-avatar acp-icon-box' + cls}
        style={boxStyle}
        aria-hidden="true"
      >
        {(name || '?').slice(0, 1).toUpperCase()}
      </span>
    ) : (
      <Agent size={size} />
    )
  const svg = (
    <svg
      {...(data.p as SVGProps<SVGSVGElement> | undefined)}
      className={'acp-icon' + cls}
      width={size}
      height={size}
      viewBox={data.v}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: data.b }}
    />
  )
  return boxed ? (
    <span
      className="acp-avatar acp-icon-box"
      style={boxStyle}
      aria-hidden="true"
    >
      {svg}
    </span>
  ) : (
    svg
  )
}

const cache = new Map<string, FC<{ size: number }>>()
// DSH input trigger candidates take an icon component instead of a ReactNode.
export function agentIconComponent(
  registryId?: string | null,
  fallback: FC<{ size: number }> = Agent,
): FC<{ size: number }> {
  if (!iconFor(registryId)) return fallback
  const id = registryId!
  let component = cache.get(id)
  if (!component) {
    component = ({ size }) => <AgentIcon registryId={id} size={size} />
    cache.set(id, component)
  }
  return component
}

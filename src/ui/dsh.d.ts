declare module '*.css' {
  const css: string
  export default css
}
declare module '@deepseek-ai/dsh-client-ui-primitives/client' {
  import type {
    FC,
    ButtonHTMLAttributes,
    InputHTMLAttributes,
    ReactNode,
  } from 'react'
  type Icon = FC<{ size: number }>
  export const Button: FC<
    ButtonHTMLAttributes<HTMLButtonElement> & {
      size?: 'sm'
      variant?: 'outline' | 'toolbar' | 'primary'
      icon?: ReactNode
    }
  >
  export const Input: FC<
    InputHTMLAttributes<HTMLInputElement> & { icon?: ReactNode }
  >
  export const Menu: FC<{
    open: boolean
    portal?: boolean
    autoFocus?: boolean
    compact?: boolean
    maxVisibleRows?: number
    side?: string
    align?: string
    anchor: ReactNode
    selectedId?: string
    items: {
      id: string
      label?: string
      disabled?: boolean
      icon?: ReactNode
      type?: string
    }[]
    onClose(): void
    onSelect(id: string): void
  }>
  export const Modal: FC<{
    open: boolean
    title: string
    onClose(): void
    closeLabel: string
    className: string
    contentClassName: string
    children: ReactNode
  }>
  export const StateDot: FC<{ state: 'done' | 'error' | 'ongoing' | 'idle' }>
  export const Tag: FC<{ tone?: string; children: ReactNode }>
  export const Switch: FC<{
    checked: boolean
    label: string
    title?: string
    disabled?: boolean
    onChange(v: boolean): void
  }>
  export const Checkbox: typeof Switch
  export const MarkdownText: FC<{
    text: string
    labels: {
      code: { copyLabel: string; copiedLabel: string }
      footnotes: string
    }
    variant: string
    omitHtml: boolean
  }>
  export function writeClipboard(text: string): Promise<boolean>
  export const PluginArtworkTerminal: Icon
  export const IconAgentPresetOutlineRegular: Icon,
    IconAgentsOutlineRegular: Icon,
    IconChevronDownOutlineRegular: Icon,
    IconChevronLeftOutlineRegular: Icon,
    IconChevronRightOutlineRegular: Icon,
    IconCloseOutlineRegular: Icon,
    IconDownloadOutlineRegular: Icon,
    IconFolderOpenOutlineRegular: Icon,
    IconLinkOutlineRegular: Icon,
    IconPaperclipOutlineRegular: Icon,
    IconPlusOutlineRegular: Icon,
    IconRefreshOutlineRegular: Icon,
    IconSearchOutlineRegular: Icon,
    IconSettingsOutlineRegular: Icon,
    IconTerminalOutlineRegular: Icon
}

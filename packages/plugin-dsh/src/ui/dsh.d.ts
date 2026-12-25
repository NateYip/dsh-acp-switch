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
  export const StateDot: FC<{
    state: 'done' | 'warning' | 'ongoing' | 'error' | 'idle'
  }>
  export const DisclosureRow: FC<{
    icon: ReactNode
    title: string
    open: boolean
    expandable: boolean
    onToggle: () => void
    running?: boolean
    expandOnRowClick?: boolean
    previewChevron?: boolean
    keepContentWhenOpen?: boolean
    collapsedContent?: ReactNode
    headerAccessory?: ReactNode
    children?: ReactNode
    className?: string
    rowClassName?: string
    contentClassName?: string
    contentLayoutClassName?: string
    leadingClassName?: string
    chevronClassName?: string
    titleClassName?: string
  }>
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
    variant?: string
    streaming?: boolean
    omitHtml: boolean
  }>
  export function writeClipboard(text: string): Promise<boolean>
  export const PluginArtworkTerminal: Icon
  export const FileTypeIcon: FC<{
    kind?: string
    path?: string
    size?: number
  }>
  export const IconAgentPresetOutlineRegular: Icon,
    IconAgentsOutlineRegular: Icon,
    IconApiOutlineRegular: Icon,
    IconBrowseOutlineRegular: Icon,
    IconChevronDownOutlineRegular: Icon,
    IconChevronUpOutlineRegular: Icon,
    IconChevronLeftOutlineRegular: Icon,
    IconChevronRightOutlineRegular: Icon,
    IconCloseOutlineRegular: Icon,
    IconCodeOutlineRegular: Icon,
    IconDownloadOutlineRegular: Icon,
    IconEditOutlineRegular: Icon,
    IconFolderOpenOutlineRegular: Icon,
    IconGlobeOutlineRegular: Icon | undefined,
    IconLinkOutlineRegular: Icon,
    IconPaperclipOutlineRegular: Icon,
    IconPlusOutlineRegular: Icon,
    IconRefreshOutlineRegular: Icon,
    IconSearchOutlineRegular: Icon,
    IconSettingsOutlineRegular: Icon,
    IconSparkleRegular: Icon,
    IconTerminalOutlineRegular: Icon,
    IconThinkOutlineRegular: Icon | undefined
}

declare module '@deepseek-ai/dsh-client-ui-primitives/client' {
  import type { FC } from 'react'
  interface FoldLabels {
    copy: string
    copied: string
    collapse: string
    collapseAria: string
    expand: (hidden: number) => string
    expandAria: (hidden: number) => string
  }
  interface CodeLabels extends FoldLabels {
    codeLabel: string
    wrapLabel: string
    unwrapLabel: string
  }
  export const DiffBlock: FC<{
    diffs: { path: string; oldText: string | null; newText: string }[]
    labels: CodeLabels
  }>
  export const ReadBlock: FC<{
    label?: string
    lines: { number: number; text: string }[]
    totalLines: number
    labels: CodeLabels & { window: (shown: number, total: number) => string }
  }>
  export const TerminalBlock: FC<{
    command: string
    cwd?: string
    output?: string
    exitCode?: number | null
    signal?: string
    running?: boolean
    runStateDot?: boolean
    labels: FoldLabels & {
      commandLine: (line: number) => string
      signal: (signal: string) => string
      exitCode: (code: number) => string
      noExitCode: string
      running: string
      failed: string
      done: string
      noOutput: string
    }
  }>
}

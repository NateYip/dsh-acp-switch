export const zh = {
  'plugin.title': '插件设置',
  'plugin.docs': '查看使用文档 ↗',
  'plugin.session': '会话与登录',
  'plugin.general': '通用偏好',
  'plugin.agent': '默认 Agent',
  'plugin.preferred': '{name} · 默认',
  'plugin.hint':
    '默认项在切换菜单中优先显示，并在未绑定时预选供管理。点击切换后才运行，不自动发送消息。',
  'plugin.children': '显示子 Agent 任务和活动',
  'plugin.usage': '显示上下文用量与费用',
  'plugin.reset': '恢复默认值',
  'plugin.saved': '偏好已保存',
  'plugin.reload': '放弃更改并重新加载',
  'plugin.changed': '设置已变更，请重新加载后再编辑。',
  'plugin.port': '本地网关端口',
  'plugin.portHint':
    '仅监听 127.0.0.1。可选端口 1024–65535，保存后下次启动网关时生效。',
  'plugin.invalid': '请填写 1024 至 65535 之间的整数端口。',
  'plugin.missing': '默认 Agent 不可用，请重新选择。',
  'plugin.saveFirst': '请先保存端口更改，再启动网关。',
}
export const en = {
  'plugin.title': 'Plugin settings',
  'plugin.docs': 'View documentation ↗',
  'plugin.session': 'Sessions and sign-in',
  'plugin.general': 'Preferences',
  'plugin.agent': 'Default agent',
  'plugin.preferred': '{name} · Default',
  'plugin.hint':
    'Listed first among ACP agents and preselected for management when no agent is connected. Select it to run it. No messages are sent automatically.',
  'plugin.children': 'Show subagent tasks and activity',
  'plugin.usage': 'Show context usage and cost',
  'plugin.reset': 'Restore defaults',
  'plugin.saved': 'Preferences saved',
  'plugin.reload': 'Discard changes and reload',
  'plugin.changed': 'Settings changed elsewhere. Reload to continue editing.',
  'plugin.port': 'Local gateway port',
  'plugin.portHint':
    'Listens on 127.0.0.1 only. Choose a port from 1024 to 65535. Changes take effect the next time you start the gateway.',
  'plugin.invalid': 'Enter a whole number between 1024 and 65535.',
  'plugin.missing': 'The default agent is unavailable. Choose another one.',
  'plugin.saveFirst': 'Save the port change before starting the gateway.',
} satisfies Record<keyof typeof zh, string>

export const zh = {
  'menu.modelFallback':
    '无法接入当前 DSH 的模型菜单，请在「会话与登录」中切换模型。',
  'menu.native': 'DSH 原生',
  'menu.add': '添加 Agent',
  'menu.manage': '会话与登录',
  'menu.manual': '手动添加',
  'menu.edit': '编辑 Agent',
  'menu.switch': '切换 Agent · {name}',
  'menu.connecting': '连接中…',
  'menu.streamUnavailable':
    'ACP 实时连接已关闭，审批和工具状态可能未更新。请重新加载页面。',
  'menu.dismissError': '关闭提示',
  'menu.propose': '添加或使用 {name}',
  'menu.choose': '选择 ACP Agent',
  'menu.suggestion': '来自本次对话的建议 · 尚未运行',
  'menu.ignore': '忽略',
  'menu.review': '查看配置',
  'menu.close': '关闭',
}

export const en = {
  'menu.modelFallback':
    'The DSH model menu is unavailable. Switch models in Sessions and sign-in.',
  'menu.native': 'DSH native',
  'menu.add': 'Add agent',
  'menu.manage': 'Sessions and sign-in',
  'menu.manual': 'Add manually',
  'menu.edit': 'Edit agent',
  'menu.switch': 'Switch agent · {name}',
  'menu.connecting': 'Connecting…',
  'menu.streamUnavailable':
    'ACP live updates stopped. Reload the page to refresh approvals and tool activity.',
  'menu.dismissError': 'Dismiss alert',
  'menu.propose': 'Add or use {name}',
  'menu.choose': 'Choose an ACP agent',
  'menu.suggestion': 'Suggested in this conversation · Not run yet',
  'menu.ignore': 'Dismiss',
  'menu.review': 'Review settings',
  'menu.close': 'Close',
} satisfies Record<keyof typeof zh, string>

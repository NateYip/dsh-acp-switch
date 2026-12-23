export const zh = {
  'agents.heading': 'Agent 管理',
  'agents.back': '返回 Agent 列表',
  'agents.saveOnly': '这里只保存配置。要启动 Agent，请在对话输入框中选择它。',
  'agents.empty':
    '还没有添加 Agent。可以从 ACP Registry 选择，也可以手动填写启动命令。',
  'agents.missing': '此 Agent 已不可用，请返回列表重新选择。',
  'agents.default': '默认',
  'agents.changeDefault': '请先更换并保存默认 Agent，再移除此配置。',
  'agents.keychain': '钥匙串变量',
  'agents.disconnect':
    '修改配置或钥匙串变量会断开此 Agent 在所有工作区的连接。',
  'agents.keySaved': '已保存钥匙串变量 {name}',
  'agents.keyRemoved': '已移除钥匙串变量 {name}',
  'agents.remove': '移除 {name} 的配置及其钥匙串变量？此操作无法撤销。',
}

export const en = {
  'agents.heading': 'Manage agents',
  'agents.back': 'Back to agents',
  'agents.saveOnly':
    'This page only saves settings. Select an agent in the composer to start it.',
  'agents.empty':
    'No agents yet. Choose one from the ACP Registry or enter a launch command manually.',
  'agents.missing':
    'This agent is no longer available. Go back and select another agent.',
  'agents.default': 'Default',
  'agents.changeDefault':
    'Choose and save a different default agent before removing this one.',
  'agents.keychain': 'Keychain variables',
  'agents.disconnect':
    'Changing settings or keychain variables disconnects this agent in all workspaces.',
  'agents.keySaved': 'Saved {name} to the keychain',
  'agents.keyRemoved': 'Removed {name} from the keychain',
  'agents.remove':
    'Remove the settings and keychain variables for {name}? This cannot be undone.',
} satisfies Record<keyof typeof zh, string>

import { modelZh } from '../../shared/model-options.js'

export const zh = {
  ...modelZh,
  'session.menuUnavailable': '无法接入 DSH 模型菜单',
  'session.busy': '请在当前任务结束后切换',
  'session.changed': '会话已改变，请重新打开模型菜单',
  'session.reconnect': '请从 Agent 菜单重新连接',
  'session.selectFailed': '无法选择模型',
  'session.staleCommand': '当前 Agent 或指令列表已变化，请重新选择指令',
  'session.staleAttachment': '附件引用已变化，请重新选择',
  'session.wait': '请等待当前操作完成',
  'session.commandSection': '{name} · Agent 指令',
  'session.unknownCommand': '当前 Agent 未提供此指令，请输入 / 查看可用指令',
}

export const en = {
  'session.enabled': 'On',
  'session.disabled': 'Off',
  'session.defaultModel': 'Default model',
  'session.disconnected': 'Disconnected',
  'session.agentChanged': 'The agent has changed. Select the model again.',
  'session.fixedModel': 'This agent uses the default model.',
  'session.unsupportedEffort':
    'This model does not support that reasoning effort.',
  'session.menuUnavailable': 'Could not connect to the DSH model menu.',
  'session.busy':
    'Wait for the current task to finish before switching models.',
  'session.changed': 'The session has changed. Reopen the model menu.',
  'session.reconnect': 'Reconnect from the Agent menu.',
  'session.selectFailed': 'Could not select the model.',
  'session.staleCommand':
    'The agent or command list has changed. Select the command again.',
  'session.staleAttachment':
    'The attachment reference has changed. Select it again.',
  'session.wait': 'Wait for the current operation to finish.',
  'session.commandSection': '{name} · Agent commands',
  'session.unknownCommand':
    'This agent does not offer that command. Type / to see available commands.',
} satisfies Record<keyof typeof zh, string>

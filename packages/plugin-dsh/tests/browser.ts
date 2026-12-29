import { chromium } from 'playwright'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
const url =
  process.env.DSH_TEST_URL ||
  readFileSync(process.env.DSH_TEST_LOG!, 'utf8').match(
    /http:\/\/127\.0\.0\.1:\d+\S*/,
  )?.[0]
assert(url, 'Set DSH_TEST_URL or DSH_TEST_LOG')
assert(new URL(url).hostname === '127.0.0.1')
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH,
})
const page = await browser.newPage({ viewport: { width: 1360, height: 880 } })
let liveConnected = false
let reads = 0
page.on('response', (response) => {
  if (response.url().endsWith('/api/acp-switch/stream') && response.ok())
    liveConnected = true
})
page.on('request', (request) => {
  if (/\/acp-switch\/(menu|turn|childEvents|loginIO)$/.test(request.url()))
    reads++
})
page.setDefaultTimeout(6500)
page.on('pageerror', (e) => console.log('page error', e.message.slice(0, 180)))
page.on('console', (m) => {
  if (m.type() === 'error' || /acp-switch/i.test(m.text()))
    console.log(
      m
        .text()
        .slice(0, 240)
        .replace(/http\S+/g, '[url]'),
    )
})
const dialog = page.locator('[role=dialog].acp-modal')
const button = (name: string) =>
  dialog.getByRole('button', { name, exact: true }).first()
try {
  await page.goto(url)
  await page.locator('.acp-picker').first().waitFor()
  await page.waitForTimeout(1400)
  const notice = page.getByRole('button', { name: /^(Continue|继续)$/ })
  if (await notice.count()) await notice.first().click()
  await page.waitForTimeout(500)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  const picker = page.locator('.acp-picker').first()
  await picker.click()
  await page.getByText('添加 Agent', { exact: true }).first().click()
  await dialog.getByPlaceholder('搜索 Agent 名称或命令').fill('Codex')
  await dialog.getByText('Codex', { exact: true }).first().waitFor()
  await button('手动添加').click()
  const name = 'Fixture ' + Date.now()
  await dialog
    .locator('[name=command]')
    .fill(
      [
        process.execPath,
        '--import',
        import.meta.resolve('tsx'),
        resolve('tests/agent.ts'),
      ]
        .map((v) => JSON.stringify(v))
        .join(' '),
    )
  await dialog.getByText('高级选项', { exact: true }).click()
  await dialog.locator('[name=name]').fill(name)
  assert.equal(await dialog.getByLabel('本机工具', { exact: true }).count(), 0)
  await button('仅添加').click()
  await button('测试连接').click()
  await dialog.getByText(/已连接 · Mock/).waitFor()
  await dialog.getByText('登录与钥匙串', { exact: true }).click()
  await dialog.getByText(/Fixture TTY/).click()
  await button('启动登录终端').click()
  await dialog.locator('.acp-login .xterm-screen').waitFor()
  await dialog.locator('.acp-login .xterm-helper-textarea').focus()
  await page.keyboard.type('test')
  await page.keyboard.press('Enter')
  await dialog
    .getByText(/终端登录成功|终端登录已完成/)
    .first()
    .waitFor({ timeout: 12000 })
  await button('使用此 Agent').click()
  await dialog.waitFor({ state: 'detached' })
  const model = page
    .locator(
      'button[aria-haspopup=menu]:has([data-provider-id^="acp-switch:"])',
    )
    .first()
  const menu = page.locator('[data-model-menu]')
  await model.filter({ hasText: 'Fixture A' }).click()
  await menu.getByRole('menuitem').filter({ hasText: 'Low' }).click()
  await menu.getByText('High', { exact: true }).click()
  await model.filter({ hasText: 'High' }).click()
  await menu.getByRole('menuitem').filter({ hasText: 'Fixture A' }).click()
  await menu.getByText('Fixture B', { exact: true }).click()
  await model.filter({ hasText: 'Fixture B' }).waitFor()
  assert.equal((await model.innerText()).includes('High'), false)
  const box = page.locator('[contenteditable=true]').first()
  const pickSlash = async (name: string, description: string) => {
    await box.fill('/acp:' + name)
    await page.getByRole('option').filter({ hasText: description }).click()
    await box.getByText('/acp:' + name, { exact: true }).waitFor()
  }
  await pickSlash('model', 'Show agent model')
  await box.press('Enter')
  await page.getByText('Echo /model').first().waitFor()
  await pickSlash('review', 'Review changes')
  await page.keyboard.insertText('src')
  await box.press('Enter')
  await page.getByText('Echo /review src').first().waitFor()
  await pickSlash('summary', 'Show review summary')
  await box.press('Enter')
  await page.getByText('Echo /summary').first().waitFor()
  await box.fill('hello')
  await box.press('Enter')
  await page.getByText('Echo hello').first().waitFor()
  await page
    .locator('.acp-tool [data-disclosure-row]')
    .filter({ hasText: '读文件' })
    .last()
    .click()
  await page
    .locator('.acp-tool[data-open]')
    .getByText('a.js', { exact: true })
    .first()
    .waitFor()
  await box.fill('native-terminal')
  await box.press('Enter')
  const nativeApproval = page.locator('[data-approval-scroll]')
  await nativeApproval.filter({ hasText: 'console.log(121*33)' }).waitFor()
  await page.getByRole('button', { name: /^(允许一次|允许本次|Allow once)/i }).click()
  await page.getByText('Echo native-terminal').first().waitFor()
  const terminal = page
    .locator('.acp-tool')
    .filter({ hasText: '演示终端' })
    .last()
  if (!(await terminal.evaluate((el) => el.hasAttribute('data-open'))))
    await terminal.locator('[data-disclosure-row]').first().click()
  await terminal.getByText(/3993/).first().waitFor()
  assert(liveConnected, 'ACP event stream did not connect')
  await box.fill('stream-gate')
  await box.press('Enter')
  // The fixture cannot finish before we answer the approval. The intermediate
  // text must already stream live via SSE inside the activity timeline.
  const partial = page
    .locator('.acp-flow-activity')
    .getByText('Streaming before approval.', { exact: true })
  await partial.first().waitFor()
  await page
    .getByText(/允许一次/)
    .first()
    .waitFor()
  await page.waitForTimeout(300)
  assert(reads > 0, 'ACP RPC monitor did not observe any reads')
  const before = reads
  await page.waitForTimeout(2700)
  assert.equal(reads, before, 'unexpected periodic RPC during approval')
  await page
    .getByText(/允许一次/)
    .first()
    .click()
  await page
    .getByText(/selected/)
    .first()
    .waitFor()
  assert.equal(
    await page.getByText('Streaming before approval.', { exact: true }).count(),
    1,
  )
  assert.equal(
    await page.locator('.acp-flow-activity').getByText(/selected/).count(),
    0,
  )
  await box.fill('features')
  await box.press('Enter')
  await page.getByText('Echo features').first().waitFor()
  await page
    .getByText(/测试通知/)
    .first()
    .waitFor()
  await page.getByLabel('关闭通知', { exact: true }).first().click()
  await page
    .getByText(/检查执行计划/)
    .first()
    .waitFor()
  await page
    .getByText(/上下文压缩 · 已完成/)
    .first()
    .click()
  await page.getByText('保留摘要').first().waitFor()
  await page.locator('.acp-tasks summary').first().click()
  await page.locator('.acp-tasks .acp-history').first().click()
  await page.locator('.acp-tasks').getByText('子任务内容').first().waitFor()
  await page
    .locator('.acp-tasks')
    .getByText(/预览源文件/)
    .first()
    .click()
  await page
    .locator('.acp-tasks')
    .getByText(/read preview/)
    .first()
    .waitFor()
  await page.getByRole('button', { name: '停止子任务' }).first().click()
  await page
    .locator('.acp-tasks')
    .getByText(/已取消/)
    .first()
    .waitFor()
  await box.fill('revise')
  await box.press('Enter')
  await page.getByText('Echo revise').first().waitFor()
  await page.getByText('修订计划', { exact: true }).first().waitFor()
  await page
    .getByText(/验证子任务/)
    .first()
    .waitFor({ state: 'detached' })
  await box.fill('child-approval')
  await box.press('Enter')
  await nativeApproval.filter({ hasText: '检查员' }).waitFor()
  await page.getByRole('button', { name: /^(允许一次|允许本次|Allow once)/i }).click()
  await page
    .getByText(/权限结果 selected/)
    .first()
    .waitFor()
  await picker.click()
  await page.getByText('Agent 设置', { exact: true }).first().click()
  const pluginTab = dialog.getByRole('tab', { name: '插件会话', exact: true })
  const agentTab = dialog.getByRole('tab', {
    name: `${name} 会话`,
    exact: true,
  })
  assert.equal(await pluginTab.getAttribute('aria-selected'), 'true')
  await agentTab.click()
  const agentPanel = dialog.getByRole('tabpanel', { name: `${name} 会话` })
  const agentTitle = agentPanel.getByText('测试历史', { exact: true }).first()
  await agentTitle.waitFor()
  assert.equal(await agentTitle.getAttribute('title'), '测试历史')
  assert.equal(await agentTitle.evaluate((el) => !!el.closest('button')), false)
  await agentPanel.getByRole('button', { name: '加载更多' }).click()
  await agentPanel.getByText('测试历史', { exact: true }).nth(1).waitFor()
  await pluginTab.click()
  await dialog.getByRole('tabpanel', { name: '插件会话' }).waitFor()
  await button('改名').click()
  const suffix = '长会话标题'.repeat(20)
  await dialog.getByLabel('ACP 会话标题').fill(`改名   回归${suffix}`)
  await button('保存').click()
  const title = dialog.getByText(`改名 回归${suffix}`, { exact: true }).first()
  await title.waitFor()
  assert.equal(await title.getAttribute('title'), `改名 回归${suffix}`)
  assert(
    await title.evaluate((el) => {
      const style = getComputedStyle(el)
      return (
        !!el.closest('button') &&
        el.scrollWidth > el.clientWidth &&
        style.whiteSpace === 'nowrap' &&
        style.textOverflow === 'ellipsis'
      )
    }),
  )
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  await picker.click()
  await page.getByText('DSH 原生', { exact: true }).last().click()
  await picker.getByText('DSH 原生', { exact: true }).waitFor()
  await model.waitFor({ state: 'detached' })
  console.log('DSH UI smoke passed')
} catch (e) {
  console.log(
    (await page.locator('body').innerText())
      .slice(0, 780)
      .replace(/http\S+/g, '[url]'),
  )
  console.log(
    (e instanceof Error ? e.message : String(e))
      .slice(0, 390)
      .replace(/http\S+/g, '[url]'),
  )
  process.exitCode = 1
} finally {
  if (process.env.SCREENSHOT)
    await page.screenshot({ path: process.env.SCREENSHOT })
  await browser.close()
}

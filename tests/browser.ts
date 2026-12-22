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
  await button('仅添加').click()
  await button('测试连接').click()
  await dialog.getByText(/已连接 · Mock/).waitFor()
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
  await box.fill('ask')
  await box.press('Enter')
  await page
    .getByText(/允许一次/)
    .first()
    .click()
  await page
    .getByText(/selected/)
    .first()
    .waitFor()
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

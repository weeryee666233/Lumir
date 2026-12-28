// Run from the workspace root after pnpm build. Chrome only talks to local build artifacts.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright-core');

const origin = 'http://127.0.0.1:49172';
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const tools = ['web_clipper', 'note_templates', 'ai_gardener', 'toolbar_ai'];

async function verify(browser, platform) {
  const mobile = platform === 'mobile';
  const dist = path.resolve(__dirname, '../..', platform, 'dist');
  const context = await browser.newContext({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1360, height: 858 },
    isMobile: mobile, hasTouch: mobile, locale: 'zh-CN', serviceWorkers: 'block',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(5500);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const file = path.join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (!file.startsWith(dist + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      return route.fulfill({ status: 404, body: '' });
    }
    return route.fulfill({ path: file, contentType: mime[path.extname(file)] || 'application/octet-stream' });
  });

  const button = name => page.getByRole('button', { name, exact: true });
  const settings = page.locator('[data-settings-page]');
  const toggle = key => settings.locator(`[data-module-row="${key}"][role="switch"]`);
  const ai = page.locator(mobile ? '[data-ai-trigger]' : '[data-desktop-ai-toggle]');
  async function configure(expected, next) {
    if (mobile) {
      await page.locator('[data-tab="me"]').click();
      await button('设置').click();
    } else {
      await page.keyboard.press('Control+,');
      await button('功能扩展').click();
    }
    for (const [i, key] of tools.entries()) {
      const el = toggle(key);
      assert.equal(await el.getAttribute('aria-checked'), String(expected[i]), key);
      if (expected[i] !== next[i]) await el.click();
      assert.equal(await el.getAttribute('aria-checked'), String(next[i]), key);
    }
    // Reload immediately, without closing settings or waiting for autosave.
    await page.reload({ waitUntil: 'networkidle' });
    if (mobile) await page.locator('[data-tab="cards"]').click();
    await page.getByText('周五读书会', { exact: true }).first().waitFor();
  }

  async function checkEntries(values) {
    assert.equal(await ai.count(), Number(values[3]));
    if (!mobile) {
      assert.ok(await page.locator('[data-desktop-dock-toggle]').isVisible(), 'Keep the right dock independent of AI');
      assert.ok(await page.locator('[data-desktop-layout-toggle]').isVisible());
    }
    if (mobile) {
      await button('页面操作').click();
      const menu = page.getByRole('menu', { name: '页面操作' });
      await menu.waitFor();
      assert.equal(await menu.getByText('网页剪藏', { exact: true }).count(), Number(values[0]), '网页剪藏');
      assert.equal(await menu.getByText('从模板新建', { exact: true }).count(), Number(values[1]), '从模板新建');
      assert.equal(await menu.getByText('AI 知识园丁', { exact: true }).count(), 0, 'AI 知识园丁不应出现在页面菜单');
      await button('关闭菜单').click({ position: { x: 15, y: 15 } });
    }
    if (mobile) await button('搜索').click();
    else await page.keyboard.press('Control+k');
    const search = page.getByLabel('搜索卡片、主库、视图或执行命令');
    for (const [i, term] of ['网页剪藏', '从模板新建', 'AI 知识园丁'].entries()) {
      const query = i === 2 ? 'gardener' : term;
      await search.fill(query);
      const result = page.getByRole('dialog', { name: '全局命令与搜索' })
        .locator('li button').getByText(new RegExp(term)).first();
      if (values[i]) await result.waitFor();
      else {
        await page.getByText('没有找到「' + query + '」', { exact: true }).waitFor();
        assert.equal(await result.isVisible(), false, term);
      }
    }
    await page.keyboard.press('Escape');
    await search.waitFor({ state: 'hidden' });
  }

  try {
    await page.goto(origin, { waitUntil: 'networkidle' });
    if (mobile) {
      assert.equal(await page.getByLabel('切换视图模式').count(), 0, '数据库视图切换默认关闭');
      await page.locator('[data-quick-capture]').click();
      await page.locator('textarea[aria-label*="记一条卡片内容"]').fill('周五读书会');
    } else {
      assert.equal(await page.locator('[data-sidebar-tools-toggle]').count(), 0, '无开启扩展时隐藏工具抽屉');
      await page.getByLabel('快速记录', { exact: true }).fill('周五读书会');
    }
    await page.keyboard.press('Control+Enter');
    if (mobile) await page.keyboard.press('Escape');
    await page.getByText('周五读书会', { exact: true }).first().waitFor();
    let current = [false, false, false, true];
    for (const next of [[false, false, false, false], [true, false, true, false], [false, true, false, true], [true, true, true, true]]) {
      await configure(current, next);
      await checkEntries(next);
      console.log('PASS', platform, next);
      current = next;
    }
    for (const [query, dialogName] of [
      ['网页剪藏', '网页剪藏'],
      ['从模板新建', '笔记模板库'],
      ['gardener', 'AI 知识园丁'],
    ]) {
      if (mobile) await button('搜索').click();
      else await page.keyboard.press('Control+k');
      const search = page.getByLabel('搜索卡片、主库、视图或执行命令');
      await search.fill(query);
      await page.getByRole('dialog', { name: '全局命令与搜索' }).locator('li button').first().click();
      const modal = page.getByRole('dialog', { name: dialogName, exact: true });
      await modal.waitFor();
      await modal.getByRole('button', { name: '关闭', exact: true }).first().click();
      await modal.waitFor({ state: 'hidden' });
    }
    if (!mobile) {
      // A note opened today must not appear twice when we return home.
      await page.getByText('周五读书会', { exact: true }).first().click();
      await page.locator('[data-start-view]').waitFor({ state: 'hidden' });
      await page.locator('[data-topbar-home]').click();
      await page.locator('[data-start-view]').waitFor();
      assert.equal(await page.locator('[data-start-view]').getByText('周五读书会', { exact: true }).count(), 1);
    }
    await ai.click();
    await page.locator(mobile ? '[data-ai-sheet]' : '[data-desktop-ai-toggle][aria-pressed="true"]').first().waitFor();
    assert.deepEqual(errors, []);
    console.log('PASS', platform, 'all four shortcuts open');
  } catch (error) {
    console.error(platform, errors);
    throw error;
  } finally {
    await context.close();
  }
}

(async () => {
  const browser = await chromium.launch(process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH, headless: true }
    : { channel: 'chrome', headless: true });
  try {
    for (const platform of ['desktop', 'mobile']) {
      try { await verify(browser, platform); }
      catch (error) { console.error(error); process.exitCode = 1; }
    }
  } finally {
    await browser.close();
  }
})();

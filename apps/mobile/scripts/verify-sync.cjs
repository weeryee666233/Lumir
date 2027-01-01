// 在仓库根目录运行 pnpm build:mobile && node apps/mobile/scripts/verify-sync.cjs
// 使用独立的临时 Chrome 上下文。静态资源、WebDAV 和测试备份均由本脚本提供。
// 预期修复后两个用例均通过。失败时进程退出码为 1。
const { createRequire } = require('node:module');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const zlib = require('node:zlib');
const { createHash } = require('node:crypto');
const mobile = path.resolve(__dirname, '..');
const { chromium } = createRequire(path.join(mobile, 'package.json'))('playwright-core');
const dist = path.join(mobile, 'dist');
const outDir = path.join(mobile, '.tmp');
fs.mkdirSync(outDir, { recursive: true });
const output = fs.mkdtempSync(path.join(outDir, 'sync-'));
console.log('截图目录', output);
const origin = 'http://127.0.0.1:49171';
const dav = origin + '/dav';
const mime = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png',
};

async function newPage(browser) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'zh-CN',
    serviceWorkers: 'block',
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const file = path.join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (!file.startsWith(dist + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      return route.fulfill({ status: 404, body: '' });
    }
    return route.fulfill({ path: file, contentType: mime[path.extname(file)] || 'application/octet-stream' });
  });
  await page.goto(origin, { waitUntil: 'networkidle' });
  return page;
}

async function cards(page) {
  return page.evaluate(async () => {
    const request = req => new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const db = await request(indexedDB.open('crystal-pkm'));
    try {
      return await request(db.transaction('cards').objectStore('cards').getAll());
    } finally {
      db.close();
    }
  });
}

async function until(predicate, message) {
  for (let n = 0; n < 100; n++) {
    if (await predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error(message);
}

async function slowPull(page) {
  const files = new Map();
  let received, release;
  const pending = new Promise(resolve => { received = resolve; });
  const resume = new Promise(resolve => { release = resolve; });
  let holdDownload = false;
  await page.route(dav + '/**', async route => {
    const req = route.request();
    const key = new URL(req.url()).pathname.split('/').pop();
    const found = files.get(key);
    if (req.method() === 'GET' && key.startsWith('db.json') && holdDownload) {
      received();
      await resume;
    }
    if (req.method() === 'PUT') files.set(key, req.postDataBuffer());
    await route.fulfill(req.method() === 'GET'
      ? { status: found ? 200 : 404, body: found || '' }
      : { status: 201, body: '' });
  });
  await page.evaluate(url => {
    localStorage.setItem('lumir:webdav:config:v1', JSON.stringify({
      enabled: true, url, remoteDir: 'test', syncOnStartup: true, syncOnEdit: true, syncOnFocus: false,
    }));
  }, dav);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(localStorage.getItem('lumir:webdav:sync-state:v1')));

  // 基于真实的首次上传快照，在模拟云端添加一张卡，并更新对应的清单。
  const manifest = JSON.parse(files.get('sync-manifest.json'));
  const key = manifest.dbCompressed ? 'db.json.gz' : 'db.json';
  const db = JSON.parse(manifest.dbCompressed ? zlib.gunzipSync(files.get(key)) : files.get(key));
  const note = structuredClone(db.cards.find(c => c.id === 'crd_starter_welcome'));
  note.id = 'crd_review_remote';
  delete note.pinnedAt;
  const title = '另一台设备写的记录';
  note.payload = {
    text: title, md: title,
    doc: { version: 1, blocks: [{ id: 'blk_review_remote', type: 'paragraph', content: [{ type: 'text', text: title }] }] },
  };
  db.cards.push(note);
  const bytes = Buffer.from(JSON.stringify(db));
  manifest.dbSha256 = createHash('sha256').update(bytes).digest('hex');
  manifest.updatedAt = Date.now();
  files.set('sync-manifest.json', Buffer.from(JSON.stringify(manifest)));
  files.set(key, manifest.dbCompressed ? zlib.gzipSync(bytes) : bytes);

  holdDownload = true;
  await page.reload({ waitUntil: 'domcontentloaded' });
  const localTitle = '同步时写的灵感';
  const localSaved = async () => (await cards(page)).some(c => c.payload.text === localTitle);
  let timer;
  try {
    await Promise.race([pending, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('未发起远端下载')), 12000);
    })]);
    await page.locator('[data-quick-capture]').click();
    await page.locator('textarea[aria-label*="记一条卡片内容"]').fill(localTitle);
    await page.keyboard.press('Control+Enter');
    await until(localSaved, '速记尚未写入 IndexedDB');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(450);
    await page.screenshot({ path: path.join(output, 'before-pull.png') });
    console.log('下载完成前，本地已保存', await localSaved());
  } finally {
    clearTimeout(timer);
    release();
  }
  await until(async () => (await cards(page)).some(c => c.id === note.id), '云端卡片未写入本地');
  await page.waitForTimeout(520);
  await page.screenshot({ path: path.join(output, 'after-pull.png') });
  console.log('下载完成后，本地仍保留速记', await localSaved());
  await page.evaluate(() => localStorage.removeItem('lumir:webdav:config:v1'));
  await page.reload({ waitUntil: 'networkidle' });
  console.log('关闭同步并刷新，速记仍在', await localSaved());
  assert.ok(await localSaved(), '远端卡片已写入，但本地速记丢失');
}

async function invalidArchive(page) {
  // 只含一个文件 .lumir/db.json，内容为 {"unrelated":true}。不接触用户文件。
  const zip = Buffer.from('UEsDBBQAAAAAAMuxm13tmsLuEgAAABIAAAAOAAAALmx1bWlyL2RiLmpzb257InVucmVsYXRlZCI6dHJ1ZX1QSwECFAMUAAAAAADLsZtd7ZrC7hIAAAASAAAADgAAAAAAAAAAAAAAgAEAAAAALmx1bWlyL2RiLmpzb25QSwUGAAAAAAEAAQA8AAAAPgAAAAAA', 'base64');
  const ids = async () => (await cards(page)).map(c => c.id).sort();
  const before = await ids();
  assert.ok(before.length > 0);
  await page.locator('[data-tab="me"]').click();
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('button', { name: /打开导入.*面板/ }).click();
  await page.locator('input[accept*=".lumir"]').setInputFiles({
    name: 'wrong.lumir', mimeType: 'application/zip', buffer: zip,
  });
  const confirm = page.locator('[data-share-action="confirm-restore"] button');
  await confirm.click();
  await page.getByText(/不是有效的 Lumir 知识库备份/).first().waitFor({ state: 'visible' });
  await page.screenshot({ path: path.join(output, 'restore-result.png') });
  await page.reload({ waitUntil: 'networkidle' });
  const after = await ids();
  console.log('恢复前与刷新后卡片总数', before.length, after.length);
  assert.deepEqual(after, before, '无法识别的归档替换了本地数据');
}

(async () => {
  assert.ok(fs.existsSync(path.join(dist, 'index.html')), '请先构建移动端');
  const browser = await chromium.launch(process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH, headless: true }
    : { channel: 'chrome', headless: true });
  try {
    for (const test of [slowPull, invalidArchive]) {
      let page;
      try {
        page = await newPage(browser);
        await test(page);
        console.log('PASS', test.name);
      } catch (e) {
        console.error('FAIL', test.name, e.message);
        process.exitCode = 1;
      } finally {
        await page?.context().close();
      }
    }
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });

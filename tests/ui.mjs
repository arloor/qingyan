// 浏览器验收：用本机 Edge 打开页面，验证对话、结构化卡片、刷新恢复和字号切换。
// 用法：node tests/ui.mjs [http://127.0.0.1:5173]
import { chromium } from 'playwright';
import { resolveBaseUrl } from './base-url.mjs';

const BASE = await resolveBaseUrl();
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const errors = [];
const watch = (page) => {
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
};

/** 发一条消息并等结构化卡片出现 */
async function send(page, text) {
  const bots = await page.locator('.msg-bot').count();
  const done = page.waitForResponse((r) => r.url().includes('/api/chat'), { timeout: 90_000 });
  await page.locator('#input').fill(text);
  await page.locator('#sendBtn').click();
  const res = await done;
  if (res.status() !== 200) throw new Error(`聊天接口 ${res.status()}：${await res.text()}`);
  await page.waitForFunction(
    (n) => document.querySelectorAll('.msg-bot .card').length >= n * 3,
    bots + 1,
    { timeout: 90_000 },
  );
  await page.waitForTimeout(200);
}

const page = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 960 } });
watch(page);
await page.goto(BASE, { waitUntil: 'networkidle' });

if (await page.locator('#problemChips .chip').count() === 0) throw new Error('问题类型选项没有渲染');
await page.locator('#problemChips .chip').first().click();
await page.locator('#spaceChips .chip').first().click();
if (await page.locator('.chip[aria-pressed="true"]').count() !== 2) throw new Error('场景选择状态不对');

await send(page, '在楼道口和绿化带放宠物便袋箱，再配合物业巡查，能不能解决粪便问题？');
const scores = await page.locator('.msg-bot .score').count();
const cards = await page.locator('.msg-bot .card').count();
if (scores < 4) throw new Error(`评分条缺失（${scores}）`);
if (cards < 4) throw new Error(`评估卡片缺失（${cards}）`);
console.log(`✓ 桌面端：评分 ${scores} 项，卡片 ${cards} 张`);

await send(page, '那如果在每栋楼下加两组适老健身器材呢？');
if (await page.locator('.msg-bot').count() !== 2) throw new Error('多轮对话数量不对');
console.log('✓ 多轮对话正常');

await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(300);
if (await page.locator('.msg').count() !== 4) throw new Error('刷新后没有恢复对话');
console.log('✓ 刷新后恢复对话');

await page.locator('#textSizeBtn').click();
const size = await page.evaluate(() => document.documentElement.dataset.textSize);
if (size !== 'large') throw new Error(`字号切换异常：${size}`);
console.log('✓ 字号切换正常');

await page.locator('#newChatBtn').click();
await page.waitForTimeout(200);
if (await page.locator('.welcome').count() !== 1 || await page.locator('.msg').count() !== 0) {
  throw new Error('新对话没有清空');
}
console.log('✓ 新对话正常');

// 新对话后欢迎页是克隆出来的，点内置示例必须仍能发出（事件委托回归）
const exampleDone = page.waitForResponse((r) => r.url().includes('/api/chat'), { timeout: 90_000 });
await page.locator('.example').first().click();
const exampleRes = await exampleDone;
if (exampleRes.status() !== 200) throw new Error(`示例问题请求失败：${exampleRes.status()}`);
await page.locator('.msg-bot .card').first().waitFor({ timeout: 90_000 });
if (await page.locator('.msg-user').count() !== 1) throw new Error('新对话后点示例没有发出消息');
console.log('✓ 新对话后点内置示例可正常发出');

const mobile = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
watch(mobile);
await mobile.goto(BASE, { waitUntil: 'networkidle' });
if (await mobile.locator('#contextPanel').getAttribute('data-open') !== 'false') {
  throw new Error('移动端场景面板应默认收起');
}
await send(mobile, '给没有电梯的 6 层老楼加装电梯，玻璃井道贴着外墙建，怎么推进？');
await mobile.screenshot({ path: 'tests/mobile.png' });
console.log('✓ 移动端正常，截图：tests/mobile.png');

console.log(errors.length ? `✗ 控制台错误：\n${errors.join('\n')}` : '✓ 无控制台错误');
await browser.close();
if (errors.length) process.exit(1);
console.log('\n全部通过。');


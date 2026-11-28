// 语音输入回归测试：用模拟的 SpeechRecognition 验证录音、实时出字、结束与降级。
// 说明：真实语音识别由浏览器提供，依赖麦克风与外网，自动化环境用模拟对象代替。
// 用法：node tests/voice.mjs [http://127.0.0.1:5173]
import { chromium } from 'playwright';
import { resolveBaseUrl } from './base-url.mjs';

const BASE = await resolveBaseUrl();
const browser = await chromium.launch({ channel: 'msedge', headless: true });

const fakeSpeech = () => {
  class FakeRecognition {
    constructor() {
      this.lang = 'zh-CN';
      this.continuous = false;
      this.interimResults = false;
      this.results = [];
      this.stopped = false;
      window.__fakeStarts = (window.__fakeStarts || 0) + 1;
    }
    start() {
      if (this.stopped) return;
      window.__fake = this;
      setTimeout(() => {
        this.results = [{ isFinal: false, 0: { transcript: '老人下楼不方便' } }];
        this.onresult?.({ resultIndex: 0, results: this.results });
      }, 200);
      setTimeout(() => {
        this.results = [
          { isFinal: true, 0: { transcript: '老人下楼不方便' } },
          { isFinal: true, 0: { transcript: '想在单元门口加一段坡道' } },
        ];
        this.onresult?.({ resultIndex: 1, results: this.results });
      }, 500);
    }
    stop() {
      this.stopped = true;
      setTimeout(() => {
        if (!this.__ended) {
          this.__ended = true;
          this.onend?.();
        }
      }, 50);
    }
  }
  window.SpeechRecognition = FakeRecognition;
  window.webkitSpeechRecognition = FakeRecognition;
};

const errors = [];

// 1. 正常流程
{
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 1000 } });
  await context.addInitScript(fakeSpeech);
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE, { waitUntil: 'networkidle' });

  if (await page.locator('#micBtn').isHidden()) throw new Error('支持语音时麦克风按钮没显示');
  await page.locator('#input').fill('补充：');
  await page.locator('#micBtn').click();
  await page.waitForTimeout(350);
  if (await page.locator('#recordingBar').isHidden()) throw new Error('录音状态条没出现');
  if ((await page.locator('#micBtn').getAttribute('aria-pressed')) !== 'true') throw new Error('麦克风按钮没进入录音态');
  const interim = await page.locator('#input').inputValue();
  if (!interim.includes('老人下楼')) throw new Error(`实时文字没进输入框：${interim}`);

  await page.waitForTimeout(400);
  await page.locator('#micBtn').click();
  await page.waitForTimeout(300);
  const finalText = await page.locator('#input').inputValue();
  if (!finalText.includes('想在单元门口加一段坡道')) throw new Error(`最终文字不完整：${finalText}`);
  if ((await page.locator('#micBtn').getAttribute('aria-pressed')) !== 'false') throw new Error('结束后按钮没复位');
  if (!(await page.locator('#recordingBar').isHidden())) throw new Error('结束后状态条没隐藏');
  console.log('✓ 语音录入：实时出字 → 结束后完整文本留在输入框');
  await context.close();
}

// 2. 权限被拒 → 友好提示
{
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1200, height: 900 } });
  const page = await context.newPage();
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.evaluate(() => {
    const fakeRec = class {
      start() { setTimeout(() => this.onerror?.({ error: 'not-allowed' }), 50); }
      stop() {}
    };
    window.SpeechRecognition = fakeRec;
    window.webkitSpeechRecognition = fakeRec;
  });
  await page.locator('#micBtn').click();
  await page.waitForTimeout(300);
  const toast = await page.locator('#toast').innerText();
  if (!toast.includes('麦克风权限')) throw new Error(`权限提示不对：${toast}`);
  console.log('✓ 权限被拒：提示「' + toast.slice(0, 14) + '…」');
  await context.close();
}

// 3. 浏览器不支持 → 隐藏按钮
{
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1200, height: 900 } });
  const page = await context.newPage();
  await page.addInitScript(() => {
    delete window.SpeechRecognition;
    delete window.webkitSpeechRecognition;
  });
  await page.goto(BASE, { waitUntil: 'networkidle' });
  if (!(await page.locator('#micBtn').isHidden())) throw new Error('不支持时麦克风按钮应隐藏');
  console.log('✓ 浏览器不支持语音：自动隐藏麦克风');
  await context.close();
}

await browser.close();
console.log(errors.length ? `✗ 页面错误：\n${errors.join('\n')}` : '✓ 无页面错误');
if (errors.length) process.exit(1);
console.log('\n全部通过。');


// 질문 하나를 던지고 결과 화면을 찍는다: node ask.mjs <url> <out.png> <질문>
import { chromium } from '/home/click/.claude/tools/headless/node_modules/playwright/index.mjs';
const [url, out, q] = process.argv.slice(2);
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 1000 } });
const errs = [];
p.on('pageerror', e => errs.push(e.message));
await p.goto(url, { waitUntil: 'networkidle' });
await p.waitForSelector('text=/Stewart/', { timeout: 60000 });
await p.fill('input[aria-label="질문 입력"]', q);
await p.click('button[type=submit]');
await p.waitForFunction(() => !document.querySelector('.spinner'), null, { timeout: 90000 }).catch(() => {});
await p.waitForTimeout(1500);
const blocks = p.locator('section, article');
await p.screenshot({ path: out, fullPage: true });
console.log(JSON.stringify({ errs }));
await b.close();

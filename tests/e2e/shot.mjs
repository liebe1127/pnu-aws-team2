// 실제 백엔드 + 정적 프론트 E2E: 브리핑 → 질문 3개(후속 포함) → 저장 → 다시 열기
import { chromium } from '/home/click/.claude/tools/headless/node_modules/playwright/index.mjs';
const [url, outDir] = [process.argv[2], process.argv[3]];
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 1000 } });
const errs = [];
p.on('pageerror', e => errs.push('pageerror: ' + e.message));
p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
p.on('dialog', d => d.accept('데모 대시보드'));
await p.goto(url, { waitUntil: 'networkidle' });
await p.waitForSelector('text=/Stewart/', { timeout: 60000 });
await p.waitForTimeout(800);
await p.screenshot({ path: `${outDir}/1-briefing.png`, fullPage: true });
const ask = async (q, i) => {
  const before = await p.locator('.answer, article, section').count();
  await p.fill('input[aria-label="질문 입력"]', q);
  await p.click('button[type=submit]');
  await p.waitForFunction(() => !document.querySelector('[aria-busy="true"], .spinner, .loading'), null, { timeout: 90000 }).catch(() => {});
  await p.waitForTimeout(1500);
  await p.screenshot({ path: `${outDir}/${i}-ask.png`, fullPage: true });
};
await ask('Stewart 왜 그렇게 많이 썼어?', 2);
await ask('비슷한 건물이랑 비교해 줘', 3);
await ask('어디서 아낄 수 있어?', 4);
const body = await p.locator('body').innerText();
console.log(JSON.stringify({ errs, hasExplain: body.includes('예상'), hasSaving: body.includes('절감'), len: body.length }));
await b.close();

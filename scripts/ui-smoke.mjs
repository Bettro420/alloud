// Headless-browser smoke test: visits every page, records console errors, takes screenshots,
// and exercises search, filters, add-game and the detail page. Usage: node scripts/ui-smoke.mjs <baseUrl> <outDir>
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const [base, out] = [process.argv[2], process.argv[3]];
mkdirSync(out, { recursive: true });
const require = createRequire(import.meta.url);
const gRoot = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim();
const { chromium } = require(join(gRoot, 'playwright'));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
const problems = [];
// The invalid-executable step deliberately provokes one HTTP 400; the browser logs that as a console error.
page.on('console', m => { if (m.type() === 'error' && !/status of 400/.test(m.text())) problems.push('console: ' + m.text()); });
page.on('pageerror', e => problems.push('pageerror: ' + e.message));
page.on('requestfailed', r => problems.push('requestfailed: ' + r.url()));

const check = (cond, msg) => { if (!cond) problems.push('ASSERT: ' + msg); };
await page.goto(base + '/');
await page.waitForSelector('img.logo-full');

check(await page.evaluate(() => { const i = document.querySelector('img.logo-full'); return !!i && i.complete && i.naturalWidth > 100; }), 'logo image should load');
// Theme guard: no element may use a shadow, blur or coloured (non-grey) text/background/border colour.
async function themeViolations() {
  return page.evaluate(() => {
    const bad = new Set(); const grey = c => { const m = c.match(/\d+(\.\d+)?/g); if (!m || m.length < 3) return true; const [r, g, b] = m.map(Number); return Math.abs(r - g) < 4 && Math.abs(g - b) < 4; };
    for (const el of document.querySelectorAll('body *')) {
      // Store colours are the one allowed use of colour (chips, stripes, dots). Shadow/glow/blur are still checked everywhere.
      const storeColour = !!el.closest('[data-plat]') ;
      const cs = getComputedStyle(el);
      if (cs.boxShadow !== 'none') bad.add('box-shadow on ' + el.className);
      if (cs.textShadow !== 'none') bad.add('text-shadow on ' + el.className);
      if (cs.filter !== 'none' || cs.backdropFilter !== 'none') bad.add('filter/blur on ' + el.className);
      if (!storeColour) for (const k of ['color', 'backgroundColor', 'borderTopColor', 'borderLeftColor']) if (!grey(cs[k])) bad.add(k + ' ' + cs[k] + ' on ' + el.className);
    }
    return [...bad];
  });
}
for (const [path, name, expect] of [
  ['/', 'home', 'Continue playing'], ['/library', 'library', 'My Library'], ['/discover', 'discover', 'External game catalog'],
  ['/downloads', 'downloads', 'Updates reported'], ['/reviews', 'reviews', 'Review sources'], ['/storage', 'storage', 'Installed games'],
  ['/platforms', 'platforms', 'What Alload can really do'], ['/settings', 'settings', 'Demo mode'],
]) {
  await page.evaluate(p => { location.hash = p; }, path);
  await page.waitForTimeout(450);
  const text = await page.locator('.page').innerText();
  check(text.toLowerCase().includes(expect.toLowerCase()), `${name} page should contain "${expect}"`);
  for (const v of await themeViolations()) check(false, `theme (${name}): ${v}`);
  await page.screenshot({ path: join(out, `${name}.png`) });
}

// Library: search + filter
await page.evaluate(() => { location.hash = '/library'; });
await page.waitForSelector('.card');
const total = await page.locator('.card').count();
await page.fill('input[type=search]', 'orchard');
await page.waitForTimeout(400);
check((await page.locator('.card').count()) === 1, 'search "orchard" should give 1 game');
await page.fill('input[type=search]', '');
await page.selectOption('select[aria-label="Install status"]', 'not-installed');
await page.waitForTimeout(400);
const ni = await page.locator('.card').count();
check(ni > 0 && ni < total, `not-installed filter should narrow results (${ni}/${total})`);
await page.selectOption('select[aria-label="Install status"]', '');

// List view
await page.click('button[aria-label="List view"]');
await page.waitForSelector('.row');
await page.screenshot({ path: join(out, 'library-list.png') });
await page.click('button[aria-label="Grid view"]');

// Add game (invalid exe must show an error; valid must add)
await page.click('text=Add game');
await page.fill('input[required]', 'Smoke Test Game');
await page.fill('input[placeholder*="game.exe"]', '/no/such/file.exe');
await page.click('.modal button.primary');
await page.waitForSelector('.notice.err');
await page.fill('input[placeholder*="game.exe"]', '');
await page.click('.modal button.primary');
await page.waitForTimeout(500);
await page.fill('input[type=search]', 'smoke test');
await page.waitForTimeout(400);
check((await page.locator('.card').count()) === 1, 'manually added game should appear');

// Edit a manual game, add a second store, then bad input shows an error
await page.click('.card');
await page.waitForSelector('.hero');
await page.click('button:has-text("Edit details")');
await page.fill('.modal input[value="Smoke Test Game"]', 'Smoke Test Game 2');
await page.fill('.modal label:has-text("Developer") input', 'QA Studio');
await page.fill('.modal label:has-text("Cover image") input', 'http://insecure.example/c.png');
await page.click('.modal button.primary');
await page.waitForSelector('.modal .notice.err');
await page.fill('.modal label:has-text("Cover image") input', '');
await page.click('.modal button.primary');
await page.waitForSelector('.modal', { state: 'detached' });
await page.waitForTimeout(300);
check((await page.locator('.hero h1').innerText()).toLowerCase() === 'smoke test game 2', 'edited title should show');
check((await page.locator('.panel').first().innerText()).includes('QA Studio'), 'edited developer should show');
await page.click('button:has-text("Add / update store")');
await page.selectOption('.modal select', 'gog');
await page.fill('.modal label:has-text("Store id") input', '12345');
await page.click('.modal button.primary');
await page.waitForSelector('.modal', { state: 'detached' });
await page.waitForTimeout(300);
check((await page.locator('.hero').innerText()).includes('GOG'), 'GOG store chip should appear');
await page.goBack();
await page.fill('input[type=search]', '');

// Detail page + demo guard
await page.fill('input[type=search]', '');
await page.fill('input[type=search]', 'starlit');
await page.waitForTimeout(400);
await page.click('.card');
await page.waitForSelector('.hero');
check((await page.locator('.hero').innerText()).includes('DEMO DATA'), 'demo game detail should be labelled demo');
check(await page.locator('button:has-text("Play")').isDisabled(), 'Play must be disabled for demo entries');
await page.waitForTimeout(500); // let the page fade-in finish
await page.screenshot({ path: join(out, 'detail.png') });

// keyboard: '/' focuses search
await page.evaluate(() => { location.hash = '/'; });
await page.keyboard.press('/');
check(await page.evaluate(() => document.activeElement?.getAttribute('type') === 'search'), '"/" should focus the search box');

// narrow window
await page.setViewportSize({ width: 760, height: 800 });
await page.evaluate(() => { location.hash = '/library'; });
await page.waitForTimeout(400);
check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no horizontal overflow at 760px');
await page.screenshot({ path: join(out, 'narrow.png') });

await browser.close();
if (problems.length) { console.log('PROBLEMS:\n' + problems.join('\n')); process.exit(1); }
console.log('UI smoke test passed. Screenshots in', out);

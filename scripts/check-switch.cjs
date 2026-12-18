// Optional live SPA navigation check, with a disposable logged-out profile.
const { chromium, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function main() {
  const channel = new URL(process.argv[2]);
  if (channel.origin !== 'https://kick.com' || channel.pathname === '/') throw Error('Pass a live Kick channel URL.');
  const root = path.resolve(__dirname, '..');
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'lightkick-switch-'));
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', headless: true, viewport: { width: 1440, height: 1000 },
      args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`, '--autoplay-policy=no-user-gesture-required'],
    });
    const page = await context.newPage();
    await page.addInitScript(() => {
      window.playerEvents = [];
      const record = type => window.playerEvents.push({ type, path: location.pathname, at: performance.now() });
      navigation.addEventListener('currententrychange', () => record('route'));
      document.addEventListener('loadedmetadata', event => {
        if (event.target.id === 'video-player') record('metadata');
      }, true);
      document.addEventListener('pointerdown', event => {
        if (!event.isTrusted && event.target instanceof Element &&
            event.target.closest('button')?.querySelector('svg[data-ds-icon="Settings"]')) record('settings');
      }, true);
    });
    await page.goto(channel.href, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Reject All', exact: true }).first().click({ timeout: 5000 }).catch(() => {});
    await expect.poll(() => page.evaluate(() => Number(sessionStorage.getItem('stream_quality'))), { timeout: 60000 }).toBeGreaterThan(0);
    await expect(page.locator('[role="menu"]')).toHaveCount(0);
    // Our synthetic hover must not leave Kick's settings tooltip or controls up.
    await expect.poll(() => page.locator('video#video-player').evaluate(video => video.parentElement.querySelector('.grid-row-2')?.getBoundingClientRect().height === 0), { timeout: 5000 }).toBe(true);
    const links = await page.locator('#sidebar-wrapper a[href]').evaluateAll(anchors =>
      [...new Set(anchors.map(anchor => anchor.getAttribute('href')))].filter(href => /^\/[\w-]+$/.test(href)));
    let target;
    for (const href of links.filter(href => !['/browse', '/following', channel.pathname].includes(href))) {
      const live = await page.evaluate(async href => {
        try {
          const livestream = (await (await fetch('/api/v2/channels' + href)).json()).livestream;
          return Boolean(livestream && !livestream.is_mature);
        }
        catch { return false; }
      }, href);
      if (live) { target = href; break; }
    }
    if (!target) throw Error('No other live channel found in the sidebar.');
    await page.locator(`#sidebar-wrapper a[href="${target}"]`).first().hover();
    await page.waitForTimeout(700);
    console.log('Sidebar tooltip before clicking:', await page.getByRole('tooltip').allTextContents());
    await page.evaluate(() => { window.playerEvents = []; });
    await page.locator(`#sidebar-wrapper a[href="${target}"]`).first().click();
    await page.waitForURL('**' + target);
    await expect.poll(() => page.evaluate(target => window.playerEvents.filter(event => event.path === target && event.type === 'settings').length, target), { timeout: 60000 }).toBeGreaterThan(0);
    await page.waitForTimeout(1500);
    const events = await page.evaluate(() => window.playerEvents);
    const metadata = events.find(event => event.path === target && event.type === 'metadata');
    expect(metadata).toBeTruthy();
    const settings = events.filter(event => event.path === target && event.type === 'settings');
    expect(settings.every(event => event.at - metadata.at >= 1000)).toBe(true);
    await expect(page.locator('[role="menu"]')).toHaveCount(0);
    const video = page.locator('video#video-player');
    await expect(video).toHaveJSProperty('paused', false);
    await expect.poll(() => video.evaluate(video => video.parentElement.querySelector('.grid-row-2')?.getBoundingClientRect().height === 0), { timeout: 5000 }).toBe(true);
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await video.dispatchEvent('mousemove');
    await video.locator('..').locator('button:has(svg[data-ds-icon="Settings"])').click();
    const qualitySubmenu = page.locator(
      '[role="menu"] [role="menuitem"]:has(svg[data-ds-icon="ChevronRight"])'
    ).first();
    if (await qualitySubmenu.count()) {
      await qualitySubmenu.click();
      await page.getByRole('menuitemradio').first().waitFor({ state: 'visible' });
    }
    const choices = await page.getByRole('menuitemradio').evaluateAll(items => items.map(item => ({
      label: item.textContent.trim(), selected: item.getAttribute('aria-checked') === 'true',
      disabled: item.hasAttribute('data-disabled') || item.getAttribute('aria-disabled') === 'true',
    })));
    const available = choices.filter(item => !item.disabled && /^\d+p\d*$/.test(item.label))
      .sort((a, b) => parseInt(b.label) - parseInt(a.label) || Number(b.label.split('p')[1] || 0) - Number(a.label.split('p')[1] || 0));
    expect(available.length).toBeGreaterThan(0);
    expect(available[0].selected).toBe(true);
    await expect.poll(() => video.evaluate(video => video.videoHeight), { timeout: 20000 }).toBeGreaterThanOrEqual(parseInt(available[0].label));
    console.log(JSON.stringify({ from: channel.pathname, to: target, selected: available[0].label,
      settingsAfterMetadataMs: Math.round(settings[0].at - metadata.at), overlaysHidden: true, events }, null, 2));
  } finally {
    await context?.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

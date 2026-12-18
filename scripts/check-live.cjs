// Optional live integration check. Uses a disposable logged-out browser profile.
// Example: npm run test:live -- https://kick.com/a-live-channel --ignore-clicks=2
const { chromium, expect } = require("@playwright/test");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

async function main() {
  const channel = new URL(process.argv[2]);
  if (channel.origin !== "https://kick.com" || channel.pathname === "/") {
    throw new Error("Pass a live channel URL on https://kick.com.");
  }
  const ignoreClicks = Number(process.argv.find(arg => arg.startsWith("--ignore-clicks="))?.split("=")[1] || 0);
  const root = path.resolve(__dirname, "..");
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "lightkick-live-"));
  let context;
  let page;
  try {
    context = await chromium.launchPersistentContext(profile, {
      channel: "chromium", headless: true,
      viewport: { width: 1440, height: 1000 },
      args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`, "--autoplay-policy=no-user-gesture-required"],
    });
    page = await context.newPage();
    await page.addInitScript(count => {
      window.ignoredQualityClicks = 0;
      document.addEventListener("click", event => {
        if (!event.isTrusted && event.target instanceof Element &&
            event.target.closest('[role="menuitemradio"]') && window.ignoredQualityClicks < count) {
          window.ignoredQualityClicks++;
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      }, true);
    }, ignoreClicks);
    await page.goto("https://kick.com/", { waitUntil: "domcontentloaded" });
    const rejectCookies = page.getByRole("button", { name: "Reject All", exact: true }).first();
    await rejectCookies.click({ timeout: 5000 }).catch(() => {});
    const preview = page.locator('[data-testid="carousel"] video').first();
    await expect(preview).toHaveJSProperty("muted", true, { timeout: 20000 });
    await expect(preview).toHaveJSProperty("paused", true);
    console.log("Live homepage preview: paused and muted.");

    await page.goto(channel.href, { waitUntil: "domcontentloaded" });
    await expect.poll(() => page.evaluate(() => Number(sessionStorage.getItem("stream_quality"))), { timeout: 60000 }).toBeGreaterThan(0);
    const video = page.locator("video#video-player");
    await expect(video).toHaveJSProperty("paused", false);
    // Allow the extension's own verification and cleanup to finish.
    await page.waitForTimeout(1500);
    await video.dispatchEvent("mousemove");
    await video.locator("..").locator('button[aria-haspopup="menu"]:has(svg[data-ds-icon="Settings"])').click();
    const qualitySubmenu = page.locator(
      '[role="menu"] [role="menuitem"]:has(svg[data-ds-icon="ChevronRight"])'
    ).first();
    if (await qualitySubmenu.count()) {
      await qualitySubmenu.click();
      await page.getByRole("menuitemradio").first().waitFor({ state: "visible" });
    }
    const choices = await page.getByRole("menuitemradio").evaluateAll(items => items.map(item => ({
      label: item.textContent.trim(), selected: item.getAttribute("aria-checked") === "true",
      disabled: item.hasAttribute("data-disabled") || item.getAttribute("aria-disabled") === "true",
    })));
    const available = choices.filter(item => !item.disabled && /^\d+p\d*$/.test(item.label))
      .sort((a, b) => parseInt(b.label) - parseInt(a.label) || Number(b.label.split("p")[1]) - Number(a.label.split("p")[1]));
    expect(available.length).toBeGreaterThan(0);
    expect(available[0].selected).toBe(true);
    const height = parseInt(available[0].label);
    await expect.poll(() => video.evaluate(element => element.videoHeight), { timeout: 20000 }).toBeGreaterThanOrEqual(height);
    expect(await page.evaluate(() => window.ignoredQualityClicks)).toBe(ignoreClicks);
    console.log("Live quality menu:", choices);
    console.log(`Highest available quality selected after ${ignoreClicks} deliberately ignored startup clicks.`);
  } catch (error) {
    if (page && !page.isClosed()) {
      console.error("Live page diagnostics:", await page.evaluate(() => ({
        title: document.title,
        preference: sessionStorage.getItem("stream_quality"),
        ignoredClicks: window.ignoredQualityClicks,
        videos: [...document.querySelectorAll("video")].map(video => ({
          id: video.id, readyState: video.readyState, paused: video.paused,
          width: video.videoWidth, height: video.videoHeight,
        })),
        qualityMenus: [...document.querySelectorAll('[role="menu"]')].map(menu => menu.textContent),
      })).catch(() => "Page unavailable"));
    }
    throw error;
  } finally {
    await context?.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });

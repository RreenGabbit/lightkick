const { test, expect, chromium } = require("@playwright/test");
const path = require("node:path");
const fs = require("node:fs/promises");
const os = require("node:os");

const extensionPath = path.resolve(__dirname, "..");
const fixture = `<!doctype html><html><head><style>
  :root { --edge-color-surface-bg-lowest: #090b0f; --edge-color-surface-bg-default: #181b1f; --edge-color-surface-fg-default: #fff; --edge-color-surface-fg-subtle: #a9adb5; --sidebar-expanded-width: 256px; }
  body { background: var(--edge-color-surface-bg-lowest); color: white; }
  .bg-surface-bg-default { background: var(--edge-color-surface-bg-default); }
  .text-surface-fg-default { color: var(--edge-color-surface-fg-default); }
  .text-white { color: white; }
  .bg-kick-asphaltBlack-700 { background: #454950; }
  .bg-brand-bg-default { background: #53fc18; color: #090b0f; }
  #video-player { background: #000; }
  #sidebar-wrapper { width: var(--sidebar-expanded-width); }
  .absolute { position: absolute; }
</style></head><body>
  <header class="bg-surface-bg-default"><h1 class="text-white">Kick</h1><button class="bg-brand-bg-default">Subscribe</button></header>
  <main><p class="text-surface-fg-default">Live channels</p><div class="bg-kick-asphaltBlack-700" id="legacy">Sidebar</div></main>
  <nav id="sidebar-wrapper" class="absolute bg-surface-bg-default"><a class="text-white" href="/">Home</a></nav>
  <aside id="chatroom" class="bg-surface-bg-default"><p class="text-white">Hello chat</p><span id="username" style="color: rgb(180, 40, 80)">Viewer</span><input placeholder="Send a message"><div contenteditable="true">Message</div></aside>
  <div id="video-player"><video></video><button class="text-white">Play</button><div class="bg-surface-bg-default text-surface-fg-default" id="player-settings">Quality</div></div>
  <div id="stream-column" style="width: calc(100vw - var(--sidebar-expanded-width) - 340px)">
    <div id="stream-frame" data-stream-zoom-target="true" style="--player-side-gap: 2rem; --player-height-limit: calc(100vh - 270px); width: min(calc(100% - var(--player-side-gap)), calc(var(--player-height-limit) * 16 / 9)); max-height: var(--player-height-limit); aspect-ratio: 16 / 9; border-radius: 18px">
      <div data-controls-bar="true" style="color: rgb(24, 33, 39)">
        <div><span id="stream-uptime" class="text-xs font-bold tabular-nums px-2">01:42:59</span></div>
      </div>
    </div>
  </div>
  <div class="absolute bg-black"><span id="badge" class="text-white">LIVE</span></div>
  <img id="thumbnail" alt="thumbnail" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10'%3E%3Cpath fill='red' d='M0 0h10v10H0z'/%3E%3C/svg%3E">
</body></html>`;

let context;
let profile;
let popup;
let page;

test.beforeAll(async () => {
  profile = await fs.mkdtemp(path.join(os.tmpdir(), "lightkick-test-"));
  context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
    args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
  });
  await context.route(/^https:\/\/(www\.)?kick\.com\//, route => route.fulfill({ contentType: "text/html", body: fixture }));

  // Chrome's internal extension inventory avoids adding a background worker just for tests.
  const extensions = await context.newPage();
  await extensions.goto("chrome://extensions");
  const id = await extensions.evaluate(async () => {
    const items = await chrome.developerPrivate.getExtensionsInfo();
    return items.find(item => item.name.startsWith("Lightkick")).id;
  });
  popup = await context.newPage();
  await popup.goto(`chrome-extension://${id}/popup.html`);
  page = await context.newPage();
  await page.goto("https://kick.com/");
});

test.afterAll(async () => {
  await context?.close();
  if (profile) await fs.rm(profile, { recursive: true, force: true });
});

test("light surfaces and readable text preserve brand, player, images, and user colors", async () => {
  await expect(page.locator("html")).toHaveAttribute("data-lightkick", "light");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(245, 247, 248)");
  await expect(page.locator("header")).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(page.locator("h1")).toHaveCSS("color", "rgb(24, 33, 39)");
  await expect(page.locator("#legacy")).toHaveCSS("background-color", "rgb(220, 227, 231)");
  await expect(page.locator("#sidebar-wrapper a")).toHaveCSS("color", "rgb(24, 33, 39)");
  await expect(page.locator("#chatroom p")).toHaveCSS("color", "rgb(24, 33, 39)");
  await expect(page.locator("#username")).toHaveCSS("color", "rgb(180, 40, 80)");
  await expect(page.locator("header button")).toHaveCSS("background-color", "rgb(83, 252, 24)");
  await expect(page.locator("#video-player button")).toHaveCSS("color", "rgb(255, 255, 255)");
  await expect(page.locator("#player-settings")).toHaveCSS("background-color", "rgb(24, 27, 31)");
  await expect(page.locator("#player-settings")).toHaveCSS("color", "rgb(255, 255, 255)");
  await expect(page.locator("#stream-uptime")).toHaveCSS("color", "rgb(255, 255, 255)");
  await expect(page.locator("#badge")).toHaveCSS("color", "rgb(255, 255, 255)");
  for (const selector of ["html", "body", "video", "img"]) await expect(page.locator(selector)).toHaveCSS("filter", "none");
});

test("toggle updates multiple tabs, restores the site, and persists on reload", async () => {
  const second = await context.newPage();
  await second.goto("https://www.kick.com/example");
  await expect(second.locator("html")).toHaveAttribute("data-lightkick", "light");
  // The label provides the click target; the input also supports keyboard operation.
  await popup.locator("label").click();
  await expect(popup.getByRole("switch")).not.toBeChecked();
  for (const tab of [page, second]) {
    await expect(tab.locator("html")).not.toHaveAttribute("data-lightkick");
    await expect(tab.locator("body")).toHaveCSS("background-color", "rgb(9, 11, 15)");
    await expect(tab.locator("h1")).toHaveCSS("color", "rgb(255, 255, 255)");
  }
  await page.reload();
  await popup.reload();
  await expect(popup.getByRole("switch")).toBeEnabled();
  await expect(popup.getByRole("switch")).not.toBeChecked();
  await expect(page.locator("html")).not.toHaveAttribute("data-lightkick");
  await popup.getByRole("switch").focus();
  await popup.keyboard.press("Space");
  await expect(page.locator("html")).toHaveAttribute("data-lightkick", "light");
  await expect(second.locator("html")).toHaveAttribute("data-lightkick", "light");
  await second.close();
});

test("new chat, navigation, and hydration keep the theme", async () => {
  await page.evaluate(() => {
    history.pushState({}, "", "/another-channel");
    document.querySelector("#chatroom").insertAdjacentHTML("beforeend", '<p id="new-message" class="text-white">New message</p>');
    document.documentElement.removeAttribute("data-lightkick");
  });
  await expect(page.locator("html")).toHaveAttribute("data-lightkick", "light");
  await expect(page.locator("#new-message")).toHaveCSS("color", "rgb(24, 33, 39)");
});

test("the player fills the channel column without Kick's inset or rounded corners", async () => {
  // Kick's updated layout uses a 260px rail and a 32px player inset. Removing
  // both at 1920px restores Twitch's 1340x753 player.
  await page.setViewportSize({ width: 1920, height: 1080 });
  await expect(page.locator("#sidebar-wrapper")).toHaveCSS("width", "240px");
  await expect(page.locator("#stream-frame")).toHaveCSS("width", "1340px");
  await expect(page.locator("#stream-frame")).toHaveCSS("height", "753.75px");
  await expect(page.locator("#stream-frame")).toHaveCSS("border-radius", "0px");
  // Narrower windows use Kick's overlay drawer, which keeps its own width.
  // The player still fills its column and loses the new rounded corners.
  await page.setViewportSize({ width: 1000, height: 800 });
  await expect(page.locator("#sidebar-wrapper")).toHaveCSS("width", "256px");
  await expect(page.locator("#stream-frame")).toHaveCSS("width", "404px");
  await expect(page.locator("#stream-frame")).toHaveCSS("border-radius", "0px");
  // Short windows otherwise use Kick's height cap to make the player narrower.
  await page.setViewportSize({ width: 1000, height: 400 });
  await expect(page.locator("#stream-frame")).toHaveCSS("width", "404px");
  await expect(page.locator("#stream-frame")).toHaveCSS("height", "227.25px");
  await page.setViewportSize({ width: 1280, height: 720 });
});

test("unrelated domains are untouched", async () => {
  await context.route("https://example.com/", route => route.fulfill({ contentType: "text/html", body: fixture }));
  const unrelated = await context.newPage();
  await unrelated.goto("https://example.com/");
  await expect(unrelated.locator("body")).toHaveCSS("background-color", "rgb(9, 11, 15)");
  await expect(unrelated.locator("html")).not.toHaveAttribute("data-lightkick");
  await unrelated.close();
});

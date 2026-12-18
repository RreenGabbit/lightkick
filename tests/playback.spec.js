const { test, expect, chromium } = require("@playwright/test");
const path = require("node:path");
const fs = require("node:fs/promises");
const os = require("node:os");

const root = path.resolve(__dirname, "..");
let context;
let profile;

// Kick's public MainPlayer.InPortal.Player puts the ID on the VIDEO itself.
// Controls are siblings; the Radix menu is portaled outside the player root.
const fixture = `<!doctype html><html><body>
<button id="outside">Outside control</button>
<div class="relative aspect-video w-full"><video id="video-player" class="player-no-controls" autoplay></video>
<button id="quality-trigger" aria-haspopup="menu" aria-expanded="false" aria-controls="qualities"><svg data-ds-icon="Settings"></svg></button></div>
<script>
window.selection = 'Auto'; window.selections = []; window.openCount = 0; window.openTimes = []; window.metadataTimes = [];
document.addEventListener('loadedmetadata', event => { if (event.target.id === 'video-player') window.metadataTimes.push(performance.now()); }, true);
window.qualities = window.initialQualities || ['Auto', '480p', '720p60', '1080p30', '1080p60', '2160p Log in'];
const trigger = document.getElementById('quality-trigger');
function closeMenu() { document.getElementById('qualities')?.remove(); trigger.setAttribute('aria-expanded','false'); }
function openMenu() {
 if (trigger.getAttribute('aria-expanded') === 'true') { closeMenu(); return; }
 window.openCount++;
 window.openTimes.push(performance.now());
 trigger.setAttribute('aria-expanded','true');
 const menu = document.createElement('div'); menu.id='qualities'; menu.role='menu'; menu.tabIndex=-1;
 menu.setAttribute('aria-labelledby',trigger.id); menu.dataset.state='open';
 menu.addEventListener('keydown', event => { if(event.key === 'Escape' && !window.ignoreEscape) closeMenu(); });
 window.qualities.forEach(label => {
  const item = document.createElement('div'); item.role='menuitemradio'; item.tabIndex=-1;
  item.addEventListener('pointermove', () => item.focus());
  item.textContent=label;
  if (window.optionStateMode === 'class') {
   item.removeAttribute('role'); item.className='vjs-menu-item' + (window.selection === label ? ' vjs-selected' : '');
  } else if (window.optionStateMode === 'data') {
   item.dataset.testid='player-quality-option'; item.removeAttribute('role');
   item.dataset.state=window.selection === label ? 'checked' : 'unchecked';
  } else item.setAttribute('aria-checked',String(window.selection === label));
  if(label.includes('disabled')) { item.textContent=label.replace(' disabled',''); item.setAttribute('aria-disabled','true'); }
  item.addEventListener('click', () => {
   if (window.ignoreSelections > 0) { window.ignoreSelections--; closeMenu(); return; }
   window.selection=label; window.selections.push(label);
   sessionStorage.setItem('stream_quality', label === 'Auto' ? '0' : String(parseInt(label)));
   closeMenu();
  });
  menu.append(item);
 });
 document.body.append(menu);
 const autofocus = new CustomEvent('focusScope.autoFocusOnMount', { cancelable: true });
 menu.dispatchEvent(autofocus);
 if (!autofocus.defaultPrevented) menu.focus();
}
trigger.addEventListener('pointerdown',openMenu);
window.setupPlayer?.();
if (window.openMenuOnLoad) openMenu();
window.prepareVideo = () => {
 const video=document.querySelector('video');
 const canvas=document.createElement('canvas'); canvas.width=64; canvas.height=64;
 const paint=()=>{ const ctx=canvas.getContext('2d');ctx.fillStyle='green';ctx.fillRect(0,0,64,64); };
 paint(); video.srcObject=canvas.captureStream(10); setInterval(paint,100);
 return video.play().catch(()=>{});
};
if (!window.deferMedia) void window.prepareVideo();
</script></body></html>`;

test.beforeAll(async () => {
  profile = await fs.mkdtemp(path.join(os.tmpdir(), "lightkick-playback-"));
  context = await chromium.launchPersistentContext(profile, {
    channel: "chromium", headless: true,
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`, "--autoplay-policy=no-user-gesture-required"],
  });
  await context.route(/^https:\/\/(www\.)?kick\.com\//, route => route.fulfill({ contentType: "text/html", body: fixture }));
});
test.afterAll(async () => {
  await context?.close();
  if (profile) await fs.rm(profile, { recursive: true, force: true });
});

test("selects highest unlocked resolution and frame rate and closes its menu", async () => {
  const page = await context.newPage();
  await page.goto("https://kick.com/channel");
  await expect.poll(() => page.evaluate(() => window.selection)).toBe("1080p60");
  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  await expect(page.locator("video")).toHaveJSProperty("muted", false);
  // A viewer's later manual choice lasts for this stream.
  await page.evaluate(() => { window.selection = "480p"; });
  await page.waitForTimeout(1700);
  expect(await page.evaluate(() => window.selections)).toEqual(["1080p60"]);
  await page.close();
});

test("selects again on client-side channel navigation and a replacement player", async () => {
  const page = await context.newPage();
  await page.goto("https://kick.com/channel-one");
  await expect.poll(() => page.evaluate(() => window.selection)).toBe("1080p60");
  await page.evaluate(() => {
    window.qualities = ['Auto', '480p', '720p60', '1080p disabled']; window.selection = 'Auto';
    history.pushState({}, '', '/channel-two');
    void window.prepareVideo();
  });
  await expect.poll(() => page.evaluate(() => window.selection)).toBe("720p60");
  await page.evaluate(() => {
    window.qualities = ['Auto', '1440p60', '1080p60']; window.selection = 'Auto';
    const video = document.createElement('video'); video.id='video-player';
    document.querySelector('video').replaceWith(video);
    void window.prepareVideo();
  });
  await expect.poll(() => page.evaluate(() => window.selection)).toBe("1440p60");
  await page.close();
});

test("homepage pauses actual playback and remutes restart attempts and new previews", async () => {
  const page = await context.newPage();
  await page.goto("https://kick.com/?ref=home");
  // Homepage carousel preview has no player ID and may be portaled elsewhere.
  await page.evaluate(() => {
    const video = document.querySelector('video'); video.removeAttribute('id'); video.className='relative aspect-video h-full w-full';
    const carousel = document.createElement('div'); carousel.dataset.testid='carousel';
    document.body.append(carousel); carousel.append(video);
  });
  await page.evaluate(() => { void window.prepareVideo(); });
  await expect(page.locator("video")).toHaveJSProperty("muted", true);
  await expect(page.locator("video")).toHaveJSProperty("paused", true);
  await expect(page.locator("video")).toHaveJSProperty("autoplay", false);
  await page.evaluate(() => {
    const video = document.querySelector('video'); video.muted=false; video.autoplay=true;
    void video.play().catch(()=>{});
  });
  await expect(page.locator("video")).toHaveJSProperty("muted", true);
  await expect(page.locator("video")).toHaveJSProperty("paused", true);
  await expect(page.locator("video")).toHaveJSProperty("autoplay", false);
  await page.evaluate(() => {
    const next = document.createElement('video'); next.autoplay=true;
    document.querySelector('video').replaceWith(next);
  });
  await expect(page.locator("video")).toHaveJSProperty("muted", true);
  await expect(page.locator("video")).toHaveJSProperty("autoplay", false);
  expect(await page.evaluate(() => window.openCount)).toBe(0);
  await page.close();
});

test("reused video restores channel sound and playback, then pauses on home navigation", async () => {
  const page = await context.newPage();
  await page.goto("https://kick.com/");
  await expect(page.locator("video")).toHaveJSProperty("muted", true);
  await page.evaluate(() => history.pushState({}, '', '/channel'));
  await expect(page.locator("video")).toHaveJSProperty("muted", false);
  await expect(page.locator("video")).toHaveJSProperty("autoplay", true);
  await page.evaluate(() => { void window.prepareVideo(); });
  await expect(page.locator("video")).toHaveJSProperty("paused", false);
  await page.evaluate(() => history.pushState({}, '', '/'));
  await expect(page.locator("video")).toHaveJSProperty("paused", true);
  await expect(page.locator("video")).toHaveJSProperty("muted", true);
  await page.close();
});

test("does not take over a viewer's open quality menu", async () => {
  const page = await context.newPage();
  await page.addInitScript(() => { window.openMenuOnLoad = true; });
  await page.goto("https://kick.com/channel");
  await page.waitForTimeout(1800);
  expect(await page.evaluate(() => window.selections)).toEqual([]);
  await expect(page.locator('[role="menu"]')).toHaveCount(1);
  await page.close();
});

test("retries ignored startup clicks instead of declaring success when the menu closes", async () => {
  const page = await context.newPage();
  await page.addInitScript(() => { window.ignoreSelections = 2; });
  await page.goto("https://kick.com/channel");
  await expect.poll(() => page.evaluate(() => window.selection), { timeout: 15000 }).toBe("1080p60");
  expect(await page.evaluate(() => window.ignoreSelections)).toBe(0);
  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  await page.close();
});

test("keeps trying when only Auto is offered for more than six attempts", async () => {
  test.setTimeout(75000);
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.initialQualities = ['Auto'];
    window.setupPlayer = () => setTimeout(() => { window.qualities = ['Auto', '720p60', '1080p60']; }, 45000);
  });
  await page.goto("https://kick.com/channel");
  // Real time: Playwright's page clock does not control isolated extension timers.
  await expect.poll(() => page.evaluate(() => window.selection), { timeout: 65000 }).toBe("1080p60");
  expect(await page.evaluate(() => window.openCount)).toBeGreaterThan(6);
  await page.close();
});

test("selects a visible wrapped player when a stale hidden player is still mounted", async () => {
  const page = await context.newPage();
  await page.goto("https://kick.com/channel");
  await page.evaluate(() => {
    const video = document.querySelector('video');
    const nested = document.createElement('div'); video.before(nested); nested.append(video);
    const hidden = document.createElement('div'); hidden.hidden = true;
    hidden.innerHTML = '<video class="player-no-controls"></video>';
    document.body.prepend(hidden);
  });
  await expect.poll(() => page.evaluate(() => window.selection)).toBe("1080p60");
  await page.close();
});

test("chat typing does not prevent initial quality selection", async () => {
  const page = await context.newPage();
  await page.goto("https://kick.com/channel");
  await page.evaluate(() => {
    const chat = document.createElement('input'); chat.id='chat-input'; document.body.append(chat);
  });
  await page.locator('#chat-input').focus();
  await page.keyboard.type('A message while the stream is starting up', { delay: 65 });
  await expect.poll(() => page.evaluate(() => window.selection)).toBe("1080p60");
  await expect(page.locator('#chat-input')).toHaveValue('A message while the stream is starting up');
  await expect(page.locator('#chat-input')).toBeFocused();
  await page.close();
});

test("waits for a media reset event instead of polling quality or session storage", async () => {
  const page = await context.newPage();
  await page.goto("https://kick.com/channel");
  await expect.poll(() => page.evaluate(() => window.selection)).toBe("1080p60");
  await expect.poll(() => page.evaluate(() => window.openCount), { timeout: 6000 }).toBe(2);
  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  await page.evaluate(() => {
    window.selection='Auto'; sessionStorage.setItem('stream_quality','0');
  });
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => window.selections)).toEqual(['1080p60']);
  await page.evaluate(() => {
    window.selection='Auto'; document.querySelector('video').dispatchEvent(new Event('loadedmetadata'));
  });
  await expect.poll(() => page.evaluate(() => window.selection)).toBe("1080p60");
  await page.close();
});

test("a deliberate manual quality choice survives recovery checks", async () => {
  const page = await context.newPage();
  await page.goto("https://kick.com/channel");
  await expect.poll(() => page.evaluate(() => window.selection)).toBe("1080p60");
  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  await page.locator('#quality-trigger').click();
  await page.getByRole('menuitemradio', { name: '480p', exact: true }).click();
  await page.waitForTimeout(12000);
  expect(await page.evaluate(() => window.selection)).toBe("480p");
  await page.close();
});

test("reveals delayed controls with centered hover and handles a mouse-only settings button", async () => {
  const page = await context.newPage();
  await page.addInitScript(() => { window.setupPlayer = () => {
    const video = document.querySelector('video');
    const button = document.getElementById('quality-trigger');
    button.hidden=true; button.title='Settings'; button.replaceChildren();
    button.removeAttribute('aria-haspopup');
    button.removeEventListener('pointerdown', openMenu);
    const hoverEvents = new Set();
    function centered(event, element) {
      const box = element.getBoundingClientRect();
      return event.clientX > box.left && event.clientX < box.right && event.clientY > box.top && event.clientY < box.bottom;
    }
    for (const name of ['mouseenter','mouseover','mousemove']) video.addEventListener(name, event => {
      if (!centered(event, video)) return;
      hoverEvents.add(name);
      if (hoverEvents.size === 3) setTimeout(() => { button.hidden=false; }, 800);
    });
    let pressed = false;
    button.addEventListener('mousedown', event => { pressed = centered(event, button); });
    button.addEventListener('mouseup', event => {
      if (pressed && centered(event, button)) openMenu();
      pressed=false;
    });
  }; });
  await page.goto("https://kick.com/channel");
  await expect.poll(() => page.evaluate(() => window.selection), { timeout: 10000 }).toBe("1080p60");
  await page.close();
});

for (const stateMode of ['class', 'data']) {
  test(`selects 4K at the highest frame rate and verifies ${stateMode} selection markers`, async () => {
    const page = await context.newPage();
    await page.addInitScript(mode => {
      window.optionStateMode = mode;
      window.initialQualities = ['Auto', '1080p60', '1440p120', '2160p30', '2160 p 60 fps', '4320p60 Login required'];
    }, stateMode);
    await page.goto("https://kick.com/channel");
    await expect.poll(() => page.evaluate(() => window.selection)).toBe("2160 p 60 fps");
    await expect(page.locator('[role="menu"]')).toHaveCount(0);
    await page.close();
  });
}

test("navigates Kick's nested Quality menu and verifies after an ignored choice", async () => {
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.ignoreSelections = 1;
    window.submenuOpenCount = 0;
    window.setupPlayer = () => {
      const trigger = document.getElementById('quality-trigger');
      trigger.removeEventListener('pointerdown', openMenu);
      const chat = document.createElement('input');
      chat.id = 'nested-chat';
      document.body.append(chat);
      chat.focus();

      let menu;
      const close = () => {
        menu?.remove();
        menu = undefined;
        trigger.setAttribute('aria-expanded', 'false');
      };
      const addText = (parent, tag, text) => {
        const element = document.createElement(tag);
        element.textContent = text;
        parent.append(element);
        return element;
      };
      const showSettings = () => {
        menu.replaceChildren();
        const quality = document.createElement('div');
        quality.setAttribute('role', 'menuitem');
        quality.tabIndex = -1;
        addText(quality, 'span', 'Quality');
        const value = document.createElement('span');
        addText(value, 'span', window.selection);
        const chevron = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        chevron.dataset.dsIcon = 'ChevronRight';
        value.append(chevron);
        quality.append(value);
        quality.addEventListener('click', showQualities);
        menu.append(quality);

        const ambient = document.createElement('div');
        ambient.setAttribute('role', 'menuitemcheckbox');
        ambient.setAttribute('aria-checked', 'true');
        ambient.textContent = 'Ambient mode';
        menu.append(ambient);
      };
      const showQualities = () => {
        window.submenuOpenCount++;
        menu.replaceChildren();
        const back = document.createElement('div');
        back.setAttribute('role', 'menuitem');
        back.textContent = 'BackQuality';
        menu.append(back);
        for (const { label, locked } of [
          { label: 'Auto' },
          { label: '1080p60', locked: true },
          { label: '720p60' },
          { label: '480p' },
        ]) {
          const item = document.createElement('div');
          item.setAttribute('role', 'menuitemradio');
          item.setAttribute('aria-checked', String(window.selection === label));
          addText(item, 'span', label);
          if (locked) {
            const badge = document.createElement('div');
            badge.textContent = 'Login required';
            item.append(badge);
          }
          item.addEventListener('click', () => {
            if (window.ignoreSelections > 0) {
              window.ignoreSelections--;
              close();
              return;
            }
            window.selection = label;
            sessionStorage.setItem('stream_quality', label === 'Auto' ? '0' : String(parseInt(label)));
            close();
          });
          menu.append(item);
        }
      };

      trigger.addEventListener('pointerdown', () => {
        if (trigger.getAttribute('aria-expanded') === 'true') {
          close();
          return;
        }
        window.openCount++;
        trigger.setAttribute('aria-expanded', 'true');
        menu = document.createElement('div');
        menu.id = 'qualities';
        menu.setAttribute('role', 'menu');
        menu.setAttribute('aria-labelledby', trigger.id);
        menu.dataset.state = 'open';
        menu.addEventListener('keydown', event => {
          if (event.key === 'Escape') close();
        });
        document.body.append(menu);
        showSettings();
      });
    };
  });
  await page.goto("https://kick.com/channel");
  await expect.poll(() => page.evaluate(() => window.selection)).toBe("720p60");
  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  expect(await page.evaluate(() => window.ignoreSelections)).toBe(0);
  expect(await page.evaluate(() => window.submenuOpenCount)).toBe(3);
  await expect(page.locator('#nested-chat')).toBeFocused();
  await page.close();
});

test("abandons a pending control reveal when navigating to another stream", async () => {
  const page = await context.newPage();
  await page.addInitScript(() => { window.setupPlayer = () => {
    const oldPlayer = document.querySelector('video').parentElement;
    const trigger = document.getElementById('quality-trigger'); trigger.hidden=true;
    let navigated = false;
    oldPlayer.addEventListener('mousemove', () => {
      if (navigated) return;
      navigated=true;
      setTimeout(() => {
        history.pushState({}, '', '/channel-two');
        window.qualities=['Auto','1440p60'];
        trigger.hidden=false;
        void window.prepareVideo();
      }, 200);
    });
  }; });
  await page.goto("https://kick.com/channel-one");
  await expect.poll(() => page.evaluate(() => window.selection), { timeout: 10000 }).toBe("1440p60");
  expect(await page.evaluate(() => window.selections)).toEqual(['1440p60']);
  await page.close();
});

test("closes its own menu through the trigger when Escape is ignored", async () => {
  const page = await context.newPage();
  await page.addInitScript(() => { window.ignoreEscape = true; window.ignoreSelections = 1; });
  await page.goto("https://kick.com/channel");
  await expect.poll(() => page.evaluate(() => window.selection), { timeout: 12000 }).toBe("1080p60");
  await page.waitForTimeout(1000);
  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  await page.close();
});

test("waits through Kick's delayed channel switch before touching the reused player", async () => {
  const page = await context.newPage();
  await page.goto('https://kick.com/channel-one');
  await expect.poll(() => page.evaluate(() => window.selection)).toBe('1080p60');
  await expect.poll(() => page.evaluate(() => window.openCount)).toBe(2);
  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  const opens = await page.evaluate(() => {
    window.originalVideo = document.querySelector('video');
    history.pushState({}, '', '/channel-two');
    // The URL has changed, but Kick still displays the old video and menu.
    window.selection = 'Auto';
    sessionStorage.setItem('stream_quality', '0');
    window.originalVideo.dispatchEvent(new Event('playing'));
    return window.openCount;
  });
  await page.waitForTimeout(4100);
  expect(await page.evaluate(() => window.openCount)).toBe(opens);
  expect(await page.evaluate(() => window.selections)).toEqual(['1080p60']);
  await page.evaluate(() => {
    window.qualities = ['Auto', '1440p60', '2160p60'];
    void window.prepareVideo();
  });
  await expect.poll(() => page.evaluate(() => window.selection)).toBe('2160p60');
  expect(await page.evaluate(() => window.originalVideo === document.querySelector('video'))).toBe(true);
  await page.close();
});

test("ignores late metadata from a superseded load during rapid navigation", async () => {
  const page = await context.newPage();
  await page.goto('https://kick.com/channel-one');
  await expect.poll(() => page.evaluate(() => window.selection)).toBe('1080p60');
  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  const opens = await page.evaluate(() => {
    const video = document.querySelector('video');
    history.pushState({}, '', '/channel-two');
    video.dispatchEvent(new Event('loadstart'));
    history.replaceState({}, '', '/channel-three');
    window.selection = 'Auto'; window.qualities = ['Auto', '720p60'];
    video.dispatchEvent(new Event('loadedmetadata'));
    video.dispatchEvent(new Event('playing'));
    return window.openCount;
  });
  await page.waitForTimeout(1200);
  expect(await page.evaluate(() => window.openCount)).toBe(opens);
  await page.evaluate(() => {
    window.qualities = ['Auto', '1440p60'];
    void window.prepareVideo();
  });
  await expect.poll(() => page.evaluate(() => window.selection)).toBe('1440p60');
  expect(await page.evaluate(() => window.selections)).toEqual(['1080p60', '1440p60']);
  await page.close();
});

test("back navigation waits for the returning stream's media", async () => {
  const page = await context.newPage();
  await page.goto('https://kick.com/channel-one');
  await expect.poll(() => page.evaluate(() => window.selection)).toBe('1080p60');
  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  await page.evaluate(() => {
    history.pushState({}, '', '/channel-two');
    window.selection = 'Auto'; window.qualities = ['Auto', '720p60'];
    void window.prepareVideo();
  });
  await expect.poll(() => page.evaluate(() => window.selection)).toBe('720p60');
  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  const opens = await page.evaluate(() => window.openCount);
  await page.goBack();
  await page.waitForTimeout(1000);
  expect(await page.evaluate(() => window.openCount)).toBe(opens);
  await page.evaluate(() => {
    window.selection = 'Auto'; window.qualities = ['Auto', '1080p60'];
    void window.prepareVideo();
  });
  await expect.poll(() => page.evaluate(() => window.selection)).toBe('1080p60');
  await page.close();
});

test("selects only after one second then leaves the stream idle", async () => {
  test.setTimeout(45000);
  const page = await context.newPage();
  await page.goto('https://kick.com/channel');
  await expect.poll(() => page.evaluate(() => window.selection)).toBe('1080p60');
  // One delayed selection pass, including confirmation that its click worked.
  await expect.poll(() => page.evaluate(() => window.openCount), { timeout: 6000 }).toBe(2);
  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  const opens = await page.evaluate(() => window.openCount);
  const times = await page.evaluate(() => window.openTimes);
  const metadataAt = await page.evaluate(() => window.metadataTimes[0]);
  expect(times[0] - metadataAt).toBeGreaterThanOrEqual(1000);
  expect(times[0] - metadataAt).toBeLessThan(2500);
  expect(await page.evaluate(() => window.selections)).toEqual(['1080p60']);
  await page.waitForTimeout(32000);
  expect(await page.evaluate(() => window.openCount)).toBe(opens);
  await page.close();
});

test("dismisses settings labels and controls without pausing the video", async () => {
  const page = await context.newPage();
  await page.addInitScript(() => { window.setupPlayer = () => {
    const video = document.querySelector('video');
    const button = document.getElementById('quality-trigger');
    const label = document.createElement('span'); label.id = 'settings-label'; label.textContent = 'Quality'; label.hidden = true;
    const controls = document.createElement('span'); controls.id = 'controls-label'; controls.textContent = 'Live'; controls.hidden = true;
    video.parentElement.append(label, controls);
    button.addEventListener('mouseenter', () => { label.hidden = false; });
    button.addEventListener('mouseleave', () => { label.hidden = true; });
    video.parentElement.addEventListener('mousemove', () => { controls.hidden = false; });
    video.parentElement.addEventListener('mouseleave', () => { controls.hidden = true; });
    video.addEventListener('click', () => video.pause());
  }; });
  await page.goto('https://kick.com/channel');
  await expect.poll(() => page.evaluate(() => window.selection)).toBe('1080p60');
  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  await expect(page.locator('#settings-label')).toBeHidden();
  await expect(page.locator('#controls-label')).toBeHidden();
  await expect(page.locator('video')).toHaveJSProperty('paused', false);
  await page.close();
});

test("cancels selection with its menu open and reclaims it only after the new stream is ready", async () => {
  const page = await context.newPage();
  await page.addInitScript(() => { window.setupPlayer = () => {
    let navigated = false;
    document.getElementById('quality-trigger').addEventListener('pointerdown', event => {
      if (event.isTrusted || navigated) return;
      navigated = true;
      setTimeout(() => history.pushState({}, '', '/channel-two'), 10);
    });
  }; });
  await page.goto('https://kick.com/channel-one');
  await page.waitForURL('**/channel-two');
  await page.waitForTimeout(1200);
  expect(await page.evaluate(() => window.selections)).toEqual([]);
  expect(await page.evaluate(() => window.openCount)).toBe(1);
  // Kick retained the same open menu as well as the same video during the wait.
  await expect(page.locator('[role="menu"]')).toHaveCount(1);
  await page.evaluate(() => {
    window.qualities = ['Auto', '2160p60'];
    void window.prepareVideo();
  });
  await expect.poll(() => page.evaluate(() => window.selection)).toBe('2160p60');
  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  await page.close();
});

test("cancels the initial one-second delay when another channel is selected", async () => {
  const page = await context.newPage();
  await page.goto('https://kick.com/channel-one');
  await expect(page.locator('video')).toHaveJSProperty('readyState', 4);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.openCount)).toBe(0);
  await page.evaluate(() => history.pushState({}, '', '/channel-two'));
  await page.waitForTimeout(3200);
  expect(await page.evaluate(() => window.openCount)).toBe(0);
  await page.evaluate(() => {
    window.qualities = ['Auto', '2160p60'];
    void window.prepareVideo();
  });
  await expect.poll(() => page.evaluate(() => window.selection)).toBe('2160p60');
  expect(await page.evaluate(() => window.selections)).toEqual(['2160p60']);
  await page.close();
});

test("dismisses the sidebar tooltip on navigation and again after quality selection", async () => {
  const page = await context.newPage();
  await page.addInitScript(() => { window.setupPlayer = () => {
    const sidebar = document.createElement('aside'); sidebar.id = 'sidebar-wrapper';
    sidebar.innerHTML = '<button><a href="/channel-two">BrajenIRL</a></button>';
    document.body.append(sidebar);
    const link = sidebar.querySelector('a');
    const button = sidebar.querySelector('button');
    const show = () => {
      if (document.querySelector('[role="tooltip"]')) return;
      const popup = document.createElement('div'); popup.role = 'tooltip'; popup.textContent = 'Channel title covering the video';
      document.body.append(popup);
    };
    button.addEventListener('mouseenter', show);
    button.addEventListener('mouseleave', () => document.querySelector('[role="tooltip"]')?.remove());
    // Model the stuck/reopened tooltip while the cursor remains on the link
    // and automated quality selection exposes the player controls.
    document.querySelector('video').addEventListener('mousemove', () => {
      window.tooltipReopenedDuringQuality = true;
      show();
    });
    link.addEventListener('click', event => {
      event.preventDefault(); history.pushState({}, '', link.getAttribute('href'));
    });
  }; });
  await page.goto('https://kick.com/channel-one');
  await page.getByRole('link', { name: 'BrajenIRL' }).hover();
  await expect(page.getByRole('tooltip')).toBeVisible();
  await page.getByRole('link', { name: 'BrajenIRL' }).click();
  await expect(page).toHaveURL('https://kick.com/channel-two');
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await expect(page.locator('video')).toHaveJSProperty('paused', false);
  expect(await page.evaluate(() => window.openCount)).toBe(0);
  await page.evaluate(() => { void window.prepareVideo(); });
  await expect.poll(() => page.evaluate(() => window.selection)).toBe('1080p60');
  await expect.poll(() => page.evaluate(() => window.openCount)).toBe(2);
  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  expect(await page.evaluate(() => window.tooltipReopenedDuringQuality)).toBe(true);
  // Moving away and hovering again must still show the normal channel tooltip.
  await page.getByRole('button', { name: 'Outside control' }).hover();
  await page.getByRole('link', { name: 'BrajenIRL' }).hover();
  await expect(page.getByRole('tooltip')).toBeVisible();
  await page.close();
});

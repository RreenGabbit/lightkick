(() => {
  "use strict";

  // In Kick's current player #video-player IS the <video>; its controls are
  // siblings. Older layouts used that ID on a wrapper instead.
  const playerSelector = '#video-player, #livestream-player, [data-testid="video-player"]';
  const streamVideos = 'video#video-player, video.player-no-controls, #video-player video, #livestream-player video, [data-testid="video-player"] video';
  // The homepage carousel uses anonymous <video> elements, outside the main
  // player. Leave looping decorative animations alone, but cover every preview.
  const homepageVideos = 'video:not([loop]), [data-testid="carousel"] video, #home-masthead video';
  const suppressed = new Map();
  const qualityState = new WeakMap();
  const mediaState = new WeakMap();
  const settingsSelector = 'button:has(svg[data-ds-icon="Settings"]), button[data-testid="player-settings"], button[aria-label="Quality" i], button[aria-label="Settings" i], button[title="Quality" i], button[title="Settings" i]';
  const menuSelector = '[role="menu"], [role="listbox"], [role="radiogroup"], .vjs-menu-content, [data-testid="player-quality-menu"]';
  const qualitySelector = '[role="menuitemradio"], [role="radio"], [role="option"], [data-testid="player-quality-option"], .vjs-menu-item, .quality-option';
  let route = location.pathname;
  let generation = 0;
  let busy = false;
  let lastInteraction = 0;
  let activePlayer;
  let activeVideo;
  let ownedMenu;
  let ownedButton;
  let abandonedMenu;
  let attempt;
  let scheduled;
  let clickedChannel;
  const blockedTooltipPaths = new Set();
  const hiddenTooltips = new Set();

  function hideTooltip(element) {
    if (!element?.isConnected) return;
    // Radix puts role=tooltip on a hidden accessible copy INSIDE the visible
    // popup. Hide its portal wrapper, rather than just that accessible copy.
    const popup = element.closest('[data-radix-popper-content-wrapper]') || element;
    popup.setAttribute('data-lightkick-dismissed-tooltip', '');
    hiddenTooltips.add(popup);
  }

  function hideBlockedTooltips() {
    if (!blockedTooltipPaths.size) return;
    for (const link of document.querySelectorAll('#sidebar-wrapper a[href]')) {
      if (!blockedTooltipPaths.has(new URL(link.href).pathname)) continue;
      for (let trigger = link; trigger && trigger.id !== 'sidebar-wrapper'; trigger = trigger.parentElement) {
        for (const id of (trigger.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean)) {
          const tooltip = document.getElementById(id);
          if (tooltip?.matches('[role="tooltip"]')) hideTooltip(tooltip);
        }
      }
    }
    // Some sidebar layouts omit aria-describedby on the anchor. Their title
    // popup is still a right-facing navbar tooltip in a Radix portal.
    document.querySelectorAll('[data-radix-popper-content-wrapper] .z-navbar[data-side="right"]')
      .forEach(hideTooltip);
    for (const popup of hiddenTooltips) if (!popup.isConnected) hiddenTooltips.delete(popup);
  }

  function restoreSidebarTooltips() {
    blockedTooltipPaths.clear();
    for (const popup of hiddenTooltips) popup.removeAttribute('data-lightkick-dismissed-tooltip');
    hiddenTooltips.clear();
  }

  function leave(element) {
    if (!element?.isConnected) return;
    const options = { view: window, bubbles: true, relatedTarget: document.body, clientX: -1, clientY: -1 };
    for (const type of ["pointerout", "pointerleave"]) {
      element.dispatchEvent(new PointerEvent(type, { ...options, pointerId: 1, pointerType: "mouse", isPrimary: true }));
    }
    for (const type of ["mouseout", "mouseleave"]) element.dispatchEvent(new MouseEvent(type, options));
  }

  function dismissChannelTooltip() {
    for (const link of document.querySelectorAll('#sidebar-wrapper a[href]')) {
      if (new URL(link.href).pathname !== location.pathname) continue;
      // Also cover a tooltip reopened while the cursor stayed over the current
      // channel, even when the link was replaced during Kick's navigation.
      if (!link.matches(":hover") && clickedChannel?.pathname !== location.pathname) continue;
      blockedTooltipPaths.add(new URL(link.href).pathname);
      const trigger = link.closest("button") || link;
      if (trigger.contains(document.activeElement)) document.activeElement.blur();
      hideBlockedTooltips();
      leave(link);
      leave(trigger);
    }
  }

  function schedule(ms = 0) {
    clearTimeout(scheduled);
    scheduled = setTimeout(reconcile, ms);
  }

  function navigationChanged() {
    if (route === location.pathname) return;
    document.querySelectorAll(streamVideos).forEach(video => {
      if (!mediaState.has(video)) mediaState.set(video, { generation, ready: video.readyState >= 1, loading: false });
    });
    route = location.pathname;
    generation++;
    attempt?.abort();
    dismissChannelTooltip();
    updateHomepage();
    schedule();
  }

  const isHome = () => /^\/*$/.test(location.pathname);
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  const visible = element => element && element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility !== "hidden" && !element.closest('[hidden], [aria-hidden="true"]');

  function sourceKey(video) {
    return `${generation}:${video.currentSrc || video.getAttribute("src") || ""}`;
  }

  // A reused video can keep playing the OLD channel after pushState. Its old
  // readyState, playing events and quality menu do not make the new stream ready.
  function mediaReady(video) {
    let media = mediaState.get(video);
    if (!media) {
      media = { generation, ready: video.readyState >= 1, loading: false };
      mediaState.set(video, media);
    }
    return media.generation === generation && media.ready && video.readyState >= 1;
  }

  function waitForDOM(read, signal, timeout = 3000) {
    return new Promise(resolve => {
      let timer;
      const finish = value => {
        observer.disconnect();
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        resolve(value);
      };
      const check = () => { const value = read(); if (value) finish(value); };
      const cancel = () => finish(null);
      const observer = new MutationObserver(check);
      if (signal.aborted) { cancel(); return; }
      signal.addEventListener("abort", cancel, { once: true });
      observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
      timer = setTimeout(cancel, timeout);
      check();
    });
  }

  function findPlayer(video) {
    const wrapper = video.closest(playerSelector);
    if (wrapper && wrapper !== video) return wrapper;
    // The player may wrap the video in an extra layout/portal layer. Stay inside
    // the player, rather than accidentally selecting chat's Settings button.
    let parent = video.parentElement;
    let fallback = parent;
    for (let depth = 0; parent && depth < 4; depth++, parent = parent.parentElement) {
      if (parent.matches('body, main, #main-container') || parent.querySelector('#chatroom, #channel-chatroom')) break;
      if (parent.querySelector(settingsSelector)) return parent;
      if (parent.classList.contains("aspect-video")) fallback = parent;
    }
    return fallback;
  }

  function mousePosition(element) {
    const rect = element.getBoundingClientRect();
    return { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
  }

  function hover(element, position = mousePosition(element)) {
    const options = { view: window, bubbles: true, cancelable: true, ...position };
    for (const type of ["pointerover", "pointerenter", "pointermove"]) {
      element.dispatchEvent(new PointerEvent(type, { ...options, pointerId: 1, pointerType: "mouse", isPrimary: true }));
    }
    for (const type of ["mouseover", "mouseenter", "mousemove"]) {
      element.dispatchEvent(new MouseEvent(type, options));
    }
  }

  function dismissOverlays(player, video, button) {
    // Undo our synthetic hover on both the settings tooltip and player. Kick's
    // desktop controls hide on mouseleave; a video click can toggle playback.
    for (const element of new Set([button, video, video.parentElement, player])) {
      leave(element);
    }
    if (document.activeElement === button) button.blur();
  }

  async function clickControl(element, valid, openedOnPress = () => false,
    skipHover = element.matches(qualitySelector)) {
    if (!valid() || !element.isConnected) return;
    const options = { view: window, bubbles: true, cancelable: true, button: 0, ...mousePosition(element) };
    const pointer = { ...options, pointerId: 1, pointerType: "mouse", isPrimary: true };
    // Hovering a Radix menu item moves keyboard focus to it. A quality option
    // or submenu trigger only needs the press/release/click sequence, so leave
    // chat focus intact.
    if (!skipHover) hover(element, options);
    element.dispatchEvent(new PointerEvent("pointerdown", { ...pointer, buttons: 1 }));
    element.dispatchEvent(new MouseEvent("mousedown", { ...options, buttons: 1 }));
    await delay(30);
    if (!valid() || !element.isConnected) return;
    element.dispatchEvent(new PointerEvent("pointerup", pointer));
    element.dispatchEvent(new MouseEvent("mouseup", options));
    // Some menu libraries open on press; clicking again would immediately close
    // them. Only target the control itself, never an unrelated overlay above it.
    await delay(50);
    if (valid() && element.isConnected && !openedOnPress()) {
      element.dispatchEvent(new MouseEvent("click", options));
    }
  }

  // Remember only the properties we change, so a reused player is not left muted
  // when Kick navigates from the homepage to a channel without reloading.
  function silence(video) {
    if (!suppressed.has(video)) {
      suppressed.set(video, { muted: video.muted, autoplay: video.autoplay });
    }
    if (!video.muted) video.muted = true;
    if (video.autoplay) video.autoplay = false;
    if (!video.paused) video.pause();
  }

  function restore(video, previous) {
    if (video.muted) video.muted = previous.muted;
    if (!video.autoplay) video.autoplay = previous.autoplay;
    suppressed.delete(video);
    // Playback itself remains under Kick's control on channel pages.
  }

  function updateHomepage() {
    if (isHome()) {
      document.querySelectorAll(homepageVideos).forEach(silence);
    }
    for (const [video, previous] of suppressed) {
      if (!isHome() || !video.isConnected || !video.matches(homepageVideos)) restore(video, previous);
    }
  }

  function qualityScore(item) {
    if (item.matches(':disabled, [aria-disabled="true"], [data-disabled]')) return null;
    // Parse the entire label: a separate login/subscription pill makes an option
    // ineligible in every language, without clicking it and opening a login modal.
    const label = item.textContent.replace(/\s+/g, " ").trim();
    if (/^source$/i.test(label)) return [Infinity, 0];
    const match = label.match(/^(\d{3,})\s*p(?:\s*(\d+(?:\.\d+)?)(?:\s*fps)?)?(?:\s*\(source\))?$/i);
    return match ? [Number(match[1]), Number(match[2] || 0)] : null;
  }

  function selected(item) {
    for (const attribute of ["aria-checked", "aria-selected"]) {
      if (item.hasAttribute(attribute)) return ["true", "checked"].includes(item.getAttribute(attribute));
    }
    return item.getAttribute("data-state") === "checked" || item.matches(".selected, .is-selected, .vjs-selected");
  }

  function menuFor(button, player) {
    const controlled = document.getElementById(button.getAttribute("aria-controls"));
    if (visible(controlled)) return controlled;
    return [...document.querySelectorAll(menuSelector)].find(menu =>
      visible(menu) && ((button.id && menu.getAttribute("aria-labelledby") === button.id) || player.contains(menu))
    );
  }

  function rankedChoices(menu) {
    return [...menu.querySelectorAll(qualitySelector)]
      .map(item => ({ item, score: qualityScore(item) }))
      .filter(choice => choice.score && visible(choice.item))
      .sort((a, b) => b.score[0] - a.score[0] || b.score[1] - a.score[1]);
  }

  function qualitySubmenuTrigger(menu) {
    const items = [...menu.querySelectorAll('[role="menuitem"]')].filter(visible);
    // Kick's current Settings menu puts quality behind a submenu item whose
    // value can include the current quality ("Quality720p60"). Prefer that
    // recognizable label, then fall back to the right-chevron affordance.
    return items.find(item => /quality/i.test(item.textContent)) ||
      items.find(item => item.querySelector('svg[data-ds-icon="ChevronRight"]') &&
        !/^back\b/i.test(item.textContent.trim()));
  }

  async function openMenu(button, player, valid, signal) {
    if (!valid()) return null;
    if (!menuFor(button, player)) {
      await clickControl(button, valid,
        () => menuFor(button, player) || button.getAttribute("aria-expanded") === "true");
    }
    if (!valid()) return null;
    let menu = await waitForDOM(() => {
      if (!valid()) return null;
      const menu = menuFor(button, player);
      if (menu) ownedMenu = menu;
      if (!menu) return null;
      return menu.querySelector(qualitySelector) || qualitySubmenuTrigger(menu) ? menu : null;
    }, signal);
    if (!valid() || !menu || menu.querySelector(qualitySelector)) return menu;

    // Kick's updated Settings menu opens a Quality submenu in the same popup
    // rather than rendering radio options at the top level.
    const qualityItem = qualitySubmenuTrigger(menu);
    if (!qualityItem) return null;
    await clickControl(qualityItem, valid,
      () => Boolean(menuFor(button, player)?.querySelector(qualitySelector)), true);
    if (!valid()) return null;
    menu = await waitForDOM(() => {
      if (!valid()) return null;
      const current = menuFor(button, player);
      if (!current) return null;
      ownedMenu = current;
      return current.querySelector(qualitySelector) ? current : null;
    }, signal);
    return menu;
  }

  async function selectHighest(player, video, state) {
    busy = true;
    const controller = new AbortController();
    attempt = controller;
    const started = generation;
    const interaction = lastInteraction;
    const pathname = location.pathname;
    const focus = document.activeElement;
    let button;
    let opened = false;
    const valid = () => !controller.signal.aborted && !isHome() && location.pathname === pathname && generation === started && video.isConnected &&
      player.contains(video) && qualityState.get(video) === state &&
      mediaReady(video) && state.key === sourceKey(video) && state.mediaSource === video.srcObject && lastInteraction === interaction && !state.manual;
    try {
      // Kick unmounts controls when idle. Mouse movement exposes them without
      // clicking the video (which would toggle playback).
      const position = mousePosition(video);
      for (const element of new Set([video, video.parentElement, player])) {
        if (element) hover(element, position);
      }
      // Watch delayed controls only while this attempt is active. No background
      // timer scans the player, menus, URL or selected quality.
      button = await waitForDOM(() => {
        if (!valid()) return null;
        player = findPlayer(video) || player;
        activePlayer = player;
        return [...player.querySelectorAll(settingsSelector)].find(button => visible(button) && !button.disabled);
      }, controller.signal);
      if (!valid()) return;
      if (!visible(button) || button.disabled) return;
      // A navigation can interrupt us with our menu still open on a reused
      // player. Reclaim it only after the new media is ready, and only if no
      // viewer interaction has taken ownership of it in the meantime.
      if (abandonedMenu?.button === button && menuFor(button, player) === abandonedMenu.menu) {
        opened = true;
        ownedButton = button;
        ownedMenu = abandonedMenu.menu;
        await clickControl(button, valid, () => !menuFor(button, player));
        await waitForDOM(() => !menuFor(button, player), controller.signal);
        if (!valid() || menuFor(button, player)) return;
      }
      abandonedMenu = null;
      // Never take over a menu the viewer opened themselves.
      if (button.getAttribute("aria-expanded") === "true" || document.querySelector('[role="menu"][data-state="open"]')) return;
      opened = true;
      ownedButton = button;
      let menu = await openMenu(button, player, valid, controller.signal);
      if (!valid() || !menu) return;
      const choices = rankedChoices(menu);
      if (!choices.length) return;
      let best = choices[0];
      if (!selected(best.item)) {
        await clickControl(best.item, valid);
        await delay(400);
        if (!valid()) return;
        // A click can be ignored during player initialization or an ad break.
        // Re-read the real radio state, never treat menu closure as success.
        menu = menuFor(button, player) || await openMenu(button, player, valid, controller.signal);
        if (!valid() || !menu) return;
        best = rankedChoices(menu)[0];
        if (!best || !selected(best.item)) return;
      }
      state.confirmed = true;
      state.failures = 0;
    } finally {
      // Close only our own menu. A real pointer/key interaction cancels cleanup
      // as well as selection so we do not fight the viewer's controls.
      if (opened && valid()) {
        let menu = button && menuFor(button, player);
        menu?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
        await delay(100);
        // Some player menus only handle Escape from a focused item. If it did
        // not close, toggle our own trigger and avoid clicking it open again.
        menu = button && menuFor(button, player);
        if (menu && valid() && button.isConnected) {
          await clickControl(button, valid,
            () => !menuFor(button, player) || button.getAttribute("aria-expanded") === "false");
        }
        // Do not steal focus back if the viewer has moved to chat meanwhile.
        if (valid() && focus?.isConnected && focus !== document.body && !focus.closest('#sidebar-wrapper') &&
            (document.activeElement === document.body || document.activeElement === button || ownedMenu?.contains(document.activeElement))) {
          focus.focus({ preventScroll: true });
        }
        if (valid()) {
          dismissOverlays(player, video, button);
          dismissChannelTooltip();
        }
      }
      // Radix schedules its close autofocus event for the next task.
      await delay(0);
      if (!valid() && opened && lastInteraction === interaction && button?.isConnected) {
        const menu = menuFor(button, player);
        if (menu) abandonedMenu = { button, menu };
      }
      ownedMenu = null;
      ownedButton = null;
      if (valid() && !state.confirmed) {
        state.failures++;
        // Keep retrying while controls/qualities are delayed; never give up for
        // the rest of a stream after an arbitrary number of attempts.
        state.nextTry = Date.now() + Math.min(15000, 1500 * state.failures);
      }
      busy = false;
      attempt = null;
      if (!valid()) schedule();
      else if (!state.confirmed) schedule(Math.max(0, state.nextTry - Date.now()));
    }
  }

  function reconcile() {
    navigationChanged();
    updateHomepage();
    if (isHome() || busy) return;
    const video = [...document.querySelectorAll(streamVideos)].find(visible);
    if (!video) return;
    const player = activeVideo === video && activePlayer?.isConnected && activePlayer.contains(video)
      ? activePlayer : findPlayer(video);
    if (!player) return;
    activePlayer = player;
    activeVideo = video;
    if (!mediaReady(video)) return;
    const key = sourceKey(video);
    let state = qualityState.get(video);
    if (!state || state.key !== key || state.mediaSource !== video.srcObject) {
      // Kick can still be initializing its quality list when metadata arrives.
      // Wait one second before the only selection pass for this media load.
      state = { key, mediaSource: video.srcObject, confirmed: false, manual: false, failures: 0, nextTry: Date.now() + 1000 };
      qualityState.set(video, state);
    }
    if (state.manual || state.confirmed) return;
    const wait = Math.max(state.nextTry - Date.now(), 2000 - (Date.now() - lastInteraction));
    if (wait > 0) { schedule(wait); return; }
    if (Date.now() >= state.nextTry) {
      state.confirmed = false;
      void selectHighest(player, video, state).catch(() => {
        // Site updates or a disappearing player must not disrupt playback.
      });
    }
  }

  document.addEventListener("click", event => {
    if (!event.isTrusted || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey ||
        !(event.target instanceof Element)) return;
    const link = event.target.closest('#sidebar-wrapper a[href]');
    if (!link || link.hasAttribute("download") || (link.target && link.target !== "_self")) return;
    const destination = new URL(link.href);
    if (destination.origin !== location.origin || destination.pathname === location.pathname) return;
    clickedChannel = { link, pathname: destination.pathname };
  }, true);
  document.addEventListener("pointermove", event => {
    // Once the viewer moves away, leave subsequent sidebar hovers alone.
    if (event.isTrusted && clickedChannel && !clickedChannel.link.contains(event.target)) clickedChannel = null;
  }, true);
  document.addEventListener("pointerover", event => {
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    const link = event.target.closest('#sidebar-wrapper a[href]');
    if (link && !link.contains(event.relatedTarget)) restoreSidebarTooltips();
  }, true);
  document.addEventListener("keydown", event => {
    if (event.isTrusted && event.target instanceof Element && event.target.closest('#sidebar-wrapper')) restoreSidebarTooltips();
  }, true);

  // Catch a tooltip mounted/reopened asynchronously after focus restoration or
  // a React update. This observer reacts to popup changes; it has no timer.
  new MutationObserver(records => {
    if (!blockedTooltipPaths.size) return;
    if (records.some(record => record.type === 'attributes' || [...record.addedNodes].some(node =>
      node instanceof Element && (node.matches('[role="tooltip"], [data-radix-popper-content-wrapper]') ||
        node.querySelector('[role="tooltip"], [data-radix-popper-content-wrapper]'))))) hideBlockedTooltips();
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-describedby', 'data-state'] });

  for (const eventName of ["pointerdown", "keydown"]) {
    document.addEventListener(eventName, event => {
      // Chat and navigation controls must not starve quality selection forever.
      if (event.isTrusted && (activePlayer?.contains(event.target) || ownedMenu?.contains(event.target) || abandonedMenu?.menu.contains(event.target))) {
        abandonedMenu = null;
        lastInteraction = Date.now();
        attempt?.abort();
        if (!qualityState.get(activeVideo)?.confirmed) schedule(2000);
      }
    }, true);
  }
  for (const eventName of ["focusScope.autoFocusOnMount", "focusScope.autoFocusOnUnmount"]) {
    document.addEventListener(eventName, event => {
      // Our non-modal quality checks must not move the viewer's cursor out of
      // chat. User-opened menus retain Kick's normal keyboard focus behavior.
      if (ownedButton && event.target instanceof Element &&
          (event.target === ownedMenu || (ownedButton.id && event.target.getAttribute("aria-labelledby") === ownedButton.id))) {
        event.preventDefault();
      }
    }, true);
  }
  function rememberManualChoice(event) {
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    if (event.type === "keydown" && !["Enter", " "].includes(event.key)) return;
    const item = event.target.closest(qualitySelector);
    const button = activePlayer?.querySelector(settingsSelector);
    if (item && button && menuFor(button, activePlayer)?.contains(item)) {
      const state = qualityState.get(activeVideo);
      if (state) state.manual = true;
    }
  }
  document.addEventListener("click", rememberManualChoice, true);
  document.addEventListener("keydown", rememberManualChoice, true);
  for (const eventName of ["play", "playing", "loadedmetadata", "volumechange", "emptied", "loadstart"]) {
    document.addEventListener(eventName, event => {
      if (!(event.target instanceof HTMLVideoElement)) return;
      if (isHome() && event.target.matches(homepageVideos)) silence(event.target);
      const video = event.target;
      if (!video.matches(streamVideos)) return;
      navigationChanged();
      if (eventName === "emptied" || eventName === "loadstart") {
        mediaState.set(video, { generation, ready: false, loading: true });
        qualityState.delete(video);
        if (video === activeVideo) attempt?.abort();
      } else if (eventName === "loadedmetadata") {
        const previous = mediaState.get(video);
        // A load that began before a newer navigation cannot release its gate.
        if (previous?.loading && previous.generation !== generation) return;
        mediaState.set(video, { generation, ready: true, loading: false });
        qualityState.delete(video);
        if (video === activeVideo) attempt?.abort();
        schedule();
      } else if (eventName === "playing") {
        schedule();
      }
    }, true);
  }
  // Observe inserted players, not every chat mutation. Capture play/volume events
  // too because player libraries can re-enable autoplay and sound themselves.
  new MutationObserver(records => {
    const videosChanged = records.some(record => record.type === "childList" &&
      [...record.addedNodes, ...record.removedNodes].some(node =>
        node instanceof Element && (node.matches("video") || node.querySelector("video"))));
    if (videosChanged) schedule();
    if ((isHome() || suppressed.size) && (videosChanged || records.some(record => record.type === "attributes"))) updateHomepage();
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["autoplay", "muted", "src"] });
  // Chrome emits this for pushState, replaceState and back/forward, including
  // calls from Kick's page world. No history monkey-patch or URL polling needed.
  window.navigation.addEventListener("currententrychange", navigationChanged);
  window.addEventListener("popstate", navigationChanged);
  window.addEventListener("pageshow", () => schedule());
  reconcile();
})();

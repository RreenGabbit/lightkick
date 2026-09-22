(() => {
  "use strict";

  const attribute = "data-lightkick";
  let enabled = true;
  let changedWhileLoading = false;

  function applyTheme() {
    const root = document.documentElement;
    if (!root) return;
    if (enabled && root.getAttribute(attribute) !== "light") {
      root.setAttribute(attribute, "light");
    } else if (!enabled && root.hasAttribute(attribute)) {
      root.removeAttribute(attribute);
    }
  }

  // Only watch the root: CSS automatically covers navigation and new chat messages.
  // Restore our attribute if the site's initial hydration removes it.
  function start() {
    applyTheme();
    new MutationObserver(applyTheme).observe(document.documentElement, {
      attributes: true,
      attributeFilter: [attribute],
    });
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.enabled) return;
    changedWhileLoading = true;
    enabled = changes.enabled.newValue !== false;
    applyTheme();
  });

  chrome.storage.local.get({ enabled: true }).then((settings) => {
    if (!changedWhileLoading) enabled = settings.enabled !== false;
    applyTheme();
  }).catch(() => {
    // A storage failure leaves the default light theme usable.
  });

  if (document.documentElement) {
    start();
  } else {
    const observer = new MutationObserver(() => {
      if (!document.documentElement) return;
      observer.disconnect();
      start();
    });
    observer.observe(document, { childList: true });
  }
})();

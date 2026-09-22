"use strict";

const toggle = document.getElementById("enabled");
const status = document.getElementById("status");
let savedEnabled = true;

function render(enabled) {
  savedEnabled = enabled;
  toggle.checked = enabled;
  status.textContent = enabled
    ? "Light mode is on for all your Kick tabs."
    : "Light mode is off. Kick uses its original theme.";
}

chrome.storage.local.get({ enabled: true }).then(({ enabled }) => {
  render(enabled !== false);
  toggle.disabled = false;
}).catch(() => {
  status.textContent = "Couldn’t load your preference. Reopen this popup to try again.";
});

toggle.addEventListener("change", async () => {
  const enabled = toggle.checked;
  toggle.disabled = true;
  try {
    await chrome.storage.local.set({ enabled });
    render(enabled);
  } catch {
    toggle.checked = savedEnabled;
    status.textContent = "Couldn’t save your preference. Please try again.";
  } finally {
    toggle.disabled = false;
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.enabled) render(changes.enabled.newValue !== false);
});

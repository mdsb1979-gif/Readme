import { DEFAULT_SETTINGS, getSettings } from "./settings.js";

const fields = Object.keys(DEFAULT_SETTINGS);
const $ = (id) => document.getElementById(id);

(async () => {
  const s = await getSettings();
  for (const f of fields) $(f).value = s[f];
})();

$("save").onclick = async () => {
  const settings = {};
  for (const f of fields) {
    const v = $(f).value.trim();
    settings[f] = typeof DEFAULT_SETTINGS[f] === "number" ? Number(v) : v;
  }
  settings.sttBaseUrl = settings.sttBaseUrl || DEFAULT_SETTINGS.sttBaseUrl;
  // A non-default speech-to-text host needs its own host permission.
  try {
    const origin = new URL(settings.sttBaseUrl).origin + "/*";
    if (!(await chrome.permissions.contains({ origins: [origin] }))) {
      const granted = await chrome.permissions.request({ origins: [origin] });
      if (!granted) { $("saved").textContent = "未授權存取該 API 位址，未儲存。"; return; }
    }
  } catch {
    $("saved").textContent = "API 位址格式不正確。";
    return;
  }
  await chrome.storage.local.set({ settings });
  $("saved").textContent = "已儲存 ✓";
  setTimeout(() => ($("saved").textContent = ""), 2000);
};

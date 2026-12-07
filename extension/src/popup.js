import { api, store, HISTORY, handleFromUrl } from "./common.js";

const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;
const MAX_BATCH = 10;
const $ = s => document.querySelector(s);
const input = $("#u");
const err = $("#err");

function openResults(hash = "") {
  api.tabs.create({ url: api.runtime.getURL(`results.html${hash}`) });
  window.close();
}

(async () => {
  const [tab] = await api.tabs.query({ active: true, currentWindow: true });
  const here = tab?.url ? handleFromUrl(tab.url) : null;
  if (here) input.value = here;
  input.focus();
  input.select();

  $("#go").addEventListener("submit", async e => {
    e.preventDefault();
    // One or several usernames, separated by spaces or commas.
    const names = [...new Map(input.value.split(/[\s,]+/).map(s => s.replace(/^@/, "")).filter(Boolean).map(s => [s.toLowerCase(), s])).values()];
    const bad = names.filter(n => !HANDLE_RE.test(n));
    if (!names.length || bad.length) {
      err.textContent = bad.length ? `Not a username: ${bad.join(", ")}` : "Enter a username.";
      err.hidden = false;
      return;
    }
    if (names.length > MAX_BATCH) {
      err.textContent = `Up to ${MAX_BATCH} usernames at a time.`;
      err.hidden = false;
      return;
    }
    // Run in the current tab when it's already on X; otherwise open one.
    const onX = tab?.url && /^https:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\//.test(tab.url);
    const r = await api.runtime.sendMessage({ type: "start", inputs: names, tabId: onX ? tab.id : undefined });
    if (r?.error) { err.textContent = r.error; err.hidden = false; return; }
    window.close();
  });

  const { [HISTORY]: history = [] } = await store.get(HISTORY);
  const list = $("#recent");
  if (!history.length) list.append(Object.assign(document.createElement("li"), { className: "muted small", textContent: "No lookups yet." }));
  for (const item of history.slice(0, 5)) {
    const li = document.createElement("li");
    const b = Object.assign(document.createElement("button"), { className: "item", type: "button" });
    const left = document.createElement("span");
    left.textContent = `@${item.input}`;
    const names = Object.assign(document.createElement("div"), { className: "names" });
    names.textContent = item.handles?.length ? item.handles.map(h => `@${h}`).join(" → ") : item.status;
    left.append(names);
    const when = Object.assign(document.createElement("span"), { className: "when" });
    when.textContent = new Date(item.at).toLocaleDateString();
    b.append(left, when);
    b.addEventListener("click", () => openResults(`#${item.id}`));
    li.append(b);
    list.append(li);
  }
  $("#all").addEventListener("click", e => { e.preventDefault(); openResults(); });
})();

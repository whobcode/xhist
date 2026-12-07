// The extension's background: it registers the page hook, starts lookups in a
// tab, opens results, and fetches memory.lol / Wayback data for the content
// script (which page CORS rules would otherwise block). It holds no state of
// its own; everything lives in storage.local.
import { api, store, jobKey, tabKey } from "./common.js";

const HOOK = {
  id: "xhist-hook",
  matches: ["https://x.com/*", "https://twitter.com/*"],
  js: ["hook.js"],
  runAt: "document_start",
  world: "MAIN",
};

// The manifest also declares the hook; registering it at runtime covers
// browsers whose manifests can't yet ask for the page's own context (older
// Safari). hook.js guards against running twice.
async function registerHook() {
  try {
    const got = await api.scripting.getRegisteredContentScripts?.({ ids: [HOOK.id] });
    if (got?.length) return;
    await api.scripting.registerContentScripts([HOOK]);
  } catch (e) {
    console.warn("xhist: hook registration:", e?.message ?? e);
  }
}
api.runtime.onInstalled.addListener(registerHook);
api.runtime.onStartup?.addListener(registerHook);
registerHook();

// Only these hosts are ever fetched for the content script.
const FETCH_HOSTS = new Set(["api.memory.lol", "web.archive.org"]);

const DEFAULT_CONFIG = { maxPages: 20, replies: 10, searchCap: 5, wayback: true };

/**
 * Start a lookup, or a queue of them: `inputs` run one after another in the
 * same tab, and the combined results open when the last one finishes.
 */
async function start({ input, inputs, tabId, batchId }) {
  const queue = (inputs?.length ? [...inputs] : [input]).filter(n => typeof n === "string" && /^[A-Za-z0-9_]{1,15}$/.test(n));
  if (!queue.length) return { error: "No username to look up. If you just updated xhist, reload it on the extensions page." };
  input = queue.shift();
  const id = crypto.randomUUID();
  const url = `https://x.com/${input}`;
  const job = {
    id, input, now: new Date().toISOString(), status: "running",
    config: DEFAULT_CONFIG, visitIndex: {}, pending: null, lastLoad: 0,
    queue, batchId: batchId ?? (queue.length ? crypto.randomUUID() : null),
  };
  const tab = tabId != null
    ? await api.tabs.update(tabId, { url, active: true })
    : await api.tabs.create({ url, active: true });
  job.tabId = tab.id;
  // A tab runs one lookup at a time.
  const prev = (await store.get(tabKey(tab.id)))[tabKey(tab.id)];
  if (prev) {
    const old = (await store.get(jobKey(prev)))[jobKey(prev)];
    if (old?.status === "running") await store.set({ [jobKey(prev)]: { ...old, status: "cancelled" } });
  }
  await store.set({ [jobKey(id)]: job, [tabKey(tab.id)]: id });
  if (job.batchId) {
    const key = `batch:${job.batchId}`;
    const batch = (await store.get(key))[key] ?? { id: job.batchId, at: job.now, jobIds: [] };
    batch.jobIds.push(id);
    await store.set({ [key]: batch });
  }
  return { jobId: id };
}

async function proxyFetch({ url, headers }) {
  const u = new URL(url);
  if (u.protocol !== "https:" || !FETCH_HOSTS.has(u.hostname)) return { error: "host not allowed" };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60_000);
  try {
    const res = await fetch(u, { headers: { accept: headers?.accept ?? "*/*" }, signal: ctrl.signal });
    return { status: res.status, body: await res.text(), contentType: res.headers.get("content-type") };
  } catch (e) {
    return { error: String(e?.message ?? e) };
  } finally {
    clearTimeout(timer);
  }
}

async function handle(msg, sender) {
  switch (msg?.type) {
    case "whoami": {
      const tabId = sender.tab?.id;
      if (tabId == null) return {};
      const jobId = (await store.get(tabKey(tabId)))[tabKey(tabId)] ?? null;
      return { tabId, jobId };
    }
    case "start":
      return start(msg);
    case "fetch":
      return proxyFetch(msg);
    case "done": {
      if (!msg.open || sender.tab?.id == null) return {};
      const job = (await store.get(jobKey(msg.jobId)))[jobKey(msg.jobId)];
      // More in the queue: carry on in the same tab. One account failing never
      // stops the rest; if the tab is gone, carry on in a new one.
      if (job?.queue?.length) {
        try {
          await start({ inputs: job.queue, tabId: sender.tab.id, batchId: job.batchId });
        } catch {
          await start({ inputs: job.queue, batchId: job.batchId });
        }
        return {};
      }
      const hash = job?.batchId ? `batch=${job.batchId}` : msg.jobId;
      await api.tabs.update(sender.tab.id, { url: api.runtime.getURL(`results.html#${hash}`) });
      return {};
    }
    default:
      return {};
  }
}

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handle(msg, sender).then(sendResponse, e => sendResponse({ error: String(e?.message ?? e) }));
  return true;
});

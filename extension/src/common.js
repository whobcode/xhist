// Shared by the extension's background, content script and pages.
import { STATUS_MESSAGES } from "../../src/pipeline.js";

export const api = globalThis.browser ?? globalThis.chrome;

export const store = {
  get: keys => api.storage.local.get(keys),
  set: obj => api.storage.local.set(obj),
  remove: keys => api.storage.local.remove(keys),
};

export const jobKey = id => `job:${id}`;
export const visitKey = (id, n) => `visit:${id}:${n}`;
export const srcKey = id => `src:${id}`;
export const resultKey = id => `result:${id}`;
export const tabKey = tabId => `tab:${tabId}`;
export const HISTORY = "history";
const HISTORY_CAP = 200;

const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;
const RESERVED = new Set(["home", "explore", "search", "notifications", "messages", "i", "settings", "compose", "login", "logout", "tos", "privacy", "jobs", "hashtag"]);

/** The account a profile URL points at, or null. */
export function handleFromUrl(url) {
  try {
    const u = new URL(url);
    if (!/^(?:www\.|mobile\.)?(?:x|twitter)\.com$/.test(u.hostname)) return null;
    const first = u.pathname.split("/")[1] ?? "";
    return HANDLE_RE.test(first) && !RESERVED.has(first.toLowerCase()) ? first : null;
  } catch { return null; }
}

/** Same page on X, ignoring x.com vs twitter.com, handle case and a trailing slash. */
export function sameUrl(a, b) {
  const norm = s => {
    const u = new URL(s);
    const host = u.hostname.replace(/^(www|mobile)\./, "").replace("twitter.com", "x.com");
    return `${host}${u.pathname.replace(/\/$/, "").toLowerCase()}?${[...u.searchParams].filter(([k]) => k !== "src").sort().map(([k, v]) => `${k}=${v}`).join("&")}`;
  };
  try { return norm(a) === norm(b); } catch { return false; }
}

/**
 * End a job: store its result in this browser's lookup history, delete the
 * pages it collected, and (unless cancelled) open the results page.
 */
export async function finishJob(job, result) {
  try {
    await saveFinished(job, result);
  } catch (e) {
    console.error("xhist: could not store the result:", e);
  }
  // Always hand on, so a batch carries on even if storing this one failed.
  await api.runtime.sendMessage({ type: "done", jobId: job.id, open: result.status !== "cancelled" }).catch?.(() => {});
}

async function saveFinished(job, { status, out = null, log = [], error = null }) {
  const now = new Date().toISOString();
  let record = null;
  if (status === "done") {
    record = out.status === "ok"
      ? { ...out.result, mode: "extension" }
      : { mode: "extension", input: job.input, status: out.status, userId: out.user?.restId ?? null,
          message: (STATUS_MESSAGES[out.status] ?? out.status) + (out.searchedMentions ? ` No posts on X mention @${job.input} either.` : "") };
  } else if (status === "error") {
    record = { mode: "extension", input: job.input, status: "error", message: error };
  }
  if (record) {
    record.lookedUpAt = job.now;
    record.log = log;
    await store.set({ [resultKey(job.id)]: record });
    const { [HISTORY]: history = [] } = await store.get(HISTORY);
    history.unshift({
      id: job.id, input: job.input, at: job.now, finishedAt: now,
      status: record.status ?? "ok", currentHandle: record.currentHandle ?? null, userId: record.userId ?? null,
      handles: (record.handles ?? []).map(h => h.handle),
    });
    await store.set({ [HISTORY]: history.slice(0, HISTORY_CAP) });
  }

  const visitKeys = Object.values(job.visitIndex ?? {}).map(n => visitKey(job.id, n));
  await store.remove([...visitKeys, srcKey(job.id)]);
  await store.set({ [jobKey(job.id)]: { ...job, status, error, finishedAt: now, visitIndex: {}, pending: null, pages: visitKeys.length } });
  if (job.tabId != null) await store.remove(tabKey(job.tabId));
}

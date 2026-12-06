/**
 * Run the pipeline as a resumable job, for drivers that lose their place on
 * every page load (the browser extension runs inside the user's X tab, and
 * navigating that tab wipes the running script).
 *
 * Each step re-runs the whole pipeline from the top against the visits stored
 * so far. Every stored visit answers instantly; the first page not yet visited
 * stops the run with `NeedVisit`, and the driver goes and loads it. The
 * pipeline is deterministic given its visits and a fixed `now`, so each re-run
 * retraces the same path one page further. Pure: no browser APIs.
 */
import { runLookup } from "./pipeline.js";

export class NeedVisit extends Error {
  constructor(url, opts) {
    super(`needs a visit to ${url}`);
    this.url = url;
    this.opts = opts ?? {};
  }
}

/** A `visit()` that answers from `visits` (url → visit) or asks for the page. */
export function replaySession(visits) {
  return {
    get loads() { return Object.keys(visits).length; },
    async visit(url, opts = {}) {
      if (visits[url]) return visits[url];
      throw new NeedVisit(url, opts);
    },
  };
}

/**
 * A `(key, fn)` cache over a plain object, that also remembers failures, so a
 * source that was down on the first pass fails the same way on every re-run
 * instead of being fetched again on each page load.
 */
export function replayCache(store, onChange = () => {}) {
  return async (key, fn) => {
    if (key in store) {
      const v = store[key];
      if (v && v.__error) throw new Error(v.__error);
      return v;
    }
    try {
      const v = await fn();
      store[key] = v ?? null;
      onChange(store);
      return v;
    } catch (e) {
      store[key] = { __error: e.message };
      onChange(store);
      throw e;
    }
  };
}

/**
 * One step of a job. Returns `{ state: "need", url, opts, log }` when a page
 * is still to be loaded, or `{ state: "done", out, log }` with the pipeline's
 * return value (`{ status, result?, user? }`).
 */
export async function stepJob({ visits, sources, input, now, config = {}, fetch, onSources }) {
  const log = [];
  const cache = replayCache(sources, onSources);
  try {
    const out = await runLookup({
      session: replaySession(visits),
      input, now,
      maxPages: config.maxPages ?? 20,
      replies: config.replies ?? 10,
      searchCap: config.searchCap ?? 5,
      wayback: config.wayback ?? true,
      sourceCache: restId => (key, fn) => cache(`${restId}:${key}`, fn),
      fetch,
      log: line => log.push(line),
    });
    return { state: "done", out, log };
  } catch (e) {
    if (e instanceof NeedVisit) return { state: "need", url: e.url, opts: e.opts, log };
    throw e;
  }
}

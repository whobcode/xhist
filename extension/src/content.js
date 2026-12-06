// Runs in every x.com tab. When this tab is running an xhist lookup, it
// records the X responses the page loads (via hook.js), stores them as a
// visit, and moves the tab on to the next page the lookup needs. Everything
// happens as the signed-in user, in their own browser.
import { stepJob } from "../../src/replay.js";
import { slimCaptures } from "../../src/extract.js";
import { api, store, jobKey, visitKey, srcKey, finishJob, sameUrl } from "./common.js";

const MIN_GAP_MS = 1500;
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- responses from hook.js ---------- */

const captures = [];
const seen = new Set();
window.addEventListener("message", e => {
  const d = e.data;
  if (e.origin !== location.origin || !d || d.source !== "xhist-hook" || seen.has(d.seq)) return;
  seen.add(d.seq);
  captures.push({ op: d.op, status: d.status, json: d.json });
});
window.postMessage({ source: "xhist-relay", type: "ready" }, location.origin);

/* ---------- reading the current page ---------- */

async function waitFor(test, timeoutMs) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until && !test()) await sleep(250);
  return test();
}

async function scrollToLoad(maxScrolls, job) {
  let idle = 0;
  for (let i = 0; i < maxScrolls && idle < 3 && !job.cancelled; i++) {
    const before = captures.length;
    window.scrollTo(0, document.body.scrollHeight);
    await waitFor(() => captures.length > before, 2500 + Math.random() * 1000);
    idle = captures.length > before ? 0 : idle + 1;
    await sleep(400 + Math.random() * 600);
  }
}

async function readPage(url, opts, job) {
  const prefixes = opts.waitFor ?? [];
  await waitFor(() => prefixes.length ? captures.some(c => prefixes.some(p => c.op?.startsWith(p))) : captures.length > 0, 15_000);
  if (opts.scrolls) await scrollToLoad(opts.scrolls, job);
  await sleep(300);
  const ok = captures.filter(c => c.status === 200);
  const limited = captures.some(c => c.status === 429) && !ok.length;
  const visit = { url, finalUrl: location.href, at: new Date().toISOString(), captures: slimCaptures(ok) };
  if (opts.text) visit.text = (document.querySelector("main") ?? document.body)?.innerText ?? "";
  // resolve.js only looks for profile_banners/<id> in the HTML.
  if (opts.html) visit.html = (document.documentElement.innerHTML.match(/profile_banners\/\d+/) ?? [""])[0];
  return { visit, limited };
}

/* ---------- progress panel ---------- */

function mountPanel(job, onStop) {
  const host = document.createElement("div");
  host.id = "xhist-panel";
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `
    <style>
      .p{position:fixed;z-index:2147483647;right:16px;bottom:16px;width:min(340px,calc(100vw - 32px));
         background:#000;color:#e7e9ea;border:1px solid #2f3336;border-radius:16px;padding:14px 16px;
         font:14px/1.35 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
         box-shadow:0 0 0 1px rgba(255,255,255,.04),0 8px 28px rgba(0,0,0,.6)}
      .t{display:flex;align-items:center;gap:8px;font-weight:800}
      .s{width:16px;height:16px;border-radius:50%;border:2px solid rgba(29,155,240,.3);border-top-color:#1d9bf0;animation:r .8s linear infinite}
      @keyframes r{to{transform:rotate(360deg)}}
      .m{color:#71767b;margin-top:6px;overflow-wrap:anywhere}
      .b{margin-top:10px;background:transparent;color:#e7e9ea;border:1px solid #536471;border-radius:9999px;
         padding:5px 14px;font:inherit;font-weight:700;cursor:pointer}
    </style>
    <div class="p" role="status">
      <div class="t"><div class="s"></div><span class="h"></span></div>
      <div class="m"></div>
      <div class="m small">Leave this tab open. It moves through X pages on its own.</div>
      <button class="b" type="button">Stop</button>
    </div>`;
  root.querySelector(".h").textContent = `xhist · @${job.input}`;
  root.querySelector("button").addEventListener("click", onStop);
  const msg = root.querySelector(".m");
  const attach = () => document.documentElement.append(host);
  if (document.documentElement) attach(); else document.addEventListener("DOMContentLoaded", attach);
  return { set: text => { msg.textContent = text; } };
}

/* ---------- the job loop ---------- */

async function loadVisits(job) {
  const keys = Object.values(job.visitIndex ?? {}).map(n => visitKey(job.id, n));
  const got = keys.length ? await store.get(keys) : {};
  const visits = {};
  for (const [url, n] of Object.entries(job.visitIndex ?? {})) {
    const v = got[visitKey(job.id, n)];
    if (v) visits[url] = v;
  }
  return visits;
}

async function saveVisit(job, url, visit) {
  job.visitIndex ??= {};
  const n = Object.keys(job.visitIndex).length;
  await store.set({ [visitKey(job.id, n)]: visit });
  job.visitIndex[url] = n;
  job.pending = null;
  await store.set({ [jobKey(job.id)]: job });
}

const proxyFetch = async (url, init = {}) => {
  const r = await api.runtime.sendMessage({ type: "fetch", url, headers: init.headers ?? {} });
  if (!r || r.error) throw new TypeError(r?.error ?? "fetch failed");
  return new Response(r.body, { status: r.status, headers: { "content-type": r.contentType ?? "text/plain" } });
};

async function run(job) {
  const ui = mountPanel(job, async () => {
    job.cancelled = true;
    const fresh = (await store.get(jobKey(job.id)))[jobKey(job.id)] ?? job;
    await finishJob(fresh, { status: "cancelled" });
    document.getElementById("xhist-panel")?.remove();
  });
  let usedThisLoad = false;

  // This load is the page the job asked for last time.
  if (job.pending?.navigated) {
    ui.set(`Reading ${new URL(location.href).pathname}…`);
    const { visit, limited } = await readPage(job.pending.url, job.pending.opts, job);
    if (job.cancelled) return;
    if (limited) {
      job.retries = (job.retries ?? 0) + 1;
      if (job.retries > 3) return finishJob(job, { status: "error", error: "X kept rate-limiting this account. Try again later." });
      await store.set({ [jobKey(job.id)]: job });
      const wait = 60_000 * job.retries;
      ui.set(`X asked to slow down. Retrying in ${wait / 1000}s…`);
      await sleep(wait);
      if (!job.cancelled) location.reload();
      return;
    }
    job.retries = 0;
    await saveVisit(job, job.pending.url, visit);
    usedThisLoad = true;
  }

  for (;;) {
    if (job.cancelled) return;
    const visits = await loadVisits(job);
    const sources = (await store.get(srcKey(job.id)))[srcKey(job.id)] ?? {};
    const step = await stepJob({
      visits, sources, input: job.input, now: job.now, config: job.config, fetch: proxyFetch,
      onSources: s => store.set({ [srcKey(job.id)]: s }),
    });
    ui.set(step.log.filter(l => !l.startsWith("      ")).at(-1) ?? "Starting…");

    if (step.state === "done") {
      ui.set("Done. Opening results…");
      return finishJob(job, { status: "done", out: step.out, log: step.log });
    }

    // The page it needs is the one already open: read it without reloading.
    if (!usedThisLoad && sameUrl(step.url, location.href)) {
      const { visit } = await readPage(step.url, step.opts, job);
      await saveVisit(job, step.url, visit);
      usedThisLoad = true;
      continue;
    }

    // Otherwise go there, no faster than one page every ~1.5–2.5 s.
    const wait = (job.lastLoad ?? 0) + MIN_GAP_MS + Math.random() * 1000 - Date.now();
    if (wait > 0) await sleep(wait);
    if (job.cancelled) return;
    // Stopped from the results page while this page was being read.
    const latest = (await store.get(jobKey(job.id)))[jobKey(job.id)];
    if (latest?.status !== "running") {
      document.getElementById("xhist-panel")?.remove();
      return finishJob({ ...job, ...latest }, { status: "cancelled" });
    }
    job.pending = { url: step.url, opts: step.opts, navigated: true };
    job.lastLoad = Date.now();
    await store.set({ [jobKey(job.id)]: job });
    location.href = step.url;
    return;
  }
}

(async () => {
  let reply;
  try { reply = await api.runtime.sendMessage({ type: "whoami" }); } catch { return; }
  if (!reply?.jobId) return;
  const job = (await store.get(jobKey(reply.jobId)))[jobKey(reply.jobId)];
  if (!job) return;
  if (job.status === "cancelled" && Object.keys(job.visitIndex ?? {}).length) return finishJob(job, { status: "cancelled" });
  if (job.status !== "running") return;
  try {
    await run(job);
  } catch (e) {
    await finishJob(job, { status: "error", error: String(e?.message ?? e) });
  }
})();

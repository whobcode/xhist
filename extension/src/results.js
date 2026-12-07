// The extension's results page: the lookup history kept in this browser, the
// selected result (rendered exactly like xhist.hwmnbn.me), and any lookup
// still running.
import { h, resultNodes, date } from "../../public/render.js";
import { findConnections } from "../../src/connections.js";
import { api, store, HISTORY, resultKey, jobKey } from "./common.js";

const $ = s => document.querySelector(s);
const STATUS_TEXT = {
  not_found: "Account not found", suspended: "Account suspended", protected: "Account is protected",
  unavailable: "Account unavailable", login_required: "Log in to X first", no_data: "X returned no data",
  error: "Lookup failed", cancelled: "Lookup stopped",
};

const when = iso => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

function download(name, data) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const a = h("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function showResult(id) {
  const box = $("#results");
  if (!id) { box.replaceChildren(); return; }
  const r = (await store.get(resultKey(id)))[resultKey(id)];
  if (!r) { box.replaceChildren(h("div", { class: "notice" }, h("p", {}, "That lookup is no longer stored."))); return; }
  if (r.status && r.status !== "ok") {
    box.replaceChildren(h("div", { class: `notice${r.status === "error" ? " error" : ""}` },
      h("h2", {}, STATUS_TEXT[r.status] ?? "No result"),
      h("p", {}, r.status === "login_required" || r.status === "no_data"
        ? "Open x.com in this browser, log in, then run the lookup again."
        : r.message ?? ""),
      r.log?.length ? h("pre", { class: "runlog" }, r.log.join("\n")) : null));
    return;
  }
  document.title = `@${r.currentHandle} · xhist`;
  box.replaceChildren(...resultNodes(r), h("div", { class: "actions" },
    h("button", { class: "btn btn-outline", type: "button",
      onclick: () => download(`xhist-${r.currentHandle}-${r.userId}.json`, r) }, "Download JSON"),
    h("button", { class: "btn btn-outline", type: "button", onclick: () => removeOne(id) }, "Delete"),
    r.log?.length ? h("details", {}, h("summary", { class: "muted small" }, "Run log"), h("pre", { class: "runlog" }, r.log.join("\n"))) : null,
  ));
}

/* ---------- connections ---------- */

const at = (r, h) => h ? `@${h}` : `account ${r}`;
const link = (id, label) => h("a", { href: `https://x.com/i/status/${id}`, target: "_blank", rel: "noopener" }, label);

function connectionItem(p) {
  const A = `@${p.a.handle}`, B = `@${p.b.handle}`;
  const lines = [];
  if (p.direct) {
    // Each lookup saw the pair from its own side; take the larger count.
    const ab = p.direct.aToB, ba = p.direct.bToA;
    const aRepliedB = Math.max(ab?.replies ?? 0, ba?.repliedBy ?? 0);
    const aMentionedB = Math.max(ab?.mentions ?? 0, ba?.mentionedBy ?? 0);
    const bRepliedA = Math.max(ba?.replies ?? 0, ab?.repliedBy ?? 0);
    const bMentionedA = Math.max(ba?.mentions ?? 0, ab?.mentionedBy ?? 0);
    const part = (who, whom, r, m) => [r && `${who} replied to ${whom} ${r}×`, m && `${who} mentioned ${whom} ${m}×`].filter(Boolean);
    const said = [...part(A, B, aRepliedB, aMentionedB), ...part(B, A, bRepliedA, bMentionedA)];
    if (said.length) lines.push(h("li", {}, said.join(" · "), p.direct.examples.length ? [" — ", p.direct.examples.map((id, i) => [i ? ", " : "", link(id, `post ${i + 1} ↗`)])] : null));
  }
  for (const s of p.sharedHandles) {
    lines.push(h("li", {}, `Both used @${s.handle}: ${A} ${date(s.a.firstSeen)} – ${s.a.lastSeen === "now" ? "now" : date(s.a.lastSeen)}, ${B} ${date(s.b.firstSeen)} – ${s.b.lastSeen === "now" ? "now" : date(s.b.lastSeen)}. A handle can be re-registered by an unrelated account.`));
  }
  if (p.common.count) {
    lines.push(h("li", {}, `Both interacted with ${p.common.count} of the same account${p.common.count === 1 ? "" : "s"}`,
      p.common.top.length ? `, including ${p.common.top.map(t => at(t.id, t.handle)).join(", ")}` : "", "."));
  }
  return h("li", { class: "conn" }, h("div", { class: "pair" }, `${A}  ↔  ${B}`), h("ul", {}, lines));
}

async function connectionsSection(ids, title) {
  const got = await store.get(ids.map(resultKey));
  const results = ids.map(id => got[resultKey(id)]).filter(r => r && (!r.status || r.status === "ok"));
  if (results.length < 2) return null;
  const pairs = findConnections(results);
  return h("div", { class: "section" },
    h("h2", {}, title),
    h("p", { class: "muted small" }, `Public replies and mentions between ${results.length} looked-up accounts, handles they both used, and accounts both interacted with, from the posts each lookup read.`),
    pairs.length ? h("ul", { class: "conns" }, pairs.map(connectionItem)) : h("p", { class: "muted" }, "No public connections found between these accounts."));
}

async function showBatch(batchId) {
  const key = `batch:${batchId}`;
  const batch = (await store.get(key))[key];
  const box = $("#results");
  if (!batch) { box.replaceChildren(h("div", { class: "notice" }, h("p", {}, "That batch is no longer stored."))); return; }
  const got = await store.get(batch.jobIds.map(resultKey));
  document.title = `${batch.jobIds.length} lookups · xhist`;
  box.replaceChildren(
    h("div", { class: "section" }, h("h2", {}, `${batch.jobIds.length} lookups`),
      h("ul", { class: "history" }, batch.jobIds.map(id => {
        const r = got[resultKey(id)];
        return h("li", {}, h("a", { href: `#${id}` },
          h("span", {}, `@${r?.input ?? "?"}`, h("div", { class: "names" },
            r?.handles?.length ? r.handles.map(x => `@${x.handle}`).join(" → ") : (STATUS_TEXT[r?.status] ?? r?.status ?? "not finished"))),
          h("span", { class: "when" }, r?.lookedUpAt ? when(r.lookedUpAt) : "")));
      }))),
    (await connectionsSection(batch.jobIds, "Connections in this batch")) ?? "");
}

async function showAllConnections() {
  const { [HISTORY]: history = [] } = await store.get(HISTORY);
  $("#connections").replaceChildren((await connectionsSection(history.map(x => x.id), "Connections across your lookups")) ?? "");
}

async function showHistory(selected) {
  const { [HISTORY]: history = [] } = await store.get(HISTORY);
  const list = $("#history");
  list.replaceChildren(...(history.length ? history.map(item => h("li", {},
    h("a", { href: `#${item.id}`, class: item.id === selected ? "sel" : "" },
      h("span", {}, `@${item.input}`,
        h("div", { class: "names" }, item.handles?.length ? item.handles.map(x => `@${x}`).join(" → ") : (STATUS_TEXT[item.status] ?? item.status))),
      h("span", { class: "when" }, when(item.at))))) : [h("li", { class: "muted small" }, "No lookups yet. Use the xhist button in your toolbar.")]));
}

async function showRunning() {
  const all = await store.get(null);
  const running = Object.entries(all).filter(([k, v]) => k.startsWith("job:") && v?.status === "running").map(([, v]) => v);
  $("#running").replaceChildren(...running.map(j => h("div", { class: "loading" },
    h("div", { class: "spinner", role: "status", "aria-label": "Running" }),
    h("span", {}, `Looking up @${j.input} in its own tab… ${Object.keys(j.visitIndex ?? {}).length} pages read`),
    h("button", { class: "btn btn-outline", type: "button",
      onclick: async () => { await store.set({ [jobKey(j.id)]: { ...j, status: "cancelled" } }); showRunning(); } }, "Stop"))));
}

async function removeOne(id) {
  const { [HISTORY]: history = [] } = await store.get(HISTORY);
  await store.set({ [HISTORY]: history.filter(x => x.id !== id) });
  await store.remove([resultKey(id), jobKey(id)]);
  location.hash = "";
}

$("#export").addEventListener("click", async () => {
  const { [HISTORY]: history = [] } = await store.get(HISTORY);
  const results = await store.get(history.map(x => resultKey(x.id)));
  download(`xhist-history-${new Date().toISOString().slice(0, 10)}.json`, history.map(x => ({ ...x, result: results[resultKey(x.id)] ?? null })));
});

$("#clear").addEventListener("click", async () => {
  if (!confirm("Delete every stored lookup from this browser? This can't be undone.")) return;
  const { [HISTORY]: history = [] } = await store.get(HISTORY);
  await store.remove([HISTORY, ...history.flatMap(x => [resultKey(x.id), jobKey(x.id)])]);
  location.hash = "";
  refresh();
});

async function refresh() {
  const hash = location.hash.slice(1) || null;
  if (hash?.startsWith("batch=")) {
    await Promise.all([showRunning(), showHistory(null), showBatch(hash.slice(6)), showAllConnections()]);
  } else {
    await Promise.all([showRunning(), showHistory(hash), showResult(hash), showAllConnections()]);
  }
}

window.addEventListener("hashchange", refresh);
api.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (Object.keys(changes).some(k => k === HISTORY || k.startsWith("job:"))) { showRunning(); showHistory(location.hash.slice(1) || null); }
  if (HISTORY in changes) showAllConnections();
});
refresh();

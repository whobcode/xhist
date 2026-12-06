// The extension's results page: the lookup history kept in this browser, the
// selected result (rendered exactly like xhist.hwmnbn.me), and any lookup
// still running.
import { h, resultNodes } from "../../public/render.js";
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
  const id = location.hash.slice(1) || null;
  await Promise.all([showRunning(), showHistory(id), showResult(id)]);
}

window.addEventListener("hashchange", refresh);
api.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (Object.keys(changes).some(k => k === HISTORY || k.startsWith("job:"))) { showRunning(); showHistory(location.hash.slice(1) || null); }
});
refresh();

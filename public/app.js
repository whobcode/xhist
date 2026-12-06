// xhist page: one username in, its handle history out. Everything is built
// with DOM nodes and textContent; nothing from a lookup is parsed as HTML.
import { h, svg, ICON_X, resultNodes } from "./render.js";

const $ = sel => document.querySelector(sel);
const results = $("#results");
const form = $("#search");
const input = $("#u");
const hint = $("#mode-hint");

const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;

const state = { me: null, mode: "basic", last: null, controller: null };

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

/* ---------- account / sign-in ---------- */

async function loadMe() {
  try {
    const r = await fetch("/api/me", { credentials: "same-origin" });
    state.me = r.ok ? await r.json() : { authAvailable: false, signedIn: false };
  } catch {
    state.me = { authAvailable: false, signedIn: false };
  }
  renderAccount();
  renderModes();
}

function renderAccount() {
  const box = $("#account");
  box.replaceChildren();
  const me = state.me;
  if (!me?.authAvailable) {
    box.append(h("button", { class: "btn btn-light", type: "button", disabled: true, title: "Sign-in with X isn't connected on this site yet" }, svg(ICON_X), "Sign in"));
    return;
  }
  if (me.signedIn) {
    if (me.avatar) box.append(h("img", { src: me.avatar, alt: "" }));
    box.append(
      h("span", { class: "who" }, `@${me.username ?? "you"}`),
      h("button", { class: "btn btn-outline", type: "button", onclick: signOut }, "Sign out"),
    );
  } else {
    box.append(h("a", { class: "btn btn-light", href: "/auth/login" }, svg(ICON_X), "Sign in"));
  }
}

async function signOut() {
  await fetch("/auth/logout", { method: "POST", credentials: "same-origin" }).catch(() => {});
  if (state.mode === "detailed") setMode("basic");
  await loadMe();
}

/* ---------- mode toggle ---------- */

function setMode(mode) {
  state.mode = mode;
  store.set("xhist:mode", mode);
  renderModes();
}

function renderModes() {
  const me = state.me ?? {};
  for (const b of document.querySelectorAll(".modes button")) {
    const on = b.dataset.mode === state.mode;
    b.setAttribute("aria-checked", String(on));
    const tag = b.querySelector(".tag");
    if (tag) tag.hidden = !!me.signedIn;
  }
  hint.textContent = state.mode === "detailed"
    ? (me.signedIn
      ? "Reads the account's own posts and replies through the X API. Takes up to a minute."
      : me.authAvailable ? "Sign in with X to run a detailed lookup." : "Sign-in with X isn't connected on this site yet, so only basic lookups work for now.")
    : "Uses archived name records from memory.lol and the Wayback Machine. No sign-in needed.";
}

for (const b of document.querySelectorAll(".modes button")) {
  b.addEventListener("click", () => setMode(b.dataset.mode));
}

/* ---------- lookup ---------- */

function showLoading(handle, mode) {
  results.replaceChildren(
    h("div", { class: "loading" }, h("div", { class: "spinner", role: "status", "aria-label": "Loading" }),
      h("span", {}, mode === "detailed" ? `Reading @${handle}'s posts and replies…` : `Looking up @${handle}…`)),
    ...[0, 1, 2].map(() => h("div", { class: "skeleton" }, h("div", { class: "a" }),
      h("div", { class: "b" }, h("i", { class: "w40" }), h("i", { class: "w70" }), h("i", { class: "w55" })))),
  );
}

function notice(title, text, { error = false, action = null } = {}) {
  results.replaceChildren(h("div", { class: `notice${error ? " error" : ""}` }, h("h2", {}, title), h("p", {}, text), action));
}

async function lookup(handle, mode, { push = true } = {}) {
  handle = handle.trim().replace(/^@/, "");
  if (!HANDLE_RE.test(handle)) {
    notice("That doesn't look like a username", "Use letters, numbers and underscores, up to 15 characters.", { error: true });
    return;
  }
  input.value = handle;
  if (push) {
    const q = new URLSearchParams({ u: handle });
    if (mode === "detailed") q.set("mode", "detailed");
    history.pushState({ u: handle, mode }, "", `/?${q}`);
  }
  document.title = `@${handle} · xhist`;

  if (mode === "detailed" && state.me && !state.me.signedIn) {
    notice(state.me.authAvailable ? "Sign in for a detailed lookup" : "Detailed lookups aren't available",
      state.me.authAvailable
        ? "A detailed lookup reads the account's own posts through the X API, so it needs you signed in with X. xhist only asks for read access."
        : "Sign-in with X isn't connected on this site yet, so detailed lookups are off. Basic lookups still work.",
      { action: state.me.authAvailable ? h("a", { class: "btn btn-light", href: "/auth/login" }, svg(ICON_X), "Sign in with X") : null });
    return;
  }

  state.controller?.abort();
  const ctrl = state.controller = new AbortController();
  showLoading(handle, mode);
  try {
    const r = await fetch(`/api/lookup?${new URLSearchParams({ u: handle, mode })}`, { signal: ctrl.signal, credentials: "same-origin" });
    const data = await r.json().catch(() => ({ error: `Server error (${r.status}).` }));
    if (ctrl !== state.controller) return;
    if (!r.ok) {
      notice("Lookup failed", data.error ?? `Server error (${r.status}).`, {
        error: true,
        action: data.signIn && state.me?.authAvailable ? h("a", { class: "btn btn-light", href: "/auth/login" }, svg(ICON_X), "Sign in with X") : null,
      });
      return;
    }
    render(data);
  } catch (e) {
    if (e.name !== "AbortError") notice("Lookup failed", "Couldn't reach xhist. Check your connection and try again.", { error: true });
  }
}

form.addEventListener("submit", e => {
  e.preventDefault();
  lookup(input.value, state.mode);
});

window.addEventListener("popstate", () => {
  const q = new URLSearchParams(location.search);
  if (q.get("u")) {
    setMode(q.get("mode") === "detailed" ? "detailed" : "basic");
    lookup(q.get("u"), state.mode, { push: false });
  } else {
    results.replaceChildren();
    input.value = "";
  }
});

/* ---------- rendering ---------- */

const STATUS_TEXT = {
  no_record: "No history on record",
  not_found: "Account not found",
  suspended: "Account suspended",
  protected: "Account is protected",
  unavailable: "Account unavailable",
  source_down: "Archive unreachable",
};

function render(r) {
  state.last = r;
  if (r.status && r.status !== "ok") {
    const signIn = r.status === "no_record" && state.me?.authAvailable && !state.me?.signedIn;
    const goDetailed = r.status === "no_record" && state.me?.signedIn;
    notice(STATUS_TEXT[r.status] ?? "No result", r.message ?? "", {
      error: r.status !== "no_record",
      action: signIn ? h("a", { class: "btn btn-light", href: "/auth/login" }, svg(ICON_X), "Sign in with X")
        : goDetailed ? h("button", { class: "btn btn-primary", type: "button", onclick: () => { setMode("detailed"); lookup(r.input, "detailed"); } }, "Run detailed lookup")
        : null,
    });
    return;
  }

  document.title = `@${r.currentHandle} · xhist`;
  const nodes = resultNodes(r);

  // Actions
  nodes.push(h("div", { class: "actions" },
    h("button", { class: "btn btn-outline", type: "button", onclick: downloadJson }, "Download JSON"),
    r.mode ? h("button", { class: "btn btn-outline", type: "button", onclick: copyLink }, "Copy link") : null,
    r.mode === "basic" && state.me?.signedIn
      ? h("button", { class: "btn btn-primary", type: "button", onclick: () => { setMode("detailed"); lookup(r.input, "detailed"); } }, "Run detailed lookup")
      : null,
  ));

  results.replaceChildren(...nodes);
}

function downloadJson() {
  const r = state.last;
  if (!r) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(r, null, 2)], { type: "application/json" }));
  const a = h("a", { href: url, download: `xhist-${r.currentHandle ?? r.input}-${r.userId ?? "result"}.json` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copyLink(e) {
  try {
    await navigator.clipboard.writeText(location.href);
    e.target.textContent = "Copied";
  } catch {
    e.target.textContent = "Copy failed";
  }
  setTimeout(() => { e.target.textContent = "Copy link"; }, 1500);
}

/* ---------- CLI report viewer ---------- */

async function openReport(file) {
  try {
    const r = JSON.parse(await file.text());
    if (!Array.isArray(r?.handles) || !r.userId) throw new Error("shape");
    history.pushState({}, "", "/");
    input.value = r.currentHandle ?? "";
    render({ ...r, mode: r.mode ?? null });
  } catch {
    notice("Couldn't open that file", "Choose a .json report written by the xhist CLI.", { error: true });
  }
}

$("#file").addEventListener("change", e => { if (e.target.files[0]) openReport(e.target.files[0]); e.target.value = ""; });

const drop = $("#drop");
let dragDepth = 0;
window.addEventListener("dragenter", e => { if ([...e.dataTransfer.types].includes("Files")) { dragDepth++; drop.hidden = false; } });
window.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; drop.hidden = true; } });
window.addEventListener("dragover", e => e.preventDefault());
window.addEventListener("drop", e => {
  e.preventDefault();
  dragDepth = 0;
  drop.hidden = true;
  const f = e.dataTransfer.files[0];
  if (f) openReport(f);
});

/* ---------- boot ---------- */

(async () => {
  const q = new URLSearchParams(location.search);
  state.mode = q.get("mode") === "detailed" ? "detailed"
    : q.get("u") ? "basic"
    : store.get("xhist:mode") === "detailed" ? "detailed" : "basic";
  renderModes();
  await loadMe();

  const signin = q.get("signin");
  if (signin) {
    history.replaceState({}, "", "/");
    notice("Sign-in didn't finish", { cancelled: "You cancelled the X sign-in.", expired: "The sign-in took too long. Try again.", failed: "X didn't accept the sign-in. Try again." }[signin] ?? "Try again.", { error: true });
  } else if (q.get("u")) {
    lookup(q.get("u"), state.mode, { push: false });
  } else {
    input.focus();
  }
})();

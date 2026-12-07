// Renders an xhist result (the CLI's JSON shape) as DOM nodes. Shared by the
// xhist.hwmnbn.me page and the browser extension. Everything is built with
// DOM nodes and textContent; nothing from a result is parsed as HTML.

const SOURCE_LABEL = { media_url: "Media URL", reply_prefix: "Reply text", mention: "Mention", memory_lol: "memory.lol" };
const CONF_LABEL = { high: "High confidence", medium: "Medium confidence", low: "Low confidence" };
const fmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v === null || v === undefined) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

export function svg(path) {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 24 24");
  s.setAttribute("aria-hidden", "true");
  const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
  p.setAttribute("d", path);
  s.append(p);
  return s;
}
export const ICON_X = "M18.24 2.25h3.31l-7.23 8.26 8.5 11.24h-6.66l-5.21-6.82-5.97 6.82H1.68l7.73-8.84L1.25 2.25h6.83l4.71 6.23zm-1.16 17.52h1.83L7.08 4.13H5.12z";
export const ICON_UP = "M12 20V7.83l5.59 5.58L19 12l-7-7-7 7 1.41 1.41L11 7.83V20z";
export const ICON_HIST = "M13 3a9 9 0 0 0-9 9H1l3.9 3.9.1.1L9 12H6a7 7 0 1 1 2.05 4.95l-1.42 1.42A9 9 0 1 0 13 3zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z";

export const date = iso => {
  if (!iso || iso === "now") return iso === "now" ? "now" : "—";
  const t = Date.parse(iso.length === 10 ? `${iso}T00:00:00Z` : iso);
  return Number.isNaN(t) ? iso : fmt.format(t);
};

/** Profile, summary, timeline, other accounts, notes and warning, as nodes. */
export function resultNodes(r) {
  const handles = r.handles ?? [];
  const old = handles.filter(x => !x.current);
  const modeLabel = { basic: "Basic", detailed: "Detailed", extension: "Your X account" }[r.mode] ?? "CLI report";

  const nodes = [];

  // Profile
  const p = r.profile ?? {};
  nodes.push(h("div", { class: "profile" },
    p.avatar ? h("img", { class: "avatar", src: p.avatar.replace("_normal", "_200x200"), alt: "" })
      : h("div", { class: "avatar", "aria-hidden": "true" }, (r.currentHandle ?? "?").slice(0, 1).toUpperCase()),
    h("div", {},
      h("div", { class: "name" }, p.name ?? `@${r.currentHandle}`, h("span", { class: "badge" }, modeLabel)),
      h("div", { class: "muted" }, h("a", { href: `https://x.com/i/user/${r.userId}`, target: "_blank", rel: "noopener" }, p.name ? `@${r.currentHandle}` : "View on X ↗")),
      h("div", { class: "meta muted" },
        h("span", {}, r.userId ? `ID ${r.userId}` : "ID unknown"),
        r.createdAt ? h("span", {}, `Joined ${date(r.createdAt)}`) : null,
        p.posts != null ? h("span", {}, `${Number(p.posts).toLocaleString()} posts`) : null,
        r.cached ? h("span", {}, "cached") : null),
    ),
  ));

  // An account that's no longer on X: say so first.
  if (r.accountState) {
    const why = { not_found: "doesn't exist on X anymore", suspended: "is suspended", unavailable: "is unavailable" }[r.accountState] ?? "isn't on X anymore";
    nodes.push(h("div", { class: "callout" }, `@${r.input} ${why}. What's shown here comes from other people's posts that mention it.`));
  }

  // Summary
  const total = handles.length + (r.unrecovered || 0);
  nodes.push(h("div", { class: "summary muted" },
    h("span", {}, h("b", {}, String(total)), total === 1 ? " handle" : " handles"),
    h("span", {}, h("b", {}, String(Math.max(0, total - 1))), total - 1 === 1 ? " change" : " changes"),
    r.about?.changeCount != null ? h("span", {}, "X reports ", h("b", {}, String(r.about.changeCount)),
      r.about.lastChangeMonth ? ` · last ${r.about.lastChangeMonth}` : "") : null,
    r.stats?.ownPosts != null ? h("span", {}, h("b", {}, r.stats.ownPosts.toLocaleString()), " posts checked") : null,
    r.stats?.mentionPosts != null ? h("span", {}, h("b", {}, r.stats.mentionPosts.toLocaleString()), " posts by others found") : null,
  ));

  // Timeline, newest first
  const list = h("ol", { class: "timeline" });
  const changes = r.changes ?? [];
  for (let i = handles.length - 1; i >= 0; i--) {
    list.append(entry(handles[i], r));
    const c = changes[i - 1];
    if (c) list.append(changeRow(c));
  }
  for (let i = 0; i < (r.unrecovered || 0); i++) {
    list.append(h("li", { class: "entry missing" },
      h("div", { class: "rail" }, h("div", { class: "dot" }, "?")),
      h("div", { class: "body" },
        h("div", { class: "handle muted" }, "Unrecovered handle"),
        h("div", { class: "dates muted" }, "X counts a change that left no surviving evidence, most likely the original handle."))));
  }
  nodes.push(list);

  // Other accounts that used this handle
  if (r.otherAccounts?.length) {
    nodes.push(h("div", { class: "section" },
      h("h2", {}, `Other accounts that used @${r.input}`),
      h("ul", {}, r.otherAccounts.map(a => h("li", {},
        h("a", { href: `https://x.com/i/user/${a.userId}`, target: "_blank", rel: "noopener" }, `ID ${a.userId}`), ": ",
        Object.entries(a.screenNames).map(([n, d], j) => [j ? ", " : "", h("b", {}, `@${n}`), ` (${(d ?? []).map(date).join(" – ")})`]))))));
  }

  // Posts by other people that mention the handle (accounts no longer on X).
  if (r.mentions?.length) {
    nodes.push(h("div", { class: "section" },
      h("h2", {}, `Posts mentioning @${r.input}`),
      h("ul", {}, r.mentions.map(m => h("li", {},
        h("b", {}, m.author ? `@${m.author}` : "someone"), m.reply ? " replied" : " mentioned it",
        m.at ? `, ${date(m.at)}` : "", " — ",
        h("a", { href: `https://x.com/i/status/${m.id}`, target: "_blank", rel: "noopener" }, "view post ↗"))))));
  }

  // Notes
  if (r.notes?.length) {
    nodes.push(h("div", { class: "section" }, h("h2", {}, "Notes"), h("ul", {}, r.notes.map(n => h("li", {}, n)))));
  }
  if (old.length) {
    nodes.push(h("div", { class: "callout" }, "Old handles can be re-registered by anyone. Whoever holds one now may be unrelated."));
  }

  return nodes;
}

function entry(x, r) {
  const isCurrent = !!x.current;
  const label = x.current === "latest" ? "Latest known" : x.current === "gone" ? "No longer on X" : isCurrent ? "Current" : null;
  const wb = r.wayback?.[x.handle] ?? r.wayback?.[Object.keys(r.wayback ?? {}).find(k => k.toLowerCase() === x.handle.toLowerCase())];
  const examples = x.examples ?? [];
  return h("li", { class: `entry${isCurrent ? " current" : ""}` },
    h("div", { class: "rail" }, h("div", { class: "dot" }, isCurrent ? svg(ICON_HIST) : x.handle.slice(0, 1).toUpperCase())),
    h("div", { class: "body" },
      h("div", { class: "line1" },
        h("span", { class: "handle" }, `@${x.handle}`),
        label ? h("span", { class: "pill now" }, label) : null,
        x.confidence ? h("span", { class: `pill ${x.confidence}` }, CONF_LABEL[x.confidence]) : null),
      h("div", { class: "dates muted" },
        `${date(x.firstSeen)} – ${x.current === true ? "now" : date(x.lastSeen)}`,
        ` · ${x.observations} ${x.observations === 1 ? "sighting" : "sightings"}`),
      x.sources?.length ? h("div", { class: "chips" }, x.sources.map(s => h("span", { class: "chip" }, SOURCE_LABEL[s] ?? s))) : null,
      (examples.length || wb?.length) ? h("div", { class: "evidence" },
        examples.map((id, i) => h("a", { href: `https://x.com/i/status/${id}`, target: "_blank", rel: "noopener" }, `Post ${i + 1} ↗`)),
        wb?.length ? h("a", { href: `https://web.archive.org/web/*/twitter.com/${encodeURIComponent(x.handle)}`, target: "_blank", rel: "noopener" },
          `${wb.length} Wayback capture${wb.length === 1 ? "" : "s"} ↗`) : null) : null,
    ));
}

function changeRow(c) {
  return h("li", { class: `change${c.overlap ? " warn" : ""}` },
    h("div", { class: "rail" }, svg(ICON_UP)),
    h("span", {}, `Renamed @${c.from} → @${c.to} between ${date(c.window[0])} and ${date(c.window[1])}`,
      c.overlap ? " (evidence overlaps)" : ""));
}


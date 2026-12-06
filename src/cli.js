#!/usr/bin/env node
/**
 * xhist <handle> — recover an X account's previous handles.
 * Read-only: it loads pages in your own logged-in profile and reads what
 * they return. It never posts, likes, follows, or DMs.
 */
import { parseArgs } from "node:util";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { openSession } from "./browser.js";
import { HANDLE_RE } from "./extract.js";
import { cached } from "./cache.js";
import { runLookup, STATUS_MESSAGES } from "./pipeline.js";
import { renderMarkdown } from "./report.js";

const USAGE = `Usage:
  xhist <handle> [--json] [--out dir] [--max-pages N] [--replies N] [--search-handles N] [--headed]
                 [--no-wayback] [--fresh] [--debug]
  xhist login      open a browser window and log in to X once

Options:
  --json         print the result JSON to stdout
  --out dir      where to write <user_id>.json and .md (default ./xhist-out)
  --max-pages N  search result pages to walk back through (default 50)
  --replies N    threads to open per selection (oldest posts, each change) (default 15)
  --search-handles N  old handles to search X for as text, to find replies and
                 mentions typed in that era (default 5; 0 = off)
  --headed       show the browser; if logged out, wait for you to log in
  --no-wayback   skip Wayback Machine CDX lookups
  --fresh        ignore ./.xhist-cache and reload everything
  --debug        log the GraphQL operations each page made`;

const PROFILE_DIR = path.resolve(".xhist-profile");
const CACHE_ROOT = path.resolve(".xhist-cache");

const log = msg => process.stderr.write(`${msg}\n`);

async function main() {
  const { values: o, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      out: { type: "string", default: "xhist-out" },
      "max-pages": { type: "string", default: "50" },
      replies: { type: "string", default: "15" },
      "search-handles": { type: "string", default: "5" },
      headed: { type: "boolean", default: false },
      "no-wayback": { type: "boolean", default: false },
      fresh: { type: "boolean", default: false },
      debug: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (o.help || positionals.length !== 1) { log(USAGE); return o.help ? 0 : 1; }

  if (positionals[0] === "login") {
    const s = await openSession({ profileDir: PROFILE_DIR, headed: true, log });
    try {
      const ok = await s.waitForLogin();
      log(ok ? `Logged in. Session saved in ${PROFILE_DIR}` : "Not logged in.");
      return ok ? 0 : 1;
    } finally { await s.close(); }
  }

  const input = positionals[0].replace(/^@/, "");
  if (!HANDLE_RE.test(input)) { log(`Not a valid handle: ${positionals[0]}`); return 1; }
  const maxPages = Math.max(1, Number(o["max-pages"]) || 50);
  const replies = Math.max(0, Number(o.replies) || 0);
  const searchCap = Math.max(0, Number(o["search-handles"] ?? 5) || 0);
  const now = new Date().toISOString();

  const session = await openSession({ profileDir: PROFILE_DIR, headed: o.headed, fresh: o.fresh, debug: o.debug, log });
  try {
    if (!(await session.loggedIn())) {
      if (o.headed) {
        if (!(await session.waitForLogin())) { log("Login did not complete."); return 1; }
      } else {
        log("warning: not logged in; search and the About panel need a session. Run `xhist login` once.");
      }
    }

    const out = await runLookup({
      session, input, now, maxPages, replies, searchCap, wayback: !o["no-wayback"], log,
      onResolved: user => session.setCacheDir(path.join(CACHE_ROOT, user.restId)),
      sourceCache: restId => (key, fn) => cached(path.join(CACHE_ROOT, restId, "sources"), key, o.fresh, fn),
    });
    if (out.status !== "ok") {
      const hint = {
        login_required: " Run `xhist login` once.",
        no_data: " Run `xhist login` once, or retry with --headed.",
      }[out.status] ?? "";
      log((STATUS_MESSAGES[out.status] ?? out.status) + hint);
      if (o.json) process.stdout.write(JSON.stringify({ input, status: out.status, userId: out.user?.restId ?? null }, null, 2) + "\n");
      return 2;
    }
    const { result } = out;
    const restId = result.userId;

    const outDir = path.resolve(o.out);
    await mkdir(outDir, { recursive: true });
    await writeFile(path.join(outDir, `${restId}.json`), JSON.stringify(result, null, 2) + "\n");
    await writeFile(path.join(outDir, `${restId}.md`), renderMarkdown(result));
    log(`wrote ${path.join(outDir, `${restId}.json`)} and .md`);

    if (o.json) process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    else log("\n" + renderMarkdown(result));
    return 0;
  } finally {
    await session.close();
  }
}

main().then(code => { process.exitCode = code; }, e => { log(e.stack ?? String(e)); process.exitCode = 1; });

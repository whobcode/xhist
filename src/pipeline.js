/**
 * The whole lookup, steps 1–7, independent of what drives the browser. It
 * needs a `session` with `visit(url, opts)` returning `{ url, finalUrl,
 * captures, text?, html? }`: the CLI passes its Playwright session, the
 * browser extension passes one that drives the user's own X tab. Nothing in
 * here imports Node or a browser API.
 */
import { resolve } from "./x/resolve.js";
import { readAbout } from "./x/about.js";
import { harvestOwnPosts, harvestReplies, searchOldHandles } from "./x/harvest.js";
import { observationsFromTweets, parseUser, HANDLE_RE } from "./extract.js";
import { searchMentions, idsForHandle, mentionsOf, userFromCaptures } from "./x/gone.js";
import { memoryLolById, memoryLolByHandle, memoryLolObservations } from "./sources/memorylol.js";
import { waybackTimestamps } from "./sources/wayback.js";
import { buildTimeline, pickReplyTargets } from "./timeline.js";
import { collectContacts } from "./connections.js";

export const STATUS_MESSAGES = {
  protected: "Account is protected; its posts are not visible.",
  suspended: "Account is suspended.",
  unavailable: "Account is unavailable.",
  not_found: "No such account.",
  login_required: "X requires login to view this profile.",
  no_data: "X returned no profile data.",
};

const uniq = list => [...new Map(list.map(h => [h.toLowerCase(), h])).values()];

// Statuses meaning the handle has no live profile. Worth searching others'
// posts for: they still name the handle and carry the account's ID.
const GONE = new Set(["not_found", "suspended", "unavailable"]);

/**
 * @param {object} o
 * @param {object} o.session        `visit(url, opts)`; optional `loads` count
 * @param {string} o.input          handle, without @
 * @param {string} o.now            ISO time the lookup started (fixed, so a replayed run is identical)
 * @param {(restId: string) => Function} [o.sourceCache]  `(key, fn)` cache for memory.lol/Wayback
 * @param {Function} [o.fetch]   fetch for memory.lol/Wayback (the extension proxies it)
 * @param {(user: object) => void} [o.onResolved]
 * @returns {Promise<{ status: string, user?: object, result?: object }>}
 */
export async function runLookup(opts) {
  const {
    session, input, now, maxPages = 50, replies = 15, searchCap = 5, wayback: useWayback = true,
    sourceCache = () => undefined, fetch: f, onResolved = () => {}, log = () => {},
    extraTweets = [], extraSearch = [], followGone = true,
  } = opts;
  // 1. Resolve
  log(`[1/7] resolving @${input}`);
  const user = await resolve(session, input);
  if (GONE.has(user.status) && followGone) return runGone(opts, user);
  // A protected account is still looked up: if your X account follows it,
  // its posts load for you like any other, and others' replies and mentions
  // of it are searchable either way.
  if (user.status !== "ok" && user.status !== "protected") return { status: user.status, user };
  const { restId } = user;
  const handle = user.screenName ?? input;
  onResolved(user);
  const srcOpts = { cache: sourceCache(restId), fetch: f, log };
  log(`      user ID ${restId}, @${handle}, created ${user.createdAt?.slice(0, 10) ?? "?"}, ${user.tweets ?? "?"} posts`);

  // 2. About panel
  log("[2/7] reading About panel");
  const { about, loginRequired, ops } = await readAbout(session, handle);
  if (loginRequired) log("      About needs you to be logged in to X");
  else if (!about) log(`      could not read the About panel${ops?.length ? ` (ops seen: ${ops.join(", ")})` : ""}`);
  else log(`      ${about.changeCount ?? "?"} username change(s), last on ${about.lastChangeMonth ?? "?"}`);

  // 3. memory.lol by ID
  log("[3/7] memory.lol");
  const byId = await memoryLolById(restId, srcOpts);
  log(`      ${byId ? Object.keys(byId).length : "?"} screen name(s) on record`);

  // 4. Own posts
  log("[4/7] harvesting own posts");
  const own = await harvestOwnPosts(session, handle, restId, { maxPages, now, log });
  let observations = observationsFromTweets([...own.tweets, ...extraTweets], restId);
  log(`      ${own.own.length} own posts, oldest ${own.oldestPostAt?.slice(0, 10) ?? "?"}, ${observations.length} observations`);

  // 5. Reply threads: oldest posts and posts around each suspected change
  log("[5/7] harvesting replies");
  const prelim = buildTimeline({
    observations: [...observations, ...memoryLolObservations(byId)],
    currentHandle: handle, createdAt: user.createdAt, about, oldestPostAt: own.oldestPostAt, now,
  });
  const targets = replies && !own.loginWall ? pickReplyTargets(own.own, prelim.changes, replies) : [];
  const thread = targets.length ? await harvestReplies(session, targets, { log }) : { tweets: [], loginWall: false };
  observations = observationsFromTweets([...own.tweets, ...thread.tweets, ...extraTweets], restId);
  log(`      ${targets.length} threads, ${observations.length} observations total`);

  // 3b. memory.lol for every discovered handle, kept only when the ID matches
  let candidates = uniq([...observations.map(x => x.handle), ...Object.keys(byId ?? {}), ...extraSearch]);
  const byHandle = {};
  for (const h of candidates) {
    const r = await memoryLolByHandle(h, restId, srcOpts);
    if (r && Object.keys(r).length) byHandle[h] = r;
  }

  // 5b. Search X for each old handle as text: replies and mentions typed
  // during that era confirm it and widen its dates.
  const isOld = h => h.toLowerCase() !== handle.toLowerCase();
  // extraSearch handles were already searched (by runGone) before getting here.
  const done = new Set(extraSearch.map(h => h.toLowerCase()));
  const toSearch = uniq([...candidates, ...Object.keys(byHandle).flatMap(h => Object.keys(byHandle[h]))].filter(isOld))
    .filter(h => !done.has(h.toLowerCase())).slice(0, searchCap);
  let searched = { tweets: [], loginWall: false };
  if (toSearch.length && !own.loginWall) {
    log(`[5b/7] searching X for ${toSearch.length} old handle(s)`);
    searched = await searchOldHandles(session, toSearch, { log });
    observations = observationsFromTweets([...own.tweets, ...thread.tweets, ...searched.tweets, ...extraTweets], restId);
    candidates = uniq([...candidates, ...observations.map(x => x.handle)]);
    log(`      ${observations.length} observations total`);
  }

  // 6. Wayback
  const oldHandles = candidates.filter(isOld);
  const wayback = {};
  if (useWayback) {
    log(`[6/7] Wayback CDX for ${oldHandles.length} old handle(s)`);
    for (const h of oldHandles) wayback[h] = await waybackTimestamps(h, srcOpts);
  } else log("[6/7] Wayback skipped");

  // 7. Timeline
  log("[7/7] building timeline");
  const t = buildTimeline({
    observations: [...observations, ...memoryLolObservations(byId, ...Object.values(byHandle))],
    currentHandle: handle, createdAt: user.createdAt, about, oldestPostAt: own.oldestPostAt, now,
  });
  const contacts = collectContacts([...own.tweets, ...thread.tweets, ...searched.tweets, ...extraTweets], restId);
  const notes = [...t.notes];
  if (loginRequired || own.loginWall || thread.loginWall || searched.loginWall) notes.push("Some pages needed you to be logged in to X and were skipped.");
  if (!byId) notes.push("memory.lol could not be reached.");
  if (user.protected && !own.own.length) notes.push(user.following === false
    ? "This account is protected and your X account doesn't follow it, so its own posts were hidden. Everything shown comes from other people's posts and archives."
    : "This account is protected and none of its posts loaded. If you follow it, check you're logged in to X in this browser.");
  if (user.partial) notes.push("Account resolved from page HTML only; creation date and post count are unknown.");

  return {
    status: "ok",
    user,
    result: {
      input,
      userId: restId,
      currentHandle: handle,
      createdAt: user.createdAt,
      generatedAt: now,
      about,
      handles: t.handles,
      changes: t.changes,
      unrecovered: t.unrecovered,
      lastChange: t.lastChange,
      memoryLol: { byId: byId ?? {}, byHandle },
      wayback,
      contacts,
      stats: {
        ownPosts: own.own.length,
        oldestPost: own.oldestPostAt,
        searchPages: own.searchPages,
        threadsOpened: targets.length,
        handlesSearched: toSearch.length,
        observations: observations.length,
        pageLoads: session.loads ?? null,
      },
      notes,
    },
  };
}

/** The account a profile URL now shows, from X's redirect, or null. */
function handleFromPath(url) {
  try {
    const first = new URL(url).pathname.split("/")[1] ?? "";
    return HANDLE_RE.test(first) && !["i", "home", "search", "explore"].includes(first.toLowerCase()) ? first : null;
  } catch { return null; }
}

/**
 * The handle has no live profile. Search other people's posts for it: the
 * mentions name the handle as typed and carry the account's ID. If that ID
 * is a live account under a new name, run the full lookup on it; otherwise
 * report everything the posts show about the account that's gone.
 */
async function runGone(opts, user) {
  const { session, input, now, maxPages = 50, sourceCache = () => undefined, fetch: f, onResolved = () => {}, log = () => {} } = opts;
  const useWayback = opts.wayback ?? true;
  log(`      @${input} has no profile on X (${STATUS_MESSAGES[user.status] ?? user.status})`);
  log(`[2/4] searching other people's posts for @${input}`);
  const m = await searchMentions(session, input, { maxPages: Math.min(maxPages, 5), now, log });
  if (!m.tweets.length) {
    log("      no posts on X mention it");
    return { status: user.status, user, searchedMentions: true, loginWall: m.loginWall };
  }
  const ids = idsForHandle(m.tweets, input);
  const id = ids[0]?.id ?? null;
  log(`      ${m.tweets.length} posts; ${id ? `mentions of @${input} point to account ID ${id} (${ids[0].count}×)` : "no mention carried an account ID"}`);

  let state = user.status;
  if (id) {
    // What that account is now. X redirects /i/user/<id> to its current profile.
    log(`[3/4] checking what account ${id} is now`);
    const v = await session.visit(`https://x.com/i/user/${id}`, { waitFor: ["User"], html: true });
    const raw = userFromCaptures(v.captures, id);
    const cur = raw ? parseUser({ data: { user: { result: raw } } }) : null;
    const screen = cur?.screenName ?? handleFromPath(v.finalUrl);
    const live = cur ? cur.status === "ok" || cur.status === "protected" : !!screen;
    if (live && screen && screen.toLowerCase() !== input.toLowerCase()) {
      log(`      account ${id} is now @${screen}; running the full lookup on it`);
      const out = await runLookup({ ...opts, input: screen, followGone: false, extraTweets: m.tweets, extraSearch: [input] });
      if (out.status === "ok") {
        out.result.input = input;
        out.result.mentions = mentionsOf(m.tweets, input);
        out.result.notes.unshift(`@${input} no longer has a profile. Posts by other people that mention it point to account ${id}, which is now @${out.result.currentHandle}.`);
      }
      return out;
    }
    if (cur) state = cur.status;
  }

  // Gone for good, or no ID to follow: report what other people's posts show.
  log("[4/4] putting together what other people's posts show");
  if (id) onResolved({ restId: id });
  const srcOpts = { cache: id ? sourceCache(id) : undefined, fetch: f, log };
  const byId = id ? await memoryLolById(id, srcOpts) : null;
  const observations = id ? observationsFromTweets(m.tweets, id) : [];
  const t = buildTimeline({
    observations: [...observations, ...memoryLolObservations(byId)],
    currentHandle: input, createdAt: null, about: null, oldestPostAt: null, now,
  });
  const lastSeen = observations.filter(o => o.handle.toLowerCase() === input.toLowerCase())
    .reduce((acc, o) => (!acc || o.at > acc ? o.at : acc), null);
  for (const h of t.handles) if (h.current) { h.current = "gone"; h.lastSeen = lastSeen; }
  const wayback = {};
  if (useWayback) for (const h of t.handles.map(x => x.handle)) wayback[h] = await waybackTimestamps(h, srcOpts);

  const notes = [
    `@${input} no longer has a profile on X (${STATUS_MESSAGES[state] ?? state}). Everything below comes from other people's posts that mention it${byId && Object.keys(byId).length ? " and memory.lol" : ""}.`,
    ...(!id ? ["None of the posts carried the account's ID, so its other names and current state can't be traced."] : []),
    ...(ids.length > 1 ? [`Mentions of @${input} also point to ${ids.length - 1} other account ID(s) (${ids.slice(1, 4).map(x => x.id).join(", ")}): the handle may have been held by more than one account.`] : []),
    ...t.notes,
  ];
  return {
    status: "ok",
    user,
    result: {
      input,
      userId: id,
      currentHandle: input,
      accountState: state,
      createdAt: null,
      generatedAt: now,
      about: null,
      handles: t.handles,
      changes: t.changes,
      unrecovered: 0,
      memoryLol: { byId: byId ?? {}, byHandle: {} },
      wayback,
      contacts: id ? collectContacts(m.tweets, id) : {},
      mentions: mentionsOf(m.tweets, input),
      stats: { mentionPosts: m.tweets.length, searchPages: m.pages, observations: observations.length, pageLoads: session.loads ?? null },
      notes,
    },
  };
}

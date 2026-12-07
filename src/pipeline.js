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
import { observationsFromTweets } from "./extract.js";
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
export async function runLookup({
  session, input, now, maxPages = 50, replies = 15, searchCap = 5, wayback: useWayback = true,
  sourceCache = () => undefined, fetch: f, onResolved = () => {}, log = () => {},
}) {
  // 1. Resolve
  log(`[1/7] resolving @${input}`);
  const user = await resolve(session, input);
  if (user.status !== "ok") return { status: user.status, user };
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
  let observations = observationsFromTweets(own.tweets, restId);
  log(`      ${own.own.length} own posts, oldest ${own.oldestPostAt?.slice(0, 10) ?? "?"}, ${observations.length} observations`);

  // 5. Reply threads: oldest posts and posts around each suspected change
  log("[5/7] harvesting replies");
  const prelim = buildTimeline({
    observations: [...observations, ...memoryLolObservations(byId)],
    currentHandle: handle, createdAt: user.createdAt, about, oldestPostAt: own.oldestPostAt, now,
  });
  const targets = replies && !own.loginWall ? pickReplyTargets(own.own, prelim.changes, replies) : [];
  const thread = targets.length ? await harvestReplies(session, targets, { log }) : { tweets: [], loginWall: false };
  observations = observationsFromTweets([...own.tweets, ...thread.tweets], restId);
  log(`      ${targets.length} threads, ${observations.length} observations total`);

  // 3b. memory.lol for every discovered handle, kept only when the ID matches
  let candidates = uniq([...observations.map(x => x.handle), ...Object.keys(byId ?? {})]);
  const byHandle = {};
  for (const h of candidates) {
    const r = await memoryLolByHandle(h, restId, srcOpts);
    if (r && Object.keys(r).length) byHandle[h] = r;
  }

  // 5b. Search X for each old handle as text: replies and mentions typed
  // during that era confirm it and widen its dates.
  const isOld = h => h.toLowerCase() !== handle.toLowerCase();
  const toSearch = uniq([...candidates, ...Object.keys(byHandle).flatMap(h => Object.keys(byHandle[h]))].filter(isOld)).slice(0, searchCap);
  let searched = { tweets: [], loginWall: false };
  if (toSearch.length && !own.loginWall) {
    log(`[5b/7] searching X for ${toSearch.length} old handle(s)`);
    searched = await searchOldHandles(session, toSearch, { log });
    observations = observationsFromTweets([...own.tweets, ...thread.tweets, ...searched.tweets], restId);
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
  const contacts = collectContacts([...own.tweets, ...thread.tweets, ...searched.tweets], restId);
  const notes = [...t.notes];
  if (loginRequired || own.loginWall || thread.loginWall || searched.loginWall) notes.push("Some pages needed you to be logged in to X and were skipped.");
  if (!byId) notes.push("memory.lol could not be reached.");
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

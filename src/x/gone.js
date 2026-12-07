/**
 * Accounts that are no longer on X (deleted, suspended, or renamed away from
 * the handle asked for). Their own profile is gone, but other people's posts
 * still carry the handle exactly as they typed it, and each mention still
 * carries the account's numeric ID. That ID survives renames, so it either
 * leads to the account's current profile or, if the account is gone for
 * good, ties together everything people wrote to and about it.
 */
import { tweetsFromCaptures, mentionAsTyped } from "../extract.js";
import { isLoginWall } from "./urls.js";

const DAY = 86_400_000;
const isoDay = ms => new Date(ms).toISOString().slice(0, 10);

/**
 * Search X (Latest) for posts containing the handle, walking `until:` back
 * through time the same way the own-post search does.
 */
export async function searchMentions(session, handle, { maxPages = 5, now = new Date().toISOString(), log = () => {} } = {}) {
  const tweets = new Map();
  let until = isoDay(Date.parse(now) + DAY);
  let pages = 0;
  let loginWall = false;
  while (pages < maxPages) {
    const q = `${handle} until:${until}`;
    const v = await session.visit(`https://x.com/search?q=${encodeURIComponent(q)}&src=typed_query&f=live`, { waitFor: ["SearchTimeline"], scrolls: 6 });
    pages++;
    if (isLoginWall(v.finalUrl)) { loginWall = true; break; }
    const got = tweetsFromCaptures(v.captures, ["SearchTimeline"]).filter(t => t.createdAt);
    const fresh = got.filter(t => !tweets.has(t.id));
    fresh.forEach(t => tweets.set(t.id, t));
    log(`  search "${handle}" until:${until}: ${got.length} posts, +${fresh.length} new`);
    if (!fresh.length) break;
    const oldest = Math.min(...got.map(t => Date.parse(t.createdAt)));
    let next = isoDay(oldest + DAY);
    if (next >= until) next = isoDay(oldest);
    if (next >= until) break;
    until = next;
  }
  return { tweets: [...tweets.values()], pages, loginWall };
}

/**
 * Account IDs that mentions typed as `@handle` point at, most frequent first.
 * Only mentions whose text is the handle count, so a different account that
 * merely appears in the same posts is never picked.
 */
export function idsForHandle(tweets, handle) {
  const h = handle.toLowerCase();
  const tally = new Map();
  for (const t of tweets) {
    for (const m of t.mentions ?? []) {
      if (!m.id) continue;
      const typed = mentionAsTyped(t, m) ?? m.screenName;
      if (typed?.toLowerCase() === h) tally.set(m.id, (tally.get(m.id) ?? 0) + 1);
    }
  }
  return [...tally.entries()].map(([id, count]) => ({ id, count })).sort((a, b) => b.count - a.count);
}

/** Posts that contain `@handle` as typed, newest first, for display. */
export function mentionsOf(tweets, handle, limit = 50) {
  const h = handle.toLowerCase();
  return tweets
    .filter(t => (t.mentions ?? []).some(m => (mentionAsTyped(t, m) ?? m.screenName)?.toLowerCase() === h)
      || new RegExp(`@${h}(?![A-Za-z0-9_])`, "i").test(t.text ?? ""))
    .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""))
    .slice(0, limit)
    .map(t => ({ id: t.id, author: t.authorHandle, authorId: t.userId, at: t.createdAt, reply: !!t.inReplyToUserId }));
}

/** Find a user object with this ID anywhere in the captures. */
export function userFromCaptures(captures, id) {
  const stack = captures.map(c => c.json);
  while (stack.length) {
    const v = stack.pop();
    if (!v || typeof v !== "object") continue;
    if (v.rest_id === id && (v.__typename === "User" || v.__typename === "UserUnavailable" || v.core?.screen_name || v.legacy?.screen_name)) return v;
    for (const k in v) if (v[k] && typeof v[k] === "object") stack.push(v[k]);
  }
  return null;
}

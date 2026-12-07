/**
 * Public connections between accounts the user has looked up, from posts the
 * lookups already read. Pure.
 *
 * A lookup keeps a compact `contacts` map for its target — account IDs it
 * replied to or mentioned, and that replied to or mentioned it, with counts
 * and a few post IDs, never post text — and `findConnections` compares the
 * results in the user's own history.
 */

const EXAMPLES = 3;
const CAP = 300;

/**
 * `tweets`: normalized tweets from one lookup. Returns
 * `{ [userId]: { handle, out: { reply, mention }, in: { reply, mention }, examples } }`
 * where `out` is the target's own posts and `in` is other people's.
 */
export function collectContacts(tweets, restId) {
  const c = new Map();
  const touch = (id, handle) => {
    if (!id || id === restId) return null;
    if (!c.has(id)) c.set(id, { handle: null, out: { reply: 0, mention: 0 }, in: { reply: 0, mention: 0 }, examples: [] });
    const e = c.get(id);
    if (handle && !e.handle) e.handle = handle;
    return e;
  };
  const example = (e, tweetId) => { if (e.examples.length < EXAMPLES && !e.examples.includes(tweetId)) e.examples.push(tweetId); };

  const seen = new Set();
  for (const t of tweets) {
    if (!t?.id || seen.has(t.id)) continue;
    seen.add(t.id);
    if (t.userId === restId) {
      // The target's own post: who it replied to and who it mentioned.
      const handleOf = id => t.mentions.find(m => m.id === id)?.screenName ?? null;
      if (t.inReplyToUserId && t.inReplyToUserId !== restId) {
        const e = touch(t.inReplyToUserId, handleOf(t.inReplyToUserId));
        if (e) { e.out.reply++; example(e, t.id); }
      }
      for (const m of t.mentions) {
        if (!m.id || m.id === t.inReplyToUserId) continue;
        const e = touch(m.id, m.screenName);
        if (e) { e.out.mention++; example(e, t.id); }
      }
    } else if (t.userId) {
      // Someone else's post that replies to or mentions the target.
      const replies = t.inReplyToUserId === restId;
      const mentions = !replies && t.mentions.some(m => m.id === restId);
      if (!replies && !mentions) continue;
      const e = touch(t.userId, t.authorHandle);
      if (!e) continue;
      if (replies) e.in.reply++; else e.in.mention++;
      example(e, t.id);
    }
  }

  const weight = e => e.out.reply + e.out.mention + e.in.reply + e.in.mention;
  return Object.fromEntries([...c.entries()].sort((a, b) => weight(b[1]) - weight(a[1])).slice(0, CAP));
}

const total = e => (e ? e.out.reply + e.out.mention + e.in.reply + e.in.mention : 0);

/**
 * Connections between looked-up accounts. `results`: xhist results (with
 * `userId`, `currentHandle`, `handles`, optional `contacts`); one per
 * account, newest wins. Returns pairs, strongest first:
 * `{ a, b, direct: { aToB, bToA, examples }, sharedHandles, common: { count, top } , score }`.
 */
export function findConnections(results) {
  const byId = new Map();
  for (const r of results) if (r?.userId && !byId.has(r.userId)) byId.set(r.userId, r);
  const list = [...byId.values()];
  const pairs = [];

  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const A = list[i], B = list[j];
      const ab = A.contacts?.[B.userId] ?? null;
      const ba = B.contacts?.[A.userId] ?? null;

      // A handle both accounts held at different times: renamed away and re-registered.
      const handlesOf = r => new Map((r.handles ?? []).map(h => [h.handle.toLowerCase(), h]));
      const ha = handlesOf(A), hb = handlesOf(B);
      const sharedHandles = [...ha.keys()].filter(k => hb.has(k)).map(k => ({
        handle: ha.get(k).handle,
        a: { firstSeen: ha.get(k).firstSeen, lastSeen: ha.get(k).lastSeen },
        b: { firstSeen: hb.get(k).firstSeen, lastSeen: hb.get(k).lastSeen },
      }));

      // Accounts both of them interacted with.
      const common = Object.keys(A.contacts ?? {})
        .filter(id => id !== B.userId && id !== A.userId && B.contacts?.[id])
        .map(id => ({ id, handle: A.contacts[id].handle ?? B.contacts[id].handle, weight: total(A.contacts[id]) + total(B.contacts[id]) }))
        .sort((x, y) => y.weight - x.weight);

      const directCount = total(ab) + total(ba);
      if (!directCount && !sharedHandles.length && !common.length) continue;
      pairs.push({
        a: { userId: A.userId, handle: A.currentHandle },
        b: { userId: B.userId, handle: B.currentHandle },
        direct: directCount ? {
          aToB: ab ? { replies: ab.out.reply, mentions: ab.out.mention, repliedBy: ab.in.reply, mentionedBy: ab.in.mention } : null,
          bToA: ba ? { replies: ba.out.reply, mentions: ba.out.mention, repliedBy: ba.in.reply, mentionedBy: ba.in.mention } : null,
          examples: [...new Set([...(ab?.examples ?? []), ...(ba?.examples ?? [])])].slice(0, 5),
        } : null,
        sharedHandles,
        common: { count: common.length, top: common.slice(0, 3).map(({ id, handle }) => ({ id, handle })) },
        score: directCount * 3 + sharedHandles.length * 10 + Math.min(common.length, 20),
      });
    }
  }
  return pairs.sort((x, y) => y.score - x.score);
}

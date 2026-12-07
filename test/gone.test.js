import { test } from "node:test";
import assert from "node:assert/strict";
import { stepJob } from "../src/replay.js";
import { slimCaptures, tweetsFromCaptures } from "../src/extract.js";
import { idsForHandle, mentionsOf } from "../src/x/gone.js";

const NOW = "2026-12-07T12:00:00.000Z";
const GONE_ID = "777";

// Other people's posts that typed @alexrunkle; the mention entity carries ID 777.
const mention = (id, author, authorId, at, text, idx, extra = {}) => ({
  __typename: "Tweet", rest_id: id,
  core: { user_results: { result: { rest_id: authorId, core: { screen_name: author } } } },
  legacy: {
    id_str: id, user_id_str: authorId, created_at: at, full_text: text, display_text_range: extra.range ?? [0, text.length],
    in_reply_to_user_id_str: extra.to ?? null,
    entities: { user_mentions: [{ id_str: GONE_ID, screen_name: "alexrunkle", indices: idx }] },
  },
});
const mentionsPayload = { data: { search_by_raw_query: { search_timeline: { timeline: { instructions: [{ entries: [
  { content: { itemContent: { tweet_results: { result: mention("9001", "pat", "11", "Fri Mar 03 10:00:00 +0000 2023", "lol @alexrunkle you're right", [4, 15]) } } } },
  { content: { itemContent: { tweet_results: { result: mention("9002", "sam", "12", "Sat Jan 07 10:00:00 +0000 2023", "@alexrunkle agreed", [0, 11], { to: GONE_ID, range: [12, 18] }) } } } },
] }] } } } } };

const emptyUser = { data: { user: {} } };
const suspended = { data: { user: { result: { __typename: "UserUnavailable", rest_id: GONE_ID, reason: "Suspended" } } } };
const renamed = { data: { user: { result: { __typename: "User", rest_id: GONE_ID, core: { screen_name: "alex_new", created_at: "Mon Jan 02 00:00:00 +0000 2017" }, legacy: { statuses_count: 5 }, privacy: { protected: false } } } } };

function fakeX(idPage) {
  return url => {
    const u = new URL(url), p = u.pathname.toLowerCase(), q = u.searchParams.get("q") ?? "";
    if (p === "/alexrunkle") return [{ op: "UserByScreenName", status: 200, json: emptyUser }];
    if (p === `/i/user/${GONE_ID}`) return [{ op: "UserByRestId", status: 200, json: idPage }];
    if (p === "/alex_new") return [{ op: "UserByScreenName", status: 200, json: renamed }];
    if (p === "/search" && q.startsWith("alexrunkle")) return [{ op: "SearchTimeline", status: 200, json: mentionsPayload }];
    return [];
  };
}

async function drive(x) {
  const visits = {}, sources = {};
  for (let i = 0; i < 100; i++) {
    const s = await stepJob({ visits, sources, input: "alexrunkle", now: NOW,
      fetch: async u => new Response(String(u).includes("memory.lol") ? '{"accounts":[]}' : "", { status: 200 }) });
    if (s.state === "done") return { out: s.out, visits, log: s.log };
    visits[s.url] = { url: s.url, finalUrl: s.url, captures: slimCaptures(x(s.url)), text: "", html: "" };
  }
  throw new Error("never finished");
}

test("the ID in a mention is found from the handle as typed", () => {
  const tweets = tweetsFromCaptures([{ op: "SearchTimeline", json: mentionsPayload }]);
  assert.deepEqual(idsForHandle(tweets, "AlexRunkle"), [{ id: GONE_ID, count: 2 }]);
  assert.deepEqual(mentionsOf(tweets, "alexrunkle").map(m => [m.author, m.reply]), [["pat", false], ["sam", true]]);
});

test("a suspended account: results come from other people's posts", async () => {
  const { out } = await drive(fakeX(suspended));
  assert.equal(out.status, "ok");
  const r = out.result;
  assert.equal(r.userId, GONE_ID);
  assert.equal(r.accountState, "suspended");
  assert.equal(r.mentions.length, 2);
  const h = r.handles.find(x => x.handle === "alexrunkle");
  assert.equal(h.current, "gone");
  assert.equal(h.firstSeen.slice(0, 10), "2023-01-07");
  assert.equal(h.lastSeen.slice(0, 10), "2023-03-03");
  assert.deepEqual(Object.keys(r.contacts).sort(), ["11", "12"]);
});

test("a handle renamed away: the mention's ID leads to the current account and the full lookup", async () => {
  const { out, visits } = await drive(fakeX(renamed));
  assert.equal(out.status, "ok");
  const r = out.result;
  assert.equal(r.input, "alexrunkle");
  assert.equal(r.currentHandle, "alex_new");
  assert.equal(r.userId, GONE_ID);
  assert.ok(r.handles.some(h => h.handle === "alexrunkle" && !h.current), "old handle in the history");
  assert.ok(r.notes[0].includes("now @alex_new"));
  assert.ok(Object.keys(visits).some(u => u.endsWith("/alex_new")), "full lookup ran on the new handle");
  // The handle already searched isn't searched a second time.
  assert.equal(Object.keys(visits).filter(u => /search\?q=alexrunkle(&|$)/i.test(u)).length, 0);
});

test("no posts mention it: plain not-found, after searching", async () => {
  const { out } = await drive(url => new URL(url).pathname.toLowerCase() === "/alexrunkle" ? [{ op: "UserByScreenName", status: 200, json: emptyUser }] : []);
  assert.equal(out.status, "not_found");
  assert.equal(out.searchedMentions, true);
});

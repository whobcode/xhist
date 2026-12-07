import { test } from "node:test";
import assert from "node:assert/strict";
import { stepJob } from "../src/replay.js";
import { slimCaptures } from "../src/extract.js";

const NOW = "2026-12-07T12:00:00.000Z";
const ID = "4242";
const user = following => ({ data: { user: { result: {
  __typename: "User", rest_id: ID, privacy: { protected: true },
  relationship_perspectives: { following },
  core: { screen_name: "lockedacct", created_at: "Mon Jan 02 00:00:00 +0000 2017" }, legacy: { statuses_count: 1 },
} } } });
// One of its own posts, whose media URL still carries an older handle.
const own = { data: { user: { result: { timeline: { timeline: { instructions: [{ entries: [
  { content: { itemContent: { tweet_results: { result: {
    __typename: "Tweet", rest_id: "5001",
    core: { user_results: { result: { rest_id: ID, core: { screen_name: "lockedacct" } } } },
    legacy: { id_str: "5001", user_id_str: ID, created_at: "Fri Mar 03 10:00:00 +0000 2023", full_text: "pic",
      entities: { media: [{ expanded_url: "https://x.com/oldlocked/status/5001/photo/1" }] } },
  } } } } },
] }] } } } } } };

async function drive(following) {
  const visits = {}, sources = {};
  for (let i = 0; i < 200; i++) {
    const s = await stepJob({ visits, sources, input: "lockedacct", now: NOW,
      fetch: async () => new Response('{"accounts":[]}', { status: 200 }) });
    if (s.state === "done") return s.out;
    const p = new URL(s.url).pathname.toLowerCase();
    const caps = p === "/lockedacct"
      ? [{ op: "UserByScreenName", status: 200, json: user(following) }, ...(following ? [{ op: "UserTweets", status: 200, json: own }] : [])]
      : [];
    visits[s.url] = { url: s.url, finalUrl: s.url, captures: slimCaptures(caps), text: "", html: "" };
  }
  throw new Error("never finished");
}

test("a protected account you follow is looked up in full", async () => {
  const out = await drive(true);
  assert.equal(out.status, "ok");
  assert.equal(out.result.userId, ID);
  assert.ok(out.result.handles.some(h => h.handle === "oldlocked"), "old handle from its own post");
});

test("a protected account you don't follow still runs, with a note saying why its posts are missing", async () => {
  const out = await drive(false);
  assert.equal(out.status, "ok");
  assert.ok(out.result.notes.some(n => n.includes("doesn't follow it")));
});

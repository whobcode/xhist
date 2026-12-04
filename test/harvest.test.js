import { test } from "node:test";
import assert from "node:assert/strict";
import { searchOldHandles } from "../src/x/harvest.js";
import { observationsFromTweets } from "../src/extract.js";

const TARGET = "1806000000000000001";
const reply = (id, at, text, range, toUser, mentions = []) => ({
  __typename: "Tweet", rest_id: id,
  core: { user_results: { result: { rest_id: "500", core: { screen_name: "fan" } } } },
  legacy: {
    user_id_str: "500", created_at: at, full_text: text, display_text_range: range,
    in_reply_to_user_id_str: toUser, in_reply_to_screen_name: "newname",
    entities: { user_mentions: mentions },
  },
});

// What X's search returns for the text "oldname": replies to our account from
// when it was @oldname, and a reply to whoever holds @oldname today.
const searchPayload = { data: { search_by_raw_query: { search_timeline: { timeline: { instructions: [{ entries: [
  { content: { itemContent: { tweet_results: { result: reply("1", "Thu Feb 11 08:00:00 +0000 2019", "@oldname hi", [9, 11], TARGET,
    [{ id_str: TARGET, screen_name: "newname", indices: [0, 8] }]) } } } },
  { content: { itemContent: { tweet_results: { result: reply("2", "Sat Aug 14 08:00:00 +0000 2021", "@oldname @other yes", [16, 19], TARGET) } } } },
  { content: { itemContent: { tweet_results: { result: reply("3", "Mon Jan 01 08:00:00 +0000 2024", "@oldname new owner", [9, 18], "999") } } } },
] }] } } } } };

function fakeSession(pages) {
  const visited = [];
  return {
    visited,
    async visit(url) {
      visited.push(url);
      return { url, finalUrl: url, captures: [{ op: "SearchTimeline", status: 200, json: pages[decodeURIComponent(new URL(url).searchParams.get("q"))] ?? {} }] };
    },
  };
}

test("searching an old handle finds era replies; the handle's new owner adds nothing", async () => {
  const session = fakeSession({ oldname: searchPayload });
  const r = await searchOldHandles(session, ["oldname"]);
  assert.equal(session.visited.length, 1);
  assert.match(session.visited[0], /search\?q=oldname&src=typed_query&f=live$/);
  const obs = observationsFromTweets(r.tweets, TARGET);
  assert.deepEqual(obs.map(o => [o.source, o.handle, o.tweetId, o.at.slice(0, 10)]), [
    ["reply_prefix", "oldname", "1", "2019-02-11"],
    ["reply_prefix", "oldname", "2", "2021-08-14"],
  ]);
});

test("a login wall stops the search and says so", async () => {
  const session = { async visit(url) { return { url, finalUrl: "https://x.com/i/flow/login", captures: [] }; } };
  const r = await searchOldHandles(session, ["a", "b"]);
  assert.equal(r.loginWall, true);
});

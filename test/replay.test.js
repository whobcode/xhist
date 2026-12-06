import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stepJob, replayCache } from "../src/replay.js";
import { slimCaptures } from "../src/extract.js";

const fixture = n => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8"));
const NOW = "2026-10-12T12:00:00.000Z";

// A fake X: what each page's GraphQL traffic looks like, from the fixtures.
function fakeX(url) {
  const u = new URL(url);
  const p = u.pathname.toLowerCase();
  if (p === "/newname") return { captures: [{ op: "UserByScreenName", status: 200, json: fixture("user-by-screen-name.json") }, { op: "UserTweets", status: 200, json: fixture("search-timeline.json") }] };
  if (p === "/newname/about") return { captures: [{ op: "AboutAccountQuery", status: 200, json: fixture("about-account.json") }], text: "2 username changes\nLast on August 2026" };
  if (p.startsWith("/newname/")) return { captures: [{ op: "UserMedia", status: 200, json: fixture("search-timeline.json") }] };
  if (p === "/search") {
    const q = u.searchParams.get("q");
    if (q.startsWith("from:")) return { captures: [{ op: "SearchTimeline", status: 200, json: fixture("search-timeline.json") }] };
    return { captures: [{ op: "SearchTimeline", status: 200, json: fixture("tweet-detail.json") }] };
  }
  if (p.startsWith("/i/status/")) return { captures: [{ op: "TweetDetail", status: 200, json: fixture("tweet-detail.json") }] };
  return { captures: [] };
}

const fetchMock = async url => String(url).includes("memory.lol")
  ? new Response(JSON.stringify({ accounts: [] }), { status: 200 })
  : new Response("", { status: 200 });

async function drive() {
  const visits = {};
  const sources = {};
  const order = [];
  for (let i = 0; i < 200; i++) {
    const s = await stepJob({ visits, sources, input: "newname", now: NOW, fetch: fetchMock });
    if (s.state === "done") return { out: s.out, order, visits, sources, log: s.log };
    assert.ok(!visits[s.url], `asked twice for ${s.url}`);
    const page = fakeX(s.url);
    visits[s.url] = { url: s.url, finalUrl: s.url, captures: slimCaptures(page.captures), text: page.text, html: "" };
    order.push(s.url);
  }
  throw new Error("job never finished");
}

test("a replayed job visits each page once and reaches the same answer as the CLI", async () => {
  const { out, order } = await drive();
  assert.equal(out.status, "ok");
  const r = out.result;
  assert.equal(r.userId, "1806000000000000001");
  assert.deepEqual(r.handles.map(h => [h.handle, !!h.current]), [["oldname", false], ["newname", true]]);
  assert.equal(r.handles[0].confidence, "high");
  assert.equal(r.about.changeCount, 2);
  assert.equal(order[0], "https://x.com/newname");
  assert.ok(order.includes("https://x.com/newname/about"));
  assert.ok(order.some(u => /search\?q=oldname&/i.test(u)), "old handle searched");
  assert.ok(order.length < 40, `${order.length} pages`);
});

test("re-running a finished job from its stored visits is identical and needs no pages", async () => {
  const first = await drive();
  const again = await stepJob({ visits: first.visits, sources: first.sources, input: "newname", now: NOW, fetch: async () => { throw new Error("no network on replay"); } });
  assert.equal(again.state, "done");
  assert.deepEqual(again.out.result, first.out.result);
});

test("a source that failed stays failed on replay instead of being refetched", async () => {
  const store = {};
  const cache = replayCache(store);
  let calls = 0;
  const boom = async () => { calls++; throw new Error("down"); };
  await assert.rejects(cache("k", boom), /down/);
  await assert.rejects(cache("k", boom), /down/);
  assert.equal(calls, 1);
});

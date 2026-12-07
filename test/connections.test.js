import { test } from "node:test";
import assert from "node:assert/strict";
import { collectContacts, findConnections } from "../src/connections.js";

const tw = (id, userId, extra = {}) => ({ id, userId, authorHandle: extra.author ?? null, createdAt: "2024-01-01T00:00:00.000Z",
  inReplyToUserId: extra.to ?? null, mentions: extra.mentions ?? [], text: "", range: null, mediaUrls: [], urls: [], replyCount: null });

test("contacts: own replies and mentions out, others' replies and mentions in", () => {
  const c = collectContacts([
    tw("1", "A", { to: "B", mentions: [{ id: "B", screenName: "bee" }] }),
    tw("2", "A", { mentions: [{ id: "C", screenName: "sea" }, { id: "A", screenName: "self" }] }),
    tw("3", "B", { author: "bee", to: "A" }),
    tw("4", "D", { author: "dee", mentions: [{ id: "A", screenName: "aa" }] }),
    tw("5", "E", { author: "e", to: "Z" }),
    tw("1", "A", { to: "B" }),
  ], "A");
  assert.deepEqual(Object.keys(c).sort(), ["B", "C", "D"]);
  assert.deepEqual(c.B, { handle: "bee", out: { reply: 1, mention: 0 }, in: { reply: 1, mention: 0 }, examples: ["1", "3"] });
  assert.deepEqual(c.C.out, { reply: 0, mention: 1 });
  assert.deepEqual(c.D.in, { reply: 0, mention: 1 });
});

test("connections: direct interaction, shared handle, common contacts", () => {
  const A = { userId: "A", currentHandle: "aa", handles: [{ handle: "oldname", firstSeen: "2019", lastSeen: "2020" }, { handle: "aa", current: true }],
    contacts: { B: { handle: "bb", out: { reply: 2, mention: 0 }, in: { reply: 1, mention: 0 }, examples: ["1"] }, X: { handle: "x", out: { reply: 1, mention: 0 }, in: { reply: 0, mention: 0 }, examples: [] } } };
  const B = { userId: "B", currentHandle: "bb", handles: [{ handle: "bb", current: true }],
    contacts: { X: { handle: "x", out: { reply: 0, mention: 1 }, in: { reply: 0, mention: 0 }, examples: [] } } };
  const C = { userId: "C", currentHandle: "cc", handles: [{ handle: "OldName", firstSeen: "2022", lastSeen: "now" }], contacts: {} };
  const D = { userId: "D", currentHandle: "dd", handles: [{ handle: "dd" }], contacts: {} };
  const pairs = findConnections([A, B, C, D]);
  const key = p => `${p.a.handle}-${p.b.handle}`;
  assert.deepEqual(pairs.map(key).sort(), ["aa-bb", "aa-cc"]);
  const ab = pairs.find(p => key(p) === "aa-bb");
  assert.deepEqual(ab.direct.aToB, { replies: 2, mentions: 0, repliedBy: 1, mentionedBy: 0 });
  assert.equal(ab.direct.bToA, null);
  assert.deepEqual(ab.common, { count: 1, top: [{ id: "X", handle: "x" }] });
  const ac = pairs.find(p => key(p) === "aa-cc");
  assert.equal(ac.sharedHandles[0].handle, "oldname");
  assert.equal(ac.direct, null);
});

test("connections: the same account looked up twice counts once (newest first wins)", () => {
  const newer = { userId: "A", currentHandle: "new", handles: [], contacts: {} };
  const older = { userId: "A", currentHandle: "old", handles: [], contacts: { B: { out: { reply: 1, mention: 0 }, in: { reply: 0, mention: 0 }, examples: [] } } };
  const B = { userId: "B", currentHandle: "bb", handles: [], contacts: {} };
  assert.deepEqual(findConnections([newer, older, B]), []);
});

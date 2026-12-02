import test from "node:test";
import assert from "node:assert/strict";

import { verifyFrozenMap } from "../../scripts/quality/verify-ratchet-bank.mjs";

test("accepts structurally identical object-valued audit notes", () => {
  const before = {
    _rebaseline_merge_storm: {
      rationale: "documented merge drift",
      files: { "src/example.ts": 1200 },
    },
    "src/example.ts": 1200,
  };
  const after = JSON.parse(JSON.stringify(before));

  assert.deepEqual(verifyFrozenMap(before, after), {
    problems: [],
    removed: [],
    lowered: [],
  });
});

test("rejects a rewritten object-valued audit note", () => {
  const before = {
    _rebaseline_merge_storm: {
      rationale: "documented merge drift",
      files: { "src/example.ts": 1200 },
    },
  };
  const after = JSON.parse(JSON.stringify(before));
  after._rebaseline_merge_storm.rationale = "rewritten rationale";

  const result = verifyFrozenMap(before, after);
  assert.equal(result.problems.length, 1);
  assert.match(result.problems[0], /note "_rebaseline_merge_storm" was rewritten/);
});

test("allows numeric ratchets only to shrink or be removed", () => {
  const before = {
    "src/large.ts": 1200,
    "src/at-cap.ts": 800,
    _comment: "preserve this audit note",
  };
  const after = {
    "src/large.ts": 1100,
    _comment: "preserve this audit note",
  };

  assert.deepEqual(verifyFrozenMap(before, after), {
    problems: [],
    removed: ["src/at-cap.ts"],
    lowered: [["src/large.ts", 1200, 1100]],
  });
});

test("rejects raised or newly introduced numeric ratchets", () => {
  const before = { "src/large.ts": 1200 };
  const after = {
    "src/large.ts": 1300,
    "src/new.ts": 900,
  };

  const result = verifyFrozenMap(before, after);
  assert.equal(result.problems.length, 2);
  assert.match(result.problems[0], /RAISED 1200 → 1300/);
  assert.match(result.problems[1], /was ADDED/);
});

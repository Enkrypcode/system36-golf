import assert from "node:assert/strict";
import test from "node:test";
import { adjustedJackpotTotal, calculateJackpotResults, calculateManualJackpotResultPair, calculateManualJackpotResults, changeBlindHoleCount, defaultJackpotSettings, isValidBlindHoles, lockBlindHoles, revealBlindHoles, toggleBlindHole } from "./jackpot.ts";
import { loadCourseCatalog } from "./course-catalog.ts";
import { handicapScoreSummary, scoreSummary, type Player } from "./scoring.ts";

const pars = Array(18).fill(4);
const player = (id: string, scores: number[], front?: number, back?: number): Player => ({ id, name: id, scores, ...(front === undefined ? {} : { jackpotTargetFront: front }), ...(back === undefined ? {} : { jackpotTargetBack: back }) });
const holes = [3, 5, 13, 17];

test("Jackpot defaults off with two holes per nine and accepts independent counts from 1 to 9", () => {
  assert.deepEqual(defaultJackpotSettings().blindHoleCounts, { front: 2, back: 2 });
  assert.equal(defaultJackpotSettings().enabled, false);
  assert.equal(isValidBlindHoles(holes), true);
  for (const [front, back] of [[1, 1], [1, 2], [2, 1], [2, 2], [3, 3], [3, 2], [9, 8], [9, 9]]) {
    const out = Array.from({ length: front }, (_, index) => index + 1);
    const inside = Array.from({ length: back }, (_, index) => index + 10);
    assert.equal(isValidBlindHoles([...out, ...inside], { front, back }), true);
    assert.equal(isValidBlindHoles([...out.slice(1), ...inside], { front, back }), false);
  }
  assert.equal(isValidBlindHoles([1, 2, 3, 13], { front: 2, back: 2 }), false);
  assert.equal(isValidBlindHoles([1, 2, 12, 12]), false);
  assert.equal(isValidBlindHoles([1, 0, 10]), false);
  assert.equal(isValidBlindHoles([1, 19]), false);
});

test("reducing counts preserves prior picks, lock rejects incomplete picks, and reveal preserves the locked selection", () => {
  const draft = { ...defaultJackpotSettings(), enabled: true };
  const h5 = toggleBlindHole(draft, "front", 5);
  const twoOut = toggleBlindHole(h5, "front", 6);
  assert.strictEqual(changeBlindHoleCount(twoOut, "front", 1), twoOut);
  assert.strictEqual(toggleBlindHole(twoOut, "front", 7), twoOut);
  assert.strictEqual(toggleBlindHole(twoOut, "back", 4), twoOut);
  assert.strictEqual(revealBlindHoles(twoOut), twoOut);
  assert.strictEqual(lockBlindHoles(twoOut), twoOut);
  const cleared = toggleBlindHole(twoOut, "front", 6);
  const oneEach = changeBlindHoleCount(changeBlindHoleCount(cleared, "front", 1), "back", 1);
  const locked = lockBlindHoles(toggleBlindHole(oneEach, "back", 18));
  assert.deepEqual(locked.blindHoles, [5, 18]);
  assert.equal(locked.locked, true);
  assert.equal(locked.revealed, false);
  assert.strictEqual(changeBlindHoleCount(locked, "front", 2), locked);
  assert.strictEqual(toggleBlindHole(locked, "front", 5), locked);
  assert.deepEqual(revealBlindHoles(locked), { ...locked, revealed: true });
});

test("Gading Raya H5 and H18 substitute only those holes and retain delta, DIS and ranking", () => {
  const course = loadCourseCatalog().find(({ name }) => name.includes("Gading Raya"));
  assert.ok(course?.pars);
  const gadingPars = course.pars;
  const scores = gadingPars.map((par) => par + 1);
  scores[4] += 3;
  scores[17] += 4;
  const frontFinal = gadingPars.slice(0, 9).reduce((sum, par) => sum + par, 8);
  const backFinal = gadingPars.slice(9).reduce((sum, par) => sum + par, 8);
  const roster = [player("Exact", scores, frontFinal, backFinal), player("Above", scores, frontFinal - 1, backFinal - 1),
    player("Dis", scores, frontFinal + 1, backFinal + 1)];
  for (const [side, expected] of [["front", frontFinal], ["back", backFinal]] as const) {
    const results = calculateJackpotResults(roster, gadingPars, [5, 18], side);
    assert.deepEqual(results.map(({ final, delta, result, rank }) => [final, delta, result, rank]),
      [[expected, 0, "ELIGIBLE", 1], [expected, 1, "ELIGIBLE", 2], [expected, -1, "DIS", null]]);
  }
  assert.equal(calculateJackpotResults(roster, gadingPars, [1, 2, 5, 10, 18], "front")[0].final, frontFinal - 2);
  assert.equal(calculateJackpotResults(roster, gadingPars, [1, 2, 5, 10, 18], "back")[0].final, backFinal - 1);
});

test("Blind-hole PAR substitution affects only Jackpot calculations", () => {
  const scores = Array(18).fill(4); scores[2] = 7; scores[4] = 6;
  assert.equal(adjustedJackpotTotal(scores, pars, holes, "front"), 36);
  assert.equal(scoreSummary(scores, pars).gross, 77);
  assert.equal(handicapScoreSummary(scores, pars, 9).nett, 68);
});

test("Jackpot ranks the closest non-negative deltas, keeps ties, and disqualifies below-target scores", () => {
  const exact = player("Exact", Array(18).fill(4), 36, 36);
  const tied = player("Tied", Array(18).fill(4), 36, 36);
  const above = player("Above", Array(18).fill(4), 35, 35);
  const dis = player("Dis", Array(18).fill(4), 37, 37);
  const front = calculateJackpotResults([exact, tied, above, dis], pars, holes, "front");
  assert.deepEqual(front.map(({ name, delta, result, rank }) => ({ name, delta, result, rank })), [
    { name: "Exact", delta: 0, result: "ELIGIBLE", rank: 1 }, { name: "Tied", delta: 0, result: "ELIGIBLE", rank: 1 },
    { name: "Above", delta: 1, result: "ELIGIBLE", rank: 3 }, { name: "Dis", delta: -1, result: "DIS", rank: null },
  ]);
  assert.deepEqual(calculateJackpotResults([above], pars, holes, "back")[0].delta, 1);
});
test("Jackpot works alongside System 36, Handicap, and PSGC metadata without changing primary results", () => {
  const scores = Array(18).fill(4); scores[2] = 6;
  const psgcPlayer: Player = { id: "PSGC", name: "PSGC Player", handicap: 18, awardCategory: "SS", jackpotTargetFront: 36, jackpotTargetBack: 36, scores };
  const system36Before = scoreSummary(scores, pars);
  const handicapBefore = handicapScoreSummary(scores, pars, psgcPlayer.handicap!);
  const [front] = calculateJackpotResults([psgcPlayer], pars, holes, "front");
  assert.equal(front.final, 36);
  assert.equal(front.result, "ELIGIBLE");
  assert.equal(psgcPlayer.awardCategory, "SS");
  assert.deepEqual(scoreSummary(scores, pars), system36Before);
  assert.deepEqual(handicapScoreSummary(scores, pars, psgcPlayer.handicap!), handicapBefore);
});
test("Manual Jackpot uses operator-entered values while Blind Hole validation remains intact", () => {
  const manual: Player[] = [
    { id: "A", name: "A", scores: Array(18).fill(9), jackpotManualFirstNine: 42, jackpotManualSecondNine: 40, jackpotManualNett: 67, jackpotTargetFront: 42, jackpotTargetBack: 39 },
    { id: "B", name: "B", scores: Array(18).fill(1), jackpotManualFirstNine: 43, jackpotManualSecondNine: 39, jackpotManualNett: 10, jackpotTargetFront: 42, jackpotTargetBack: 39 },
    { id: "C", name: "C", scores: Array(18).fill(4), jackpotManualFirstNine: 41, jackpotManualSecondNine: 41, jackpotTargetFront: 42, jackpotTargetBack: 40 },
  ];
  assert.equal(isValidBlindHoles([3, 5, 13, 17]), true);
  const front = calculateManualJackpotResults(manual, "front");
  assert.deepEqual(front.map(({ name, final, delta, result, rank }) => ({ name, final, delta, result, rank })), [
    { name: "A", final: 42, delta: 0, result: "ELIGIBLE", rank: 1 },
    { name: "B", final: 43, delta: 1, result: "ELIGIBLE", rank: 2 },
    { name: "C", final: 41, delta: -1, result: "DIS", rank: null },
  ]);
  assert.equal(manual[0].jackpotManualNett, 67);
});

test("Manual Jackpot excludes the unique First Nine winner from Second Nine only", () => {
  const manual: Player[] = [
    { id: "A", name: "A", scores: Array(18).fill(4), jackpotManualFirstNine: 36, jackpotManualSecondNine: 36, jackpotTargetFront: 36, jackpotTargetBack: 36 },
    { id: "B", name: "B", scores: Array(18).fill(4), jackpotManualFirstNine: 37, jackpotManualSecondNine: 37, jackpotTargetFront: 36, jackpotTargetBack: 36 },
    { id: "C", name: "C", scores: Array(18).fill(4), jackpotManualFirstNine: 38, jackpotManualSecondNine: 38, jackpotTargetFront: 36, jackpotTargetBack: 36 },
  ];
  const pair = calculateManualJackpotResultPair(manual);
  assert.equal(pair.front.find((entry) => entry.playerId === "A")?.rank, 1);
  assert.equal(pair.back.find((entry) => entry.playerId === "A")?.excluded, true);
  assert.equal(pair.back.find((entry) => entry.playerId === "A")?.rank, null);
  assert.equal(pair.back.find((entry) => entry.playerId === "B")?.rank, 1);
});

import assert from "node:assert/strict";
import test from "node:test";
import { calculateJackpotResults } from "./jackpot.ts";
import { blankPlayer } from "./player-removal.ts";
import {
  completedHoles, firstUnfilledHole, holePar, keypadOptions, moreScoreOptions,
  nextRosterPlayer, parseQuickInputMode, previewScoreSwap, strokesForGolfTerm, writeHoleScore, writeScorecard,
} from "./quick-score-entry.ts";
import { clearScoreValues } from "./score-clipboard.ts";
import { parseSavedTournament, serializeTournament, type SavedTournament } from "./tournament-storage.ts";
import { calculateTournamentWinners, type WinnerOptions } from "./winner-engine.ts";

test("Golf Terms use the selected hole PAR and reject missing PAR or impossible scores", () => {
  const options = keypadOptions("golf", 4);
  assert.deepEqual(options.map(({ label }) => label), ["EAGLE", "BIRDIE", "PAR", "BOGEY", "DOUBLE", "TRIPLE", "QUAD", "+5"]);
  assert.deepEqual(options.map(({ strokes }) => strokes), [2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(strokesForGolfTerm(3, -2), 1);
  assert.equal(strokesForGolfTerm(3, -1), 2);
  assert.equal(strokesForGolfTerm(5, -3), 2);
  assert.equal(strokesForGolfTerm(3, -3), null);
  assert.equal(strokesForGolfTerm(3, -4), null);
  assert.equal(strokesForGolfTerm(6, 10), null);
  assert.equal(holePar(0), null);
  assert.equal(holePar(undefined), null);
  assert.ok(keypadOptions("golf", null).every(({ strokes }) => strokes === null));
  assert.deepEqual(moreScoreOptions("golf", null), []);
});

test("keypads cover valid strokes and only the current PAR is highlighted in Strokes", () => {
  for (const par of [3, 4, 5, 6, null]) {
    const options = keypadOptions("strokes", par);
    assert.deepEqual(options.map(({ strokes }) => strokes), [2, 3, 4, 5, 6, 7, 8, 9]);
    assert.deepEqual(options.filter(({ tone }) => tone === "par").map(({ strokes }) => strokes), par === null ? [] : [par]);
    assert.deepEqual(moreScoreOptions("strokes", par).map(({ strokes }) => strokes), [1, 10, 11, 12, 13, 14, 15]);
    if (par !== null) {
      const values = [...keypadOptions("golf", par), ...moreScoreOptions("golf", par)].map(({ strokes }) => strokes as number);
      assert.deepEqual([...new Set(values)].sort((a, b) => a - b), Array.from({ length: 15 }, (_, index) => index + 1));
    }
  }
  assert.ok(moreScoreOptions("golf", 3).every(({ label }) => label !== "Albatross"));
  assert.deepEqual(moreScoreOptions("golf", 4).find(({ label }) => label === "Albatross"), { label: "Albatross", strokes: 1 });
  assert.deepEqual(moreScoreOptions("golf", 5).find(({ label }) => label === "Albatross"), { label: "Albatross", strokes: 2 });
  assert.equal(keypadOptions("golf", 4)[3].strokes, keypadOptions("strokes", 4)[3].strokes);
});

test("To Par reproduces Golf Terms and Strokes, including a zero relative score and valid MORE options", () => {
  assert.equal(parseQuickInputMode("numbers"), "strokes");
  assert.equal(parseQuickInputMode("strokes"), "strokes");
  assert.equal(parseQuickInputMode("relative"), "relative");
  assert.equal(parseQuickInputMode("unknown"), "golf");
  for (const par of [3, 4, 5]) {
    const relative = keypadOptions("relative", par);
    assert.deepEqual(relative.map(({ label }) => label), ["-2", "-1", "0", "1", "2", "3", "4", "5"]);
    assert.deepEqual(relative.filter(({ tone }) => tone === "par"), [{ label: "0", strokes: par, tone: "par" }]);
    assert.equal(relative[3].strokes, keypadOptions("strokes", par).find(({ strokes }) => strokes === par + 1)?.strokes);
    assert.deepEqual(relative.map(({ strokes }) => strokes), keypadOptions("golf", par).map(({ strokes }) => strokes));
    const more = moreScoreOptions("relative", par);
    assert.ok(more.every(({ strokes, label }) => Number(label) + par === strokes && strokes >= 1 && strokes <= 15));
    assert.ok(!more.some(({ label }) => label === "-3" && par === 3));
    assert.equal(new Set([...relative, ...more].map(({ strokes }) => strokes)).size, 15);
  }
  assert.ok(keypadOptions("relative", null).every(({ strokes }) => strokes === null));
  assert.deepEqual(moreScoreOptions("relative", null), []);
  assert.ok(keypadOptions("strokes", null).every(({ strokes }) => strokes !== null));
});

test("swap maps both nines, preserves blanks and rejects impossible relative conversions", () => {
  const pars = [5, 4, 3, 5, 4, 4, 4, 4, 4, 3, 5, 4, 4, 4, 4, 4, 4, 4];
  const scores = pars.map<number | null>((par, hole) => par + (hole < 9 ? -1 : 2));
  scores[7] = null;
  const direct = previewScoreSwap(scores, pars, "strokes");
  assert.deepEqual(direct, { scores: [...scores.slice(9), ...scores.slice(0, 9)], issues: [] });
  assert.equal(direct.scores.reduce<number>((sum, score) => sum + (score ?? 0), 0), scores.reduce<number>((sum, score) => sum + (score ?? 0), 0));
  const relative = previewScoreSwap(scores, pars, "relative");
  assert.deepEqual(relative, { scores: pars.map((par, hole) => hole === 16 ? null : par + (hole < 9 ? 2 : -1)), issues: [] });
  const invalid = [...scores];
  invalid[0] = 1;
  invalid[9] = 15;
  assert.deepEqual(previewScoreSwap(invalid, pars, "relative").issues, ["H10 → H1: 17 strokes is outside 1–15.", "H1 → H10: -1 strokes is outside 1–15."]);
  assert.match(previewScoreSwap(scores, [0, ...pars.slice(1)], "relative").issues.join(" "), /H10 → H1: PAR is unavailable/);
  assert.deepEqual(previewScoreSwap(scores, [], "strokes"), direct);
});

test("bulk edits and their undo compare all values and preserve other rounds, players and metadata", () => {
  const player = { ...blankPlayer("a"), name: "Ari", pairing: "7A", handicap: 12, awardCategory: "A", jackpotTargetFront: 36, jackpotTargetBack: 37,
    scores: Array.from({ length: 18 }, (_, hole) => hole % 2 ? null : 3 + (hole % 4)) };
  const otherPlayer = blankPlayer("b");
  const original = { 1: [player, otherPlayer], 2: [{ ...player, scores: Array(18).fill(4) }] };
  const blank = clearScoreValues(player.scores);
  const swapped = previewScoreSwap(player.scores, [], "strokes").scores;
  for (const values of [blank, swapped]) {
    const edited = writeScorecard(original, 1, player.id, values, player.scores);
    assert.deepEqual(edited[1][0], { ...player, scores: values });
    assert.equal(edited[1][1], otherPlayer);
    assert.equal(edited[2], original[2]);
    assert.deepEqual(writeScorecard(edited, 1, player.id, player.scores, values), original);
    const conflict = writeHoleScore(edited, 1, player.id, 0, 9);
    assert.strictEqual(writeScorecard(conflict, 1, player.id, player.scores, values), conflict);
  }
  const empty = writeScorecard(original, 1, player.id, blank, player.scores);
  assert.equal(calculateTournamentWinners([{ id: 1, pars: Array(18).fill(4), players: empty[1] }], 1, []).eligible.length, 0);
});

test("score changes, clears and restores affect only the selected player's hole in the selected round", () => {
  const player = { ...blankPlayer("player-a"), name: "Ari", handicap: 12, awardCategory: "A", pairing: "7A", jackpotTargetFront: 36, jackpotTargetBack: 37 };
  const otherPlayer = blankPlayer("player-b");
  const secondRoundPlayer = { ...player, pairing: "8B", scores: Array(18).fill(5) };
  const original = { 1: [player, otherPlayer], 2: [secondRoundPlayer] };
  const entered = writeHoleScore(original, 1, player.id, 0, 9, null);
  assert.equal(entered[1][0].scores[0], 9);
  assert.strictEqual(entered[1][1], otherPlayer);
  assert.strictEqual(entered[2], original[2]);
  assert.deepEqual(entered[1][0], { ...player, scores: [9, ...Array(17).fill(null)] });

  for (const value of [0, -1, 2.5, 16, NaN]) assert.strictEqual(writeHoleScore(entered, 1, player.id, 0, value), entered);
  assert.strictEqual(writeHoleScore(entered, 1, player.id, 18, 4), entered);
  assert.strictEqual(writeHoleScore(entered, 1, "deleted-player", 0, 4), entered);
  assert.strictEqual(writeHoleScore(entered, 3, player.id, 0, 4), entered);
  assert.strictEqual(writeHoleScore(entered, 1, player.id, 0, 3, null), entered);

  const cleared = writeHoleScore(entered, 1, player.id, 0, null, 9);
  assert.deepEqual(cleared, original);
  assert.deepEqual(writeHoleScore(cleared, 1, player.id, 0, 9, null), entered);
  const overwritten = writeHoleScore(entered, 1, player.id, 0, 6, 9);
  assert.deepEqual(writeHoleScore(overwritten, 1, player.id, 0, 9, 6), entered);
});

test("progress and next-player order preserve skipped holes and the supplied roster filter", () => {
  const a = blankPlayer("a");
  const b = { ...blankPlayer("b"), scores: Array(18).fill(4) };
  const c = { ...blankPlayer("c"), scores: [4, ...Array(16).fill(null), 5] };
  assert.equal(firstUnfilledHole(a), 0);
  assert.equal(firstUnfilledHole(b), undefined);
  assert.equal(firstUnfilledHole(c), 1);
  assert.equal(completedHoles(c), 2);
  assert.equal(nextRosterPlayer([a, b, c], "a", false), c);
  assert.equal(nextRosterPlayer([b, c], "c", false), b);
  assert.equal(nextRosterPlayer([b, c], "c", true), undefined);
  assert.equal(nextRosterPlayer([a, b, c], "c", true), a);
});

test("saved raw keypad scores produce the same results as table scores in the existing engines", () => {
  const pars = Array.from({ length: 18 }, (_, index) => [4, 3, 5][index % 3]);
  const player = { ...blankPlayer("player-a"), name: "Ari", handicap: 12, awardCategory: "A", pairing: "7A", jackpotTargetFront: 36, jackpotTargetBack: 37 };
  const tournamentScores = pars.reduce<SavedTournament["tournamentScores"]>(
    (scores, par, hole) => writeHoleScore(scores, 1, player.id, hole, strokesForGolfTerm(par, 1)), { 1: [player] },
  );
  const saved: SavedTournament = { version: 1, step: 2, name: "Test", playDate: "", roundCount: 1, rounds: [{ id: 1, courseId: 10, players: 1 }], tournamentScores, flights: 2, flightLimits: [12] };
  const restored = parseSavedTournament(serializeTournament(saved));
  assert.deepEqual(restored?.tournamentScores, tournamentScores);
  assert.equal(restored?.playDate, "");
  const quickEntry = restored!.tournamentScores[1];
  const tableEntry = [{ ...player, scores: pars.map((par) => par + 1) }];
  const formats: WinnerOptions[] = [
    { scoringSystem: "system36" }, { scoringSystem: "handicap" },
    { scoringSystem: "handicap", tournamentFormat: "psgc" },
    { scoringSystem: "handicap", tournamentFormat: "split9" },
  ];
  for (const format of formats) {
    const quickResult = calculateTournamentWinners([{ id: 1, pars, players: quickEntry }], 2, [12], format);
    assert.equal(quickResult.eligible[0].aggregateGross, 90);
    assert.equal(quickResult.eligible[0].aggregateNett, format.scoringSystem === "system36" ? 72 : 78);
    assert.deepEqual(quickResult, calculateTournamentWinners([{ id: 1, pars, players: tableEntry }], 2, [12], format));
  }
  const blindHoles = [1, 2, 10, 11];
  assert.equal(calculateJackpotResults(quickEntry, pars, blindHoles, "front")[0].final, 43);
  assert.deepEqual(calculateJackpotResults(quickEntry, pars, blindHoles, "back"), calculateJackpotResults(tableEntry, pars, blindHoles, "back"));
});

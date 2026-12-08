import assert from "node:assert/strict";
import test from "node:test";
import { blankPlayer } from "./player-removal.ts";
import { combineSections, locateSections, mergeScanRows, type ScanWord } from "./scorecard-layout.ts";
import {
  applyScanImport, assessCourse, detectScoreFormat, emptyCell, evaluateScoreRow, planScanImport, playerMatches,
  scanNumber, scanTargets, undoScanImport, type ScanResult, type ScanRow,
} from "./scan-scorecard.ts";
import { scoreSummary, type Player } from "./scoring.ts";

const pars = [4, 5, 4, 4, 3, 5, 3, 4, 4, 4, 4, 3, 4, 5, 4, 3, 5, 4];
const cell = (text: string | number) => ({ text: String(text), confidence: 95 });
const actual = [6, 5, 4, 6, 3, 5, 5, 4, 5, 5, 6, 3, 4, 5, 4, 3, 6, 4];
const scoreRow = (values: number[]): ScanRow => ({
  id: "a", name: cell("Kukuh"), holes: values.map(cell), totals: { front: cell(43), back: cell(40), gross: cell(83) },
});
const planRow = { id: "a", name: "Kukuh", scores: actual };
const newPlayer = { target: scanTargets.add };
const rosterPlayer = { ...blankPlayer("player-1"), name: "KUNCORO KUKUH", handicap: 15, awardCategory: "A", pairing: "7A", jackpotTargetFront: 40, jackpotTargetBack: 41 };

test("relative and actual formats use printed totals and produce the same canonical scores", () => {
  const rows = [scoreRow(actual), scoreRow(actual.map((stroke, i) => stroke - pars[i]))];
  assert.equal(detectScoreFormat([rows[0]], pars).format, "actual");
  assert.equal(detectScoreFormat([rows[1]], pars).format, "relative");
  assert.deepEqual(evaluateScoreRow(rows[1], "relative", pars).scores, actual);
  assert.deepEqual(evaluateScoreRow(rows[0], "actual", pars).scores, actual);
  assert.deepEqual(detectScoreFormat(rows, pars), { format: null, conflict: true });
  assert.equal(scoreSummary(actual, pars).gross, 83);
  assert.equal(scanNumber("− 1"), -1);
  assert.equal(scanNumber("+2"), 2);
});

test("scores and totals handle zero, negative, two digits, missing and unreliable cells", () => {
  const row = scoreRow(actual);
  row.holes[0] = cell(10);
  row.holes[1] = emptyCell();
  row.holes[2] = cell(16);
  row.holes[3] = cell(0);
  row.holes[4] = cell(-1);
  row.totals.gross = cell("+11");
  const actualResult = evaluateScoreRow(row, "actual", pars);
  assert.deepEqual(actualResult.scores.slice(0, 5), [10, null, null, null, null]);
  assert.deepEqual(actualResult.invalid, [2, 3, 4]);
  assert.equal(actualResult.totals[2].relativeTotal, true);
  const relativeResult = evaluateScoreRow(row, "relative", pars);
  assert.deepEqual(relativeResult.scores.slice(0, 5), [14, null, null, 4, 2]);
  assert.equal(detectScoreFormat([{ ...scoreRow(actual), totals: {} }], pars).format, null);
  assert.equal(detectScoreFormat([{ ...scoreRow(actual), totals: { gross: { text: "83", confidence: 15 } } }], pars).format, null);
  assert.equal(detectScoreFormat([{ ...scoreRow(actual), totals: { gross: cell(90) } }], pars).format, null);
  assert.equal(detectScoreFormat([{ ...scoreRow(actual), totals: { gross: cell("+11") } }], pars).format, null);
});

test("course validation compares each hole and ignores uncertain printed PAR", () => {
  const scan: ScanResult = { rows: [], pars: pars.map((par) => cell(par + "/9")), mapping: "guided", course: "Sedayu Indo Golf" };
  assert.equal(assessCourse(scan, "SEDAYU INDO GOLF", pars).verified, true);
  const swapped = [...pars];
  [swapped[0], swapped[1]] = [swapped[1], swapped[0]];
  assert.deepEqual(assessCourse(scan, "Sedayu Indo Golf", swapped).different, [1, 2]);
  assert.equal(assessCourse(scan, "Another Golf Club", pars).courseMismatch, true);
  assert.equal(assessCourse({ ...scan, pars: [emptyCell(), ...scan.pars.slice(1)] }, "Sedayu Indo Golf", pars).verified, false);
});

test("separate OUT and restarted IN can reverse player order without shifting the scores", () => {
  const words: ScanWord[] = [];
  const line = (y: number, items: (number | string)[]) => {
    items.forEach((item, index) => words.push({ ...cell(item), box: { x: index * 35, y, width: 14, height: 14 } }));
  };
  line(0, ["OUT", 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  line(30, ["PAR", ...pars.slice(0, 9)]);
  line(60, ["Kukuh", ...actual.slice(0, 9), 43]);
  line(90, ["Panca", ...Array(9).fill(5), 45]);
  line(120, ["IN", 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  line(150, ["PAR", ...pars.slice(9)]);
  line(180, ["Panca", ...Array(9).fill(4), 36, 81]);
  line(210, ["Kukuh", ...actual.slice(9), 40, 83]);
  const sections = locateSections(words);
  assert.ok(sections);
  const scan = combineSections(sections.sections);
  assert.equal(scan.rows.length, 2);
  assert.deepEqual(scan.rows[0].holes.map((hole) => Number(hole.text)), actual);
  assert.equal(scan.rows[0].totals.gross?.text, "83");
  assert.deepEqual(scan.pars.map((par) => Number(par.text)), pars);
  assert.equal(mergeScanRows(scan.rows[0], scan.rows[1]), null);
});

test("import fills unnamed slots before adding confirmed records and preserves metadata", () => {
  const unnamed = { ...rosterPlayer, name: "" };
  const pending = planScanImport([unnamed], [planRow], "players-scores");
  assert.ok(pending.errors.has("a"));
  const plan = planScanImport([unnamed], [{ ...planRow, choice: newPlayer }, { ...planRow, id: "b", name: "Panca", choice: newPlayer }], "players-scores");
  assert.equal(plan.newCount, 1);
  const imported = applyScanImport([unnamed], plan.entries, () => "new-player")!;
  assert.deepEqual(imported.players[0], { ...unnamed, name: "Kukuh", scores: actual });
  assert.equal(imported.players[1].id, "new-player");
  assert.deepEqual(undoScanImport(imported.players, imported.undo), [unnamed]);
  assert.equal(planScanImport([], [{ ...planRow, choice: newPlayer }], "scores-only").errors.size, 1);
  assert.equal(planScanImport([], [{ ...planRow, choice: newPlayer }], "players-scores").newCount, 1);
});

test("partial names only suggest a match, and duplicate scans and invalid scores are rejected", () => {
  assert.deepEqual(playerMatches(" Kukuh ", [rosterPlayer]), { exact: [], suggestions: [rosterPlayer] });
  assert.equal(planScanImport([rosterPlayer], [planRow], "scores-only").errors.size, 1);
  const second = { ...rosterPlayer, id: "player-2" };
  assert.equal(playerMatches(" Kuncoro-Kukuh ", [rosterPlayer, second]).exact.length, 2);
  assert.equal(planScanImport([rosterPlayer], [{ ...planRow, choice: newPlayer }, { ...planRow, id: "b", name: "KUKUH", choice: newPlayer }], "players-scores").errors.size, 1);
  assert.equal(planScanImport([rosterPlayer], [{ ...planRow, scores: [-1, ...actual.slice(1)], choice: { target: rosterPlayer.id } }], "players-scores").errors.size, 1);
});

test("existing values require Replace and Undo preserves unrelated edits or refuses conflicts", () => {
  const existing: Player = { ...rosterPlayer, scores: [7, 9, ...Array(16).fill(null)] };
  const incoming = { ...planRow, scores: [6, null, ...actual.slice(2)] };
  const target = existing.id;
  const fill = planScanImport([existing], [{ ...incoming, choice: { target, policy: "fill" } }], "scores-only");
  assert.equal(fill.entries[0].changes[0].hole, 2);
  const replace = planScanImport([existing], [{ ...incoming, choice: { target, policy: "replace" } }], "scores-only");
  const imported = applyScanImport([existing], replace.entries, () => "unneeded")!;
  assert.deepEqual(imported.players[0].scores.slice(0, 2), [6, 9]);
  assert.equal(planScanImport(imported.players, [{ ...incoming, choice: { target, policy: "replace" } }], "scores-only").entries.length, 0);
  const after = { ...imported.players[0], pairing: "8B" };
  assert.deepEqual(undoScanImport([after], imported.undo), [{ ...existing, pairing: "8B" }]);
  assert.equal(undoScanImport([{ ...after, scores: [5, ...after.scores.slice(1)] }], imported.undo), null);
});

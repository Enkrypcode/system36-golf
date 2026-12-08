import { blankPlayer } from "./player-removal.ts";
import { isHoleScore, type Player } from "./scoring.ts";

export type Box = { x: number; y: number; width: number; height: number };
export type ScanCell = { text: string; confidence?: number; box?: Box; edited?: boolean; decorative?: boolean; minusMark?: boolean };
export const scanHoles = Array.from({ length: 18 }, (_, index) => index);
export const totalKinds = ["front", "back", "gross"] as const;
export type TotalKind = typeof totalKinds[number];
export type ScoreFormat = "actual" | "relative";
export type ScanRow = { id: string; name: ScanCell; holes: ScanCell[]; totals: Partial<Record<TotalKind, ScanCell>>; unpaired?: boolean };
export type ScanResult = { rows: ScanRow[]; pars: ScanCell[]; course: string; mapping: "automatic" | "guided" };

export const emptyCell = (): ScanCell => ({ text: "" });
export const normalizeScanName = (name: string) => name.normalize("NFKC").toLocaleLowerCase().replace(/[\p{P}\p{Z}\s]+/gu, " ").trim();
const compactName = (name: string) => normalizeScanName(name).replace(/ /g, "");
const parIsValid = (par: number | undefined | null): par is number => Number.isInteger(par) && par! >= 3 && par! <= 6;
export const reliable = (cell: ScanCell) => cell.edited || (cell.confidence ?? 0) >= 65;

export function scanNumber(text: string) {
  const value = text.trim().replace(/[−–—]/g, "-").replace(/^([+-])\s+/, "$1");
  return /^[+-]?\d{1,3}$/.test(value) ? Number(value) : null;
}

export function scanPar(cell: ScanCell) {
  const text = cell.text.split("/")[0];
  const value = scanNumber(text);
  return parIsValid(value) ? value : null;
}

export function assessCourse(detected: ScanResult, courseName: string, pars: number[]) {
  const sequence = scanHoles.map((hole) => reliable(detected.pars[hole]) ? scanPar(detected.pars[hole]) : null);
  const validRound = pars.length === 18 && pars.every(parIsValid);
  const different = sequence.flatMap((value, hole) => value !== null && value !== pars[hole] && validRound ? [hole + 1] : []);
  const courseMismatch = !!detected.course && !!courseName && compactName(detected.course) !== compactName(courseName);
  return { validRound, different, courseMismatch, verified: validRound && !courseMismatch && !different.length && sequence.every(parIsValid) };
}

const ranges: Record<TotalKind, [number, number]> = { front: [0, 9], back: [9, 18], gross: [0, 18] };
export function evaluateScoreRow(row: ScanRow, format: ScoreFormat, pars: number[]) {
  const invalid: number[] = [];
  const scores = scanHoles.map((hole) => {
    const raw = row.holes[hole].text.trim();
    if (!raw) return null;
    const value = scanNumber(raw);
    const score = value === null ? null : format === "actual" ? value : parIsValid(pars[hole]) ? pars[hole] + value : null;
    if (!isHoleScore(score)) { invalid.push(hole); return null; }
    return score;
  });
  const totals = totalKinds.map((kind) => {
    const [start, end] = ranges[kind];
    const holes = scores.slice(start, end);
    const complete = holes.every(isHoleScore);
    const calculated = complete ? holes.reduce<number>((sum, hole) => sum + (hole ?? 0), 0) : null;
    const cell = row.totals[kind];
    const relativeTotal = !!cell && /^[+\-−–—]/.test(cell.text.trim());
    const number = cell ? scanNumber(cell.text) : null;
    const printed = cell && reliable(cell) && number !== null && (relativeTotal || number >= end - start) ? number : null;
    const sectionPars = pars.slice(start, end);
    const comparable = relativeTotal
      ? calculated !== null && sectionPars.length === end - start && sectionPars.every(parIsValid)
        ? calculated - sectionPars.reduce((sum, par) => sum + par, 0) : null
      : calculated;
    const status = printed === null || comparable === null ? "unavailable" as const : printed === comparable ? "verified" as const : "mismatch" as const;
    return { kind, calculated, printed, relativeTotal, status };
  });
  return { scores, invalid, totals };
}

export function detectScoreFormat(rows: ScanRow[], verifiedPars: number[]) {
  const formats = ["actual", "relative"] as const;
  const votes = new Set<ScoreFormat>();
  const candidates = formats.filter((format) => {
    if (format === "relative" && verifiedPars.length !== 18) return false;
    const results = rows.map((row) => evaluateScoreRow(row, format, verifiedPars));
    return results.every((result) => result.invalid.length === 0 && result.totals.every((total) => total.status !== "mismatch"))
      && results.some((result) => result.totals.some((total) => !total.relativeTotal && total.status === "verified"));
  });
  if (verifiedPars.length === 18) {
    for (const row of rows) {
      const fits = formats.filter((format) => {
        const result = evaluateScoreRow(row, format, verifiedPars);
        return !result.invalid.length && !result.totals.some((total) => total.status === "mismatch")
          && result.totals.some((total) => !total.relativeTotal && total.status === "verified");
      });
      if (fits.length === 1) votes.add(fits[0]);
    }
  }
  return { format: candidates.length === 1 && votes.size < 2 ? candidates[0] : null, conflict: votes.size > 1 };
}

export function playerMatches(name: string, players: Player[]) {
  const normalized = normalizeScanName(name);
  if (!normalized) return { exact: [], suggestions: [] };
  const words = normalized.split(" ");
  return {
    exact: players.filter((player) => normalizeScanName(player.name) === normalized),
    suggestions: players.filter((player) => {
      const other = normalizeScanName(player.name);
      if (!other || other === normalized) return false;
      const otherWords = other.split(" ");
      return compactName(other) === compactName(normalized)
        || words.every((word) => otherWords.some((part) => part === word || (word.length > 2 && part.startsWith(word))))
        || otherWords.every((word) => words.includes(word));
    }),
  };
}

export type ScanImportMode = "players-scores" | "scores-only";
export type ScanPolicy = "fill" | "replace";
export type ImportChoice = { target?: string; policy?: ScanPolicy };
export type ScanImportRow = { id: string; name: string; scores: Array<number | null>; allowExactMatch?: boolean; choice?: ImportChoice };
export type ScanChange = { rowId: string; target: Player | null; name: string; changes: { hole: number; value: number }[] };
export const scanTargets = { add: "scan:new-player", skip: "scan:skip-player" } as const;

export function planScanImport(players: Player[], rows: ScanImportRow[], mode: ScanImportMode) {
  const errors = new Map<string, string>();
  const entries: ScanChange[] = [];
  const used = new Set<string>();
  const foundNames = new Set<string>();
  const reserved = new Set(rows.map((row) => row.choice?.target));
  let newCount = 0;
  for (const row of rows) {
    if (row.choice?.target === scanTargets.skip) continue;
    const name = row.name.trim();
    const normalized = normalizeScanName(name);
    if (normalized && foundNames.has(normalized)) { errors.set(row.id, "Duplicate scanned name. Correct the name or skip this row."); continue; }
    if (normalized) foundNames.add(normalized);
    const { exact } = playerMatches(name, players);
    const selection = row.choice?.target ?? (row.allowExactMatch !== false && exact.length === 1 ? exact[0].id : undefined);
    let target: Player | null;
    if (selection === scanTargets.add && mode === "players-scores" && normalized && !exact.length) {
      target = players.find((player) => !player.name.trim() && !used.has(player.id) && !reserved.has(player.id)) ?? null;
    } else {
      target = players.find((player) => player.id === selection && !!player.name.trim()) ?? null;
      if (!target) { errors.set(row.id, "Choose an existing player, confirm a new name, or skip this row."); continue; }
    }
    if (target && used.has(target.id)) { errors.set(row.id, "This roster player is already assigned to another scan row."); continue; }
    if (target) used.add(target.id);
    if (row.scores.length !== 18 || row.scores.some((score) => score !== null && !isHoleScore(score))) {
      errors.set(row.id, "Correct invalid hole scores before importing."); continue;
    }
    const changes = row.scores.flatMap((value, hole) => {
      const previous = target?.scores[hole] ?? null;
      return value !== null && value !== previous && (previous === null || row.choice?.policy === "replace") ? [{ hole, value }] : [];
    });
    if (!changes.length && !target?.name.trim() && selection === scanTargets.add) {
      errors.set(row.id, "Enter at least one readable score or skip this row."); continue;
    }
    if (!target && players.length + newCount >= 200) {
      errors.set(row.id, "This round has reached the 200-player limit."); continue;
    }
    if (changes.length) {
      if (!target) newCount++;
      entries.push({ rowId: row.id, target, name: target?.name.trim() ? target.name : name, changes });
    }
  }
  return { entries, errors, newCount };
}

type ScanUndoItem = { before: Player | null; after: Player; holes: number[] };
export type ScanUndo = ScanUndoItem[];

export function applyScanImport(players: Player[], entries: ScanChange[], newId: () => string) {
  const updated = [...players];
  const undo: ScanUndo = [];
  for (const entry of entries) {
    const before = entry.target;
    const index = before ? updated.findIndex((player) => player === before) : updated.length;
    if (index < 0 || !entry.changes.every(({ hole, value }) => scanHoles.includes(hole) && isHoleScore(value))) return null;
    const player = before ?? blankPlayer(newId());
    const scores = [...player.scores];
    for (const { hole, value } of entry.changes) scores[hole] = value;
    const after = { ...player, name: entry.name, scores };
    updated[index] = after;
    undo.push({ before, after, holes: entry.changes.map(({ hole }) => hole) });
  }
  return { players: updated, undo };
}

export function undoScanImport(players: Player[], undo: ScanUndo) {
  const changes = new Map(undo.map((item) => [item.after.id, item]));
  const current = new Map(players.map((player) => [player.id, player]));
  for (const { before, after, holes } of undo) {
    const player = current.get(after.id);
    if (!player) return null;
    if (!before) {
      if (JSON.stringify(player) !== JSON.stringify(after)) return null;
    } else if ((before.name !== after.name && player.name !== after.name) || holes.some((hole) => player.scores[hole] !== after.scores[hole])) return null;
  }
  return players.flatMap((player) => {
    const item = changes.get(player.id);
    if (!item) return [player];
    if (!item.before) return [];
    const scores = [...player.scores];
    for (const hole of item.holes) scores[hole] = item.before.scores[hole];
    const name = item.before.name !== item.after.name ? item.before.name : player.name;
    return [{ ...player, name, scores }];
  });
}

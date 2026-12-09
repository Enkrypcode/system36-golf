import { isHoleScore, MAX_HOLE_SCORE, type Player } from "./scoring.ts";
import type { ScoresByRound } from "./player-removal.ts";

export const holeIndexes = Array.from({ length: 18 }, (_, index) => index);
export type ScoreInputMode = "golf" | "strokes" | "relative";
export type SwapMethod = "strokes" | "relative";
type Scorecard = Player["scores"];

export function parseQuickInputMode(value: string | null): ScoreInputMode {
  if (value === "numbers" || value === "strokes") return "strokes";
  return value === "relative" ? "relative" : "golf";
}

const golfTerms = [
  ["EAGLE", -2, "under"],
  ["BIRDIE", -1, "under"],
  ["PAR", 0, "par"],
  ["BOGEY", 1, "over"],
  ["DOUBLE", 2, "over"],
  ["TRIPLE", 3, "over"],
  ["QUAD", 4, "high"],
  ["+5", 5, "high"],
] as const;

export function holePar(par: number | undefined) {
  return par !== undefined && Number.isInteger(par) && par >= 3 && par <= 6 ? par : null;
}

export function strokesForGolfTerm(par: number | null, difference: number) {
  if (par === null || holePar(par) === null) return null;
  const strokes = par + difference;
  return isHoleScore(strokes) ? strokes : null;
}

export function keypadOptions(mode: ScoreInputMode, par: number | null) {
  if (mode === "strokes") return Array.from({ length: 8 }, (_, index) => {
    const strokes = index + 2;
    return { label: String(strokes), strokes, tone: strokes === par ? "par" : "neutral" };
  });
  return golfTerms.map(([label, difference, tone]) => ({
    label: mode === "relative" ? String(difference) : label,
    strokes: strokesForGolfTerm(par, difference), tone,
  }));
}

export function moreScoreOptions(mode: ScoreInputMode, par: number | null) {
  const values = Array.from({ length: MAX_HOLE_SCORE }, (_, index) => index + 1);
  if (mode === "strokes") return values.filter((strokes) => strokes === 1 || strokes >= 10)
    .map((strokes) => ({ label: String(strokes), strokes }));
  if (par === null || holePar(par) === null) return [];
  if (mode === "relative") return values
    .filter((strokes) => strokes - par < -2 || strokes - par > 5)
    .map((strokes) => ({ label: String(strokes - par), strokes }));

  return [
    { label: "Hole in One", strokes: 1 },
    ...(par >= 4 ? [{ label: "Albatross", strokes: par - 3 }] : []),
    ...values.filter((strokes) => strokes > 1 && strokes < par - 3)
      .map((strokes) => ({ label: `−${par - strokes}`, strokes })),
    ...values.filter((strokes) => strokes >= par + 6)
      .map((strokes) => ({ label: `+${strokes - par}`, strokes })),
  ];
}

export function previewScoreSwap(scores: Scorecard, pars: number[], method: SwapMethod) {
  const issues: string[] = [];
  const swapped = holeIndexes.map((destination) => {
    const source = (destination + 9) % 18;
    const score = scores[source] ?? null;
    if (score === null || method === "strokes") return score;
    const sourcePar = holePar(pars[source]);
    const destinationPar = holePar(pars[destination]);
    const holes = `H${source + 1} → H${destination + 1}`;
    if (sourcePar === null || destinationPar === null) {
      issues.push(`${holes}: PAR is unavailable.`);
      return null;
    }
    const value = destinationPar + score - sourcePar;
    if (!isHoleScore(value)) {
      issues.push(`${holes}: ${value} strokes is outside 1–${MAX_HOLE_SCORE}.`);
      return null;
    }
    return value;
  });
  return { scores: swapped, issues };
}

export function scorecardsEqual(left: Scorecard, right: Scorecard) {
  return left.length === right.length && left.every((value, hole) => value === right[hole]);
}

export function writeScorecard(roundScores: ScoresByRound, roundId: number, playerId: string, scores: Scorecard, expected: Scorecard): ScoresByRound {
  const players = roundScores[roundId];
  const player = players?.find(({ id }) => id === playerId);
  if (!player || scores.length !== 18 || !holeIndexes.every((hole) => scores[hole] === null || isHoleScore(scores[hole]))
    || !scorecardsEqual(player.scores, expected) || scorecardsEqual(player.scores, scores)) return roundScores;
  return { ...roundScores, [roundId]: players.map((item) => item === player ? { ...player, scores: [...scores] } : item) };
}

export const completedHoles = (player: Player) => player.scores.filter(isHoleScore).length;
export const firstUnfilledHole = (player: Player) =>
  holeIndexes.find((hole) => !isHoleScore(player.scores[hole]));

export function nextRosterPlayer(roster: Player[], playerId: string, incompleteOnly: boolean) {
  const index = roster.findIndex((player) => player.id === playerId);
  const ordered = [...roster.slice(index + 1), ...roster.slice(0, Math.max(0, index))];
  return ordered.find((player) => firstUnfilledHole(player) !== undefined)
    ?? (incompleteOnly ? undefined : ordered[0]);
}

export function writeHoleScore(scores: ScoresByRound, roundId: number, playerId: string, hole: number, value: number | null, expected?: number | null): ScoresByRound {
  if (!holeIndexes.includes(hole) || (value !== null && !isHoleScore(value))) return scores;
  const players = scores[roundId];
  const index = players?.findIndex((player) => player.id === playerId);
  if (!players || index === undefined || index < 0) return scores;
  const player = players[index];
  const previous = player.scores[hole] ?? null;
  if (previous === value || (expected !== undefined && expected !== previous)) return scores;
  const nextPlayers = [...players];
  const nextScores = [...player.scores];
  nextScores[hole] = value;
  nextPlayers[index] = { ...player, scores: nextScores };
  return { ...scores, [roundId]: nextPlayers };
}

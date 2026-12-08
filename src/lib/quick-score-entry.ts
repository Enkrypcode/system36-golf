import { isHoleScore, MAX_HOLE_SCORE, type Player } from "./scoring.ts";
import type { ScoresByRound } from "./player-removal.ts";

export const holeIndexes = Array.from({ length: 18 }, (_, index) => index);
export type ScoreInputMode = "golf" | "numbers";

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
  return mode === "golf"
    ? golfTerms.map(([label, difference, tone]) => ({ label, strokes: strokesForGolfTerm(par, difference), tone }))
    : Array.from({ length: 8 }, (_, index) => {
        const strokes = index + 2;
        return { label: String(strokes), strokes, tone: strokes === par ? "par" : "neutral" };
      });
}

export function moreScoreOptions(mode: ScoreInputMode, par: number | null) {
  const values = Array.from({ length: MAX_HOLE_SCORE }, (_, index) => index + 1);
  if (mode === "numbers") return values.filter((strokes) => strokes === 1 || strokes >= 10)
    .map((strokes) => ({ label: String(strokes), strokes }));
  if (par === null) return [];

  return [
    { label: "Hole in One", strokes: 1 },
    ...(par >= 4 ? [{ label: "Albatross", strokes: par - 3 }] : []),
    ...values.filter((strokes) => strokes > 1 && strokes < par - 3)
      .map((strokes) => ({ label: `−${par - strokes}`, strokes })),
    ...values.filter((strokes) => strokes >= par + 6)
      .map((strokes) => ({ label: `+${strokes - par}`, strokes })),
  ];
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

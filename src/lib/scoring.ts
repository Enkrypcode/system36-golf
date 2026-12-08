export type Player = {
  id: string;
  name: string;
  /** Playing-group label for this round only; never used for tournament identity. */
  pairing?: string;
  /** Manually entered tournament/playing handicap, used only in Handicap mode. */
  handicap?: number;
  /** Explicit competition Flight for PSGC or WHS. Independent of pairing and handicap. */
  awardCategory?: AwardCategory | string;
  whsFlightId?: string;
  /** Reference and event-only metadata from a WHS Play Setup roster. */
  sourcePlayerId?: string;
  tee?: string;
  provisionalHandicap?: number;
  maxHandicapApplied?: boolean;
  /** Optional blind-hole targets; used only by the Jackpot side competition. */
  jackpotTargetFront?: number;
  jackpotTargetBack?: number;
  /** Manual Jackpot-only values; never used by primary scoring. */
  jackpotManualFirstNine?: number;
  jackpotManualSecondNine?: number;
  jackpotManualNett?: number;
  scores: Array<number | null>;
};

export type ScoringSystem = "system36" | "handicap";
export type TournamentFormat = "standard" | "psgc" | "split9" | "whs";
export type NettTieBreakMethod = "lower-handicap" | "countback";
/** Controls which Handicap awards are assigned; it never changes score calculations. */
export type AwardMode = "gross-nett" | "nett-only";
export type AwardCategory = "A" | "B" | "C" | "D" | "SS";

export const MAX_HOLE_SCORE = 15;
export const isHoleScore = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_HOLE_SCORE;

export const frontPar = (pars: number[]) => pars.slice(0, 9).reduce((total: number, par: number) => total + par, 0);
export const backPar = (pars: number[]) => pars.slice(9, 18).reduce((total: number, par: number) => total + par, 0);
export const totalPar = (pars: number[]) => frontPar(pars) + backPar(pars);

export function pointForScore(score: number | null, par: number) {
  if (score === null) return 0;
  const difference = score - par;
  if (difference <= 0) return 2;
  if (difference === 1) return 1;
  return 0;
}


export function strokeTotals(scores: Array<number | null>) {
  const sum = (slice: Array<number | null>) => slice.reduce((total: number, value: number | null) => total + (value ?? 0), 0);
  const front = sum(scores.slice(0, 9));
  const back = sum(scores.slice(9, 18));
  return { front, back, gross: front + back };
}

export function scoreSummary(scores: Array<number | null>, pars: number[]) {
  const { front, back, gross } = strokeTotals(scores);
  const points = scores.reduce((total: number, score: number | null, index: number) => total + pointForScore(score, pars[index]), 0);
  const system36Handicap = 36 - points;
  return { front, back, gross, points, system36Handicap, nett: gross - system36Handicap };
}

/** Summary for manual tournament-handicap scoring; no System 36 points are used. */
export function handicapScoreSummary(scores: Array<number | null>, _pars: number[], handicap: number) {
  const { front, back, gross } = strokeTotals(scores);
  return { front, back, gross, handicap, nett: gross - handicap };
}

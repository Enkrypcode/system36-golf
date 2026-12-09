import { isHoleScore, type AwardMode, type NettTieBreakMethod, type Player, type ScoringSystem, type TournamentFormat } from "./scoring.ts";
import { isFlightName, whsFlightDefinitions, type WhsFlightDefinition, type WhsFlightFormat } from "./whs-roster.ts";
import type { ScoringCourse } from "./course-catalog.ts";
import { isNoveltyEntry, type NoveltyEntry } from "./novelties.ts";
import { defaultJackpotSettings, holesFromNine, isBlindHoleCount, isValidBlindHoles, normalizeBlindHoles, type JackpotSettings } from "./jackpot.ts";

export const TOURNAMENT_STORAGE_KEY = "system36:tournament:v1";

export type SavedTournamentRound = { id: number; courseId: number | null; players: number | null };
export type SavedTournament = {
  version: 1; step: 1 | 2 | 3; name: string; roundCount: number; rounds: SavedTournamentRound[];
  playDate?: string;
  sourceCourse?: string;
  whsFlightFormat?: WhsFlightFormat;
  whsFlights?: WhsFlightDefinition[];
  pairingGroups?: Record<number, string[]>;
  courseData?: ScoringCourse[];
  tournamentScores: Record<number, Player[]>; flights: number; flightLimits: number[]; overallAwards?: boolean; additionalNettAwards?: number;
  scoringSystem?: ScoringSystem; tournamentFormat?: TournamentFormat; awardMode?: AwardMode; system36AwardMode?: AwardMode; handicapAwardMode?: AwardMode; nettTieBreakMethod?: NettTieBreakMethod; system36NettTieBreakMethod?: NettTieBreakMethod; handicapNettTieBreakMethod?: NettTieBreakMethod; novelties?: NoveltyEntry[]; jackpot?: JackpotSettings;
};

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isScore = (value: unknown) => value === null || isHoleScore(value);
const isPlayer = (value: unknown): value is Player => isObject(value)
  && typeof value.id === "string" && typeof value.name === "string"
  && (value.pairing === undefined || typeof value.pairing === "string")
  && (value.handicap === undefined || (typeof value.handicap === "number" && Number.isFinite(value.handicap)))
  && (value.awardCategory === undefined || isFlightName(value.awardCategory))
  && (value.whsFlightId===undefined || typeof value.whsFlightId==="string")
  && (value.sourcePlayerId === undefined || typeof value.sourcePlayerId === "string")
  && (value.tee === undefined || typeof value.tee === "string")
  && (value.provisionalHandicap === undefined || (Number.isInteger(value.provisionalHandicap) && (value.provisionalHandicap as number) >= 0 && (value.provisionalHandicap as number) <= 72))
  && (value.maxHandicapApplied === undefined || typeof value.maxHandicapApplied === "boolean")
  && (value.jackpotTargetFront === undefined || (typeof value.jackpotTargetFront === "number" && Number.isFinite(value.jackpotTargetFront) && value.jackpotTargetFront >= 0))
  && (value.jackpotTargetBack === undefined || (typeof value.jackpotTargetBack === "number" && Number.isFinite(value.jackpotTargetBack) && value.jackpotTargetBack >= 0))

  && (value.jackpotManualFirstNine === undefined || (typeof value.jackpotManualFirstNine === "number" && Number.isFinite(value.jackpotManualFirstNine) && value.jackpotManualFirstNine >= 0))
  && (value.jackpotManualSecondNine === undefined || (typeof value.jackpotManualSecondNine === "number" && Number.isFinite(value.jackpotManualSecondNine) && value.jackpotManualSecondNine >= 0))
  && (value.jackpotManualNett === undefined || (typeof value.jackpotManualNett === "number" && Number.isFinite(value.jackpotManualNett) && value.jackpotManualNett >= 0))
  && Array.isArray(value.scores) && value.scores.length === 18 && value.scores.every(isScore);

export function parseSavedTournament(raw: string | null): SavedTournament | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!isObject(value) || value.version !== 1 || ![1, 2, 3].includes(value.step as number) || typeof value.name !== "string"
      || !Number.isInteger(value.roundCount) || (value.roundCount as number) < 1 || (value.roundCount as number) > 5
      || !Array.isArray(value.rounds) || value.rounds.length !== value.roundCount || !Number.isInteger(value.flights)
      || (value.flights as number) < 0 || (value.flights as number) > 3 || !Array.isArray(value.flightLimits)
      || value.flightLimits.length !== Math.max(0, (value.flights as number) - 1) || !value.flightLimits.every((limit) => typeof limit === "number" && Number.isFinite(limit))
      || !isObject(value.tournamentScores) || (value.playDate !== undefined && value.playDate !== "" && (typeof value.playDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value.playDate))) || (value.sourceCourse !== undefined && typeof value.sourceCourse !== "string") || (value.whsFlightFormat !== undefined && value.whsFlightFormat !== "A-C" && value.whsFlightFormat !== "A-D" && value.whsFlightFormat !== "CUSTOM") || (value.novelties !== undefined && (!Array.isArray(value.novelties) || !value.novelties.every(isNoveltyEntry)))) return null;
    const whsFlights = whsFlightDefinitions(value.whsFlights);
    if ((value.whsFlights!==undefined || value.whsFlightFormat==="CUSTOM") && !whsFlights) return null;
    const flightLabels = new Map(whsFlights?.map(({id,name})=>[id,name]));
    const jackpot = (() : JackpotSettings => {
      if (!isObject(value.jackpot) || typeof value.jackpot.enabled !== "boolean") return defaultJackpotSettings();
      const mode = value.jackpot.mode === "manual" ? "manual" : "blind-hole";
      const rawHoles = Array.isArray(value.jackpot.blindHoles) && value.jackpot.blindHoles.every((hole) => typeof hole === "number")
        ? value.jackpot.blindHoles as number[] : [];
      const blindHoles = normalizeBlindHoles(rawHoles);
      const counts = value.jackpot.blindHoleCounts;
      const completeLegacyLock = counts === undefined && value.jackpot.locked === true && isValidBlindHoles(rawHoles);
      const fallbackCount = (side: "front" | "back") => Math.max(completeLegacyLock ? 1 : 2, holesFromNine(blindHoles, side).length);
      const blindHoleCounts = {
        front: isObject(counts) && isBlindHoleCount(counts.front) ? counts.front : fallbackCount("front"),
        back: isObject(counts) && isBlindHoleCount(counts.back) ? counts.back : fallbackCount("back"),
      };
      const validCounts = counts === undefined || (isObject(counts) && isBlindHoleCount(counts.front) && isBlindHoleCount(counts.back));
      const locked = value.jackpot.locked === true && validCounts && isValidBlindHoles(rawHoles, blindHoleCounts);
      return { enabled: value.jackpot.enabled, mode, blindHoles, blindHoleCounts, locked, revealed: locked && value.jackpot.revealed === true };
    })();
    const overallAwards = value.overallAwards !== false;
    const savedAdditionalNettAwards = Number.isInteger(value.additionalNettAwards) && (value.additionalNettAwards as number) >= 0 && (value.additionalNettAwards as number) <= 3 ? value.additionalNettAwards as number : undefined;
    const scoringSystem: ScoringSystem = value.scoringSystem === "handicap" ? "handicap" : "system36";
    const tournamentFormat: TournamentFormat = scoringSystem === "handicap" && (value.tournamentFormat === "psgc" || value.tournamentFormat === "split9" || value.tournamentFormat === "whs") ? value.tournamentFormat : "standard";
    const savedAwardMode = value.awardMode === "nett-only" ? "nett-only" : "gross-nett";
    const system36AwardMode: AwardMode = value.system36AwardMode === "nett-only" ? "nett-only" : scoringSystem === "system36" ? savedAwardMode : "gross-nett";
    const handicapAwardMode: AwardMode = value.handicapAwardMode === "nett-only" ? "nett-only" : scoringSystem === "handicap" ? savedAwardMode : "gross-nett";
    const awardMode: AwardMode = scoringSystem === "system36" ? system36AwardMode : handicapAwardMode;
    const additionalNettAwards = savedAdditionalNettAwards ?? (awardMode === "nett-only" && !overallAwards && (value.flights as number) === 0 ? 3 : 0);
    const validNettTieBreakMethod = (method: unknown): method is NettTieBreakMethod => method === "lower-handicap" || method === "countback";
    const legacyNettTieBreakMethod = validNettTieBreakMethod(value.nettTieBreakMethod) ? value.nettTieBreakMethod : undefined;
    const system36NettTieBreakMethod: NettTieBreakMethod = validNettTieBreakMethod(value.system36NettTieBreakMethod)
      ? value.system36NettTieBreakMethod
      : "lower-handicap";
    const handicapNettTieBreakMethod: NettTieBreakMethod = validNettTieBreakMethod(value.handicapNettTieBreakMethod)
      ? value.handicapNettTieBreakMethod
      : scoringSystem === "handicap" && legacyNettTieBreakMethod ? legacyNettTieBreakMethod : tournamentFormat === "psgc" ? "lower-handicap" : "countback";
    const nettTieBreakMethod = scoringSystem === "system36" ? system36NettTieBreakMethod : handicapNettTieBreakMethod;
    const rounds = value.rounds as unknown[]; const ids = new Set<number>();
    if (!rounds.every((round) => isObject(round) && Number.isInteger(round.id) && (round.id as number) > 0 && !ids.has(round.id as number) && (ids.add(round.id as number), true)
      && (round.courseId === null || (Number.isInteger(round.courseId) && (round.courseId as number) > 0))
      && (round.players === null || (Number.isInteger(round.players) && (round.players as number) >= 1 && (round.players as number) <= 200)))) return null;
    const tournamentScores: Record<number, Player[]> = {};
    const courseData: ScoringCourse[] = [];
    if (value.courseData !== undefined) {
      if (!Array.isArray(value.courseData)) return null;
      const courseIds = new Set<number>();
      for (const course of value.courseData) {
        if (!isObject(course) || !Number.isInteger(course.id) || (course.id as number) < 1 || courseIds.has(course.id as number)
          || typeof course.name !== "string" || !course.name.trim()
          || (course.pars !== null && (!Array.isArray(course.pars) || course.pars.length !== 18 || !course.pars.every((par) => Number.isInteger(par) && (par as number) >= 3 && (par as number) <= 6)))) return null;
        courseIds.add(course.id as number);
        courseData.push({ id: course.id as number, name: course.name, pars: course.pars === null ? null : [...course.pars as number[]] });
      }
    }
    const pairingGroups: Record<number, string[]> = {};
    if (isObject(value.pairingGroups)) {
      for (const [roundId, codes] of Object.entries(value.pairingGroups)) {
        if (ids.has(Number(roundId)) && Array.isArray(codes) && codes.every((code) => typeof code === "string")) {
          pairingGroups[Number(roundId)] = [...new Set(codes.map((code) => code.trim().toLocaleUpperCase()).filter(Boolean))];
        }
      }
    }
    for (const [roundId, players] of Object.entries(value.tournamentScores)) {
      const id = Number(roundId);
      if (!Number.isInteger(id) || !ids.has(id) || !Array.isArray(players) || !players.every(isPlayer)) return null;
      if (whsFlights && players.some(player=>!player.whsFlightId || flightLabels.get(player.whsFlightId)!==player.awardCategory)) return null;
      tournamentScores[id] = players.map((player) => ({
        id: player.id, name: player.name, pairing: player.pairing?.trim().toLocaleUpperCase(),
        ...(player.handicap === undefined ? {} : { handicap: player.handicap }),
        ...(player.whsFlightId===undefined ? {} : {whsFlightId:player.whsFlightId}),
        ...(player.awardCategory === undefined ? {} : { awardCategory: player.awardCategory }),
        ...(player.sourcePlayerId === undefined ? {} : { sourcePlayerId: player.sourcePlayerId }),
        ...(player.tee === undefined ? {} : { tee: player.tee }),
        ...(player.provisionalHandicap === undefined ? {} : { provisionalHandicap: player.provisionalHandicap }),
        ...(player.maxHandicapApplied === undefined ? {} : { maxHandicapApplied: player.maxHandicapApplied }),
        ...(player.jackpotTargetFront === undefined ? {} : { jackpotTargetFront: player.jackpotTargetFront }),
        ...(player.jackpotTargetBack === undefined ? {} : { jackpotTargetBack: player.jackpotTargetBack }),
        ...(player.jackpotManualFirstNine === undefined ? {} : { jackpotManualFirstNine: player.jackpotManualFirstNine }),
        ...(player.jackpotManualSecondNine === undefined ? {} : { jackpotManualSecondNine: player.jackpotManualSecondNine }),
        ...(player.jackpotManualNett === undefined ? {} : { jackpotManualNett: player.jackpotManualNett }),
        scores: player.scores,
      }));
    }
    const whsFlightFormat: WhsFlightFormat | undefined = tournamentFormat === "whs" ? value.whsFlightFormat === "A-C" || value.whsFlightFormat === "A-D" || value.whsFlightFormat === "CUSTOM" ? value.whsFlightFormat : Object.values(tournamentScores).flat().some((player) => player.awardCategory === "D") ? "A-D" : "A-C" : undefined;
    return { ...(whsFlights?{whsFlights}:{}),version: 1, step: value.step as 1 | 2 | 3, name: value.name, roundCount: value.roundCount as number, rounds: rounds as SavedTournamentRound[], tournamentScores, ...(value.courseData === undefined ? {} : { courseData }), ...(value.pairingGroups === undefined ? {} : { pairingGroups }), flights: value.flights as number, flightLimits: value.flightLimits as number[], scoringSystem, tournamentFormat, overallAwards, ...(value.playDate === undefined ? {} : { playDate: value.playDate as string }), ...(value.sourceCourse === undefined ? {} : { sourceCourse: value.sourceCourse as string }), ...(whsFlightFormat === undefined ? {} : { whsFlightFormat }), ...(savedAdditionalNettAwards === undefined && additionalNettAwards === 0 ? {} : { additionalNettAwards }), awardMode, system36AwardMode, handicapAwardMode, nettTieBreakMethod, system36NettTieBreakMethod, handicapNettTieBreakMethod, jackpot, ...(value.novelties === undefined ? {} : { novelties: value.novelties as NoveltyEntry[] }) };
  } catch { return null; }
}
export const serializeTournament = (tournament: SavedTournament) => JSON.stringify(tournament);

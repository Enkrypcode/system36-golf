"use client";

import Image from "next/image";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CourseCombobox } from "@/components/course-combobox";
import { ScoreEntry } from "@/components/score-entry";
import { SaveTournamentButton, SavedTournamentList } from "@/components/saved-tournaments";
import { readTournamentSnapshots, type TournamentSnapshot } from "@/lib/saved-tournaments";
import type { ScoringCourse } from "@/lib/course-catalog";
import type { AwardMode, NettTieBreakMethod, Player, ScoringSystem, TournamentFormat } from "@/lib/scoring";
import { calculateTournamentWinners, type Award } from "@/lib/winner-engine";
import { splitNineLeaderboardRows } from "@/lib/split-nine-presentation";
import { parseSavedTournament, serializeTournament, TOURNAMENT_STORAGE_KEY, type SavedTournament } from "@/lib/tournament-storage";
import { loadKbpJngTestFixture } from "@/lib/real-test-fixture";
import { loadPsgcRancamayaFixture, PSGC_FIXTURE_NAME, PSGC_SOURCE_NOTE } from "@/lib/psgc-rancamaya-fixture";
import { loadGobarHendraSplitNineFixture } from "@/lib/gobar-hendra-jaya-split9-fixture";
import { exportFilename, tournamentResultsCsv } from "@/lib/winner-export";
import { winnerPdfFilename } from "@/lib/winner-pdf-model";
import { synchronizeRoundPlayerCounts } from "@/lib/player-removal";
import { parseWhsRoster, rosterPlayers, whsImportDecision, type WhsFlightDefinition, type WhsFlightFormat, type WhsRoster } from "@/lib/whs-roster";
import { blankNovelty, noveltyText, noveltyTypes, type NoveltyEntry, type NoveltyType } from "@/lib/novelties";
import { calculateJackpotResults, calculateManualJackpotResultPair, defaultJackpotSettings, isValidBlindHoles, normalizeBlindHoles, type JackpotMode, type JackpotResult, type JackpotSettings } from "@/lib/jackpot";

type Step = 1 | 2 | 3;
type HistoricalDataset = "kbp-jng" | "psgc-rancamaya" | "gobar-hendra-split9";
const PSGC_SOURCE_NOTE_DISMISSED_KEY = "golf-scoring:psgc-rancamaya-source-note-dismissed";
export type TournamentRound = { id: number; courseId: number | null; players: number | null };

const blankRound = (id: number): TournamentRound => ({ id, courseId: null, players: null });
const defaultNettTieBreakMethod = (scoringSystem: ScoringSystem, tournamentFormat: TournamentFormat): NettTieBreakMethod => scoringSystem === "handicap" && tournamentFormat === "psgc" ? "lower-handicap" : "countback";
const awardMetric = (award: Award) => award.code.startsWith("BG") ? "Gross" : "Nett";
const tieBreakStage = (award: Award) => award.countbackStage === "HCP" ? "Lower HCP36" : award.countbackStage === "HANDICAP" ? "Lower Handicap" : award.countbackStage;
const tieBreakOpponents = (award: Award) => !award.tiedOpponents?.length ? "" : award.tiedOpponents.length <= 3 ? award.tiedOpponents.map((player) => player.name).join(", ") : `${award.tiedOpponents.length} tied players`;

export function SimpleTournamentTool({ courses }: { courses: ScoringCourse[] }) {
  const [step, setStep] = useState<Step>(1);
  const [showWelcome, setShowWelcome] = useState(true);
  const [name, setName] = useState("");
  const [playDate, setPlayDate] = useState("");
  const [sourceCourse, setSourceCourse] = useState("");
  const [whsFlights, setWhsFlights] = useState<WhsFlightDefinition[] | undefined>();
  const [whsFlightFormat, setWhsFlightFormat] = useState<WhsFlightFormat | null>(null);
  const [whsPreview, setWhsPreview] = useState<WhsRoster | null>(null);
  const [whsImportError, setWhsImportError] = useState("");
  const whsFileInput = useRef<HTMLInputElement | null>(null);
  const [roundCount, setRoundCount] = useState(1);
  const [rounds, setRounds] = useState<TournamentRound[]>([blankRound(1)]);
  const [scoringSystem, setScoringSystem] = useState<ScoringSystem>("system36");
  const [tournamentFormat, setTournamentFormat] = useState<TournamentFormat>("standard");
  const [system36AwardMode, setSystem36AwardMode] = useState<AwardMode>("gross-nett");
  const [handicapAwardMode, setHandicapAwardMode] = useState<AwardMode>("gross-nett");
  const awardMode = scoringSystem === "system36" ? system36AwardMode : handicapAwardMode;
  const setCurrentAwardMode = (mode: AwardMode) => scoringSystem === "system36" ? setSystem36AwardMode(mode) : setHandicapAwardMode(mode);
  const [system36NettTieBreakMethod, setSystem36NettTieBreakMethod] = useState<NettTieBreakMethod>("lower-handicap");
  const [handicapNettTieBreakMethod, setHandicapNettTieBreakMethod] = useState<NettTieBreakMethod>("countback");
  const nettTieBreakMethod = scoringSystem === "system36" ? system36NettTieBreakMethod : handicapNettTieBreakMethod;
  const [overallAwards, setOverallAwards] = useState(true);
  const [additionalNettAwards, setAdditionalNettAwards] = useState(0);
  const [flights, setFlights] = useState(2);
  const [flightLimits, setFlightLimits] = useState<number[]>([12]);
  const [expandedFlights, setExpandedFlights] = useState<Record<string, boolean>>({});
  const [tournamentScores, setTournamentScores] = useState<Record<number, Player[]>>({});
  const [pairingGroups, setPairingGroups] = useState<Record<number, string[]>>({});
  const [novelties, setNovelties] = useState<NoveltyEntry[]>([]);
  const [jackpot, setJackpot] = useState<JackpotSettings>(defaultJackpotSettings);
  const [showJackpotRevealConfirm, setShowJackpotRevealConfirm] = useState(false);
  const [manualJackpotInfoOpen, setManualJackpotInfoOpen] = useState(false);
  const [storageReady, setStorageReady] = useState(false);
  const [lastSave, setLastSave] = useState<{ tournament: SavedTournament; status: "saved" | "failed" } | null>(null);
  const [showResetDialog, setShowResetDialog] = useState(false);
  const [showLoadDataDialog, setShowLoadDataDialog] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [showAdminDialog, setShowAdminDialog] = useState(false);
  const [adminPassword, setAdminPassword] = useState("");
  const [adminError, setAdminError] = useState("");
  const [adminAuthenticating, setAdminAuthenticating] = useState(false);
  const [showReplaceDataDialog, setShowReplaceDataDialog] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [fixtureLoadError, setFixtureLoadError] = useState("");
  const [fixtureLoadNotice, setFixtureLoadNotice] = useState("");
  const [psgcSourceNoteDismissed, setPsgcSourceNoteDismissed] = useState(false);
  const [selectedDataset, setSelectedDataset] = useState<HistoricalDataset | null>(null);
  const [pendingSnapshot, setPendingSnapshot] = useState<TournamentSnapshot | null>(null);
  const [snapshotLoadError, setSnapshotLoadError] = useState("");
  const [restoredCourseData, setRestoredCourseData] = useState<ScoringCourse[]>([]);
  const [scoreEntryRevision, setScoreEntryRevision] = useState(0);
  const [isExporting, setIsExporting] = useState(false);
  const [isSavingPdf, setIsSavingPdf] = useState(false);
  const [exportError, setExportError] = useState("");
  const [exportTimestamp, setExportTimestamp] = useState("");
  const restoreTimerRef = useRef<number | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const mobileMenuButton = useRef<HTMLButtonElement>(null);
  const restoreHandledRef = useRef(false);
  const exportSheetRef = useRef<HTMLDivElement | null>(null);
  const courseById = useMemo(() => new Map([...courses, ...restoredCourseData].map((course) => [course.id, course])), [courses, restoredCourseData]);
  const expireAdmin = useCallback(() => {
    setIsAdmin(false); setShowLoadDataDialog(false); setShowReplaceDataDialog(false); setPendingSnapshot(null);
  }, []);

  const updateTournamentScores = useCallback((scores: Record<number, Player[]>) => {
    setTournamentScores(scores);
    setNovelties((current) => {
      if (!current.length) return current;
      const rosterIds = new Set(Object.values(scores).flat().map((player) => player.id));
      const retained = current.filter((novelty) => !novelty.playerId || rosterIds.has(novelty.playerId));
      return retained.length === current.length ? current : retained;
    });
    setRounds((current) => current.some((round) => scores[round.id] && scores[round.id].length !== round.players)
      ? synchronizeRoundPlayerCounts(current, scores) : current);
  }, []);
  const updateRound = (id: number, patch: Partial<TournamentRound>) => {
    setRounds((current) => current.map((round) => round.id === id ? { ...round, ...patch } : round));
    if (patch.courseId !== undefined || patch.players !== undefined) setTournamentScores((current) => {
      if (patch.courseId !== undefined && patch.players === undefined && current[id]?.every((player) => player.scores.every((score) => score === null))) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
  };
  const changeRoundCount = (count: number) => {
    setRoundCount(count);
    setRounds((current) => Array.from({ length: count }, (_, index) => current[index] ?? blankRound(index + 1)));
    setTournamentScores((current) => Object.fromEntries(Object.entries(current).filter(([id]) => Number(id) <= count)));
  };
  const canScore = name.trim().length > 0 && rounds.length === roundCount && rounds.every((round) => typeof round.players === "number" && round.players > 0 && round.courseId !== null && courseById.get(round.courseId)?.pars);
  const winnerResult = useMemo(() => calculateTournamentWinners(rounds.map((round) => ({ id: round.id, pars: courseById.get(round.courseId ?? -1)?.pars ?? [], players: tournamentScores[round.id] ?? [] })), flights, flightLimits, { scoringSystem, tournamentFormat, whsFlightFormat: whsFlightFormat ?? undefined, whsFlights, nettTieBreakMethod, awardMode, overallAwards, additionalNettAwards }), [courseById, flightLimits, flights, rounds, scoringSystem, tournamentFormat, whsFlightFormat, whsFlights, nettTieBreakMethod, awardMode, overallAwards, additionalNettAwards, tournamentScores]);
  const hcpValues = winnerResult.eligible.map((player) => scoringSystem === "handicap" ? player.handicap ?? 0 : player.averageHcp36);
  const hcpRange = hcpValues.length ? `${Math.min(...hcpValues).toFixed(1)}–${Math.max(...hcpValues).toFixed(1)}` : "—";
  const flightRange = (index: number) => flights === 0 ? "" : index === 0
    ? `HCP ≤ ${flightLimits[0]}`
    : index === flights - 1
      ? `HCP > ${flightLimits[index - 1]}`
      : `HCP ${flightLimits[index - 1]}–${flightLimits[index]}`;
  const hasTournamentData = name.trim().length > 0 || rounds.some((round) => round.courseId !== null || round.players !== null) || Object.keys(tournamentScores).length > 0;
  const hasMeaningfulTournament = name.trim().length > 0 || rounds.some((round) => round.courseId !== null) || Object.values(tournamentScores).some((players) => players.some((player) => player.name.trim().length > 0 || player.scores.some((score) => score !== null)));
  const psgcMode = scoringSystem === "handicap" && tournamentFormat === "psgc";
  const whsMode = scoringSystem === "handicap" && tournamentFormat === "whs";
  const whsNumericalFlights = whsFlightFormat === "A-C" ? ["A", "B", "C"] : ["A", "B", "C", "D"];
  const whsHasSuperSenior = whsMode && Object.values(tournamentScores).some((players) => players.some((player) => player.awardCategory === "SS"));
  const splitNineMode = scoringSystem === "handicap" && tournamentFormat === "split9";
  const nettOnlyAwards = !splitNineMode && awardMode === "nett-only";
  const jackpotRound = rounds[0];
  const jackpotCourseId = jackpotRound?.courseId ?? null;
  const jackpotRoundId = jackpotRound?.id ?? null;
  const jackpotPars = useMemo(() => jackpotCourseId === null ? [] : courseById.get(jackpotCourseId)?.pars ?? [], [courseById, jackpotCourseId]);
  const jackpotPlayers = useMemo(() => jackpotRoundId === null ? [] : tournamentScores[jackpotRoundId] ?? [], [jackpotRoundId, tournamentScores]);
  const manualJackpotResults = useMemo(() => jackpot.enabled && jackpot.mode === "manual" ? calculateManualJackpotResultPair(jackpotPlayers) : { front: [], back: [] }, [jackpot.enabled, jackpot.mode, jackpotPlayers]);
  const jackpotFrontResults = useMemo(() => !jackpot.enabled ? [] : jackpot.mode === "manual" ? manualJackpotResults.front : calculateJackpotResults(jackpotPlayers, jackpotPars, jackpot.blindHoles, "front"), [jackpot.enabled, jackpot.mode, jackpot.blindHoles, jackpotPars, jackpotPlayers, manualJackpotResults.front]);
  const jackpotBackResults = useMemo(() => !jackpot.enabled ? [] : jackpot.mode === "manual" ? manualJackpotResults.back : calculateJackpotResults(jackpotPlayers, jackpotPars, jackpot.blindHoles, "back"), [jackpot.enabled, jackpot.mode, jackpot.blindHoles, jackpotPars, jackpotPlayers, manualJackpotResults.back]);  const jackpotModeLabel = jackpot.mode === "manual" ? "Manual Jackpot · Blind Hole" : "Blind Hole Jackpot";
  const jackpotChampionText = (results: JackpotResult[]) => {
    const leaders = results.filter((entry) => entry.rank === 1);
    return leaders.length === 0 ? "No eligible player" : leaders.length === 1 ? leaders[0].name || "Unnamed player" : `Tied — ${leaders.map((entry) => entry.name || "Unnamed player").join(" · ")}`;
  };
  const noveltyPlayers = useMemo(() => Array.from(new Map(Object.values(tournamentScores).flat().map((player) => [player.id, player] as const)).values()).sort((left, right) => (left.name || "Unnamed player").localeCompare(right.name || "Unnamed player")), [tournamentScores]);
  const noveltyPlayerNames = useMemo(() => new Map(noveltyPlayers.map((player) => [player.id, player.name.trim() || "Unnamed player"])), [noveltyPlayers]);
  const completedNovelties = novelties.filter((novelty) => novelty.playerId && novelty.distance.trim() && noveltyPlayerNames.has(novelty.playerId));
  const standaloneNettAwards = !psgcMode && !whsMode && !splitNineMode && flights === 0 && additionalNettAwards > 0 && (awardMode === "gross-nett" || !overallAwards);
  const explicitFlightKeys = psgcMode ? ["A", "B", "C", "SS"] : whsMode ? whsFlights?.map(flight=>flight.name) ?? [...whsNumericalFlights, ...(whsHasSuperSenior ? ["SS"] : [])] : null;
  const seniorFlightName = whsMode && whsFlights ? whsFlights.find(flight=>flight.id==="SS")?.name : "SS";
  const displayedFlightName = (flight: string) => flight === seniorFlightName && flight === "SS" ? "Super Senior" : "Flight " + flight;
  const flightAwardSections: Array<[string, string[]]> = (explicitFlightKeys ?? Array.from({length: flights}, (_,i)=>String.fromCharCode(65+i)))
    .map(flight=>[displayedFlightName(flight),flight===seniorFlightName
      ? ["BN 1 "+flight,"BN 2 "+flight,"BN 3 "+flight]
      : nettOnlyAwards ? ["BN 1 "+flight,"BN 2 "+flight,"BN 3 "+flight] : ["BG"+flight,"BN 1 "+flight,"BN 2 "+flight]]);
  const awardSections: Array<[string, string[]]> = [...(overallAwards || psgcMode ? [["Overall", nettOnlyAwards ? ["BN 1", "BN 2", "BN 3"] : ["BGO", "BNO"]] as [string, string[]]] : []), ...(standaloneNettAwards ? [["Best Nett", Array.from({ length: additionalNettAwards }, (_, index) => `BN ${index + 1}`)] as [string, string[]]] : []), ...flightAwardSections];
  const displayedFlightKeys = explicitFlightKeys ?? Array.from({ length: flights }, (_, index) => String.fromCharCode(65 + index));
  const roundSummary = rounds.map((round, index) => `Round ${index + 1} — ${courseById.get(round.courseId ?? -1)?.name ?? "Course not selected"}`);
  const splitNineLeaderboards = useMemo(() => ({
    appFront: splitNineLeaderboardRows(winnerResult.splitNine, "front", "app"),
    appBack: splitNineLeaderboardRows(winnerResult.splitNine, "back", "app"),
    exportFront: splitNineLeaderboardRows(winnerResult.splitNine, "front", "export"),
    exportBack: splitNineLeaderboardRows(winnerResult.splitNine, "back", "export"),
  }), [winnerResult.splitNine]);

  useEffect(() => { const timeout = window.setTimeout(() => setShowWelcome(false), 2500); return () => window.clearTimeout(timeout); }, []);

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/admin/session", { cache: "no-store" }).then(async (response) => response.ok ? response.json() as Promise<{ admin?: boolean }> : { admin: false }).then((session) => {
      if (!cancelled) setIsAdmin(session.admin === true);
    }).catch(() => { if (!cancelled) setIsAdmin(false); });
    return () => { cancelled = true; };
  }, []);

  const restoreTournament = useCallback((saved: SavedTournament, dismissedPsgcSourceNote = false) => {
    const availableCourses = new Map([...courses, ...(saved.courseData ?? [])].map((course) => [course.id, course]));
    setRestoredCourseData(saved.courseData ?? []);
    const restoredRounds = saved.rounds.map((round) => ({ ...round, courseId: round.courseId !== null && availableCourses.has(round.courseId) ? round.courseId : null }));
    setStep(saved.step);
    setName(saved.name);
    setPlayDate(saved.playDate ?? "");
    setSourceCourse(saved.sourceCourse ?? "");
    setWhsFlightFormat(saved.whsFlightFormat ?? null); setWhsFlights(saved.whsFlights);
    setRoundCount(saved.roundCount);
    setRounds(synchronizeRoundPlayerCounts(restoredRounds, saved.tournamentScores));
    setTournamentScores(saved.tournamentScores);
    setPairingGroups(saved.pairingGroups ?? {});
    setNovelties(saved.novelties ?? []);
    setJackpot(saved.jackpot ?? defaultJackpotSettings());
    setOverallAwards(saved.overallAwards ?? true); setAdditionalNettAwards(saved.additionalNettAwards ?? 0); setFlights(saved.flights);
    setFlightLimits(saved.flightLimits);
    setScoringSystem(saved.scoringSystem ?? "system36");
    setTournamentFormat(saved.tournamentFormat ?? "standard");
    setSystem36AwardMode(saved.system36AwardMode ?? "gross-nett"); setHandicapAwardMode(saved.handicapAwardMode ?? "gross-nett");
    setSystem36NettTieBreakMethod(saved.system36NettTieBreakMethod ?? "lower-handicap"); setHandicapNettTieBreakMethod(saved.handicapNettTieBreakMethod ?? (saved.scoringSystem === "handicap" ? saved.nettTieBreakMethod ?? defaultNettTieBreakMethod("handicap", saved.tournamentFormat ?? "standard") : defaultNettTieBreakMethod("handicap", saved.tournamentFormat ?? "standard")));
    setFixtureLoadNotice(saved.name === PSGC_FIXTURE_NAME && saved.tournamentFormat === "psgc" && !dismissedPsgcSourceNote ? PSGC_SOURCE_NOTE : "");

    setExpandedFlights({});
    setScoreEntryRevision((value) => value + 1);
  }, [courses]);

  useEffect(() => {
    restoreTimerRef.current = window.setTimeout(() => {
      if (restoreHandledRef.current) return;
      restoreHandledRef.current = true;
      const saved = parseSavedTournament(window.localStorage.getItem(TOURNAMENT_STORAGE_KEY));
      const dismissedPsgcSourceNote = window.localStorage.getItem(PSGC_SOURCE_NOTE_DISMISSED_KEY) === "dismissed";
      setPsgcSourceNoteDismissed(dismissedPsgcSourceNote);
      if (saved) restoreTournament(saved, dismissedPsgcSourceNote);
      setStorageReady(true);
    }, 0);
    return () => { if (restoreTimerRef.current !== null) window.clearTimeout(restoreTimerRef.current); };
  }, [restoreTournament]);

  const currentTournament = useMemo<SavedTournament>(() => ({
    version: 1, step, name, playDate, sourceCourse,
    ...(whsFlightFormat ? { whsFlightFormat } : {}),
    ...(whsFlights ? {whsFlights} : {}),
    roundCount, rounds,
    courseData: Array.from(new Set(rounds.map((round) => round.courseId))).flatMap((id) => {
      const course = courseById.get(id ?? -1);
      return course ? [course] : [];
    }),
    tournamentScores, pairingGroups, flights, flightLimits, overallAwards, additionalNettAwards,
    scoringSystem, tournamentFormat, awardMode, system36AwardMode, handicapAwardMode,
    nettTieBreakMethod, system36NettTieBreakMethod, handicapNettTieBreakMethod, novelties, jackpot,
  }), [flightLimits, flights, overallAwards, additionalNettAwards, name, playDate, sourceCourse, whsFlightFormat, whsFlights, roundCount, rounds, scoringSystem, step, tournamentFormat, awardMode, system36AwardMode, handicapAwardMode, nettTieBreakMethod, system36NettTieBreakMethod, handicapNettTieBreakMethod, tournamentScores, pairingGroups, novelties, jackpot, courseById]);

  const saveStatus = !hasTournamentData ? "saved" : lastSave?.tournament === currentTournament ? lastSave.status : "saving";
  const saveTournament = useCallback(() => {
    try {
      window.localStorage.setItem(TOURNAMENT_STORAGE_KEY, serializeTournament(currentTournament));
      setLastSave({ tournament: currentTournament, status: "saved" });
    } catch {
      setLastSave({ tournament: currentTournament, status: "failed" });
    }
  }, [currentTournament]);

  useEffect(() => {
    if (!storageReady || !hasTournamentData) return;
    const timeout = window.setTimeout(saveTournament, 300);
    const saveWhenHidden = () => { if (document.visibilityState === "hidden") saveTournament(); };
    window.addEventListener("pagehide", saveTournament);
    document.addEventListener("visibilitychange", saveWhenHidden);
    return () => {
      window.clearTimeout(timeout);
      window.removeEventListener("pagehide", saveTournament);
      document.removeEventListener("visibilitychange", saveWhenHidden);
    };
  }, [hasTournamentData, saveTournament, storageReady]);

  const startNewTournament = () => {
    if (resetting) return;
    setResetting(true);
    restoreHandledRef.current = true;
    if (restoreTimerRef.current !== null) window.clearTimeout(restoreTimerRef.current);
    try { window.localStorage.removeItem(TOURNAMENT_STORAGE_KEY); } catch { /* The in-memory reset still succeeds. */ }
    setStep(1);
    setName("");
    setPlayDate("");
    setSourceCourse("");
    setWhsFlightFormat(null); setWhsFlights(undefined);
    setRoundCount(1);
    setRounds([blankRound(1)]);
    setTournamentScores({});
    setRestoredCourseData([]);
    setPairingGroups({});
    setNovelties([]);
    setJackpot(defaultJackpotSettings());
    setScoringSystem("system36");
    setTournamentFormat("standard");
    setSystem36AwardMode("gross-nett"); setHandicapAwardMode("gross-nett");
    setOverallAwards(true); setAdditionalNettAwards(0); setFlights(2);
    setFlightLimits([12]);
    setExpandedFlights({});
    setShowResetDialog(false);
    setResetting(false);
  };
  const matchingWhsCourse = whsPreview ? courses.find((course) => course.pars && course.name.trim().toLocaleLowerCase() === whsPreview.course.trim().toLocaleLowerCase()) : undefined;
  const whsDecision = whsPreview ? whsImportDecision(whsPreview, { name, playDate, sourceCourse, flightFormat: whsFlightFormat ?? undefined, flights:whsFlights, players: tournamentScores[1] ?? [], meaningful: hasMeaningfulTournament }) : null;
  const sameWhsRoster = whsDecision === "same";
  const whsImportBlocked = whsDecision === "blocked";
  const chooseWhsRoster = async (file: File | undefined) => {
    if (!file) return;
    setWhsImportError(""); setWhsPreview(null);
    try {
      if (!file.name.toLocaleLowerCase().endsWith(".json") || file.size > 250_000) throw new Error("Choose a WHS Golf .json roster under 250 KB.");
      setWhsPreview(parseWhsRoster(await file.text()));
    } catch (error) { setWhsImportError(error instanceof Error ? error.message : "The WHS roster could not be read."); }
    if (whsFileInput.current) whsFileInput.current.value = "";
  };
  const importWhsRoster = () => {
    if (!whsPreview || whsImportBlocked) return;
    if (sameWhsRoster) { setWhsPreview(null); return; }
    setRestoredCourseData([]);
    const imported = rosterPlayers(whsPreview);
    setName(whsPreview.tournamentName); setPlayDate(whsPreview.playDate); setSourceCourse(whsPreview.course); setWhsFlightFormat(whsPreview.flightFormat); setWhsFlights(whsPreview.flights);
    setRoundCount(1); setRounds([{ id: 1, courseId: matchingWhsCourse?.id ?? null, players: imported.length }]);
    setTournamentScores({ 1: imported }); setScoringSystem("handicap"); setTournamentFormat("whs"); setPairingGroups({});
    setFlights(0); setFlightLimits([]); setNovelties([]); setJackpot(defaultJackpotSettings());
    setStep(1); setWhsPreview(null); setScoreEntryRevision((current) => current + 1);
  };
  const beginFixtureLoad = () => {
    setRestoredCourseData([]);
    restoreHandledRef.current = true;
    if (restoreTimerRef.current !== null) window.clearTimeout(restoreTimerRef.current);
    setStorageReady(true);
  };
  const finishFixtureLoad = () => {
    setPlayDate(""); setSourceCourse("");
    setWhsFlightFormat(null); setWhsFlights(undefined);
    setScoreEntryRevision((current) => current + 1);
    setShowLoadDataDialog(false);
    setShowReplaceDataDialog(false);
    setSelectedDataset(null);
    setStep(2);
  };
  const loadKbpJngTestData = () => {
    beginFixtureLoad();
    const fixture = loadKbpJngTestFixture(courses);
    if (!fixture) { setFixtureLoadError("Historical data could not be matched to the local course catalog."); return; }
    setName(fixture.name); setRoundCount(fixture.rounds.length); setRounds(fixture.rounds); setTournamentScores(fixture.scores); setNovelties([]); setJackpot(defaultJackpotSettings()); setPairingGroups({});
    setScoringSystem("system36"); setTournamentFormat("standard"); setSystem36AwardMode("gross-nett"); setHandicapAwardMode("gross-nett"); setSystem36NettTieBreakMethod("lower-handicap"); setHandicapNettTieBreakMethod("countback"); setOverallAwards(true); setAdditionalNettAwards(0); setFlights(2); setFlightLimits([12]); setExpandedFlights({});
    setFixtureLoadError(""); setFixtureLoadNotice(""); finishFixtureLoad();
  };
  const loadPsgcRancamayaData = () => {
    beginFixtureLoad();
    const fixture = loadPsgcRancamayaFixture(courses);
    if (!fixture) { setFixtureLoadError("Rancamaya could not be matched to a valid local course with complete PAR data."); return; }
    setName(fixture.name); setRoundCount(1); setRounds(fixture.rounds); setTournamentScores(fixture.scores); setNovelties([]); setJackpot(defaultJackpotSettings()); setPairingGroups({});
    setScoringSystem("handicap"); setTournamentFormat("psgc"); setSystem36AwardMode("gross-nett"); setHandicapAwardMode("gross-nett"); setHandicapNettTieBreakMethod("lower-handicap"); setAdditionalNettAwards(0); setFlights(3); setFlightLimits([14, 19]); setExpandedFlights({});
    try { window.localStorage.removeItem(PSGC_SOURCE_NOTE_DISMISSED_KEY); } catch { /* The note still appears for this session. */ }
    setPsgcSourceNoteDismissed(false);
    setFixtureLoadError(""); setFixtureLoadNotice(fixture.dataNotice); finishFixtureLoad();
  };
  const loadGobarHendraSplitNineData = () => {
    beginFixtureLoad();
    const fixture = loadGobarHendraSplitNineFixture(courses);
    if (!fixture) { setFixtureLoadError("The Manor demo data could not be matched to a valid local course with complete PAR data."); return; }
    setName(fixture.name); setRoundCount(1); setRounds(fixture.rounds); setTournamentScores(fixture.scores); setNovelties([]); setJackpot(defaultJackpotSettings()); setPairingGroups({});
    setScoringSystem(fixture.scoringSystem); setTournamentFormat(fixture.tournamentFormat); setSystem36AwardMode("gross-nett"); setHandicapAwardMode("gross-nett"); setHandicapNettTieBreakMethod("countback"); setOverallAwards(true); setAdditionalNettAwards(0); setFlights(2); setFlightLimits([12]); setExpandedFlights({});
    setFixtureLoadError(""); setFixtureLoadNotice(""); finishFixtureLoad();
  };
  const loadSelectedDataset = () => {
    if (!isAdmin) { setShowReplaceDataDialog(false); return; }
    if (pendingSnapshot) { void loadSavedSnapshot(pendingSnapshot.id); return; }
    if (selectedDataset === "psgc-rancamaya") loadPsgcRancamayaData();
    else if (selectedDataset === "gobar-hendra-split9") loadGobarHendraSplitNineData();
    else loadKbpJngTestData();
  };
  const requestHistoricalDataLoad = (dataset: HistoricalDataset) => {
    if (!isAdmin) return;
    setPendingSnapshot(null);
    setSelectedDataset(dataset);
    if (hasMeaningfulTournament) { setShowLoadDataDialog(false); setShowReplaceDataDialog(true); return; }
    if (dataset === "psgc-rancamaya") loadPsgcRancamayaData();
    else if (dataset === "gobar-hendra-split9") loadGobarHendraSplitNineData();
    else loadKbpJngTestData();
  };
  const loadSavedSnapshot = async (id: string) => {
    if (!isAdmin) return;
    setSnapshotLoadError("");
    try {
      const response = await fetch("/api/admin/session", { cache: "no-store" });
      const session = await response.json();
      if (!response.ok || session.admin !== true) { expireAdmin(); return; }
      const snapshot = readTournamentSnapshots(window.localStorage).find((item) => item.id === id);
      if (!snapshot) throw new Error("The saved tournament no longer exists.");
      restoreHandledRef.current = true;
      if (restoreTimerRef.current !== null) window.clearTimeout(restoreTimerRef.current);
      restoreTournament(snapshot.state);
      setStorageReady(true);
      setShowLoadDataDialog(false); setShowReplaceDataDialog(false);
      setPendingSnapshot(null); setSelectedDataset(null);
    } catch (error) {
      setSnapshotLoadError(error instanceof Error ? error.message : "The saved tournament could not be loaded.");
    }
  };
  const requestSnapshotLoad = (snapshot: TournamentSnapshot) => {
    if (!isAdmin) return;
    setSnapshotLoadError(""); setPendingSnapshot(snapshot); setSelectedDataset(null);
    if (hasMeaningfulTournament) {
      setShowLoadDataDialog(false); setShowReplaceDataDialog(true);
    } else void loadSavedSnapshot(snapshot.id);
  };
  const unlockAdmin = async () => {
    if (adminAuthenticating) return;
    setAdminAuthenticating(true);
    setAdminError("");
    try {
      const response = await fetch("/api/admin/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: adminPassword }) });
      const session: { admin?: boolean } = await response.json().catch(() => ({}));
      if (!response.ok || session.admin !== true) { setAdminError("Admin Mode could not be unlocked."); return; }
      setIsAdmin(true);
      setAdminPassword("");
      setShowAdminDialog(false);
    } catch { setAdminError("Admin Mode could not be unlocked."); } finally { setAdminAuthenticating(false); }
  };
  const lockAdmin = async () => {
    try { await fetch("/api/admin/session", { method: "DELETE" }); } finally {
      setIsAdmin(false);
      setShowLoadDataDialog(false);
      setShowReplaceDataDialog(false);
      setSelectedDataset(null);
      setPendingSnapshot(null);
    }
  };
  const download = (url: string, filename: string) => {
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  const exportResultsCsv = () => {
    const blob = new Blob([tournamentResultsCsv(winnerResult, rounds.length, scoringSystem)], { type: "text/csv;charset=utf-8" });
    download(URL.createObjectURL(blob), exportFilename(name, "csv"));
  };
  const addNovelty = () => setNovelties((current) => [...current, blankNovelty(`novelty-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)]);
  const updateNovelty = (id: string, patch: Partial<NoveltyEntry>) => setNovelties((current) => current.map((novelty) => novelty.id === id ? { ...novelty, ...patch } : novelty));
  const removeNovelty = (id: string) => setNovelties((current) => current.filter((novelty) => novelty.id !== id));
  const updateJackpotBlindHole = (section: "front" | "back", index: number, raw: string) => {
    const hole = Number(raw); if (!Number.isInteger(hole) || (section === "front" ? hole < 1 || hole > 9 : hole < 10 || hole > 18)) return;
    setJackpot((current) => { if (current.locked || current.blindHoles.includes(hole)) return current; const sectionHoles = current.blindHoles.filter((item) => section === "front" ? item <= 9 : item >= 10); const other = current.blindHoles.filter((item) => section === "front" ? item >= 10 : item <= 9); sectionHoles[index] = hole; return { ...current, blindHoles: normalizeBlindHoles([...other, ...sectionHoles]) }; });
  };
  const setJackpotEnabled = (enabled: boolean) => setJackpot((current) => ({ ...current, enabled }));
  const setJackpotMode = (mode: JackpotMode) => setJackpot((current) => ({ ...current, mode }));
  const lockBlindHoles = () => setJackpot((current) => isValidBlindHoles(current.blindHoles) ? { ...current, locked: true, revealed: false } : current);
  const saveWinnersImage = async () => {
    if (!exportSheetRef.current || isExporting) return;
    setIsExporting(true);
    setExportError("");
    setExportTimestamp(new Date().toLocaleString());
    try {
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve())));
      const { toPng } = await import("html-to-image");
      const dataUrl = await toPng(exportSheetRef.current, { backgroundColor: "#ffffff", cacheBust: true, pixelRatio: 1 });
      const link = document.createElement("a");
      link.href = dataUrl;
      link.download = exportFilename(name, "png");
      link.click();
    } catch {
      setExportError("Could not create the Winners image. Please try again.");
    } finally { setIsExporting(false); }
  };
  const saveWinnersPdf = async () => {
    if (isSavingPdf) return;
    setIsSavingPdf(true);
    setExportError("");
    try {
      const { createWinnersPdf } = await import("@/lib/winner-pdf");
      const pdf = createWinnersPdf({
        name, rounds: roundSummary, scoringSystem, tournamentFormat, awardSections, result: winnerResult,
        ...(jackpot.enabled ? { jackpot: {
          label: jackpotModeLabel,
          detail: jackpot.revealed ? `Blind holes: ${jackpot.blindHoles.map((hole) => "H" + hole).join(" · ")}` : jackpot.locked ? "4 Blind Holes Locked" : "Blind Hole setup pending lock",
          champions: [jackpotChampionText(jackpotFrontResults), jackpotChampionText(jackpotBackResults)] as [string, string],
          front: jackpotFrontResults, back: jackpotBackResults,
        } } : {}),
        novelties: completedNovelties.map((novelty) => noveltyText(novelty, noveltyPlayerNames.get(novelty.playerId)!)),
      });
      download(URL.createObjectURL(pdf.output("blob")), winnerPdfFilename(name));
    } catch {
      setExportError("Could not create the Winners PDF. Please try again.");
    } finally {
      setIsSavingPdf(false);
    }
  };

  return <main className="simple-tool">
    {showWelcome && <section className="welcome-splash" aria-label="EnkrypScore — Golf Scoring System"><div className="welcome-mark"><Image src="/golf-scoring-icon.png" alt="" width={116} height={116} priority /></div><strong>EnkrypScore</strong><span>Golf Scoring System</span><small>Designed &amp; Built by Fikri · AI-assisted</small></section>}<header className="simple-header" onKeyDown={(event) => {
      if (event.key === "Escape" && mobileMenuOpen) { setMobileMenuOpen(false); mobileMenuButton.current?.focus(); }
    }}><div className="simple-brand"><Image src="/golf-scoring-icon.png" alt="" width={38} height={38} priority /><span><strong>EnkrypScore</strong><small>Golf Scoring System</small></span></div><nav className="stepper" aria-label="Tournament progress">{([1, 2, 3] as Step[]).map((item) => (
      <span className={step === item ? "active" : step > item ? "done" : ""} aria-current={step === item ? "step" : undefined} key={item}>
        <b aria-hidden="true">{item}</b>
        <em className="step-label-desktop">{item === 1 ? "Tournament" : item === 2 ? "Score Entry" : "Winners"}</em>
        <em className="step-label-mobile">{item === 1 ? "Setup" : item === 2 ? "Scores" : "Winners"}</em>
      </span>
    ))}</nav><span className={`autosave-status ${saveStatus}`} role="status">{saveStatus === "saving" ? "Saving..." : saveStatus === "failed" ? "Save failed" : "✓ Saved"}</span><button className="mobile-header-menu secondary-button" ref={mobileMenuButton} type="button" aria-expanded={mobileMenuOpen} aria-controls="tournament-header-actions" onClick={() => setMobileMenuOpen((open) => !open)}>Menu</button><div className="header-actions" id="tournament-header-actions" data-open={mobileMenuOpen}>{isAdmin ? <><button className="load-data-button" type="button" onClick={() => { setMobileMenuOpen(false); setShowLoadDataDialog(true); }}>Load Data</button><SaveTournamentButton state={currentTournament} disabled={!hasMeaningfulTournament || !storageReady} onExpired={expireAdmin} /><button className="admin-mode-button" type="button" onClick={() => { setMobileMenuOpen(false); void lockAdmin(); }}>Lock Admin</button></> : <button className="admin-mode-button" type="button" onClick={() => { setMobileMenuOpen(false); setAdminError(""); setShowAdminDialog(true); }}>Admin</button>}<button className="new-tournament-button" type="button" onClick={() => { setMobileMenuOpen(false); setShowResetDialog(true); }}>New Tournament</button></div></header>
    <section className="simple-content">
      {snapshotLoadError && !showReplaceDataDialog && <p className="validation-error" role="alert">{snapshotLoadError}</p>}
      {step === 1 && <section className="setup-step"><div className="step-intro"><p>STEP 1</p><h1>Tournament setup</h1><span>Choose the tournament and its rounds. Course pars load automatically.</span></div>{fixtureLoadError && <p className="validation-error">{fixtureLoadError}</p>}
        <label className="wide-field">Tournament name<input value={name} onChange={(event) => setName(event.target.value)} placeholder="Enter tournament name" /></label>
        <div className="whs-import-action"><input ref={whsFileInput} type="file" accept=".json,application/json" hidden onChange={(event) => void chooseWhsRoster(event.target.files?.[0])} /><button className="secondary-button" type="button" onClick={() => whsFileInput.current?.click()}>Import WHS Play Setup</button><small>Load a WHS Golf roster before setting pairings or scores.</small>{playDate && <small>Play date: {playDate}</small>}{sourceCourse && <small>WHS course: {sourceCourse}</small>}{whsImportError && <span className="validation-error" role="alert">{whsImportError}</span>}</div><div className="setup-control-rows">
          <div className="setup-inline-fields setup-primary-fields">
          <div className="setup-scoring-field"><span>Scoring system</span><div className="scoring-system-toggle" role="group" aria-label="Scoring system"><button type="button" className={scoringSystem === "system36" ? "active" : ""} aria-pressed={scoringSystem === "system36"} disabled={whsMode} onClick={() => { setScoringSystem("system36"); setTournamentFormat("standard"); }}>System 36</button><button type="button" className={scoringSystem === "handicap" ? "active" : ""} aria-pressed={scoringSystem === "handicap"} onClick={() => setScoringSystem("handicap")}>Handicap</button></div>{scoringSystem === "handicap" && <small>Manual tournament / playing handicap</small>}</div>
          <label className="setup-round-count">Number of rounds?<select value={roundCount} onChange={(event) => changeRoundCount(Number(event.target.value))}>{[1,2,3,4,5].map((count) => <option key={count} value={count}>{count}</option>)}</select></label>
          {whsMode && <div className="setup-format"><span>Tournament format</span><strong>WHS Play Setup · {whsFlightFormat}</strong></div>}{scoringSystem === "handicap" && !whsMode && <label className="setup-format">Tournament format<select value={tournamentFormat} onChange={(event) => { const format = event.target.value as TournamentFormat; setTournamentFormat(format); if (format !== "split9") setHandicapNettTieBreakMethod(defaultNettTieBreakMethod("handicap", format)); }}><option value="standard">Standard</option><option value="split9">Split 9-Hole</option><option value="psgc">PSGC</option></select></label>}</div>
          <div className="setup-inline-fields setup-secondary-fields">{!splitNineMode && <div className="setup-scoring-field award-mode-field"><span>Award mode</span><div className="scoring-system-toggle" role="group" aria-label="Award mode"><button type="button" className={awardMode === "gross-nett" ? "active" : ""} aria-pressed={awardMode === "gross-nett"} onClick={() => setCurrentAwardMode("gross-nett")}>Gross + Nett</button><button type="button" className={awardMode === "nett-only" ? "active" : ""} aria-pressed={awardMode === "nett-only"} onClick={() => setCurrentAwardMode("nett-only")}>Nett Only</button></div></div>}{!splitNineMode && <div className="setup-scoring-field nett-tie-break-field"><span>Nett tie-break method</span><div className="scoring-system-toggle" role="group" aria-label="Nett tie-break method"><button type="button" className={nettTieBreakMethod === "lower-handicap" ? "active" : ""} aria-pressed={nettTieBreakMethod === "lower-handicap"} onClick={() => scoringSystem === "system36" ? setSystem36NettTieBreakMethod("lower-handicap") : setHandicapNettTieBreakMethod("lower-handicap")}>{scoringSystem === "system36" ? "Lower HCP36" : "Lower Handicap"}</button><button type="button" className={nettTieBreakMethod === "countback" ? "active" : ""} aria-pressed={nettTieBreakMethod === "countback"} onClick={() => scoringSystem === "system36" ? setSystem36NettTieBreakMethod("countback") : setHandicapNettTieBreakMethod("countback")}>Countback</button></div></div>}
          <div className="setup-scoring-field jackpot-toggle-field"><span>Jackpot / Blind Hole</span><div className="scoring-system-toggle" role="group" aria-label="Jackpot / Blind Hole"><button type="button" className={!jackpot.enabled ? "active" : ""} aria-pressed={!jackpot.enabled} onClick={() => setJackpotEnabled(false)}>No</button><button type="button" className={jackpot.enabled ? "active" : ""} aria-pressed={jackpot.enabled} onClick={() => setJackpotEnabled(true)}>Yes</button></div></div>
          </div>
        </div>
        {jackpot.enabled && <section className="jackpot-setup"><div className="jackpot-mode-control"><b>Jackpot mode</b><div className="jackpot-mode-row"><div className="scoring-system-toggle" role="group" aria-label="Jackpot mode"><button type="button" className={jackpot.mode === "blind-hole" ? "active" : ""} aria-pressed={jackpot.mode === "blind-hole"} onClick={() => setJackpotMode("blind-hole")}>Blind Hole</button><button type="button" className={jackpot.mode === "manual" ? "active" : ""} aria-pressed={jackpot.mode === "manual"} onClick={() => setJackpotMode("manual")}>Manual Jackpot</button></div><span className={`manual-jackpot-info${manualJackpotInfoOpen ? " open" : ""}`}><button type="button" aria-label="About Manual Jackpot" aria-expanded={manualJackpotInfoOpen} onClick={() => setManualJackpotInfoOpen((current) => !current)}>ⓘ</button><span role="tooltip">Manual Jackpot uses manually entered First Nine, Second Nine, Nett, Target 1–9, and Target 10–18 values. It does not calculate Jackpot results from H1–H18 scores.</span></span></div></div><div className="blind-hole-setup"><div><b>Blind Hole Setup</b><small>{jackpot.mode === "manual" ? "Choose and lock 2 Front and 2 Back mystery holes for this Manual Jackpot competition." : "Choose 2 Front and 2 Back holes. Blind-hole PAR is used only for Jackpot results."}</small></div>{jackpot.locked ? <p className="jackpot-locked">🔒 4 Blind Holes Locked</p> : <><div className="blind-hole-selects"><label>Front 1–9{[0, 1].map((index) => <select key={index} value={jackpot.blindHoles.filter((hole) => hole <= 9)[index] ?? ""} onChange={(event) => updateJackpotBlindHole("front", index, event.target.value)}><option value="">Select H{index + 1}</option>{Array.from({ length: 9 }, (_, value) => value + 1).map((hole) => <option key={hole} value={hole} disabled={jackpot.blindHoles.includes(hole) && jackpot.blindHoles.filter((item) => item <= 9)[index] !== hole}>H{hole}</option>)}</select>)}</label><label>Back 10–18{[0, 1].map((index) => <select key={index} value={jackpot.blindHoles.filter((hole) => hole >= 10)[index] ?? ""} onChange={(event) => updateJackpotBlindHole("back", index, event.target.value)}><option value="">Select H{index + 10}</option>{Array.from({ length: 9 }, (_, value) => value + 10).map((hole) => <option key={hole} value={hole} disabled={jackpot.blindHoles.includes(hole) && jackpot.blindHoles.filter((item) => item >= 10)[index] !== hole}>H{hole}</option>)}</select>)}</label></div><button className="secondary-button" type="button" disabled={!isValidBlindHoles(jackpot.blindHoles)} onClick={lockBlindHoles}>Lock Blind Holes</button></>}</div>{jackpot.mode === "manual" && <p className="manual-jackpot-setup-note">Manual Jackpot uses the same 4 locked mystery holes. Enter its operator-confirmed values in Score Entry; the selected blind holes remain hidden during play.</p>}</section>}
        <div className="round-setup-list">{rounds.map((round, index) => { const course = round.courseId === null ? undefined : courseById.get(round.courseId); return <article key={round.id} className="round-setup"><b>Round {index + 1}</b><label>Golf course<CourseCombobox roundId={round.id} courses={courses} selectedCourse={course} onSelect={(selected) => updateRound(round.id, { courseId: selected.id })} /></label><label>Number of players<input type="text" inputMode="numeric" value={tournamentScores[round.id]?.length ?? round.players ?? ""} placeholder="Enter number of players" readOnly={tournamentScores[round.id] !== undefined} title={tournamentScores[round.id] !== undefined ? "Managed from the Score Entry roster" : undefined} onChange={(event) => { if (event.target.value === "") { updateRound(round.id, { players: null }); return; } const value = Number(event.target.value); if (Number.isInteger(value) && value >= 1 && value <= 200) updateRound(round.id, { players: value }); }} /></label><span className={course ? (course.pars ? "par-ready" : "par-missing") : "par-empty"}>{course ? (course.pars ? `Par ${course.pars.reduce((total, par) => total + par, 0)} loaded automatically` : "Unavailable for scoring — missing or invalid PAR data") : "Select a course to load PAR"}</span></article>; })}</div>
        <div className="step-action"><button className="primary-button" disabled={!canScore} onClick={() => setStep(2)}>Continue to Score Entry →</button>{!canScore && <small>Choose valid courses with complete hole PAR data to continue.</small>}</div>
      </section>}
      {step === 2 && !rounds.length && <section className="setup-step"><p role="alert">No round is available for score entry.</p><button className="secondary-button" type="button" onClick={() => setStep(1)}>Edit tournament</button></section>}
      {step === 2 && rounds.length > 0 && <>{fixtureLoadNotice && !psgcSourceNoteDismissed && <div className="fixture-load-notice" role="status"><span>{fixtureLoadNotice}</span><button type="button" aria-label="Dismiss source note" title="Dismiss source note" onClick={() => { setPsgcSourceNoteDismissed(true); try { window.localStorage.setItem(PSGC_SOURCE_NOTE_DISMISSED_KEY, "dismissed"); } catch { /* Dismissal still applies for this session. */ } }}>×</button></div>}<ScoreEntry key={scoreEntryRevision} tournamentName={name} rounds={rounds} courses={courseById} savedScores={tournamentScores} pairingGroups={pairingGroups} onPairingGroupsChange={(roundId, codes) => { setPairingGroups((current) => ({ ...current, [roundId]: codes })); }} saveStatus={saveStatus} onRetrySave={saveTournament} smartScanEnabled={isAdmin} onAdminExpired={expireAdmin} scoringSystem={scoringSystem} tournamentFormat={tournamentFormat} jackpotEnabled={jackpot.enabled} jackpotMode={jackpot.mode} jackpotBlindHoles={jackpot.revealed ? jackpot.blindHoles : []} jackpotRevealed={jackpot.revealed} onScoresChange={updateTournamentScores} onHandicapChange={(playerId, handicap) => setTournamentScores((current) => Object.fromEntries(Object.entries(current).map(([round, players]) => [round, players.map((player) => player.id === playerId ? { ...player, handicap } : player)])))} onBack={() => setStep(1)} onContinue={(scores) => { updateTournamentScores(scores); setStep(3); }} /></>}
      {step === 3 && <section className="awards-step">
        <div className="awards-page-header"><div className="step-intro"><p>STEP 3</p><h1>Winners & awards</h1><span>Only players with a complete scorecard in every round are eligible for final awards.</span></div><div className="winner-export-actions"><button className="secondary-button" type="button" disabled={isExporting} onClick={saveWinnersImage}>{isExporting ? "Saving…" : "Save as Image"}</button><button className="secondary-button" type="button" disabled={isSavingPdf} onClick={saveWinnersPdf}>{isSavingPdf ? "Saving PDF…" : "Save as PDF"}</button><button className="secondary-button" type="button" onClick={exportResultsCsv}>Export Awards CSV</button></div></div>
        {exportError && <p className="validation-error">{exportError}</p>}
        {splitNineMode ? <section className="split-nine-results">
          <div className="split-nine-heading"><p>Dedicated Handicap competition</p><h2>Split 9-Hole Results</h2><span>Overall awards are assigned before the two nine-hole leaderboards. ½ Handicap is applied separately to each nine.</span></div>
          <section className="split-nine-overall"><h3>Overall</h3><div>{(winnerResult.splitNine?.overallAwards ?? []).map((award) => <article key={award.code}><b>{award.code}</b><span>{award.winner ? <><strong>{award.winner.name}</strong><small>{award.code === "BGO" ? "Gross" : "Nett"} {award.code === "BGO" ? award.winner.aggregateGross : award.winner.aggregateNett}</small></> : <strong>{award.tied ? "Tied — Manual Decision" : "No eligible player"}</strong>}</span></article>)}</div></section>
          <div className="split-nine-grid">
            <section><h3>1st Nine Champion</h3>{winnerResult.splitNine?.firstChampion ? <div className="split-nine-champion"><strong>{winnerResult.splitNine.firstChampion.name}</strong><span>Front Gross {winnerResult.splitNine.firstChampion.frontGross}</span><span>½ HCP {winnerResult.splitNine.firstChampion.halfHandicap}</span><b>1st Nine Nett {winnerResult.splitNine.firstChampion.frontNett}</b></div> : <p className="split-nine-tied">{winnerResult.splitNine?.firstTied?.length ? "Tied — Manual Decision" : "No eligible player"}</p>}<div className="split-nine-table-wrap"><table><thead><tr><th>Rank</th><th>Player</th><th>Gross</th><th>½ HCP</th><th>Nett</th><th>Award/Status</th></tr></thead><tbody>{splitNineLeaderboards.appFront.map((entry) => <tr key={entry.player.key}><td>{entry.rank}</td><td>{entry.player.name}</td><td>{entry.player.frontGross}</td><td>{entry.player.halfHandicap}</td><td>{entry.player.frontNett}</td><td>{entry.award && <strong className="split-nine-award-label">{entry.award}</strong>}{entry.notes.map((note) => <small className="split-nine-award-note" key={note}>{note}</small>)}</td></tr>)}</tbody></table></div></section>
            <section><h3>2nd Nine Champion</h3>{winnerResult.splitNine?.secondChampion ? <div className="split-nine-champion"><strong>{winnerResult.splitNine.secondChampion.name}</strong><span>Back Gross {winnerResult.splitNine.secondChampion.backGross}</span><span>½ HCP {winnerResult.splitNine.secondChampion.halfHandicap}</span><b>2nd Nine Nett {winnerResult.splitNine.secondChampion.backNett}</b></div> : <p className="split-nine-tied">{winnerResult.splitNine?.secondTied?.length ? "Tied — Manual Decision" : "No eligible player"}</p>}<div className="split-nine-table-wrap"><table><thead><tr><th>Rank</th><th>Player</th><th>Gross</th><th>½ HCP</th><th>Nett</th><th>Award/Status</th></tr></thead><tbody>{splitNineLeaderboards.appBack.map((entry) => <tr key={entry.player.key}><td>{entry.rank}</td><td>{entry.player.name}</td><td>{entry.player.backGross}</td><td>{entry.player.halfHandicap}</td><td>{entry.player.backNett}</td><td>{entry.award && <strong className="split-nine-award-label">{entry.award}</strong>}{entry.notes.map((note) => <small className="split-nine-award-note" key={note}>{note}</small>)}</td></tr>)}</tbody></table></div></section>
          </div>
        </section> : <>
        <div className="awards-overview">
          {psgcMode ? <section className="awards-panel award-setup-panel"><h2>PSGC Award Profile</h2><p>Explicit imported categories are used for Flight A, Flight B, Flight C, and Super Senior. Handicap boundaries do not reassign players.</p></section> : whsMode ? <section className="awards-panel award-setup-panel"><h2>WHS Flight Awards</h2><p>Assigned {whsFlightFormat} Flights{whsHasSuperSenior ? " and Super Senior" : ""}. Existing Gross/Nett and Nett Only award sequences apply to each Flight; Super Senior uses the existing three Nett awards.</p><label>Overall awards<select value={overallAwards ? "yes" : "no"} onChange={(event) => setOverallAwards(event.target.value === "yes")}><option value="yes">Yes</option><option value="no">No</option></select></label></section> : <section className="awards-panel award-setup-panel"><h2>Award Setup</h2><label>Overall awards<select value={overallAwards ? "yes" : "no"} onChange={(event) => setOverallAwards(event.target.value === "yes")}><option value="yes">Yes</option><option value="no">No</option></select></label><label>Number of flights<select value={flights} onChange={(event) => { const count = Number(event.target.value); setFlights(count); setFlightLimits((current) => Array.from({ length: Math.max(0, count - 1) }, (_, index) => current[index] ?? (index + 1) * 12)); }}>{[0, 1, 2, 3].map((count) => <option key={count} value={count}>{count}</option>)}</select></label><label>Additional Nett Awards<select value={additionalNettAwards} onChange={(event) => setAdditionalNettAwards(Number(event.target.value))}>{[0, 1, 2, 3].map((count) => <option key={count} value={count}>{count}</option>)}</select></label>{flightLimits.map((limit, index) => <label key={index}>Maximum Handicap — Flight {String.fromCharCode(65 + index)}<input type="text" inputMode="decimal" value={limit} onChange={(event) => { const value = Number(event.target.value); if (!Number.isNaN(value)) setFlightLimits((current) => current.map((item, itemIndex) => itemIndex === index ? value : item)); }} /></label>)}{flights > 0 && <p>{Array.from({ length: flights }, (_, index) => `Flight ${String.fromCharCode(65 + index)}: ${flightRange(index)}`).join(" · ")}</p>}</section>}
          <section className="awards-panel tournament-summary-panel"><h2>Tournament Summary</h2><dl><div><dt>Eligible</dt><dd>{winnerResult.eligible.length}</dd></div><div><dt>Not eligible</dt><dd>{winnerResult.notEligible}</dd></div><div><dt>{scoringSystem === "handicap" ? "Handicap" : "Tournament HCP"} range</dt><dd>{hcpRange}</dd></div>{displayedFlightKeys.map((flight) => <div key={flight}><dt>{displayedFlightName(flight)}</dt><dd>{winnerResult.flights[flight]?.length ?? 0}</dd></div>)}</dl></section>
        </div>        {winnerResult.validationError && <p className="validation-error">{winnerResult.validationError}</p>}
        <aside className="tie-break-rules"><b>Tie-break Rules</b><span><strong>Nett</strong> {nettTieBreakMethod === "lower-handicap" ? scoringSystem === "system36" ? "Lower HCP36 → CB9 → CB6 → CB3 → CB1" : "Lower Handicap → CB9 → CB6 → CB3 → CB1" : "CB9 → CB6 → CB3 → CB1"}</span>{!nettOnlyAwards && <span><strong>Gross</strong> CB9 → CB6 → CB3 → CB1</span>}<small>Applied only when the primary result is tied.</small></aside>
        <div className="flight-memberships">{displayedFlightKeys.map((flight, index) => { const members = winnerResult.flights[flight] ?? []; const expanded = expandedFlights[flight] ?? false; const descriptor = psgcMode ? "Explicit PSGC category" : whsMode ? "Assigned WHS Flight" : flightRange(index); return <section className="flight-membership" key={flight}><button type="button" onClick={() => setExpandedFlights((current) => ({ ...current, [flight]: !expanded }))}><span>{displayedFlightName(flight)} — {members.length} players <small>· {descriptor}</small></span><b>{expanded ? "Hide players" : "View players"}</b></button>{expanded && <ol>{members.map((player) => <li key={player.key}><span>{player.name}</span><small>{scoringSystem === "handicap" ? `HCP ${player.handicap ?? 0}` : `HCP ${player.averageHcp36.toFixed(1)}`}</small></li>)}</ol>}</section>; })}</div>        <section className="winner-results"><h2>Award Winners</h2><div className="award-grid">{awardSections.map(([title, codes]) => <article key={title || "tournament-nett"}>{title && <p>{title}</p>}{codes.map((code) => { const award = winnerResult.awards.find((item) => item.code === code); return <div className="award-result" key={code}><b>{code}</b>{award?.winner ? <span><strong>{award.winner.name}</strong><small>{awardMetric(award)} {awardMetric(award) === "Gross" ? award.winner.aggregateGross : award.winner.aggregateNett}</small><em>{(awardMetric(award) === "Gross" ? award.winner.roundGross : award.winner.roundNett).map((value, index) => `R${index + 1} ${value}`).join(" + ")}</em>{award.countbackStage && <em>Tie-break: {tieBreakStage(award)}{tieBreakOpponents(award) && <><br />vs {tieBreakOpponents(award)}</>}</em>}</span> : <span>{award?.tied ? "TIE — Manual Decision" : (title === "Overall" || title === "Best Nett") ? "No eligible player" : "No player in this flight"}</span>}</div>; })}</article>)}</div></section>
        </>}{jackpot.enabled && <section className="jackpot-results"><div className="jackpot-results-header"><div><p>Additional side competition</p><h2>Jackpot Results</h2><span>{jackpotRound ? "Round " + (rounds.findIndex((round) => round.id === jackpotRound.id) + 1) : ""}</span></div>{jackpot.mode === "manual" ? <div className="jackpot-mode-results-meta"><p className="jackpot-manual-badge">{jackpotModeLabel}</p>{jackpot.revealed ? <p className="jackpot-revealed-holes">Blind Holes: {jackpot.blindHoles.map((hole) => "H" + hole).join(" · ")}</p> : <button className="secondary-button" type="button" disabled={!jackpot.locked} onClick={() => setShowJackpotRevealConfirm(true)}>{jackpot.locked ? "Reveal Blind Holes" : "Blind Holes Not Locked"}</button>}</div> : jackpot.revealed ? <p className="jackpot-revealed-holes">Blind Holes: {jackpot.blindHoles.map((hole) => "H" + hole).join(" · ")}</p> : <button className="secondary-button" type="button" disabled={!jackpot.locked} onClick={() => setShowJackpotRevealConfirm(true)}>{jackpot.locked ? "Reveal Blind Holes" : "Blind Holes Not Locked"}</button>}</div><section className="jackpot-champions"><h3>Jackpot Winners / Champions</h3><div><article><span>Target 1–9 Winner</span><strong>{jackpotChampionText(jackpotFrontResults)}</strong></article><article><span>Target 10–18 Winner</span><strong>{jackpotChampionText(jackpotBackResults)}</strong></article></div></section><div className="jackpot-result-grid">{([["TARGET 1–9", jackpotFrontResults], ["TARGET 10–18", jackpotBackResults]] as const).map(([title, results]) => <section key={title}><h3>{title}</h3><div className="jackpot-table-wrap"><table><thead><tr><th>No</th><th>Player Name</th><th>Target</th><th>Final</th><th>Delta</th><th>Result</th></tr></thead><tbody>{results.map((entry, index) => <tr key={entry.playerId}><td>{entry.rank ?? index + 1}</td><td>{entry.name || "Unnamed player"}</td><td>{entry.target ?? "—"}</td><td>{entry.final ?? "—"}</td><td>{entry.result === "DIS" ? "DIS" : entry.delta ?? "—"}</td><td>{entry.result === "DIS" ? "DIS" : entry.excluded ? "Already won First Nine" : entry.result === "ELIGIBLE" ? entry.rank === 1 ? "Leading" : "Eligible" : "Incomplete"}</td></tr>)}</tbody></table></div></section>)}</div></section>}
        <section className="novelty-section"><div className="novelty-section-header"><h2>Novelties</h2><button className="secondary-button" type="button" onClick={addNovelty}>+ Add Novelty</button></div>{novelties.length ? <div className="novelty-editors">{novelties.map((novelty) => <div className="novelty-editor" key={novelty.id}><label>Type<select value={novelty.type} onChange={(event) => updateNovelty(novelty.id, { type: event.target.value as NoveltyType })}>{noveltyTypes.map((type) => <option key={type} value={type}>{type}</option>)}</select></label><label>Hole<select value={novelty.hole ?? ""} onChange={(event) => updateNovelty(novelty.id, { hole: event.target.value === "" ? null : Number(event.target.value) })}><option value="">—</option>{Array.from({ length: 18 }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1}</option>)}</select></label><label>Player<select value={novelty.playerId} onChange={(event) => updateNovelty(novelty.id, { playerId: event.target.value })}><option value="">Select player</option>{noveltyPlayers.map((player) => <option key={player.id} value={player.id}>{player.name.trim() || "Unnamed player"}</option>)}</select></label><label>Distance (m)<input type="text" inputMode="decimal" value={novelty.distance} placeholder="e.g. 1.8" onChange={(event) => { if (/^\d*(?:\.\d*)?$/.test(event.target.value)) updateNovelty(novelty.id, { distance: event.target.value }); }} /></label><button className="novelty-remove-button" type="button" aria-label={`Remove ${novelty.type} novelty`} onClick={() => removeNovelty(novelty.id)}>Remove</button></div>)}</div> : <p className="novelty-empty">No novelties entered.</p>}{completedNovelties.length > 0 && <div className="novelty-results">{completedNovelties.map((novelty) => <p key={novelty.id}>{noveltyText(novelty, noveltyPlayerNames.get(novelty.playerId)!)}</p>)}</div>}</section>        <button className="secondary-button awards-back-button" onClick={() => setStep(2)}>← Back to Score Entry</button>
      </section>}
    </section>
    <footer className="app-footer"><span>© 2026 EnkrypScore. All rights reserved.</span><span>Designed &amp; Built by Fikri · AI-assisted</span></footer>
    {whsPreview && <div className="reset-backdrop" role="presentation"><section className="reset-dialog whs-roster-dialog" role="dialog" aria-modal="true" aria-labelledby="whs-roster-title"><h2 id="whs-roster-title">Review WHS Play Setup roster</h2><p><strong>{whsPreview.tournamentName}</strong> · {whsPreview.playDate} · {whsPreview.course}</p><p>{whsPreview.players.length} players · {whsPreview.flightFormat} · {matchingWhsCourse ? "Course matched" : "Choose the course manually after import"}</p>{whsImportBlocked && <p className="validation-error">An existing tournament is open. Use New Tournament first to protect its roster and scores.</p>}{sameWhsRoster && <p>This roster is already imported. No duplicate players will be created.</p>}<div className="whs-roster-list"><table><thead><tr><th>Player</th><th>HC</th><th>Flight</th><th>Tee</th></tr></thead><tbody>{whsPreview.players.map((player) => <tr key={player.playerId}><td>{player.name}</td><td>{player.handicap}</td><td>{player.flight}</td><td>{player.tee ?? "—"}</td></tr>)}</tbody></table></div><p className="score-import-mode-note">Pairings and hole scores remain blank. WHS Flight awards use the assigned categories. Pairings remain separate.</p><div><button className="secondary-button" type="button" onClick={() => setWhsPreview(null)}>Cancel</button><button className="primary-button" type="button" disabled={whsImportBlocked} onClick={importWhsRoster}>{sameWhsRoster ? "Done" : "Import roster"}</button></div></section></div>}{showJackpotRevealConfirm && <div className="reset-backdrop" role="presentation"><section className="reset-dialog" role="dialog" aria-modal="true" aria-labelledby="reveal-jackpot-title"><h2 id="reveal-jackpot-title">Reveal Blind Holes?</h2><p>This will reveal the locked Jackpot holes on the Winners page. It does not change player scores or primary tournament results.</p><div><button className="secondary-button" type="button" onClick={() => setShowJackpotRevealConfirm(false)}>Cancel</button><button className="primary-button" type="button" onClick={() => { setJackpot((current) => ({ ...current, revealed: true })); setShowJackpotRevealConfirm(false); }}>Reveal Blind Holes</button></div></section></div>}
    {showResetDialog && <div className="reset-backdrop" role="presentation"><section className="reset-dialog" role="dialog" aria-modal="true" aria-labelledby="reset-title"><h2 id="reset-title">Start a new tournament?</h2><p>Your current tournament data, player names, scores, rounds, and winner settings will be cleared. This action cannot be undone.</p><div><button className="secondary-button" type="button" disabled={resetting} onClick={() => setShowResetDialog(false)}>Cancel</button><button className="reset-confirm-button" type="button" disabled={resetting} onClick={startNewTournament}>{resetting ? "Starting…" : "Start New Tournament"}</button></div></section></div>}
    {showAdminDialog && <div className="reset-backdrop" role="presentation"><form className="reset-dialog admin-dialog" role="dialog" aria-modal="true" aria-labelledby="admin-title" onSubmit={(event) => { event.preventDefault(); void unlockAdmin(); }}><h2 id="admin-title">Unlock Admin Mode</h2><p>Use the administrator password to access tournament administration and Smart Scan.</p><label>Password<input type="password" autoComplete="current-password" value={adminPassword} onChange={(event) => setAdminPassword(event.target.value)} autoFocus /></label>{adminError && <p className="validation-error">{adminError}</p>}<div><button className="secondary-button" type="button" disabled={adminAuthenticating} onClick={() => { setAdminPassword(""); setAdminError(""); setShowAdminDialog(false); }}>Cancel</button><button className="primary-button" type="submit" disabled={!adminPassword || adminAuthenticating}>{adminAuthenticating ? "Unlocking…" : "Unlock"}</button></div></form></div>}
    {showLoadDataDialog && isAdmin && <div className="reset-backdrop" role="presentation"><section className="load-data-dialog" role="dialog" aria-modal="true" aria-labelledby="load-data-title"><h2 id="load-data-title">Load Tournament Data</h2><SavedTournamentList onLoad={requestSnapshotLoad} onExpired={expireAdmin} /><h3 className="historical-data-heading">Demo / Historical Data</h3><article><h3>KBP &amp; JNG Historical Data</h3><p>Round 1: Parahyangan Golf Bandung <b>40 players</b></p><p>Round 2: Jatinangor National Golf &amp; Resort <b>29 players</b></p><button className="primary-button" type="button" onClick={() => requestHistoricalDataLoad("kbp-jng")}>Load</button></article><article><h3>PSGC — Gobar Rancamaya · 2 September 2026</h3><p>Rancamaya Golf Course <b>60 players</b></p><p>Handicap scoring · PSGC award profile</p><button className="primary-button" type="button" onClick={() => requestHistoricalDataLoad("psgc-rancamaya")}>Load</button></article><article><h3>GOBAR — Hendra Jaya 62th Anniversary</h3><p>The Manor Golf &amp; Estate <b>9 players</b></p><p>Handicap · Split 9-Hole Demo</p><button className="primary-button" type="button" onClick={() => requestHistoricalDataLoad("gobar-hendra-split9")}>Load</button></article><div><button className="secondary-button" type="button" onClick={() => setShowLoadDataDialog(false)}>Cancel</button></div></section></div>}
    {showReplaceDataDialog && isAdmin && <div className="reset-backdrop" role="presentation"><section className="reset-dialog" role="dialog" aria-modal="true" aria-labelledby="replace-data-title"><h2 id="replace-data-title">Replace current tournament?</h2><p>Loading this data will replace the current tournament, player names, scores, rounds, and winner settings.</p>{snapshotLoadError && <p role="alert" className="validation-error">{snapshotLoadError}</p>}<div><button className="secondary-button" type="button" onClick={() => setShowReplaceDataDialog(false)}>Cancel</button><button className="reset-confirm-button" type="button" onClick={loadSelectedDataset}>Replace &amp; Load</button></div></section></div>}
    <div className="winner-export-canvas" aria-hidden="true"><section className="winner-export-sheet" ref={exportSheetRef}><header><p>EnkrypScore</p><h1>{name || "Golf Tournament"}</h1><span>{rounds.length} {rounds.length === 1 ? "Round" : "Rounds"} · {roundSummary.join("  |  ")}</span></header>{!splitNineMode && <div className="winner-export-summary"><div><b>{winnerResult.eligible.length}</b><span>Eligible players</span></div><div><b>{winnerResult.notEligible}</b><span>Not eligible</span></div><div><b>{explicitFlightKeys ? explicitFlightKeys.length : flights}</b><span>{explicitFlightKeys ? "Award categories" : flights === 1 ? "Flight" : "Flights"}</span></div></div>}{!splitNineMode && <p className="winner-export-ranges">{explicitFlightKeys ? `${psgcMode ? "PSGC" : "WHS"} assigned categories: ${explicitFlightKeys.map(displayedFlightName).join(" · ")}` : Array.from({ length: flights }, (_, index) => `Flight ${String.fromCharCode(65 + index)}: ${flightRange(index)}`).join(" · ")}</p>}{splitNineMode ? <section className="split-nine-export"><h2>Split 9-Hole Results</h2><div className="split-nine-export-overall"><h3>Overall</h3><div>{(winnerResult.splitNine?.overallAwards ?? []).map((award) => <article key={award.code}><b>{award.code}</b><span>{award.winner?.name ?? (award.tied ? "Tied — Manual Decision" : "No eligible player")}</span>{award.winner && <small>{award.code === "BGO" ? "Gross" : "Nett"} {award.code === "BGO" ? award.winner.aggregateGross : award.winner.aggregateNett}</small>}</article>)}</div></div><div className="split-nine-export-grid"><section><h3>1st Nine Leaderboard</h3><table><thead><tr><th>Rank</th><th>Player Name</th><th>Gross</th><th>½ HCP</th><th>Nett</th><th>Award</th></tr></thead><tbody>{splitNineLeaderboards.exportFront.map((entry) => <tr className={entry.award === "Champion" ? "split-nine-export-winner" : entry.award ? "split-nine-export-runner-up" : ""} key={entry.player.key}><td><span className="split-nine-export-cell">{entry.rank}</span></td><td><span className="split-nine-export-cell split-nine-export-player"><strong>{entry.player.name}</strong></span></td><td><span className="split-nine-export-cell">{entry.player.frontGross}</span></td><td><span className="split-nine-export-cell">{entry.player.halfHandicap}</span></td><td><span className="split-nine-export-cell">{entry.player.frontNett}</span></td><td><span className="split-nine-export-cell">{entry.award ?? ""}</span></td></tr>)}</tbody></table></section><section><h3>2nd Nine Leaderboard</h3><table><thead><tr><th>Rank</th><th>Player Name</th><th>Gross</th><th>½ HCP</th><th>Nett</th><th>Award</th></tr></thead><tbody>{splitNineLeaderboards.exportBack.map((entry) => <tr className={entry.award === "Champion" ? "split-nine-export-winner" : entry.award ? "split-nine-export-runner-up" : ""} key={entry.player.key}><td><span className="split-nine-export-cell">{entry.rank}</span></td><td><span className="split-nine-export-cell split-nine-export-player"><strong>{entry.player.name}</strong></span></td><td><span className="split-nine-export-cell">{entry.player.backGross}</span></td><td><span className="split-nine-export-cell">{entry.player.halfHandicap}</span></td><td><span className="split-nine-export-cell">{entry.player.backNett}</span></td><td><span className="split-nine-export-cell">{entry.award ?? ""}</span></td></tr>)}</tbody></table></section></div></section> : <><div className="winner-export-awards">{awardSections.map(([title, codes]) => <article key={title || "tournament-nett"}>{title && <h2>{title}</h2>}{codes.map((code) => { const award = winnerResult.awards.find((item) => item.code === code); const metric = award ? awardMetric(award) : ""; return <div className="winner-export-award" key={code}><b>{code}</b>{award?.winner ? <span><strong>{award.winner.name}</strong><small>{metric} {metric === "Gross" ? award.winner.aggregateGross : award.winner.aggregateNett}</small><em>{(metric === "Gross" ? award.winner.roundGross : award.winner.roundNett).map((value, index) => `R${index + 1} ${value}`).join(" + ")}</em>{award.countbackStage && <i>Tie-break: {tieBreakStage(award)}{tieBreakOpponents(award) && <><br />vs {tieBreakOpponents(award)}</>}</i>}</span> : <span>{award?.tied ? "TIE — Manual Decision" : "No player awarded"}</span>}</div>; })}</article>)}</div></>}{jackpot.enabled && <section className="winner-export-jackpot"><h2>Jackpot · {jackpotModeLabel}</h2><p>{jackpot.mode === "blind-hole" ? jackpot.revealed ? `Blind holes: ${jackpot.blindHoles.map((hole) => `H${hole}`).join(" · ")}` : "4 Blind Holes Locked" : jackpot.locked ? "Manual values · 4 Blind Holes Locked" : "Manual values · Blind Hole setup pending lock"}</p><div className="winner-export-jackpot-champions"><article><span>Target 1–9 Winner</span><strong>{jackpotChampionText(jackpotFrontResults)}</strong></article><article><span>Target 10–18 Winner</span><strong>{jackpotChampionText(jackpotBackResults)}</strong></article></div><div className="winner-export-jackpot-tables">{([["Target 1–9", jackpotFrontResults], ["Target 10–18", jackpotBackResults]] as const).map(([title, results]) => <section key={title}><h3>{title}</h3><table><thead><tr><th>No</th><th>Player Name</th><th>Target</th><th>Final</th><th>Delta</th><th>Result</th></tr></thead><tbody>{results.map((entry, index) => <tr key={entry.playerId}><td>{entry.rank ?? index + 1}</td><td>{entry.name || "Unnamed player"}</td><td>{entry.target ?? "—"}</td><td>{entry.final ?? "—"}</td><td>{entry.result === "DIS" ? "DIS" : entry.delta ?? "—"}</td><td>{entry.result === "DIS" ? "DIS" : entry.excluded ? "Already won First Nine" : entry.result === "ELIGIBLE" ? entry.rank === 1 ? "Leading" : "Eligible" : "Incomplete"}</td></tr>)}</tbody></table></section>)}</div></section>}{completedNovelties.length > 0 && <section className="winner-export-novelties"><h2>Novelties</h2>{completedNovelties.map((novelty) => <p key={novelty.id}>{noveltyText(novelty, noveltyPlayerNames.get(novelty.playerId)!)}</p>)}</section>}<footer>Generated by EnkrypScore · {exportTimestamp}</footer></section></div>
  </main>;
}

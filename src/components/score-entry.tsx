"use client";

import { useEffect, useMemo, useRef, useState, type ClipboardEvent } from "react";
import dynamic from "next/dynamic";
import { createPortal } from "react-dom";
import type { TournamentRound } from "@/components/app-client";
import type { ScoringCourse } from "@/lib/course-catalog";
import { scoreEntryGrossCsv, scoreEntryGrossFilename, scoreEntryResultsCsv, scoreEntryResultsFilename, scoreEntryScoresCsv, scoreEntryScoresFilename } from "@/lib/score-entry-export";
import { applyScoreImport, previewScoreImportFile, type ScoreImportMode, type ScoreImportPreview } from "@/lib/score-import";
import { clearScoreValues, formatScoreClipboard, parseScoreClipboard, pasteScoreValues } from "@/lib/score-clipboard";
import { addPlayerToRound, addPlayerToTournament, blankPlayer, playerSnapshots, removePlayerFromRound, removePlayerFromTournament, restorePlayerSnapshots, type RemovedPlayerSnapshot } from "@/lib/player-removal";
import { handicapScoreSummary, isHoleScore, scoreSummary, type AwardCategory, type Player, type ScoringSystem, type TournamentFormat } from "@/lib/scoring";
import type { JackpotMode } from "@/lib/jackpot";
import { ScoreImportDialog } from "@/components/score-import-dialog";
import { scoreEntryFullCsv, scoreEntryFullFilename } from "@/lib/score-entry-export";
import { PairingBuilder } from "@/components/pairing-builder";
import { applyPairingDraft } from "@/lib/pairing-builder";
import { QuickScoreEntry, type SaveStatus } from "@/components/quick-score-entry";
import { holeIndexes, writeHoleScore, writeScorecard } from "@/lib/quick-score-entry";
import { applyScanImport, undoScanImport, type ScanChange, type ScanUndo } from "@/lib/scan-scorecard";

const SmartScorecardScan = dynamic(() => import("@/components/smart-scorecard-scan"), { ssr: false });

const makeBlankPlayers = (count: number): Player[] => Array.from({ length: count }, (_, index) => blankPlayer(`player-${index + 1}`));
const createPlayerId = () => `player-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
type SortKey = "original" | "pairing" | "flight" | "hcp" | "gross" | "nett";
type SortState = { key: SortKey; direction: "asc" | "desc" };
type ScoreEntryView = "table" | "quick";
const viewPreferenceKey = "system36:score-entry-view";
const noPars: number[] = [];
function initialView(): ScoreEntryView {
  try { if (window.localStorage.getItem(viewPreferenceKey) === "quick") return "quick"; } catch { /* Session defaults still work. */ }
  return "table";
}
const originalSort: SortState = { key: "original", direction: "asc" };
const pairingCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const completeScorecard = (player: Player) => player.scores.length === 18 && player.scores.every((score) => score !== null);
const normalizedPlayerName = (name: string) => name.trim().replace(/\s+/g, " ").toLocaleLowerCase();
const normalizedPairing = (pairing: string | undefined) => pairing?.trim().toLocaleUpperCase() ?? "";
const flightOrder: Record<string, number> = { A: 0, B: 1, C: 2, D: 3, SS: 4 };
const scoreImportModeDescription: Record<ScoreImportMode, string> = {
  "players-only": "Imports a roster and any supplied Handicap, Flight, or Pairing values without changing scorecards.",
  "players-scores": "Imports Name plus H1–H18, creating players that are not already in this round.",
  "full-roster-scores": "Imports Name, optional Handicap, Flight, Targets and Pairing, and H1–H18. Blank holes are unplayed.",
};

type PendingRemoval = { id: string; name: string; hasScores: boolean; scope: "round" | "tournament" };
type UndoRemoval = { label: string; snapshots: RemovedPlayerSnapshot[] };
type AddScope = "round" | "tournament";
type ScoreSelection = { playerId: string; startHole: number; endHole: number };
type RowMenuPosition = { left: number; top: number; placement: "above" | "below" };

type Props = {
  tournamentName: string; rounds: TournamentRound[]; courses: Map<number, ScoringCourse>; savedScores: Record<number, Player[]>;
  scoringSystem: ScoringSystem; tournamentFormat: TournamentFormat; jackpotEnabled: boolean; jackpotMode: JackpotMode; jackpotBlindHoles: number[]; jackpotRevealed: boolean;
  onScoresChange: (scores: Record<number, Player[]>) => void;
  pairingGroups: Record<number, string[]>;
  onPairingGroupsChange: (roundId: number, codes: string[]) => void;
  saveStatus: SaveStatus;
  onRetrySave: () => void;
  smartScanEnabled: boolean;
  onAdminExpired: () => void;
  onHandicapChange: (playerId: string, handicap: number | undefined) => void;
  onBack: () => void; onContinue: (scores: Record<number, Player[]>) => void;
};

export function ScoreEntry({ tournamentName, rounds, courses, savedScores, scoringSystem, tournamentFormat, jackpotEnabled, jackpotMode, jackpotBlindHoles, jackpotRevealed, onScoresChange, onHandicapChange, onBack, onContinue, pairingGroups, onPairingGroupsChange, saveStatus, onRetrySave, smartScanEnabled, onAdminExpired }: Props) {
  const [roundId, setRoundId] = useState(rounds[0].id);
  const [view, setView] = useState(initialView);
  const [mobilePanel, setMobilePanel] = useState<"filters" | "actions" | null>(null);
  const [incompleteByRound, setIncompleteByRound] = useState<Record<number, boolean>>({});
  const [scanBinding, setScanBinding] = useState<{ roundId: number; courseId: number | null } | null>(null);
  const [scanHistory, setScanHistory] = useState<{ roundId: number; undo: ScanUndo }[]>([]);
  const [scanNotice, setScanNotice] = useState("");
  const gridInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const manualJackpotInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const scorePointerSelectionRef = useRef(false);
  const scoreImportInputRef = useRef<HTMLInputElement | null>(null);
  const [scoresByRound, setScoresByRound] = useState<Record<number, Player[]>>(() => Object.fromEntries(rounds.map((round) => [round.id, savedScores[round.id] ?? makeBlankPlayers(round.players ?? 0)])));
  useEffect(() => { onScoresChange(scoresByRound); }, [onScoresChange, scoresByRound]);
  const activeRound = rounds.find((round) => round.id === roundId) ?? rounds[0];
  const course = courses.get(activeRound.courseId ?? -1);
  const pars = useMemo(() => course?.pars ?? noPars, [course]);
  const hasCoursePars = pars.length === 18;
  const quickView = view === "quick";
  const incompleteOnly = incompleteByRound[activeRound.id] ?? false;
  const players = useMemo(() => scoresByRound[activeRound.id] ?? [], [activeRound.id, scoresByRound]);
  const [sortByRound, setSortByRound] = useState<Record<number, SortState>>({});
  const [searchByRound, setSearchByRound] = useState<Record<number, string>>({});
  const [pairingFilterByRound, setPairingFilterByRound] = useState<Record<number, string>>({});
  const [pendingRemoval, setPendingRemoval] = useState<PendingRemoval | null>(null);
  const [openRowMenuId, setOpenRowMenuId] = useState<string | null>(null);
  const [rowMenuPosition, setRowMenuPosition] = useState<RowMenuPosition | null>(null);
  const rowMenuRef = useRef<HTMLDivElement | null>(null);
  const [lastRemoval, setLastRemoval] = useState<UndoRemoval | null>(null);
  const [showAddPlayerDialog, setShowAddPlayerDialog] = useState(false);
  const [showPairingBuilder, setShowPairingBuilder] = useState(false);
  const [pendingFocusPlayerId, setPendingFocusPlayerId] = useState<string | null>(null);
  const [scoreImportPreview, setScoreImportPreview] = useState<ScoreImportPreview | null>(null);
  const [scoreImportMode, setScoreImportMode] = useState<ScoreImportMode>("players-scores");
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const [scoreImportError, setScoreImportError] = useState<string | null>(null);
  const [scoreImportFilename, setScoreImportFilename] = useState<string>("" );
  const [scoreSelection, setScoreSelection] = useState<ScoreSelection | null>(null);
  const [scoreClipboardError, setScoreClipboardError] = useState<string | null>(null);
  const activeSort = sortByRound[activeRound.id] ?? originalSort;
  const searchQuery = searchByRound[activeRound.id] ?? "";
  const pairingFilter = pairingFilterByRound[activeRound.id] ?? "";
  const handicapMode = scoringSystem === "handicap";
  const psgcMode = handicapMode && tournamentFormat === "psgc";
  const flightColumnVisible = psgcMode || tournamentFormat === "whs" || players.some((player) => player.awardCategory !== undefined);
  const blindHoleJackpot = jackpotEnabled && jackpotMode === "blind-hole";
  const manualJackpot = jackpotEnabled && jackpotMode === "manual";
  const pairingOptions = useMemo(() => Array.from(new Set(players.map((player) => normalizedPairing(player.pairing)).filter(Boolean))).sort(pairingCollator.compare), [players]);
  const duplicatePlayerIds = useMemo(() => { const names = new Map<string, string[]>(); players.forEach((player) => { const normalized = normalizedPlayerName(player.name); if (normalized) names.set(normalized, [...(names.get(normalized) ?? []), player.id]); }); return new Set(Array.from(names.values()).filter((ids) => ids.length > 1).flat()); }, [players]);
  const displayedPlayers = useMemo(() => {
    const indexed = players.map((player, originalIndex) => ({ player, originalIndex, summary: completeScorecard(player) ? handicapMode ? handicapScoreSummary(player.scores, pars, player.handicap ?? 0) : pars.length === 18 ? scoreSummary(player.scores, pars) : null : null }));
    if (activeSort.key === "original") return indexed;
    if (activeSort.key === "pairing") return indexed.sort((a, b) => { const aPairing = normalizedPairing(a.player.pairing); const bPairing = normalizedPairing(b.player.pairing); if (!aPairing && !bPairing) return a.originalIndex - b.originalIndex; if (!aPairing) return 1; if (!bPairing) return -1; return pairingCollator.compare(aPairing, bPairing) * (activeSort.direction === "asc" ? 1 : -1) || a.originalIndex - b.originalIndex; });
    if (activeSort.key === "flight") { if (!flightColumnVisible) return indexed; return indexed.sort((a, b) => { const aFlight = a.player.awardCategory; const bFlight = b.player.awardCategory; const aValue = aFlight === undefined ? null : flightOrder[aFlight]; const bValue = bFlight === undefined ? null : flightOrder[bFlight]; if (aValue === null && bValue === null) return a.originalIndex - b.originalIndex; if (aValue === null) return 1; if (bValue === null) return -1; return (aValue - bValue) * (activeSort.direction === "asc" ? 1 : -1) || a.originalIndex - b.originalIndex; }); }
    const valueFor = (item: typeof indexed[number]) => activeSort.key === "hcp" ? (handicapMode ? (item.summary && "handicap" in item.summary ? item.summary.handicap : null) : (item.summary && "system36Handicap" in item.summary ? item.summary.system36Handicap : null)) : activeSort.key === "gross" ? item.summary?.gross ?? null : item.summary?.nett ?? null;
    return indexed.sort((a, b) => { const aValue = valueFor(a); const bValue = valueFor(b); if (aValue === null && bValue === null) return a.originalIndex - b.originalIndex; if (aValue === null) return 1; if (bValue === null) return -1; return (aValue - bValue) * (activeSort.direction === "asc" ? 1 : -1) || a.originalIndex - b.originalIndex; });
  }, [activeSort, pars, handicapMode, players, flightColumnVisible]);
  const visiblePlayers = displayedPlayers.filter(({ player }) => player.name.toLocaleLowerCase().includes(searchQuery.trim().toLocaleLowerCase()) && (!pairingFilter || normalizedPairing(player.pairing) === pairingFilter));
  const awardCategoryColumn = flightColumnVisible ? (handicapMode ? 2 : 1) : null; const targetStart = 1 + (handicapMode ? 1 : 0) + (flightColumnVisible ? 1 : 0); const pairingColumn = targetStart + (blindHoleJackpot ? 2 : 0); const holeStart = pairingColumn + 1; const lastColumn = holeStart + 17;
  const chooseSort = (key: SortKey) => setSortByRound((current) => { const previous = current[activeRound.id] ?? originalSort; return { ...current, [activeRound.id]: key === "original" ? { key, direction: "asc" } : { key, direction: previous.key === key && previous.direction === "asc" ? "desc" : "asc" } }; });
  const moveGridFocus = (event: React.KeyboardEvent<HTMLInputElement>, playerId: string, column: number, isTextField = false) => {
    const { key, currentTarget } = event;
    if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(key)) return;
    if (isTextField && key === "ArrowLeft" && (currentTarget.selectionStart ?? 0) > 0) return;
    if (isTextField && key === "ArrowRight" && (currentTarget.selectionEnd ?? 0) < currentTarget.value.length) return;
    event.preventDefault(); const currentRow = visiblePlayers.findIndex(({ player }) => player.id === playerId);
    const targetRow = key === "ArrowUp" ? Math.max(0, currentRow - 1) : key === "ArrowDown" ? Math.min(visiblePlayers.length - 1, currentRow + 1) : currentRow;
    const targetColumn = key === "ArrowLeft" ? Math.max(0, column - 1) : key === "ArrowRight" ? Math.min(lastColumn, column + 1) : column;
    const target = visiblePlayers[targetRow]?.player; const input = target && gridInputRefs.current[`${target.id}:${targetColumn}`];
    if (input) { input.focus({ preventScroll: true }); input.select(); input.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" }); }
  };
  const changeHoleScore = (playerId: string, hole: number, value: number | null, expected?: number | null) => {
    setScoresByRound((current) => writeHoleScore(current, activeRound.id, playerId, hole, value, expected));
  };
  const updateScore = (playerId: string, hole: number, raw: string) => {
    if (raw !== "" && (!/^\d{1,2}$/.test(raw) || !isHoleScore(Number(raw)))) return;
    changeHoleScore(playerId, hole, raw === "" ? null : Number(raw));
  };
  const selectScoreCell = (playerId: string, holeIndex: number, extend = false) => {
    setScoreClipboardError(null);
    setScoreSelection((current) => extend && current?.playerId === playerId
      ? { ...current, endHole: holeIndex }
      : { playerId, startHole: holeIndex, endHole: holeIndex });
  };
  const copyScoreRange = (event: ClipboardEvent<HTMLInputElement>, player: Player, holeIndex: number) => {
    const selection = scoreSelection?.playerId === player.id ? scoreSelection : { playerId: player.id, startHole: holeIndex, endHole: holeIndex };
    event.preventDefault();
    event.clipboardData.setData("text/plain", formatScoreClipboard(player.scores, selection.startHole, selection.endHole));
  };
  const pasteScoreRange = (event: ClipboardEvent<HTMLInputElement>, playerId: string, holeIndex: number) => {
    event.preventDefault();
    const parsed = parseScoreClipboard(event.clipboardData.getData("text/plain"));
    if (!parsed.ok) { setScoreClipboardError(parsed.error); return; }
    const pastedLength = Math.min(parsed.values.length, 18 - holeIndex);
    setScoresByRound((current) => ({ ...current, [activeRound.id]: (current[activeRound.id] ?? []).map((player) => player.id === playerId
      ? { ...player, scores: pasteScoreValues(player.scores, holeIndex, parsed.values) }
      : player) }));
    setScoreClipboardError(null);
    setScoreSelection({ playerId, startHole: holeIndex, endHole: holeIndex + pastedLength - 1 });
  };
  const updatePlayerName = (playerId: string, name: string) => setScoresByRound((current) => ({ ...current, [activeRound.id]: current[activeRound.id].map((player) => player.id === playerId ? { ...player, name } : player) }));
  const closeRowMenu = () => { setOpenRowMenuId(null); setRowMenuPosition(null); };
  const toggleRowMenu = (playerId: string, button: HTMLButtonElement) => {
    if (openRowMenuId === playerId) { closeRowMenu(); return; }
    const rect = button.getBoundingClientRect();
    const menuWidth = 178;
    const menuHeight = 126;
    const openAbove = window.innerHeight - rect.bottom < menuHeight + 10 && rect.top > menuHeight + 10;
    setOpenRowMenuId(playerId);
    setRowMenuPosition({
      left: Math.max(8, Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 8)),
      top: openAbove ? Math.max(8, rect.top - menuHeight - 4) : rect.bottom + 4,
      placement: openAbove ? "above" : "below",
    });
  };
  const clearPlayerScores = (playerId: string) => {
    setScoresByRound((current) => ({ ...current, [activeRound.id]: (current[activeRound.id] ?? []).map((player) => player.id === playerId ? { ...player, scores: clearScoreValues(player.scores) } : player) }));
    setScoreSelection(null);
    setOpenRowMenuId(null);
  };
  const updateAwardCategory = (playerId: string, awardCategory: string, commit = false) => { const next = awardCategory.trim().toLocaleUpperCase(); if (!["", "A", "B", "C", "D", "S", "SS"].includes(next)) return; const normalized = commit && next === "S" ? "" : next; setScoresByRound((current) => ({ ...current, [activeRound.id]: current[activeRound.id].map((player) => player.id === playerId ? { ...player, awardCategory: normalized === "" ? undefined : normalized as AwardCategory } : player) })); };
  const updateJackpotTarget = (playerId: string, section: "front" | "back", raw: string) => { if (raw !== "" && (!/^\d{1,3}(\.\d{0,2})?$/.test(raw) || Number(raw) < 0)) return; const value = raw === "" ? undefined : Number(raw); setScoresByRound((current) => ({ ...current, [activeRound.id]: current[activeRound.id].map((player) => player.id === playerId ? { ...player, ...(section === "front" ? { jackpotTargetFront: value } : { jackpotTargetBack: value }) } : player) })); };
  const updateManualJackpotValue = (playerId: string, field: "jackpotManualFirstNine" | "jackpotManualSecondNine" | "jackpotManualNett", raw: string) => { if (raw !== "" && (!/^\d{1,3}(\.\d{0,2})?$/.test(raw) || Number(raw) < 0)) return; const value = raw === "" ? undefined : Number(raw); setScoresByRound((current) => ({ ...current, [activeRound.id]: current[activeRound.id].map((player) => player.id === playerId ? { ...player, [field]: value } : player) })); };
  const manualJackpotFields = ["jackpotManualFirstNine", "jackpotManualSecondNine", "jackpotManualNett", "jackpotTargetFront", "jackpotTargetBack"] as const;
  const moveManualJackpotFocus = (event: React.KeyboardEvent<HTMLInputElement>, playerIndex: number, fieldIndex: number) => {
    let nextPlayer = playerIndex; let nextField = fieldIndex;
    if (event.key === "ArrowLeft") nextField -= 1;
    else if (event.key === "ArrowRight") nextField += 1;
    else if (event.key === "ArrowUp") nextPlayer -= 1;
    else if (event.key === "ArrowDown" || event.key === "Enter") nextPlayer += 1;
    else if (event.key === "Tab") { nextField += event.shiftKey ? -1 : 1; }
    else return;
    if (nextField < 0) { nextPlayer -= 1; nextField = manualJackpotFields.length - 1; }
    if (nextField >= manualJackpotFields.length) { nextPlayer += 1; nextField = 0; }
    if (nextPlayer < 0 || nextPlayer >= players.length) return;
    event.preventDefault();
    const next = manualJackpotInputRefs.current[`${players[nextPlayer].id}:${manualJackpotFields[nextField]}`];
    next?.focus(); next?.select();
  };  const updatePairing = (playerId: string, pairing: string) => setScoresByRound((current) => ({ ...current, [activeRound.id]: current[activeRound.id].map((player) => player.id === playerId ? { ...player, pairing } : player) }));
  const changeHandicap = (playerId: string, raw: string) => { if (raw === "") { onHandicapChange(playerId, undefined); setScoresByRound((current) => Object.fromEntries(Object.entries(current).map(([round, items]) => [round, items.map((player) => player.id === playerId ? { ...player, handicap: undefined } : player)]))); return; } if (/^\d{0,2}(\.\d{0,2})?$/.test(raw) && Number(raw) >= 0) { const value = Number(raw); onHandicapChange(playerId, value); setScoresByRound((current) => Object.fromEntries(Object.entries(current).map(([round, items]) => [round, items.map((player) => player.id === playerId ? { ...player, handicap: value } : player)]))); } };
  const summarySpan = handicapMode ? 4 : 6;
  const downloadCsv = (csv: string, filename: string) => {
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const download = document.createElement("a");
    download.href = url;
    download.download = filename;
    document.body.appendChild(download);
    download.click();
    download.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  const activeRoundNumber = () => rounds.findIndex((round) => round.id === activeRound.id) + 1;
  const scanIsBound = scanBinding?.roundId === activeRound.id && scanBinding.courseId === activeRound.courseId;
  const openSmartScan = async () => {
    if (!smartScanEnabled) return;
    setScanNotice("");
    try {
      const response = await fetch("/api/admin/session", { cache: "no-store" });
      const session = response.ok ? await response.json() as { admin?: boolean } : null;
      if (!session?.admin) { onAdminExpired(); setScanNotice("Unlock Admin Mode again to open Smart Scan."); return; }
      setScanBinding({ roundId: activeRound.id, courseId: activeRound.courseId });
    } catch {
      setScanNotice("Unable to check Admin Mode. Try opening Smart Scan again.");
    }
  };
  const confirmScan = (entries: ScanChange[]) => {
    if (!smartScanEnabled || !scanIsBound) return false;
    const applied = applyScanImport(players, entries, createPlayerId);
    if (!applied) return false;
    const targetRound = activeRound.id;
    setScoresByRound((current) => current[targetRound] === players ? { ...current, [targetRound]: applied.players } : current);
    setScanHistory((history) => [...history, { roundId: targetRound, undo: applied.undo }]);
    setScanNotice(`${entries.length} ${entries.length === 1 ? "player imported" : "players imported"} successfully.`);
    return true;
  };
  const undoLastScan = () => {
    const last = scanHistory.at(-1);
    if (!last) return;
    const previous = scoresByRound[last.roundId];
    const undone = previous && undoScanImport(previous, last.undo);
    if (!undone) { setScanNotice("The imported scores or players have changed. Undo would discard a later edit."); return; }
    setScoresByRound((current) => current[last.roundId] === previous ? { ...current, [last.roundId]: undone } : current);
    setScanHistory((history) => history.slice(0, -1));
    setScanNotice("Scan import undone.");
  };
  const scanAction = smartScanEnabled && <button className="secondary-button scan-open" type="button" onClick={() => void openSmartScan()}>
    <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M4 8h4l2-3h4l2 3h4v11H4z" /><circle cx="12" cy="13" r="3" /></svg>
    Smart Scan
  </button>;
  const exportFullCsv = () => downloadCsv(
    scoreEntryFullCsv(players),
    scoreEntryFullFilename(tournamentName, activeRoundNumber()),
  );
  const exportScoresCsv = () => downloadCsv(
    scoreEntryScoresCsv(players),
    scoreEntryScoresFilename(tournamentName, activeRoundNumber()),
  );
  const exportResultsCsv = () => downloadCsv(
    scoreEntryResultsCsv(players, pars, { scoringSystem, tournamentFormat }),
    scoreEntryResultsFilename(tournamentName, activeRoundNumber()),
  );
  const exportGrossCsv = () => downloadCsv(
    scoreEntryGrossCsv(players, pars),
    scoreEntryGrossFilename(tournamentName, activeRoundNumber()),
  );
  const chooseScoreImportFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setScoreImportError(null);
    setScoreImportPreview(null);
    setScoreImportFilename(file.name);
    try { setScoreImportPreview(await previewScoreImportFile(file, players, scoreImportMode)); }
    catch (error) { setScoreImportError(error instanceof Error ? error.message : "The score file could not be read."); }
  };
  const closeScoreImport = () => {
    setScoreImportPreview(null);
    setScoreImportError(null);
    setScoreImportFilename("");
    if (scoreImportInputRef.current) scoreImportInputRef.current.value = "";
  };
  const confirmScoreImport = () => {
    if (!scoreImportPreview?.entries.length) return;
    const importedHandicaps = new Map(scoreImportPreview.entries.filter((entry) => entry.playerId && Object.hasOwn(entry, "handicap")).map((entry) => [entry.playerId!, entry.handicap]));
    setScoresByRound((current) => {
      const activePlayers = applyScoreImport(current[activeRound.id] ?? [], scoreImportPreview.entries, { createPlayerId: (_entry, index) => `import-player-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 8)}` });
      return Object.fromEntries(Object.entries(current).map(([round, roundPlayers]) => [Number(round), Number(round) === activeRound.id ? activePlayers : roundPlayers.map((player) => importedHandicaps.has(player.id) ? { ...player, handicap: importedHandicaps.get(player.id) } : player)]));
    });
    closeScoreImport();
  };
  const confirmPlayerRemoval = () => {
    if (!pendingRemoval) return;
    const affectedRounds = pendingRemoval.scope === "round" ? [activeRound.id] : rounds.map((round) => round.id);
    const snapshots = playerSnapshots(scoresByRound, pendingRemoval.id, affectedRounds);
    setScoresByRound((current) => pendingRemoval.scope === "round"
      ? removePlayerFromRound(current, activeRound.id, pendingRemoval.id)
      : removePlayerFromTournament(current, pendingRemoval.id));
    setLastRemoval({ label: pendingRemoval.name || "Player", snapshots });
    setPendingRemoval(null);
  };
  const undoPlayerRemoval = () => {
    if (!lastRemoval) return;
    setScoresByRound((current) => restorePlayerSnapshots(current, lastRemoval.snapshots));
    setLastRemoval(null);
  };
  const addPlayer = (scope: AddScope) => {
    const id = createPlayerId();
    const newPlayer = blankPlayer(id);
    setScoresByRound((current) => scope === "round"
      ? addPlayerToRound(current, activeRound.id, newPlayer)
      : addPlayerToTournament(current, rounds.map((round) => round.id), newPlayer));
    setSearchByRound((current) => ({ ...current, [activeRound.id]: "" }));
    setPairingFilterByRound((current) => ({ ...current, [activeRound.id]: "" }));
    if (quickView) chooseView("table");
    setPendingFocusPlayerId(id);
    setShowAddPlayerDialog(false);
  };
  const toggleMobilePanel = (panel: "filters" | "actions") => {
    setMobilePanel((open) => open === panel ? null : panel);
    setExportMenuOpen(false);
  };
  const chooseView = (next: ScoreEntryView) => {
    setView(next);
    setMobilePanel(null);
    setExportMenuOpen(false);
    closeRowMenu();
    try { window.localStorage.setItem(viewPreferenceKey, next); } catch { /* Keep the preference for this visit. */ }
  };
  useEffect(() => {
    if (!exportMenuOpen) return;
    const closeOnOutside = (event: PointerEvent) => { if (!exportMenuRef.current?.contains(event.target as Node)) setExportMenuOpen(false); };
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setExportMenuOpen(false); };
    document.addEventListener("pointerdown", closeOnOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [exportMenuOpen]);
  useEffect(() => {
    if (!openRowMenuId) return;
    const dismiss = (event: PointerEvent) => {
      if (rowMenuRef.current?.contains(event.target as Node)) return;
      closeRowMenu();
    };
    const dismissOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") closeRowMenu(); };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", dismissOnEscape);
    window.addEventListener("scroll", closeRowMenu, true);
    window.addEventListener("resize", closeRowMenu);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", dismissOnEscape);
      window.removeEventListener("scroll", closeRowMenu, true);
      window.removeEventListener("resize", closeRowMenu);
    };
  }, [openRowMenuId]);
  useEffect(() => {
    if (!lastRemoval) return;
    const timeout = window.setTimeout(() => setLastRemoval(null), 9000);
    return () => window.clearTimeout(timeout);
  }, [lastRemoval]);
  useEffect(() => {
    if (!pendingFocusPlayerId) return;
    const frame = window.requestAnimationFrame(() => {
      const input = gridInputRefs.current[`${pendingFocusPlayerId}:0`];
      if (input) { input.focus(); input.select(); input.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" }); }
      setPendingFocusPlayerId(null);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [pendingFocusPlayerId, visiblePlayers]);

  return <section className="scoring-step"><div className="score-step-heading"><div><p>STEP 2 · {tournamentName}</p><h1>Score entry</h1>{!quickView && <span>Enter player names and scores left to right. Tab moves to the next cell; Shift + Tab moves back.</span>}</div><div className="score-heading-actions"><button className="secondary-button" onClick={onBack}>← Edit tournament</button></div></div>
    {showPairingBuilder && <PairingBuilder players={players} savedCodes={pairingGroups[activeRound.id] ?? []} saveStatus={saveStatus} roundLabel={`Round ${activeRoundNumber()} — ${course?.name ?? "Course unavailable"}`} onClose={() => setShowPairingBuilder(false)} onSave={(draft) => {
      setScoresByRound((current) => ({ ...current, [activeRound.id]: applyPairingDraft(current[activeRound.id] ?? [], draft) }));
      onPairingGroupsChange(activeRound.id, draft.codes);
      setPairingFilterByRound((current) => ({ ...current, [activeRound.id]: "" }));
    }} />}
    <div className="round-tabs">{rounds.map((round, index) => <button className={round.id === activeRound.id ? "active" : ""} key={round.id} onClick={() => { setRoundId(round.id); setMobilePanel(null); setScanBinding(null); closeRowMenu(); setScoreClipboardError(null); }}>Round {index + 1} — {courses.get(round.courseId ?? -1)?.name ?? "Course unavailable"}</button>)}</div>
    <div className="score-view-controls">
      <div className="quick-segmented" role="group" aria-label="Score Entry view">
        <button type="button" aria-pressed={!quickView} onClick={() => chooseView("table")}>Table View</button>
        <button type="button" aria-pressed={quickView} onClick={() => chooseView("quick")}>Quick Entry</button>
      </div>
      {quickView && scanAction}
      {manualJackpot && quickView && <button type="button" className="secondary-button" onClick={() => chooseView("table")}>Manual Jackpot</button>}
    </div>
    <div className={quickView ? "score-toolbar quick-score-toolbar" : "score-toolbar"} data-panel={mobilePanel}
      onKeyDown={(event) => {
        if (event.key === "Escape" && mobilePanel && !exportMenuOpen) {
          const trigger = event.currentTarget.querySelector<HTMLButtonElement>('[data-toolbar-panel="' + mobilePanel + '"]');
          setMobilePanel(null);
          trigger?.focus();
        }
      }}>
      <div className="player-search"><input type="search" value={searchQuery} onChange={(event) => setSearchByRound((current) => ({ ...current, [activeRound.id]: event.target.value }))} placeholder="Search player..." aria-label="Search player" />{searchQuery && <button type="button" aria-label="Clear player search" onClick={() => setSearchByRound((current) => ({ ...current, [activeRound.id]: "" }))}>×</button>}</div>
      <button className="score-mobile-filter secondary-button" type="button" data-toolbar-panel="filters" aria-expanded={mobilePanel === "filters"} aria-controls="score-filters"
        onClick={() => toggleMobilePanel("filters")}>Filter <span>· {pairingFilter || "All pairings"}</span></button>
      <button className="score-mobile-actions secondary-button" type="button" data-toolbar-panel="actions" aria-expanded={mobilePanel === "actions"} aria-controls="score-actions score-export-actions"
        onClick={() => toggleMobilePanel("actions")}>Actions</button>
      <div id="score-filters" className="score-filter-options"><label className="pairing-filter"><span>Pairing:</span><select value={pairingFilter} onChange={(event) => setPairingFilterByRound((current) => ({ ...current, [activeRound.id]: event.target.value }))} aria-label="Filter by pairing"><option value="">All Pairings</option>{pairingOptions.map((pairing) => <option key={pairing} value={pairing}>{pairing}</option>)}</select></label></div>
      {quickView && <div className="quick-segmented" role="group" aria-label="Scorecard filter">
        <button type="button" aria-pressed={!incompleteOnly} onClick={() => setIncompleteByRound((current) => ({ ...current, [activeRound.id]: false }))}>All Players</button>
        <button type="button" aria-pressed={incompleteOnly} onClick={() => setIncompleteByRound((current) => ({ ...current, [activeRound.id]: true }))}>Incomplete Players</button>
      </div>}
      <div id="score-actions" className="score-action-options" data-quick={quickView}><button className="secondary-button pairing-builder-open" type="button" onClick={() => setShowPairingBuilder(true)}>Pairing Builder</button><div className="score-sort-controls" aria-label="Sort score entry"><span>Sort:</span>{(["original", "pairing", ...(flightColumnVisible ? ["flight" as const] : []), "hcp", "gross", "nett"] as SortKey[]).map((key) => { const label = key === "original" ? "Original" : key === "pairing" ? "Pairing" : key === "flight" ? "Flight" : key === "hcp" ? handicapMode ? "Handicap" : "HCP 36" : key[0].toUpperCase() + key.slice(1); const selected = activeSort.key === key; return <button type="button" className={selected ? "active" : ""} key={key} onClick={() => chooseSort(key)}>{label}{selected && key !== "original" ? activeSort.direction === "asc" ? " ↑" : " ↓" : ""}</button>; })}</div><input ref={scoreImportInputRef} className="score-import-input" type="file" accept=".xlsx,.xls,.csv" aria-label="Choose score import file" onChange={chooseScoreImportFile} /><label className="score-import-mode"><span>Import mode</span><select value={scoreImportMode} onChange={(event) => setScoreImportMode(event.target.value as ScoreImportMode)} aria-label="Score import mode"><option value="players-only">Players Only</option><option value="players-scores">Players + Scores</option><option value="full-roster-scores">Full Roster + Scores</option></select><span className="score-import-help" title={scoreImportModeDescription[scoreImportMode]} aria-label={scoreImportModeDescription[scoreImportMode]} tabIndex={0}>ⓘ</span></label><button className="secondary-button score-import-button" type="button" onClick={() => scoreImportInputRef.current?.click()}>Import File</button></div>
      {!quickView && scanAction}
      <div id="score-export-actions" className="score-action-options score-export-actions" data-quick={quickView}><div className="score-export-menu" ref={exportMenuRef}><button className="secondary-button score-export-button" type="button" aria-haspopup="menu" aria-expanded={exportMenuOpen} onClick={() => setExportMenuOpen((open) => !open)}>Export <span aria-hidden="true">▾</span></button>{exportMenuOpen && <div className="score-export-options" role="menu"><button type="button" role="menuitem" onClick={() => { exportScoresCsv(); setExportMenuOpen(false); }}>Export Scores</button><button type="button" role="menuitem" onClick={() => { exportGrossCsv(); setExportMenuOpen(false); }}>Export Gross</button><button type="button" role="menuitem" disabled={!hasCoursePars && !handicapMode} onClick={() => { exportResultsCsv(); setExportMenuOpen(false); }}>Export Results</button><button type="button" role="menuitem" onClick={() => { exportFullCsv(); setExportMenuOpen(false); }}>Full Export</button></div>}</div></div>
    </div>
    {!quickView && <p className="mobile-table-hint">Swipe the table to reach more holes.</p>}
    {smartScanEnabled && scanIsBound && <SmartScorecardScan
      courseName={course?.name ?? ""}
      courseNames={[...courses.values()].map((item) => item.name)}
      roundLabel={`Round ${activeRoundNumber()}`}
      players={players}
      pars={pars}
      onClose={() => setScanBinding(null)}
      onImport={confirmScan}
    />}
    {(scanNotice || scanHistory.length > 0) && <div className="scan-notice" role="status"><span>{scanNotice}</span>{scanHistory.length > 0 && <button type="button" className="secondary-button" onClick={undoLastScan}>Undo Scan Import</button>}<button className="scan-notice-close" type="button" aria-label="Dismiss scan notice" onClick={() => setScanNotice("")}>×</button></div>}
    {!quickView && scoreClipboardError && <p className="score-clipboard-error" role="alert">{scoreClipboardError}</p>}
    {!quickView && manualJackpot && <section className="manual-jackpot-entry"><div><h2>Manual Jackpot · Blind Hole</h2><p>Enter operator-confirmed values for this locked Blind Hole side competition. H1–H18 scores remain unchanged.</p></div><div className="manual-jackpot-table-wrap"><table><thead><tr><th>Player</th><th>First Nine</th><th>Second Nine</th><th>Nett</th><th>Target 1–9</th><th>Target 10–18</th></tr></thead><tbody>{players.map((player, index) => { const manualInput = (field: typeof manualJackpotFields[number], value: number | undefined, label: string, onChange: (raw: string) => void) => <input aria-label={`${label} for ${player.name || `player ${index + 1}`}`} type="text" inputMode="decimal" value={value ?? ""} ref={(element) => { manualJackpotInputRefs.current[`${player.id}:${field}`] = element; }} onChange={(event) => onChange(event.target.value)} onKeyDown={(event) => moveManualJackpotFocus(event, index, manualJackpotFields.indexOf(field))} onFocus={(event) => event.currentTarget.select()} />; return <tr key={player.id}><td>{player.name || `Player ${index + 1}`}</td><td>{manualInput("jackpotManualFirstNine", player.jackpotManualFirstNine, "First Nine", (raw) => updateManualJackpotValue(player.id, "jackpotManualFirstNine", raw))}</td><td>{manualInput("jackpotManualSecondNine", player.jackpotManualSecondNine, "Second Nine", (raw) => updateManualJackpotValue(player.id, "jackpotManualSecondNine", raw))}</td><td>{manualInput("jackpotManualNett", player.jackpotManualNett, "Manual Nett", (raw) => updateManualJackpotValue(player.id, "jackpotManualNett", raw))}</td><td>{manualInput("jackpotTargetFront", player.jackpotTargetFront, "Target 1–9", (raw) => updateJackpotTarget(player.id, "front", raw))}</td><td>{manualInput("jackpotTargetBack", player.jackpotTargetBack, "Target 10–18", (raw) => updateJackpotTarget(player.id, "back", raw))}</td></tr>; })}</tbody></table></div></section>}
    {quickView ? (
      <QuickScoreEntry
        key={activeRound.id}
        rows={visiblePlayers}
        incompleteOnly={incompleteOnly}
        pars={pars}
        roundLabel={`Round ${activeRoundNumber()}`}
        saveStatus={scoresByRound === savedScores ? saveStatus : "saving"}
        onRetrySave={onRetrySave}
        onWriteScore={changeHoleScore}
        onWriteScorecard={(playerId, next, expected) => setScoresByRound((current) => writeScorecard(current, activeRound.id, playerId, next, expected))}
        onContinue={() => onContinue(scoresByRound)}
      />
    ) : visiblePlayers.length ? <div className="score-table-wrap simple-score-table-wrap"><table className={`score-table ${handicapMode ? "handicap-score-table" : ""} ${flightColumnVisible ? "psgc-score-table" : ""} ${blindHoleJackpot ? "jackpot-score-table" : ""}`}><colgroup><col className="score-col-number" /><col className="score-col-player" />{handicapMode && <col className="score-col-handicap" />}{flightColumnVisible && <col className="score-col-award-category" />}{blindHoleJackpot && <><col className="score-col-jackpot-target" /><col className="score-col-jackpot-target" /></>}<col className="score-col-pairing" />{Array.from({ length: 18 }, (_, index) => <col className="score-col-hole" key={`hole-${index}`} />)}{Array.from({ length: summarySpan }, (_, index) => <col className="score-col-summary" key={`summary-${index}`} />)}</colgroup><thead><tr className="par-row"><th className="sticky-number">Par</th><th className="sticky-player">{course?.name.toUpperCase() ?? "COURSE UNAVAILABLE"}</th>{handicapMode && <th className="sticky-handicap" />}{flightColumnVisible && <th className="sticky-award-category" />}{blindHoleJackpot && <><th className="sticky-jackpot-front" /><th className="sticky-jackpot-back" /></>}<th className="sticky-pairing" />{holeIndexes.map((index) => <th key={index}>{pars[index] ?? "—"}</th>)}<th colSpan={summarySpan}>{handicapMode ? "HANDICAP" : "SYSTEM 36"}</th></tr><tr className="column-row"><th className="sticky-number">No</th><th className="sticky-player">Player Name</th>{handicapMode && <th className="sticky-handicap">Handicap</th>}{flightColumnVisible && <th className="sticky-award-category">Flight</th>}{blindHoleJackpot && <><th className="sticky-jackpot-front">Target 1–9</th><th className="sticky-jackpot-back">Target 10–18</th></>}<th className="sticky-pairing">Pairing</th>{Array.from({ length: 18 }, (_, index) => <th key={index}>{index + 1}</th>)}<th>Front</th><th>Back</th><th>Gross</th>{!handicapMode && <th>HCP 36</th>}<th>Nett</th>{!handicapMode && <th>Point</th>}</tr></thead><tbody>{visiblePlayers.map(({ player, originalIndex, summary }) => { const frontComplete = player.scores.slice(0, 9).every((score) => score !== null); const backComplete = player.scores.slice(9).every((score) => score !== null); const front = frontComplete ? player.scores.slice(0, 9).reduce<number>((total, score) => total + (score ?? 0), 0) : null; const back = backComplete ? player.scores.slice(9).reduce<number>((total, score) => total + (score ?? 0), 0) : null; const handicap = player.handicap; return <tr key={player.id}><td className="sticky-number row-index">{originalIndex + 1}</td><td className={`sticky-player player-name ${duplicatePlayerIds.has(player.id) ? "duplicate-player" : ""}`}><div className="player-name-editor"><input aria-label={`Player name, row ${originalIndex + 1}`} type="text" value={player.name} title={player.name} ref={(element) => { gridInputRefs.current[`${player.id}:0`] = element; }} onChange={(event) => updatePlayerName(player.id, event.target.value)} onKeyDown={(event) => moveGridFocus(event, player.id, 0, true)} onFocus={(event) => event.currentTarget.select()} /><button className="player-row-menu-button" type="button" aria-label={`Player actions for ${player.name || `row ${originalIndex + 1}`}`} aria-expanded={openRowMenuId === player.id} onClick={(event) => toggleRowMenu(player.id, event.currentTarget)}>⋯</button></div>{duplicatePlayerIds.has(player.id) && <small className="duplicate-player-warning">Duplicate player in this round</small>}</td>{handicapMode && <td className="sticky-handicap handicap-cell"><input aria-label={`Handicap, row ${originalIndex + 1}`} type="text" inputMode="decimal" value={handicap ?? ""} title="Handicap" ref={(element) => { gridInputRefs.current[`${player.id}:1`] = element; }} onChange={(event) => changeHandicap(player.id, event.target.value)} onKeyDown={(event) => moveGridFocus(event, player.id, 1)} onFocus={(event) => event.currentTarget.select()} /></td>}{flightColumnVisible && <td className="sticky-award-category award-category-cell"><input aria-label={`Flight, row ${originalIndex + 1}`} type="text" inputMode="text" maxLength={2} value={player.awardCategory ?? ""} ref={(element) => { if (awardCategoryColumn !== null) gridInputRefs.current[`${player.id}:${awardCategoryColumn}`] = element; }} onChange={(event) => updateAwardCategory(player.id, event.target.value)} onBlur={(event) => updateAwardCategory(player.id, event.target.value, true)} onKeyDown={(event) => { if (awardCategoryColumn !== null) moveGridFocus(event, player.id, awardCategoryColumn, true); }} onFocus={(event) => event.currentTarget.select()} /></td>}{blindHoleJackpot && <><td className="sticky-jackpot-front jackpot-target-cell"><input aria-label="Target 1–9" type="text" inputMode="decimal" value={player.jackpotTargetFront ?? ""} ref={(element) => { gridInputRefs.current[player.id + ":" + targetStart] = element; }} onChange={(event) => updateJackpotTarget(player.id, "front", event.target.value)} onKeyDown={(event) => moveGridFocus(event, player.id, targetStart, true)} onFocus={(event) => event.currentTarget.select()} /></td><td className="sticky-jackpot-back jackpot-target-cell"><input aria-label="Target 10–18" type="text" inputMode="decimal" value={player.jackpotTargetBack ?? ""} ref={(element) => { gridInputRefs.current[player.id + ":" + (targetStart + 1)] = element; }} onChange={(event) => updateJackpotTarget(player.id, "back", event.target.value)} onKeyDown={(event) => moveGridFocus(event, player.id, targetStart + 1, true)} onFocus={(event) => event.currentTarget.select()} /></td></>}<td className="sticky-pairing pairing-cell"><input aria-label={`Pairing, row ${originalIndex + 1}`} type="text" value={player.pairing ?? ""} ref={(element) => { gridInputRefs.current[`${player.id}:${pairingColumn}`] = element; }} onChange={(event) => updatePairing(player.id, event.target.value)} onBlur={(event) => updatePairing(player.id, normalizedPairing(event.target.value))} onKeyDown={(event) => moveGridFocus(event, player.id, pairingColumn, true)} onFocus={(event) => event.currentTarget.select()} /></td>{player.scores.map((score, holeIndex) => { const difference = score === null || pars[holeIndex] === undefined ? null : score - pars[holeIndex]; const highlight = difference === null ? "" : difference <= -2 ? "score-eagle" : difference === -1 ? "score-birdie" : difference >= 2 ? "score-double-bogey" : difference >= 1 ? "score-bogey" : ""; const rangeStart = scoreSelection?.playerId === player.id ? Math.min(scoreSelection.startHole, scoreSelection.endHole) : -1; const rangeEnd = scoreSelection?.playerId === player.id ? Math.max(scoreSelection.startHole, scoreSelection.endHole) : -1; const inSelectedRange = holeIndex >= rangeStart && holeIndex <= rangeEnd; const rangeClass = inSelectedRange ? ` score-range-selected${holeIndex === rangeStart ? " score-range-start" : ""}${holeIndex === rangeEnd ? " score-range-end" : ""}` : ""; return <td className={"score-cell " + highlight + rangeClass + (jackpotRevealed && jackpotBlindHoles.includes(holeIndex + 1) ? " jackpot-blind-hole" : "")} key={holeIndex}><input aria-label={`${player.name || `Row ${originalIndex + 1}`}, hole ${holeIndex + 1}`} type="text" inputMode="numeric" value={score ?? ""} ref={(element) => { gridInputRefs.current[`${player.id}:${holeIndex + holeStart}`] = element; }} onChange={(event) => updateScore(player.id, holeIndex, event.target.value)} onKeyDown={(event) => moveGridFocus(event, player.id, holeIndex + holeStart)} onFocus={(event) => { if (scorePointerSelectionRef.current) scorePointerSelectionRef.current = false; else selectScoreCell(player.id, holeIndex); event.currentTarget.select(); }} onPointerDown={(event) => { if (event.button === 0) { scorePointerSelectionRef.current = true; selectScoreCell(player.id, holeIndex, event.shiftKey); } }} onPointerEnter={(event) => { if ((event.buttons & 1) === 1) selectScoreCell(player.id, holeIndex, true); }} onCopy={(event) => copyScoreRange(event, player, holeIndex)} onPaste={(event) => pasteScoreRange(event, player.id, holeIndex)} /></td>; })}<td className="summary-cell">{front ?? "—"}</td><td className="summary-cell">{back ?? "—"}</td><td className="summary-cell gross">{summary?.gross ?? "—"}</td>{!handicapMode && <td className="summary-cell">{(summary && "system36Handicap" in summary ? summary.system36Handicap : "—")}</td>}<td className="summary-cell nett">{summary?.nett ?? "—"}</td>{!handicapMode && <td className="summary-cell points">{(summary && "points" in summary ? summary.points : "—")}</td>}</tr>; })}</tbody></table></div> : <p className="no-player-found">No player found</p>}
    {openRowMenuId && rowMenuPosition && typeof document !== "undefined" && (() => {
      const player = players.find((item) => item.id === openRowMenuId);
      if (!player) return null;
      return createPortal(<div ref={rowMenuRef} className="player-row-menu player-row-menu-popover" data-placement={rowMenuPosition.placement} style={{ left: rowMenuPosition.left, top: rowMenuPosition.top }} role="menu"><button type="button" role="menuitem" onClick={() => clearPlayerScores(player.id)}>Clear H1–H18</button><button type="button" role="menuitem" onClick={() => { setPendingRemoval({ id: player.id, name: player.name, hasScores: player.scores.some((score) => score !== null), scope: "round" }); closeRowMenu(); }}>Remove from this round</button><button type="button" role="menuitem" onClick={() => { setPendingRemoval({ id: player.id, name: player.name, hasScores: player.scores.some((score) => score !== null), scope: "tournament" }); closeRowMenu(); }}>Remove from tournament</button></div>, document.body);
    })()}
    {pendingRemoval && <div className="reset-backdrop" role="presentation"><section className="reset-dialog player-remove-dialog" role="dialog" aria-modal="true" aria-labelledby="remove-player-title"><h2 id="remove-player-title">Remove {pendingRemoval.name || "this player"} {pendingRemoval.scope === "round" ? "from this round" : "from tournament"}?</h2><p>{pendingRemoval.scope === "round" ? `This removes the player only from Round ${rounds.findIndex((round) => round.id === activeRound.id) + 1}.` : "This removes the player and all of their scorecards from every round in this tournament."}</p>{pendingRemoval.hasScores && <p className="player-remove-warning">This player already has scoring data. Removing them will delete this scorecard.</p>}<div><button className="secondary-button" type="button" onClick={() => setPendingRemoval(null)}>Cancel</button><button className="reset-confirm-button" type="button" onClick={confirmPlayerRemoval}>Remove</button></div></section></div>}
    {showAddPlayerDialog && <div className="reset-backdrop" role="presentation"><section className="reset-dialog player-add-dialog" role="dialog" aria-modal="true" aria-labelledby="add-player-title"><h2 id="add-player-title">Add player</h2><p>Choose whether the new blank player participates only in this round or in every tournament round.</p><div><button className="secondary-button" type="button" onClick={() => setShowAddPlayerDialog(false)}>Cancel</button><button className="secondary-button" type="button" onClick={() => addPlayer("round")}>Add to this round</button><button className="primary-button" type="button" onClick={() => addPlayer("tournament")}>Add to tournament</button></div></section></div>}
    {(scoreImportPreview || scoreImportError) && <ScoreImportDialog preview={scoreImportPreview} error={scoreImportError} filename={scoreImportFilename} description={scoreImportModeDescription[scoreImportMode]} onClose={closeScoreImport} onConfirm={confirmScoreImport} />}    {lastRemoval && <div className="player-removal-toast" role="status"><span>{lastRemoval.label} removed</span><button type="button" onClick={undoPlayerRemoval}>Undo</button></div>}    <footer className="score-footer"><div className="score-footer-roster"><span>{players.length} {players.length === 1 ? "player" : "players"} · {hasCoursePars ? `Par ${pars.reduce((total, par) => total + par, 0)}` : "PAR unavailable"}</span><button className="secondary-button add-player-button" type="button" onClick={() => rounds.length === 1 ? addPlayer("round") : setShowAddPlayerDialog(true)}>+ Add Player</button></div><button className="primary-button" onClick={() => onContinue(scoresByRound)}>Continue to Winners →</button></footer>
  </section>;
}

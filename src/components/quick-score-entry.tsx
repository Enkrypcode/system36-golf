"use client";

import { useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { strokeTotals, type Player } from "@/lib/scoring";
import { QuickScoreCardConfirmation } from "@/components/quick-score-card-confirmation";
import {
  completedHoles, firstUnfilledHole, holeIndexes, holePar, keypadOptions, moreScoreOptions,
  nextRosterPlayer, parseQuickInputMode, scorecardsEqual, type ScoreInputMode,
} from "@/lib/quick-score-entry";

export type QuickRosterRow = { player: Player; originalIndex: number };
export type SaveStatus = "saving" | "saved" | "failed";
type Cursor = { playerId: string; hole: number };
type ScoreEdit =
  | { kind: "hole"; hole: number; previous: number | null; value: number | null }
  | { kind: "card"; hole: number; previous: Player["scores"]; value: Player["scores"] };
type CardAction = { kind: "swap" | "clear"; playerId: string; scores: Player["scores"] };

type Props = {
  rows: QuickRosterRow[];
  incompleteOnly: boolean;
  pars: number[];
  roundLabel?: string;
  saveStatus: SaveStatus;
  onRetrySave: () => void;
  onWriteScore: (playerId: string, hole: number, value: number | null, expected: number | null) => void;
  onWriteScorecard: (playerId: string, scores: Player["scores"], expected: Player["scores"]) => void;
  onContinue: () => void;
};

const inputModeKey = "system36:quick-score-input-mode";
const displayName = ({ player, originalIndex }: QuickRosterRow) => player.name.trim() || `Player ${originalIndex + 1}`;
const saveLabel = { saving: "Saving…", saved: "Saved", failed: "Save failed" };

function initialInputMode(): ScoreInputMode {
  try { return parseQuickInputMode(window.localStorage.getItem(inputModeKey)); } catch { /* Session defaults still work. */ }
  return "golf";
}

export function QuickScoreEntry({ rows, incompleteOnly, pars, roundLabel, saveStatus, onRetrySave, onWriteScore, onWriteScorecard, onContinue }: Props) {
  const [cursor, setCursor] = useState<Cursor | null>(null);
  const [mode, setMode] = useState(initialInputMode);
  const [more, setMore] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [cardAction, setCardAction] = useState<CardAction | null>(null);
  const [history, setHistory] = useState(() => new Map<string, ScoreEdit[]>());
  const dialogRef = useRef<HTMLDialogElement>(null);
  const handledCursor = useRef<Cursor | null>(null);
  const pointerCursors = useRef(new Map<number, Cursor>());
  const keypadRef = useRef<HTMLDivElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const actionsButtonRef = useRef<HTMLButtonElement>(null);
  const open = cursor !== null;

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, [open]);

  useLayoutEffect(() => {
    if (more) keypadRef.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [more]);

  const selectPlayer = (player: Player) => {
    setCursor({ playerId: player.id, hole: firstUnfilledHole(player) ?? 0 });
    setMore(false);
    setActionsOpen(false);
    setCardAction(null);
  };
  const close = () => {
    setCursor(null);
    setMore(false);
    setActionsOpen(false);
    setCardAction(null);
    pointerCursors.current.clear();
  };
  const chooseMode = (next: ScoreInputMode) => {
    setMode(next);
    setMore(false);
    setCursor((active) => active && { ...active });
    try { window.localStorage.setItem(inputModeKey, next); } catch { /* Keep the preference for this visit. */ }
  };
  const activeRow = rows.find(({ player }) => player.id === cursor?.playerId);
  const player = activeRow?.player;
  const visibleRows = incompleteOnly ? rows.filter(({ player }) => firstUnfilledHole(player) !== undefined) : rows;
  const allComplete = rows.length > 0 && rows.every(({ player }) => firstUnfilledHole(player) === undefined);
  const nextPlayer = player && !allComplete ? nextRosterPlayer(rows.map((row) => row.player), player.id, incompleteOnly) : undefined;
  const missingHole = player && firstUnfilledHole(player);
  const complete = !!player && missingHole === undefined;
  const totals = player && strokeTotals(player.scores);
  const hole = cursor?.hole ?? 0;
  const par = holePar(pars[hole]);
  const unavailable = mode !== "strokes" && par === null;
  const previousScore = player?.scores[hole] ?? null;
  const edits = player && history.get(player.id);
  const lastEdit = edits?.at(-1);
  const canUndo = !!player && !!lastEdit && (lastEdit.kind === "card"
    ? scorecardsEqual(player.scores, lastEdit.value)
    : player.scores[lastEdit.hole] === lastEdit.value);
  const staleCardAction = !!cardAction && (!player || player.id !== cardAction.playerId || !scorecardsEqual(player.scores, cardAction.scores));

  const goToHole = (nextHole: number) => {
    if (!cursor) return;
    setCursor({ ...cursor, hole: nextHole });
    setMore(false);
  };
  const editScore = (value: number | null) => {
    if (!cursor || !player || handledCursor.current === cursor) return;
    handledCursor.current = cursor;
    if (value !== previousScore) {
      setHistory(new Map(history).set(player.id, [...(edits ?? []), { kind: "hole", hole, previous: previousScore, value }]));
      onWriteScore(player.id, hole, value, previousScore);
    }
    goToHole(value === null ? hole : Math.min(hole + 1, 17));
    if (more) requestAnimationFrame(() => moreButtonRef.current?.focus({ preventScroll: true }));
  };
  const tapScore = (event: MouseEvent<HTMLButtonElement>, strokes: number) => {
    // A pointer started on an earlier hole must never score on a newly rendered one.
    const pointerId = (event.nativeEvent as PointerEvent).pointerId;
    const startedAt = pointerCursors.current.get(pointerId);
    pointerCursors.current.delete(pointerId);
    if (startedAt && startedAt !== cursor) return;
    editScore(strokes);
  };
  const undo = () => {
    if (!cursor || !player || !edits || !lastEdit || !canUndo || handledCursor.current === cursor) return;
    handledCursor.current = cursor;
    setHistory(new Map(history).set(player.id, edits.slice(0, -1)));
    if (lastEdit.kind === "card") onWriteScorecard(player.id, lastEdit.previous, lastEdit.value);
    else onWriteScore(player.id, lastEdit.hole, lastEdit.previous, lastEdit.value);
    goToHole(lastEdit.hole);
  };
  const beginCardAction = (kind: CardAction["kind"]) => {
    if (!player?.scores.some((score) => score !== null)) return;
    setActionsOpen(false);
    setCardAction({ kind, playerId: player.id, scores: player.scores });
  };
  const closeCardAction = () => {
    setCardAction(null);
    requestAnimationFrame(() => actionsButtonRef.current?.focus({ preventScroll: true }));
  };
  const confirmCardAction = (value: Player["scores"]) => {
    if (!cursor || !player || !cardAction || staleCardAction || handledCursor.current === cursor) return;
    handledCursor.current = cursor;
    if (!scorecardsEqual(cardAction.scores, value)) {
      setHistory(new Map(history).set(player.id, [...(edits ?? []), { kind: "card", hole, previous: cardAction.scores, value }]));
      onWriteScorecard(player.id, value, cardAction.scores);
    }
    goToHole(cardAction.kind === "clear" ? 0 : hole);
    closeCardAction();
  };
  const closeMore = () => {
    setMore(false);
    requestAnimationFrame(() => moreButtonRef.current?.focus({ preventScroll: true }));
  };

  return <>
    {visibleRows.length > 0 ? (
      <ul className="quick-roster" aria-label="Quick Entry players">
        {visibleRows.map((row) => {
          const count = completedHoles(row.player);
          const finished = count === 18;
          return <li key={row.player.id}>
            <button type="button" className="quick-roster-player" onClick={() => selectPlayer(row.player)}>
              <span className="quick-roster-name">
                <strong>{displayName(row)}</strong>
                {!!row.player.pairing?.trim() && <small>Pairing {row.player.pairing}</small>}
              </span>
              <span className="quick-roster-status" data-complete={finished}>
                <b>{count}/18</b>
                <small>{finished ? "Complete" : count ? "Incomplete" : "Not started"}</small>
              </span>
              {finished && <span className="quick-roster-gross"><b>{strokeTotals(row.player.scores).gross}</b><small>Gross</small></span>}
              <span className="quick-roster-chevron" aria-hidden="true">›</span>
            </button>
          </li>;
        })}
      </ul>
    ) : <p className="no-player-found">{allComplete ? "All scorecards completed" : "No players match these filters."}</p>}

    <dialog ref={dialogRef} className="quick-score-dialog" aria-labelledby="quick-score-player"
      onCancel={(event) => {
        event.preventDefault();
        if (actionsOpen) { setActionsOpen(false); actionsButtonRef.current?.focus(); }
        else if (more) closeMore();
        else close();
      }}>
      <header className="quick-score-header">
        <div>
          <h2 id="quick-score-player">{activeRow ? displayName(activeRow) : "Quick Score Entry"}</h2>
          {(player?.pairing?.trim() || roundLabel) && <p>{[roundLabel, player?.pairing?.trim() && `Pairing ${player.pairing}`].filter(Boolean).join(" · ")}</p>}
        </div>
        <div className="quick-score-header-actions">
          <span className={`autosave-status ${saveStatus}`} role="status">{saveLabel[saveStatus]}</span>
          {player && <div className="quick-card-actions">
            <button ref={actionsButtonRef} type="button" className="quick-score-close quick-card-menu-toggle" aria-label="Scorecard actions"
              aria-expanded={actionsOpen} aria-controls="quick-card-actions-panel" onClick={() => setActionsOpen(!actionsOpen)}>⋯</button>
            <div id="quick-card-actions-panel" className="quick-card-actions-panel" hidden={!actionsOpen}>
              <button type="button" disabled={!totals?.gross} onClick={() => beginCardAction("swap")}><span aria-hidden="true">⇄</span> Swap OUT &amp; IN</button>
              <button type="button" disabled={!totals?.gross} onClick={() => beginCardAction("clear")}>Clear All Scores</button>
            </div>
          </div>}
          <button type="button" className="quick-score-close" aria-label="Close Quick Entry" onClick={close}>×</button>
        </div>
      </header>
      {cursor && (!player || !totals ? <p className="quick-score-message" role="alert">This player is no longer available. Close Quick Entry to return to the roster.</p> : <>
        <div className="quick-score-body">
          <div className="quick-hole-heading">
            <button type="button" className="quick-hole-arrow" aria-label="Previous Hole" disabled={hole === 0} onClick={() => goToHole(hole - 1)}>‹</button>
            <div aria-live="polite" aria-atomic="true">
              <h3>HOLE {hole + 1}</h3>
              <p>{par === null ? "PAR unavailable" : `PAR ${par}`}</p>
            </div>
            <button type="button" className="quick-hole-arrow" aria-label="Next Hole" disabled={hole === 17} onClick={() => goToHole(hole + 1)}>›</button>
          </div>
          <div className="quick-score-review">
            <div className="quick-hole-progress" role="group" aria-label="Hole progress">
              {holeIndexes.map((index) => {
                const strokes = player.scores[index];
                const currentPar = holePar(pars[index]);
                const result = strokes === null || currentPar === null ? null : strokes - currentPar;
                return <button type="button" key={index} aria-current={hole === index ? "step" : undefined}
                  aria-label={`Hole ${index + 1}, ${strokes === null ? "empty" : `${strokes} ${strokes === 1 ? "stroke" : "strokes"}`}`}
                  data-result={result === null ? undefined : result < 0 ? "under" : result > 0 ? "over" : "par"}
                  onClick={() => goToHole(index)}>
                  <small>{index + 1}</small><b>{strokes ?? "–"}</b>
                </button>;
              })}
            </div>
            <div className="quick-score-summary">
              <div aria-live="polite">
                {complete && <strong>Scorecard Complete</strong>}
                <span>{completedHoles(player)}/18 completed</span>
              </div>
              <dl>
                <div><dt>Front</dt><dd>{player.scores.slice(0, 9).every((score) => score !== null) ? totals.front : "–"}</dd></div>
                <div><dt>Back</dt><dd>{player.scores.slice(9).every((score) => score !== null) ? totals.back : "–"}</dd></div>
                <div><dt>{complete ? "Gross" : "Gross so far"}</dt><dd>{totals.gross || "–"}</dd></div>
              </dl>
            </div>
            {missingHole !== undefined && hole === 17 && previousScore !== null &&
              <button type="button" className="secondary-button quick-missing-hole" onClick={() => goToHole(missingHole)}>Go to first missing hole · H{missingHole + 1}</button>}
            {saveStatus === "failed" && <p className="quick-score-message" role="alert">Unable to save. <button type="button" onClick={onRetrySave}>Retry save</button></p>}
          </div>
          <div className="quick-score-controls">
            <div className="quick-segmented" role="group" aria-label="Score input mode">
              <button type="button" aria-pressed={mode === "golf"} onClick={() => chooseMode("golf")}>Golf Terms</button>
              <button type="button" aria-pressed={mode === "strokes"} onClick={() => chooseMode("strokes")}>Strokes</button>
              <button type="button" aria-pressed={mode === "relative"} onClick={() => chooseMode("relative")}>To Par</button>
            </div>
            {rows.length > 1 && <select className="quick-player-select" aria-label="Switch player" value="" onChange={(event) => {
              const selected = rows.find(({ player }) => player.id === event.target.value);
              if (selected) selectPlayer(selected.player);
            }}>
              <option value="" disabled>Switch player</option>
              {visibleRows.filter((row) => row.player.id !== player.id).map((row) => <option value={row.player.id} key={row.player.id}>{displayName(row)}</option>)}
            </select>}
          </div>
          {unavailable && <p className="quick-score-message quick-par-message">PAR unavailable. Use Strokes mode.</p>}
          <div className="quick-keypad" data-mode={mode} ref={keypadRef} role="group" aria-label={more ? "More scores" : "Score keypad"}
            onPointerDownCapture={(event) => pointerCursors.current.set(event.pointerId, cursor)}
            onPointerCancel={(event) => pointerCursors.current.delete(event.pointerId)}
            onKeyDown={(event) => { if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault(); }}>
            {more ? <>
              {moreScoreOptions(mode, par).map(({ label, strokes }) =>
                <button type="button" key={label} onClick={(event) => tapScore(event, strokes)}>{label}</button>)}
              <button type="button" className="quick-keypad-more" onClick={closeMore}>Back</button>
            </> : <>
              {keypadOptions(mode, par).map(({ label, strokes, tone }) =>
                <button type="button" key={label} data-tone={tone} disabled={strokes === null}
                  onClick={(event) => { if (strokes !== null) tapScore(event, strokes); }}>{label}</button>)}
              <button type="button" className="quick-keypad-more" ref={moreButtonRef} disabled={unavailable}
                aria-expanded={false} onClick={() => setMore(true)}>MORE</button>
            </>}
          </div>
        </div>
        <footer className="quick-score-footer">
          {allComplete && <p role="status">All scorecards completed</p>}
          <div>
            <button type="button" className="secondary-button" disabled={!canUndo} onClick={undo}>Undo</button>
            <button type="button" className="secondary-button" disabled={previousScore === null} onClick={() => editScore(null)}>Clear Hole</button>
            {allComplete ?
              <button type="button" className="primary-button" onClick={onContinue}>Continue to Winners →</button> :
              <button type="button" className="primary-button" disabled={!nextPlayer} onClick={() => { if (nextPlayer) selectPlayer(nextPlayer); }}>Next Player →</button>}
          </div>
        </footer>
      </>)}
    </dialog>
    {cardAction && <QuickScoreCardConfirmation action={cardAction.kind} playerName={activeRow ? displayName(activeRow) : "Player"}
      roundLabel={roundLabel} scores={cardAction.scores} pars={pars} stale={staleCardAction} onCancel={closeCardAction} onConfirm={confirmCardAction} />}
  </>;
}

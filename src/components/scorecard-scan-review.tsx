"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { mergeScanRows } from "@/lib/scorecard-layout";
import {
  assessCourse, detectScoreFormat, evaluateScoreRow, planScanImport, playerMatches, reliable, scanPar, scanTargets, totalKinds,
  type Box, type ImportChoice, type ScanChange, type ScanImportMode, type ScanResult, type ScanRow, type ScoreFormat,
} from "@/lib/scan-scorecard";
import type { Player } from "@/lib/scoring";

export function ScanImage({ source, region, className }: { source: HTMLCanvasElement; region?: Box; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const box = region ?? { x: 0, y: 0, width: source.width, height: source.height };
    canvas.width = Math.round(box.width);
    canvas.height = Math.round(box.height);
    canvas.getContext("2d")?.drawImage(source, box.x, box.y, box.width, box.height, 0, 0, canvas.width, canvas.height);
    return () => { canvas.width = canvas.height = 0; };
  }, [region, source]);
  return <canvas ref={ref} className={className} role="img" aria-label={region ? "Selected score from the original photo" : "Original scorecard photo"} />;
}

type Props = {
  scan: ScanResult; source: HTMLCanvasElement; players: Player[]; pars: number[]; courseName: string;
  onBack: () => void; onApply: (changes: ScanChange[]) => boolean;
};

export function ScorecardScanReview({ scan, source, players, pars, courseName, onBack, onApply }: Props) {
  const [rows, setRows] = useState(scan.rows);
  const [format, setFormat] = useState<ScoreFormat | "auto">("auto");
  const [mode, setMode] = useState<ScanImportMode>("players-scores");
  const [choices, setChoices] = useState<Record<string, ImportChoice>>({});
  const [photoCell, setPhotoCell] = useState<Box>();
  const [fullPhoto, setFullPhoto] = useState(false);
  const [confirmedCourse, setConfirmedCourse] = useState(false);
  const [confirmedReview, setConfirmedReview] = useState(false);
  const [confirmedReplace, setConfirmedReplace] = useState(false);
  const [failed, setFailed] = useState(false);
  const course = assessCourse(scan, courseName, pars);
  const courseConflict = course.courseMismatch || !!course.different.length;
  const verifiedPars = course.verified || (course.validRound && confirmedCourse && !courseConflict) ? pars : [];
  const draft = rows.filter((row) => choices[row.id]?.target !== scanTargets.skip);
  const detection = detectScoreFormat(draft, verifiedPars);
  const selected = format === "auto" ? detection.format : format;
  const results = new Map(rows.map((row) => [row.id, selected ? evaluateScoreRow(row, selected, verifiedPars) : null]));
  const plan = planScanImport(players, rows.map((row) => ({
    id: row.id, name: row.name.text, scores: results.get(row.id)?.scores ?? Array(18).fill(null),
    allowExactMatch: !!reliable(row.name), choice: choices[row.id],
  })), mode);
  const availableCells = rows.reduce((count, row) => count + row.holes.filter((cell) => !!cell.text).length, 0);
  const replacements = plan.entries.some(({ target, changes }) => target && changes.some(({ hole }) => target.scores[hole] !== null));
  const invalidScores = draft.some((row) => results.get(row.id)?.invalid.length);
  const validCourse = selected === "relative" ? verifiedPars.length === 18 : !courseConflict || confirmedCourse;
  const ready = !!selected && validCourse && !invalidScores && !!plan.entries.length && !plan.errors.size && confirmedReview && (!replacements || confirmedReplace);

  const editRow = (id: string, update: (row: ScanRow) => ScanRow) => {
    setRows((previous) => previous.map((row) => row.id === id ? update(row) : row));
    setConfirmedReview(false);
    setConfirmedReplace(false);
  };
  const choose = (id: string, choice: ImportChoice) => {
    setChoices((previous) => ({ ...previous, [id]: { ...previous[id], ...choice } }));
    setConfirmedReview(false);
    setConfirmedReplace(false);
  };
  const merge = (row: ScanRow, otherId: string) => {
    const other = rows.find((item) => item.id === otherId);
    if (!other) return;
    const combined = mergeScanRows(row, other);
    if (combined) {
      setRows((previous) => previous.flatMap((item) => item.id === row.id ? [combined] : item.id === otherId ? [] : [item]));
      setConfirmedReview(false);
    }
  };
  const submit = () => { if (ready && !onApply(plan.entries)) setFailed(true); };

  return <>
    <div className="scan-review-options">
      <div><h3>Review scorecard</h3><p>{rows.length} player {rows.length === 1 ? "row" : "rows"} · {availableCells} recognized score cells · {scan.mapping === "guided" ? "Guided hole mapping" : "Printed hole headers located"}</p></div>
      <label>Import mode<select value={mode} onChange={(event) => {
        setMode(event.target.value as ScanImportMode);
        setChoices({});
        setConfirmedReview(false);
        setConfirmedReplace(false);
      }}><option value="players-scores">Players + Scores</option><option value="scores-only">Scores Only</option></select></label>
      <label>Score format<select value={format} onChange={(event) => {
        setFormat(event.target.value as ScoreFormat | "auto");
        setConfirmedReview(false);
        setConfirmedReplace(false);
      }}><option value="auto">Auto Detect</option><option value="actual">Actual Strokes</option><option value="relative">Relative to PAR</option></select></label>
    </div>
    <div className="scan-verification">
      <p><strong>{selected ? selected === "relative" ? "Relative to PAR" : "Actual Strokes" : "Score format requires review"}</strong>{selected && (format === "auto" ? " detected using printed totals." : " selected for this card.")}</p>
      {detection.conflict && <p className="scan-warning">Player rows suggest different score formats. Check the values and choose one format for this card.</p>}
      {!selected && !detection.conflict && <p>Check the photo and choose a format if the printed totals can’t verify it.</p>}
      <p>Course on photo: <strong>{scan.course || "Unavailable"}</strong> · Selected: <strong>{courseName || "Unavailable"}</strong></p>
      <p>Hole PAR sequence: <strong>{course.verified ? "Verified" : courseConflict ? "Review required" : "Not fully recognized"}</strong>{course.verified && ` · PAR ${pars.reduce((sum, par) => sum + par, 0)}`}</p>
      {!!course.different.length && <p className="scan-warning">PAR differs on {course.different.map((hole) => `H${hole} (${scanPar(scan.pars[hole])} printed / ${pars[hole - 1]} selected)`).join(", ")}.</p>}
      {course.courseMismatch && <p className="scan-warning">The detected course differs from this round’s course.</p>}
      {courseConflict && <p>For relative scores, return to Score Entry and select the correct course or rescan the PAR row.</p>}
      {!course.verified && ((course.validRound && !courseConflict) || (courseConflict && selected === "actual")) &&
        <label className="scan-check"><input type="checkbox" checked={confirmedCourse} onChange={(event) => { setConfirmedCourse(event.target.checked); setConfirmedReview(false); }} />
          {courseConflict ? "I confirmed this round is the correct destination for these actual strokes." : "I compared all 18 hole PAR values on the photo with this round’s course."}
        </label>}
      {!course.verified && course.validRound && !courseConflict && <p className="scan-par-sequence">Round PAR · OUT {pars.slice(0, 9).join(" ")} · IN {pars.slice(9).join(" ")}</p>}
    </div>
    <div className="scan-review-layout">
      <aside className="scan-photo-side">
        <button className="secondary-button" type="button" aria-pressed={fullPhoto} onClick={() => setFullPhoto(!fullPhoto)}>{fullPhoto ? "Fit original photo" : "Enlarge original photo"}</button>
        <div className={fullPhoto ? "scan-original enlarged" : "scan-original"}><ScanImage source={source} /></div>
        {photoCell && <div className="scan-cell-crop"><ScanImage source={source} region={photoCell} /></div>}
      </aside>
      <div className="scan-review-players">
        {rows.map((row, index) => {
          const result = results.get(row.id);
          const match = playerMatches(row.name.text, players);
          const selection = choices[row.id]?.target ?? (reliable(row.name) && match.exact.length === 1 ? match.exact[0].id : "");
          const entry = plan.entries.find((item) => item.rowId === row.id);
          const skipped = selection === scanTargets.skip;
          const existing = players.find((player) => player.id === selection) ?? entry?.target;
          const hasScores = existing?.scores.some((score) => score !== null);
          const needsReview = row.holes.filter((cell, hole) => !cell.text || !reliable(cell) || result?.invalid.includes(hole)).length;
          return <section className="scan-review-player" key={row.id} aria-label={`Detected player ${index + 1}`}>
            <div className="scan-player-fields">
              <label>Recognized name<input value={row.name.text} onChange={(event) => editRow(row.id, (item) => ({ ...item, name: { ...item.name, text: event.target.value, edited: true } }))} /></label>
              <label>Assign to<select value={selection} onChange={(event) => choose(row.id, { target: event.target.value || undefined })}>
                <option value="">Select player</option>
                {players.filter((player) => !!player.name.trim()).map((player) => <option value={player.id} key={player.id}>{player.name}{match.suggestions.includes(player) ? " · possible match" : ""}{players.filter((other) => other.name === player.name).length > 1 ? ` (row ${players.indexOf(player) + 1})` : ""}</option>)}
                {mode === "players-scores" && <option value={scanTargets.add}>Confirm new player</option>}
                <option value={scanTargets.skip}>Skip player</option>
              </select></label>
              {!skipped && hasScores && <label>Existing scores<select value={choices[row.id]?.policy ?? "fill"} onChange={(event) => choose(row.id, { policy: event.target.value as ImportChoice["policy"] })}>
                <option value="fill">Fill Missing Holes Only</option><option value="replace">Replace Scores</option>
              </select></label>}
            </div>
            {!skipped && <>
              {row.unpaired && <label className="scan-join">One nine was recognized. Join with
                <select value="" onChange={(event) => merge(row, event.target.value)}><option value="">Select matching row</option>
                  {rows.filter((other) => other.id !== row.id && other.unpaired && mergeScanRows(row, other)).map((other) => <option key={other.id} value={other.id}>{other.name.text || `Row ${other.id}`}</option>)}
                </select>
              </label>}
              <div className="scan-row-status"><span>{needsReview ? `${needsReview} cells to review` : "Hole values recognized"}</span>{!reliable(row.name) && <span>Check name</span>}{hasScores && <span>Existing scores on file</span>}</div>
              <div className="scan-hole-grid">
                {row.holes.map((cell, hole) => {
                  const invalid = result?.invalid.includes(hole);
                  const attention = invalid || !cell.text || !reliable(cell);
                  return <label key={hole} data-attention={attention}>
                    <span>H{hole + 1}</span>
                    <input aria-label={`${row.name.text || "Player " + (index + 1)}, raw hole ${hole + 1}`} inputMode="text" maxLength={5}
                      value={cell.text} placeholder="–" aria-invalid={invalid || undefined} onFocus={() => setPhotoCell(cell.box)}
                      onChange={(event) => editRow(row.id, (item) => ({ ...item, holes: item.holes.map((value, position) => position === hole ? { ...value, text: event.target.value, edited: true } : value) }))} />
                    {selected === "relative" && <small aria-label="Actual strokes">{result?.scores[hole] ?? "–"}</small>}
                  </label>;
                })}
              </div>
              <div className="scan-totals">
                {totalKinds.map((kind, position) => {
                  const validation = result?.totals[position];
                  return <label key={kind}><strong>{kind === "front" ? "Front" : kind === "back" ? "Back" : "Gross"} {validation?.calculated ?? "–"}</strong>
                    <span data-status={validation?.status}>{validation?.status === "verified" ? "Verified" : validation?.status === "mismatch" ? "Mismatch" : "Not available"}</span>
                    <input aria-label={`${row.name.text || "Player " + (index + 1)}, printed ${kind}`} value={row.totals[kind]?.text ?? ""} placeholder="Printed total"
                      onFocus={() => setPhotoCell(row.totals[kind]?.box)} onChange={(event) => editRow(row.id, (item) => ({
                        ...item, totals: { ...item.totals, [kind]: { ...item.totals[kind], text: event.target.value, edited: true } },
                      }))} />
                  </label>;
                })}
              </div>
              {entry && <p className="scan-row-status">{entry.target ? entry.target.name.trim() ? "Matching roster player" : "Uses an unnamed roster slot" : "Creates a player"} · Changes {entry.changes.map(({ hole }) => `H${hole + 1}`).join(", ")}</p>}
              {plan.errors.has(row.id) && <p className="scan-warning">{plan.errors.get(row.id)}</p>}
            </>}
          </section>;
        })}
      </div>
    </div>
    <div className="scan-confirmation">
      <p>{plan.entries.length} players to update · {plan.entries.reduce((count, entry) => count + entry.changes.length, 0)} hole changes · {plan.newCount} new roster records</p>
      {selected && plan.entries.length === 0 && !plan.errors.size && <p>There are no new scores to import with these selections.</p>}
      <label className="scan-check"><input type="checkbox" checked={confirmedReview} onChange={(event) => setConfirmedReview(event.target.checked)} />I verified this round and checked the players, holes, blanks, and total discrepancies against the photo.</label>
      {replacements && <label className="scan-check"><input type="checkbox" checked={confirmedReplace} onChange={(event) => setConfirmedReplace(event.target.checked)} />Replace the existing hole scores listed above.</label>}
      {failed && <p className="scan-warning" role="alert">The round or roster changed. Close Smart Scan and start again.</p>}
      <div className="scan-actions"><button type="button" className="secondary-button" onClick={onBack}>Adjust photo or alignment</button><button type="button" className="primary-button" disabled={!ready} onClick={submit}>Confirm &amp; Import {plan.entries.length || ""} {plan.entries.length === 1 ? "Player" : "Players"}</button></div>
    </div>
  </>;
}

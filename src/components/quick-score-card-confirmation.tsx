"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { previewScoreSwap, type SwapMethod } from "@/lib/quick-score-entry";
import { clearScoreValues } from "@/lib/score-clipboard";
import type { Player } from "@/lib/scoring";

type Props = {
  action: "swap" | "clear";
  playerName: string;
  roundLabel?: string;
  scores: Player["scores"];
  pars: number[];
  stale: boolean;
  onCancel: () => void;
  onConfirm: (scores: Player["scores"]) => void;
};

export function QuickScoreCardConfirmation({ action, playerName, roundLabel, scores, pars, stale, onCancel, onConfirm }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [method, setMethod] = useState<SwapMethod>("strokes");
  const swap = action === "swap";
  const preview = swap ? previewScoreSwap(scores, pars, method) : { scores: clearScoreValues(scores), issues: [] };
  useLayoutEffect(() => {
    const panel = dialogRef.current;
    panel?.showModal();
    return () => panel?.close();
  }, []);

  return <dialog ref={dialogRef} className="quick-card-confirmation reset-dialog" aria-labelledby="quick-card-confirmation-title"
    onCancel={(event) => { event.preventDefault(); onCancel(); }}>
    <h2 id="quick-card-confirmation-title">{swap ? "Swap OUT & IN" : `Clear all scores for ${playerName}?`}</h2>
    <p>{swap && playerName}{swap && roundLabel && " · "}{roundLabel}</p>
    {swap ? <>
      <div className="quick-segmented" role="group" aria-label="Swap method">
        <button type="button" aria-pressed={method === "strokes"} onClick={() => setMethod("strokes")}>Actual Strokes</button>
        <button type="button" aria-pressed={method === "relative"} onClick={() => setMethod("relative")}>Relative to PAR</button>
      </div>
      <div className="quick-swap-previews">
        {([0, 9] as const).map((start) => <table className="quick-swap-preview" key={start}>
          <caption>{start === 0 ? "OUT" : "IN"}</caption>
          <thead><tr><td />{scores.slice(start, start + 9).map((_, offset) => <th scope="col" key={offset}>{start + offset + 1}</th>)}</tr></thead>
          <tbody>{([["Before", scores], ["After", preview.scores]] as const).map(([label, values]) =>
            <tr key={label}><th scope="row">{label}</th>
              {values.slice(start, start + 9).map((value, offset) => <td key={offset}>{value ?? "–"}</td>)}
            </tr>)}</tbody>
        </table>)}
      </div>
    </> : <p>All 18 hole scores for this round will be cleared. Player details will be preserved.</p>}
    {preview.issues.length > 0 && <ul className="quick-card-issues" aria-label="Swap blocked">
      {preview.issues.map((issue) => <li key={issue}>{issue}</li>)}
    </ul>}
    {stale && <p role="alert">The scorecard changed. Close this confirmation and try again.</p>}
    <div className="quick-card-confirmation-actions">
      <button type="button" className="secondary-button" onClick={onCancel}>Cancel</button>
      <button type="button" className={swap ? "primary-button" : "reset-confirm-button"} disabled={stale || preview.issues.length > 0}
        onClick={() => onConfirm(preview.scores)}>{swap ? "Confirm Swap" : "Clear All Scores"}</button>
    </div>
  </dialog>;
}

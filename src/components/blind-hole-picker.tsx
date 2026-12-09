"use client";

import { holesFromNine, isValidBlindHoles, type BlindHoleSide, type JackpotSettings } from "@/lib/jackpot";

const sides = [
  { side: "front", short: "OUT", label: "OUT — First Nine", start: 1 },
  { side: "back", short: "IN", label: "IN — Second Nine", start: 10 },
] as const;

type Props = {
  settings: JackpotSettings;
  onCountChange: (side: BlindHoleSide, count: number) => void;
  onToggle: (side: BlindHoleSide, hole: number) => void;
  onLock: () => void;
};

export function BlindHolePicker({ settings, onCountChange, onToggle, onLock }: Props) {
  const { blindHoles, blindHoleCounts, locked, revealed } = settings;
  if (locked) return <div className="blind-hole-setup blind-hole-picker">
    <p className="jackpot-locked">Locked · OUT {blindHoleCounts.front} · IN {blindHoleCounts.back}</p>
    {revealed && <p>Blind holes {blindHoles.map((hole) => `H${hole}`).join(" · ")}</p>}
  </div>;
  return <div className="blind-hole-setup blind-hole-picker">
    <div className="blind-hole-grids">
      {sides.map(({ side, short, label, start }) => {
        const selected = holesFromNine(blindHoles, side);
        const required = blindHoleCounts[side];
        const complete = selected.length >= required;
        return <fieldset key={side}>
          <legend>{label}</legend>
          <div className="blind-hole-quantity">
            <label>{short} quantity<select aria-label={`Number of ${short} Blind Holes`} value={required} onChange={(event) => onCountChange(side, Number(event.target.value))}>
              {Array.from({ length: 9 }, (_, index) => index + 1).map((count) =>
                <option key={count} disabled={count < selected.length} value={count}>{count}</option>)}
            </select></label>
            <span aria-live="polite">{selected.length}/{required} selected</span>
          </div>
          <div className="blind-hole-grid">
            {Array.from({ length: 9 }, (_, index) => start + index).map((hole) => {
              const active = selected.includes(hole);
              return <button key={hole} type="button" aria-label={`Select hole ${hole}`} aria-pressed={active} disabled={complete && !active}
                onClick={() => onToggle(side, hole)}>{hole}</button>;
            })}
          </div>
        </fieldset>;
      })}
    </div>
    <div className="blind-hole-controls">
      <small>{sides.some(({ side }) => holesFromNine(blindHoles, side).length > 1)
        ? "Deselect holes before reducing the quantity below the selected count."
        : "Locked selections stay hidden until revealed."}</small>
      <button type="button" className="primary-button" disabled={!isValidBlindHoles(blindHoles, blindHoleCounts)} onClick={onLock}>Lock Blind Holes</button>
    </div>
  </div>;
}

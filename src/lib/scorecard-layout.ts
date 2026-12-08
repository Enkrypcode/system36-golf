import { emptyCell, normalizeScanName, scanHoles, scanNumber, type Box, type ScanCell, type ScanRow } from "./scan-scorecard.ts";

export type ScanWord = ScanCell & { box: Box };
export type ScanPoint = { x: number; y: number };
export type GridGuide = { points: ScanPoint[]; count: number; players: number; parRow: boolean; totals: boolean };
export type SectionRow = { name: ScanCell; holes: ScanCell[]; total?: ScanCell; gross?: ScanCell };
export type Section = { rows: SectionRow[]; pars: ScanCell[]; start: 0 | 9 };

const midpoint = (word: ScanWord) => word.box.x + word.box.width / 2;
const verticalCenter = (word: ScanWord) => word.box.y + word.box.height / 2;
const joined = (words: ScanWord[]) => words.map(({ text }) => text).join(" ");
const excluded = /^(hole|holes|par\b|handicap\b|hdcp\b|hcp\b|stroke\b|index\b|si$|yards?\b|meters?\b|net\b|nett\b|stableford\b|points\b|gross\b|total\b|out$|in$|tee\b|white\b|red\b|blue\b|black\b|gold\b|men\b|women\b)/i;

export function textLines(words: ScanWord[]): ScanWord[][] {
  const lines: ScanWord[][] = [];
  const heights = words.map(({ box }) => box.height).sort((a, b) => a - b);
  const tolerance = Math.max(4, (heights[Math.floor(heights.length / 2)] ?? 10) * .58);
  for (const word of [...words].sort((a, b) => verticalCenter(a) - verticalCenter(b))) {
    const previous = lines.at(-1);
    if (previous && verticalCenter(word) - verticalCenter(previous[0]) <= tolerance) previous.push(word);
    else lines.push([word]);
  }
  return lines.map((line) => line.sort((a, b) => midpoint(a) - midpoint(b)));
}

function headerSequence(line: ScanWord[], beginning: number, excludeBefore = -Infinity) {
  const numbers = line.filter((word) => midpoint(word) > excludeBefore && /^\d{1,2}$/.test(word.text));
  for (let index = 0; index <= numbers.length - 9; index++) {
    const group = numbers.slice(index, index + 9);
    if (!group.every((word, offset) => Number(word.text) === beginning + offset)) continue;
    const steps = group.slice(1).map((word, offset) => midpoint(word) - midpoint(group[offset])).sort((a, b) => a - b);
    if (steps[0] > 0 && steps.every((step) => step >= steps[4] * .5 && step <= steps[4] * 2.5)) return group;
  }
}

function readSection(lines: ScanWord[][], header: ScanWord[], start: 0 | 9, nameCutoff: number, rightLimit: number, totalHeader: ScanWord[], assumeTotals = true) {
  const centers = header.map(midpoint);
  const spacing = (centers[8] - centers[0]) / 8;
  const cellFor = (line: ScanWord[], center: number) => {
    const tokens = line.filter((word) => Math.abs(midpoint(word) - center) < spacing * .39);
    if (tokens.length < 2) return tokens[0] ?? emptyCell();
    const value = tokens.map((token) => token.text).join("");
    const first = tokens[0].box;
    const last = tokens.at(-1)!.box;
    return /^[+\-−]?\d{1,3}(\/\d{1,2})?$/.test(value)
      ? { text: value, confidence: Math.min(...tokens.map(({ confidence }) => confidence ?? 0)), box: { ...first, width: last.x + last.width - first.x } }
      : emptyCell();
  };
  const startOfTotals = centers[8] + spacing * .45;
  const totalWords = totalHeader.filter((word) => midpoint(word) > startOfTotals && midpoint(word) < rightLimit);
  const totalLabel = totalWords.find(({ text }) => /^(out|in|front|back|total)$/i.test(text));
  const grossLabel = totalWords.find(({ text }) => /^(gross|total)$/i.test(text) && text !== totalLabel?.text);
  let pars = Array.from({ length: 9 }, emptyCell);
  const rows: SectionRow[] = [];
  for (const line of lines) {
    const labels = line.filter((word) => midpoint(word) < nameCutoff);
    const label = joined(labels);
    const cells = centers.map((center) => cellFor(line, center));
    if (/\bpar\b/i.test(label) && !rows.length) { pars = cells; continue; }
    if (excluded.test(label) || !/\p{L}/u.test(label)) continue;
    if (cells.filter(({ text }) => scanNumber(text) !== null).length < 2) continue;
    const rowGlyphs = line.filter((word) => midpoint(word) >= centers[0] - spacing * .45 && midpoint(word) <= centers[8] + spacing * .45);
    const widths = rowGlyphs.map(({ box }) => box.height).sort((a, b) => a - b);
    const height = Math.min(spacing, (widths[Math.floor(widths.length / 2)] ?? spacing * .55) * 1.45);
    const rowY = rowGlyphs.reduce((sum, word) => sum + verticalCenter(word), 0) / rowGlyphs.length;
    const holes = cells.map((cell, index) => ({ ...cell, box: { x: centers[index] - spacing * .45, y: rowY - height / 2, width: spacing * .9, height } }));
    const trailing = line.filter((word) => midpoint(word) > startOfTotals && midpoint(word) < rightLimit);
    const nearestTotal = (center: number) => trailing.find((word) => Math.abs(midpoint(word) - center) < spacing * .45);
    rows.push({
      name: { text: label, confidence: Math.min(...labels.map(({ confidence }) => confidence ?? 0)) },
      holes,
      total: totalLabel || assumeTotals ? nearestTotal(totalLabel ? midpoint(totalLabel) : centers[8] + spacing) : undefined,
      ...(start === 9 && (grossLabel || assumeTotals) ? { gross: nearestTotal(grossLabel ? midpoint(grossLabel) : centers[8] + spacing * 2) } : {}),
    });
  }
  return { rows, pars, start } satisfies Section;
}

export function locateSections(words: ScanWord[]) {
  const lines = textLines(words);
  for (const [index, line] of lines.entries()) {
    const front = headerSequence(line, 1);
    if (!front) continue;
    const leftLimit = midpoint(front[0]) - (midpoint(front[1]) - midpoint(front[0])) * .45;
    const afterFront = midpoint(front[8]);
    const sameLine = headerSequence(line, 10, afterFront);
    if (sameLine) {
      const backLimit = midpoint(sameLine[0]) - (midpoint(sameLine[1]) - midpoint(sameLine[0])) * .45;
      const frontResult = readSection(lines.slice(index + 1), front, 0, leftLimit, backLimit, line, false);
      const backResult = readSection(lines.slice(index + 1), sameLine, 9, leftLimit, Infinity, line, false);
      if (frontResult.rows.length && backResult.rows.length) return { sections: [frontResult, backResult], title: lines.slice(0, index).map(joined) };
    }
    const next = lines.slice(index + 1).findIndex((later) => headerSequence(later, 10) || (/\bIN\b/i.test(joined(later)) && headerSequence(later, 1)));
    if (next < 0) continue;
    const backIndex = index + 1 + next;
    const backLine = lines[backIndex];
    const back = headerSequence(backLine, 10) ?? headerSequence(backLine, 1)!;
    const backLimit = midpoint(back[0]) - (midpoint(back[1]) - midpoint(back[0])) * .45;
    const first = readSection(lines.slice(index + 1, backIndex), front, 0, leftLimit, Infinity, line);
    const second = readSection(lines.slice(backIndex + 1), back, 9, backLimit, Infinity, backLine);
    if (first.rows.length && second.rows.length) return { sections: [first, second], title: lines.slice(0, index).map(joined) };
  }
  return null;
}

export function combineSections(sections: Section[]) {
  const pars = scanHoles.map(emptyCell);
  const rows: ScanRow[] = [];
  for (const section of sections) {
    section.pars.forEach((par, index) => { pars[section.start + index] = par; });
    for (const row of section.rows) {
      const key = normalizeScanName(row.name.text);
      const matches = rows.filter((item) => key && normalizeScanName(item.name.text) === key);
      let combined = section.start === 9 && matches.length === 1 && !matches[0].holes.slice(9).some((cell) => cell.text) ? matches[0] : undefined;
      if (!combined) {
        combined = { id: String(rows.length + 1), name: row.name, holes: scanHoles.map(emptyCell), totals: {} };
        rows.push(combined);
      }
      row.holes.forEach((cell, index) => { combined!.holes[section.start + index] = cell; });
      if (row.total) combined.totals[section.start === 0 ? "front" : "back"] = row.total;
      if (row.gross) combined.totals.gross = row.gross;
      combined.unpaired = !combined.holes.slice(0, 9).some((cell) => cell.text) || !combined.holes.slice(9).some((cell) => cell.text);
    }
  }
  return { rows, pars };
}

export function mergeScanRows(front: ScanRow, back: ScanRow): ScanRow | null {
  const side = (row: ScanRow) => Number(row.holes.slice(0, 9).some((cell) => cell.text))
    + Number(row.holes.slice(9).some((cell) => cell.text)) * 2;
  const firstSide = side(front);
  const secondSide = side(back);
  if (!(firstSide === 1 && secondSide === 2) && !(firstSide === 2 && secondSide === 1)) return null;
  const holes = front.holes.map((cell, hole) => cell.text ? cell : back.holes[hole]);
  return { ...front, name: front.name.text ? front.name : back.name, holes, totals: { ...back.totals, ...front.totals }, unpaired: false };
}

export function guideBox(guide: GridGuide, column: number, row: number, width: number, height = .76): Box {
  const [topLeft, topRight, bottomLeft, bottomRight] = guide.points;
  const down = row / (guide.players + Number(guide.parRow));
  const left = { x: topLeft.x + (bottomLeft.x - topLeft.x) * down, y: topLeft.y + (bottomLeft.y - topLeft.y) * down };
  const right = { x: topRight.x + (bottomRight.x - topRight.x) * down, y: topRight.y + (bottomRight.y - topRight.y) * down };
  const across = column / (guide.count - 1);
  const cellWidth = (right.x - left.x) / (guide.count - 1);
  const cellHeight = ((bottomLeft.y - topLeft.y) * (1 - across) + (bottomRight.y - topRight.y) * across) / (guide.players + Number(guide.parRow));
  return {
    x: left.x + (right.x - left.x) * across - cellWidth * width / 2,
    y: left.y + (right.y - left.y) * across - cellHeight * height / 2,
    width: cellWidth * width,
    height: cellHeight * height,
  };
}

export function validGuide(guide: GridGuide) {
  if (guide.points.length !== 4) return false;
  const [tl, tr, bl, br] = guide.points;
  return tr.x > tl.x + (guide.count - 1) * 7 && br.x > bl.x + (guide.count - 1) * 7 && bl.y > tl.y + 7 && br.y > tr.y + 7;
}

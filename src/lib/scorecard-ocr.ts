import type { Worker } from "tesseract.js";
import { combineSections, guideBox, locateSections, type GridGuide, type ScanWord, type SectionRow } from "./scorecard-layout.ts";
import { emptyCell, normalizeScanName, scanNumber, type Box, type ScanCell, type ScanResult } from "./scan-scorecard.ts";

export type ScanGuides = { front: GridGuide; back?: GridGuide };
export type ScanProgress = { label: string; fraction: number };

export function makeCanvas(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

export async function openScorecardImage(file: Blob) {
  if (!file.size || file.size > 25 * 1024 * 1024) throw Error("Choose a photograph under 25 MB.");
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode().catch(() => { throw Error("Unable to open this photo. Choose JPEG, PNG or WebP. For HEIC, export or capture a JPEG."); });
    if (image.width < 240 || image.height < 120) throw Error("This image is too small. Retake the photo with the score grid filling the frame.");
    if (image.width * image.height > 50_000_000) throw Error("This photo is too large to process. Choose a photo under 50 megapixels.");
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function prepareScorecard(source: HTMLImageElement, rotation: number) {
  const scale = Math.min(1, 2400 / Math.max(source.width, source.height));
  const width = Math.round(source.width * scale);
  const height = Math.round(source.height * scale);
  const swap = rotation % 180 !== 0;
  const image = makeCanvas(swap ? height : width, swap ? width : height);
  const context = image.getContext("2d")!;
  context.fillStyle = "white";
  context.fillRect(0, 0, image.width, image.height);
  context.translate(image.width / 2, image.height / 2);
  context.rotate(rotation * Math.PI / 180);
  context.drawImage(source, -width / 2, -height / 2, width, height);
  return image;
}

function cropForReading(source: HTMLCanvasElement, box: Box, role: "name" | "score" | "par" | "total") {
  // Keep the original canvas for review. The OCR copy gets a white margin and polarity normalization.
  const scale = Math.min(4, 88 / box.height);
  const width = Math.max(1, Math.round(box.width * scale));
  const height = Math.max(1, Math.round(box.height * scale));
  const margin = 18;
  const canvas = makeCanvas(width + margin * 2, height + margin * 2);
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.fillStyle = "white";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingQuality = "high";
  context.drawImage(source, box.x, box.y, box.width, box.height, margin, margin, width, height);
  const tile = context.getImageData(margin, margin, width, height);
  const histogram = new Uint32Array(256);
  let colored = 0;
  for (let index = 0; index < tile.data.length; index += 4) {
    const red = tile.data[index], green = tile.data[index + 1], blue = tile.data[index + 2];
    const gray = Math.round(.299 * red + .587 * green + .114 * blue);
    if (red - blue > 55 && green - blue > 30) colored++;
    histogram[gray]++;
    tile.data[index] = gray;
  }
  const count = width * height;
  const bounds = [.008, .5, .975];
  let sum = 0;
  const percentiles = new Map<number, number>();
  for (let value = 0; value < 256; value++) {
    sum += histogram[value];
    for (const fraction of bounds) {
      if (sum >= fraction * count && !percentiles.has(fraction)) percentiles.set(fraction, value);
    }
  }
  const low = percentiles.get(.008) ?? 0;
  const mid = percentiles.get(.5) ?? 128;
  const high = percentiles.get(.975) ?? 255;
  const range = Math.max(high - low, 28);
  const invert = mid - low < (high - mid) * .65;
  const columns = new Uint16Array(width);
  const tops = new Uint16Array(width).fill(height);
  const bottoms = new Uint16Array(width);
  for (let index = 0; index < tile.data.length; index += 4) {
    const luminance = Math.max(0, Math.min(255, (tile.data[index] - low) * 255 / range));
    const pixel = invert ? 255 - luminance : luminance;
    tile.data[index] = tile.data[index + 1] = tile.data[index + 2] = pixel;
    if (pixel < 120) {
      const x = index / 4 % width;
      const y = Math.floor(index / 4 / width);
      columns[x]++;
      tops[x] = Math.min(tops[x], y);
      bottoms[x] = y;
    }
  }
  const occupied = Array.from(columns, (pixels) => pixels > height * .035);
  const runs: Array<{ left: number; right: number; top: number; bottom: number }> = [];
  for (const [x, ink] of occupied.entries()) {
    if (!ink) continue;
    const previous = runs.at(-1);
    if (previous?.right === x - 1) {
      previous.right = x;
      previous.top = Math.min(previous.top, tops[x]);
      previous.bottom = Math.max(previous.bottom, bottoms[x]);
    } else {
      runs.push({ left: x, right: x, top: tops[x], bottom: bottoms[x] });
    }
  }
  const components = runs.filter(({ left, right }) => right - left + 1 > height * .045);
  const [first, digit] = components;
  const singleGlyph = components.length === 1 && first.right - first.left < height * .65;
  const signHeight = first ? first.bottom - first.top + 1 : 0;
  const signCenter = first ? (first.top + first.bottom) / 2 : 0;
  const digitHeight = digit ? digit.bottom - digit.top + 1 : 0;
  const leadingMinus = !!digit && digitHeight > height * .3 && signHeight < digitHeight * .28
    && first.right - first.left + 1 > signHeight * 1.6
    && signCenter > digit.top + digitHeight * .24 && signCenter < digit.bottom - digitHeight * .2;
  context.putImageData(tile, margin, margin);
  return {
    canvas, singleGlyph, minusDigitStart: leadingMinus ? margin + digit.left : null,
    minusFollowedBySingleDigit: leadingMinus && components.length === 2,
    ambiguousSymbol: role === "score" && colored / count > .045, clear: high - low < 14,
  };
}

export async function recognizeScorecard(
  source: HTMLCanvasElement, crop: Box, courseNames: string[], guides: ScanGuides | null,
  signal: AbortSignal, report: (progress: ScanProgress) => void,
): Promise<ScanResult> {
  const runtime = await import("tesseract.js");
  signal.throwIfAborted();
  const assets = new URL("/scorecard-ocr/v7/", location.origin).href;
  let worker: Worker | undefined;
  const stop = () => { void worker?.terminate().catch(() => {}); };
  signal.addEventListener("abort", stop, { once: true });
  let loading = true;
  try {
    let reportFailure: (error: Error) => void = () => {};
    const workerFailure = new Promise<never>((_, reject) => { reportFailure = reject; });
    const initializing = runtime.createWorker("eng", runtime.OEM.LSTM_ONLY, {
      workerPath: assets + "worker.min.js",
      corePath: assets,
      langPath: assets.slice(0, -1),
      workerBlobURL: false,
      cachePath: "enkryp-scorecard-ocr-v7",
      logger: ({ status, progress }) => {
        if (loading && !signal.aborted) report({ label: "Preparing local text recognition", fraction: status === "initializing api" ? .16 : progress * .12 });
      },
      errorHandler: () => reportFailure(new Error(loading ? "Unable to load local recognition. Check your connection to the app and retry." : "Recognition stopped. Crop the scorecard or try a smaller photo.")),
    }, { load_system_dawg: "0", load_freq_dawg: "0" });
    const cancelled = new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    void initializing.then((pending) => { if (signal.aborted) void pending.terminate().catch(() => {}); }, () => {});
    worker = await Promise.race([initializing, cancelled, workerFailure]);
    signal.throwIfAborted();
    loading = false;
    report({ label: "Finding hole columns and player rows", fraction: .2 });
    const pageBox = guides ? { x: 0, y: 0, width: source.width, height: source.height } : crop;
    const image = makeCanvas(Math.round(pageBox.width), Math.round(pageBox.height));
    image.getContext("2d")!.drawImage(source, pageBox.x, pageBox.y, pageBox.width, pageBox.height, 0, 0, image.width, image.height);
    await worker.setParameters({ tessedit_pageseg_mode: runtime.PSM.SPARSE_TEXT, user_defined_dpi: "300" });
    const { data } = await Promise.race([worker.recognize(image, {}, { blocks: true, text: true }), cancelled, workerFailure]);
    image.width = image.height = 0;
    const words: ScanWord[] = (data.blocks ?? []).flatMap((block) => block.paragraphs.flatMap((paragraph) => paragraph.lines.flatMap((line) => line.words.map((word) => ({
      text: word.text, confidence: word.confidence,
      box: { x: pageBox.x + word.bbox.x0, y: pageBox.y + word.bbox.y0, width: word.bbox.x1 - word.bbox.x0, height: word.bbox.y1 - word.bbox.y0 },
    })))));
    const detected = locateSections(words);
    const headerText = normalizeScanName((detected?.title ?? data.text.split("\n").slice(0, 12)).join(" "));
    const course = [...courseNames].sort((a, b) => b.length - a.length).find((name) => {
      const normalized = normalizeScanName(name);
      return normalized.length >= 5 && (" " + headerText + " ").includes(" " + normalized + " ");
    }) ?? "";

    const sections = guides ? [guides.front, ...(guides.back ? [guides.back] : [])] : [];
    const work = guides ? sections.reduce((size, guide) => size + guide.players * (guide.count + 1 + (guide.totals ? 2 : 0)) + (guide.parRow ? guide.count : 0), 0)
      : detected?.sections.reduce((size, section) => size + section.rows.length * 9, 0) ?? 0;
    let read = 0;
    type CellRole = "score" | "name" | "par" | "total";
    let currentSettings = "";
    const readCell = async (box: Box, role: CellRole): Promise<ScanCell> => {
      signal.throwIfAborted();
      if (box.x < 0 || box.y < 0 || box.x + box.width > source.width || box.y + box.height > source.height || box.width < 4 || box.height < 5) return emptyCell();
      report({ label: "Reading marked scorecard cells", fraction: Math.min(.99, .24 + .75 * ++read / work) });
      const tile = cropForReading(source, box, role);
      let digitsOnly: HTMLCanvasElement | undefined;
      try {
        if (tile.ambiguousSymbol) return { text: "", box, decorative: true };
        if (tile.clear) return { text: "", box };
        const minusMark = role === "score" && tile.minusDigitStart !== null;
        if (minusMark) {
          // OCR the number separately when the image has a distinct horizontal minus mark.
          const digitStart = tile.minusDigitStart!;
          const width = tile.canvas.width - digitStart;
          digitsOnly = makeCanvas(width + 18, tile.canvas.height);
          const context = digitsOnly.getContext("2d")!;
          context.fillStyle = "white";
          context.fillRect(0, 0, digitsOnly.width, digitsOnly.height);
          context.drawImage(tile.canvas, digitStart, 0, width, tile.canvas.height, 18, 0, width, tile.canvas.height);
        }
        const segmentation = role === "name" ? runtime.PSM.SINGLE_LINE : role === "score" && (tile.singleGlyph || tile.minusFollowedBySingleDigit)
          ? runtime.PSM.SINGLE_CHAR : runtime.PSM.SINGLE_WORD;
        const settings = role + segmentation;
        if (currentSettings !== settings) {
          await worker!.setParameters({
            tessedit_pageseg_mode: segmentation,
            tessedit_char_whitelist: role === "name" ? "" : role === "par" ? "0123456789/" : "0123456789+-−",
          });
          currentSettings = settings;
        }
        const result = await Promise.race([worker!.recognize(digitsOnly ?? tile.canvas), cancelled, workerFailure]);
        const raw = result.data.text.trim().replace(/\s+/g, " ");
        let text = raw;
        if (role === "name") text = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
        if (minusMark && /^\+?\d{1,2}$/.test(raw)) text = "-" + raw.replace(/^\+/, "");
        return { text, box, confidence: result.data.confidence, ...(minusMark ? { minusMark } : {}) };
      } finally {
        if (digitsOnly) digitsOnly.width = digitsOnly.height = 0;
        tile.canvas.width = tile.canvas.height = 0;
      }
    };
    if (!guides) {
      if (!detected) throw Error("Couldn’t identify both hole headers. Crop around the printed grid, or use Guided alignment to mark the hole columns.");
      for (const section of detected.sections) {
        for (const row of section.rows) {
          for (const [index, cell] of row.holes.entries()) {
            if (!cell.box) continue;
            const candidate = await readCell(cell.box, "score");
            const originalSigned = /^[+\-−–—]/.test(cell.text);
            const candidateSigned = /^[+\-−–—]/.test(candidate.text);
            if (candidate.minusMark && !candidateSigned && /^\d{1,2}$/.test(cell.text)) {
              row.holes[index] = { ...cell, text: "-" + cell.text };
            } else if (candidate.decorative || ((!originalSigned || candidateSigned) && scanNumber(candidate.text) !== null
              && (scanNumber(cell.text) === null || (candidate.confidence ?? 0) >= 65))) {
              row.holes[index] = candidate;
            }
          }
        }
      }
      report({ label: "Checking the recognized scorecard", fraction: 1 });
      return { ...combineSections(detected.sections), course, mapping: "automatic" };
    }
    const parsed = [];
    for (const [index, guide] of sections.entries()) {
      const pars: ScanCell[] = [];
      for (let hole = 0; hole < guide.count; hole++) {
        pars.push(guide.parRow ? await readCell(guideBox(guide, hole, 1, .98), "par") : emptyCell());
      }
      const rows: SectionRow[] = [];
      for (let player = 0; player < guide.players; player++) {
        const rowIndex = player + 1 + Number(guide.parRow);
        // Name space runs from the image edge to the first scoring column, capped to seven columns.
        const center = guideBox(guide, 0, rowIndex, 1, .82);
        const right = center.x - .1 * center.width;
        const left = Math.max(crop.x + center.width * .18, right - center.width * 7);
        const name = await readCell({ ...center, x: left, width: right - left }, "name");
        const holes: ScanCell[] = [];
        for (let hole = 0; hole < guide.count; hole++) {
          const cell = await readCell(guideBox(guide, hole, rowIndex, .85), "score");
          holes.push(scanNumber(cell.text) === null ? { ...cell, text: "" } : cell);
        }
        const total = guide.totals && guide.count === 9 ? await readCell(guideBox(guide, guide.count, rowIndex, .90), "total") : undefined;
        const gross = guide.totals && (guide.count === 18 || index === 1)
          ? await readCell(guideBox(guide, guide.count + Number(guide.count === 9), rowIndex, .90), "total") : undefined;
        rows.push({ name, holes, total, gross });
      }
      parsed.push({ rows, pars, start: index === 0 ? 0 as const : 9 as const });
    }
    report({ label: "Checking the recognized scorecard", fraction: 1 });
    return { ...combineSections(parsed), course, mapping: "guided" };
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}

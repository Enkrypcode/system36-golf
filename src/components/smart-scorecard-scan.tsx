"use client";

import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { ScanImage, ScorecardScanReview } from "@/components/scorecard-scan-review";
import { guideBox, validGuide, type GridGuide, type ScanPoint } from "@/lib/scorecard-layout";
import type { ScanChange, ScanResult } from "@/lib/scan-scorecard";
import type { ScanProgress } from "@/lib/scorecard-ocr";
import type { Player } from "@/lib/scoring";

type Props = {
  courseName: string; courseNames: string[]; roundLabel: string; players: Player[]; pars: number[];
  onClose: () => void; onImport: (entries: ScanChange[]) => boolean;
};
const fullCrop = { left: 0, top: 0, right: 0, bottom: 0 };
type Edge = keyof typeof fullCrop;
type Layout = "auto" | "two-nines" | "wide";
const guideLabels = ["first hole number", "last hole number", "first score on the last player row", "last score on the last player row"];
const photoTypes = "image/jpeg,image/png,image/webp,image/heic,image/heif,.jpg,.jpeg,.png,.webp,.heic,.heif";
const newGuide = (count: number): GridGuide => ({ count, players: 4, parRow: true, totals: true, points: [] });

export default function SmartScorecardScan({ courseName, courseNames, roundLabel, players, pars, onClose, onImport }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const capture = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const cameraStream = useRef<MediaStream | null>(null);
  const cameraRequest = useRef(0);
  const imageRequest = useRef(0);
  const scanJob = useRef<AbortController | null>(null);
  const [camera, setCamera] = useState<MediaStream | null>(null);
  const [cameraMessage, setCameraMessage] = useState("");
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [source, setSource] = useState<HTMLCanvasElement | null>(null);
  const [rotation, setRotation] = useState(0);
  const [loadingImage, setLoadingImage] = useState(false);
  const [crop, setCrop] = useState(fullCrop);
  const [layout, setLayout] = useState<Layout>("auto");
  const [front, setFront] = useState(() => newGuide(9));
  const [back, setBack] = useState(() => newGuide(9));
  const [section, setSection] = useState<"front" | "back">("front");
  const [zoomPreview, setZoomPreview] = useState(false);
  const [progress, setProgress] = useState<ScanProgress | null>(null);
  const [result, setResult] = useState<ScanResult | null>(null);
  const [error, setError] = useState("");
  const [lastImport, setLastImport] = useState(0);
  const [batch, setBatch] = useState({ cards: 0, players: 0 });
  const activeGuide = section === "front" ? front : back;
  const editGuide = section === "front" ? setFront : setBack;

  useLayoutEffect(() => {
    const panel = dialog.current;
    panel?.showModal();
    return () => panel?.close();
  }, []);
  useEffect(() => {
    if (video.current && camera) video.current.srcObject = camera;
  }, [camera]);
  useEffect(() => () => {
    scanJob.current?.abort();
    cameraRequest.current++;
    imageRequest.current++;
    cameraStream.current?.getTracks().forEach((track) => track.stop());
  }, []);
  useEffect(() => () => {
    if (source) source.width = source.height = 0;
  }, [source]);

  const stopCamera = () => {
    cameraRequest.current++;
    cameraStream.current?.getTracks().forEach((track) => track.stop());
    cameraStream.current = null;
    setCamera(null);
  };
  const takePhoto = async () => {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setCameraMessage("The live view needs HTTPS. Use your device’s camera picker or upload a photo.");
      capture.current?.click();
      return;
    }
    const request = ++cameraRequest.current;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 } }, audio: false });
      if (request !== cameraRequest.current) { stream.getTracks().forEach((track) => track.stop()); return; }
      cameraStream.current = stream;
      setCamera(stream);
      setCameraMessage("");
    } catch {
      if (request === cameraRequest.current) setCameraMessage("Live camera unavailable. Use the device camera picker or upload a photo.");
    }
  };
  const resetAlignment = () => {
    setCrop(fullCrop);
    setFront(newGuide(layout === "wide" ? 18 : 9));
    setBack(newGuide(9));
    setSection("front");
  };
  const loadPhoto = async (file: Blob | undefined) => {
    if (!file) return;
    stopCamera();
    const request = ++imageRequest.current;
    setLoadingImage(true);
    setError("");
    try {
      const { openScorecardImage, prepareScorecard } = await import("@/lib/scorecard-ocr");
      const photo = await openScorecardImage(file);
      if (request !== imageRequest.current) return;
      setImage(photo);
      setSource(prepareScorecard(photo, 0));
      setRotation(0);
      setZoomPreview(false);
      setResult(null);
      resetAlignment();
    } catch (failure) {
      if (request === imageRequest.current) setError(failure instanceof Error ? failure.message : "Unable to open this photo.");
    } finally {
      if (request === imageRequest.current) setLoadingImage(false);
    }
  };
  const captureFrame = () => {
    const frame = video.current;
    if (!frame?.videoWidth) return;
    const canvas = document.createElement("canvas");
    canvas.width = frame.videoWidth;
    canvas.height = frame.videoHeight;
    canvas.getContext("2d")?.drawImage(frame, 0, 0);
    stopCamera();
    canvas.toBlob((blob) => { if (blob && dialog.current?.open) void loadPhoto(blob); }, "image/jpeg", .96);
  };
  const rotate = async (degrees: number) => {
    if (!image) return;
    const { prepareScorecard } = await import("@/lib/scorecard-ocr");
    setRotation(degrees);
    setSource(prepareScorecard(image, degrees));
    resetAlignment();
  };
  const chooseLayout = (next: Layout) => {
    setLayout(next);
    setFront(newGuide(next === "wide" ? 18 : 9));
    setBack(newGuide(9));
    setSection("front");
  };
  const markGuide = (event: MouseEvent<HTMLButtonElement>) => {
    if (!source || layout === "auto" || activeGuide.points.length === 4) return;
    const box = event.currentTarget.getBoundingClientRect();
    const point: ScanPoint = { x: (event.clientX - box.left) / box.width * source.width, y: (event.clientY - box.top) / box.height * source.height };
    editGuide((guide) => ({ ...guide, points: [...guide.points, point] }));
  };
  const canScan = !!source && (layout === "auto" || (validGuide(front) && (layout === "wide" || validGuide(back))));
  const scanPhoto = async () => {
    if (!source || !canScan || scanJob.current) return;
    const job = new AbortController();
    scanJob.current = job;
    const timeLimit = window.setTimeout(() => job.abort(new Error("Recognition took too long. Crop closer to the printed grid and try again.")), 150_000);
    setProgress({ label: "Loading Smart Scan", fraction: 0 });
    setError("");
    try {
      const { recognizeScorecard } = await import("@/lib/scorecard-ocr");
      const cropBox = {
        x: Math.round(source.width * crop.left / 100), y: Math.round(source.height * crop.top / 100),
        width: Math.round(source.width * (100 - crop.left - crop.right) / 100),
        height: Math.round(source.height * (100 - crop.top - crop.bottom) / 100),
      };
      if (cropBox.width < 160 || cropBox.height < 90) throw Error("Leave the entire score grid inside the crop.");
      const detected = await recognizeScorecard(source, cropBox, courseNames, layout === "auto" ? null : { front, ...(layout === "two-nines" ? { back } : {}) }, job.signal,
        (value) => { if (scanJob.current === job) setProgress(value); });
      if (!detected.rows.some((row) => row.holes.some((cell) => !!cell.text))) throw Error("No hole scores were readable. Retake the photo with even lighting or adjust the grid markers.");
      if (scanJob.current === job) {
        setResult(detected);
        dialog.current?.scrollTo(0, 0);
      }
    } catch (failure) {
      if (scanJob.current === job) setError(failure instanceof Error ? failure.message : "Recognition could not run. Try a smaller photo.");
    } finally {
      window.clearTimeout(timeLimit);
      if (scanJob.current === job) { scanJob.current = null; setProgress(null); }
    }
  };
  const cancelScan = () => {
    const job = scanJob.current;
    scanJob.current = null;
    job?.abort();
    setProgress(null);
  };
  const nextCard = () => {
    setLastImport(0);
    setResult(null);
    setImage(null);
    setSource(null);
    setError("");
    resetAlignment();
    dialog.current?.scrollTo(0, 0);
  };
  const apply = (entries: ScanChange[]) => {
    if (!onImport(entries)) return false;
    setLastImport(entries.length);
    setBatch((previous) => ({ cards: previous.cards + 1, players: previous.players + entries.length }));
    setResult(null);
    setImage(null);
    setSource(null);
    dialog.current?.scrollTo(0, 0);
    return true;
  };

  return <dialog className="scan-dialog" ref={dialog} aria-labelledby="scan-title" onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <header className="scan-header"><div><h2 id="scan-title">Smart Scan (Beta)</h2><p>{roundLabel}{courseName ? ` · ${courseName}` : ""}</p></div><button className="scan-close" type="button" aria-label="Close Smart Scan" onClick={onClose}>×</button></header>
    <div className="scan-panel-body">
      <input type="file" ref={upload} accept={photoTypes} className="scan-file-input" aria-label="Choose scorecard photograph"
        onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; void loadPhoto(file); }} />
      <input type="file" ref={capture} accept="image/*" capture="environment" className="scan-file-input" aria-label="Capture scorecard using device camera"
        onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; void loadPhoto(file); }} />
      {lastImport > 0 ? <section className="scan-start">
        <h3>{lastImport} {lastImport === 1 ? "player imported" : "players imported"}</h3>
        <p>Scorecards imported: {batch.cards} · Player rows imported: {batch.players}</p>
        <div className="scan-actions"><button type="button" className="secondary-button" onClick={onClose}>Return to Score Entry</button><button type="button" className="primary-button" onClick={nextCard}>Scan Next Scorecard</button></div>
      </section> : result && source ? <ScorecardScanReview scan={result} source={source} players={players} pars={pars} courseName={courseName} onBack={() => setResult(null)} onApply={apply} /> : <>
        <section className="scan-start">
          {!source && !camera && <h3>Capture or upload a golf scorecard</h3>}
          <p>Processed on your device. No photos are uploaded.</p>
          {!camera && <div className="scan-actions">
            <button type="button" className="primary-button" disabled={!!progress || loadingImage} onClick={() => void takePhoto()}>{source ? "Retake Photo" : "Take Photo"}</button>
            <button type="button" className="secondary-button" disabled={!!progress || loadingImage} onClick={() => upload.current?.click()}>{source ? "Replace Photo" : "Upload Photo"}</button>
            {!!cameraMessage && <button type="button" className="secondary-button" disabled={!!progress || loadingImage} onClick={() => capture.current?.click()}>Use Device Camera</button>}
          </div>}
          {!!cameraMessage && <p role="status">{cameraMessage}</p>}
          {loadingImage && <p role="status">Opening photo…</p>}
        </section>
        {camera && <div className="scan-camera"><div><video ref={video} autoPlay muted playsInline aria-label="Scorecard camera preview" /><span aria-hidden="true" /></div>
          <div className="scan-actions"><button className="secondary-button" type="button" onClick={stopCamera}>Cancel camera</button><button className="primary-button" type="button" onClick={captureFrame}>Capture Photo</button></div>
        </div>}
        {source && !camera && <section className="scan-preview">
          <div className="scan-preview-controls">
            <button type="button" className="secondary-button" disabled={!!progress} onClick={() => void rotate(rotation - 90)}>Rotate left</button>
            <button type="button" className="secondary-button" disabled={!!progress} onClick={() => void rotate(rotation + 90)}>Rotate right</button>
            <label>Grid layout<select value={layout} disabled={!!progress} onChange={(event) => chooseLayout(event.target.value as Layout)}>
              <option value="auto">Automatic</option><option value="two-nines">Guided alignment · OUT and IN</option><option value="wide">Guided alignment · 18 across</option>
            </select></label>
          </div>
          {layout !== "auto" && <div className="scan-guide-controls">
            {layout === "two-nines" && <div className="quick-segmented" role="group" aria-label="Grid to mark">
              <button type="button" aria-pressed={section === "front"} disabled={!!progress} onClick={() => setSection("front")}>OUT {validGuide(front) ? "✓" : ""}</button>
              <button type="button" aria-pressed={section === "back"} disabled={!!progress} onClick={() => setSection("back")}>IN {validGuide(back) ? "✓" : ""}</button>
            </div>}
            <label>Player rows<select value={activeGuide.players} disabled={!!progress} onChange={(event) => editGuide((guide) => ({ ...guide, players: Number(event.target.value) }))}>
              {[1, 2, 3, 4, 5, 6, 7, 8].map((value) => <option key={value}>{value}</option>)}
            </select></label>
            <label className="scan-check"><input type="checkbox" checked={activeGuide.parRow} disabled={!!progress} onChange={(event) => editGuide((guide) => ({ ...guide, parRow: event.target.checked }))} />PAR row under hole numbers</label>
            <label className="scan-check"><input type="checkbox" checked={activeGuide.totals} disabled={!!progress} onChange={(event) => editGuide((guide) => ({ ...guide, totals: event.target.checked }))} />Totals directly after the last hole</label>
            <button type="button" className="secondary-button" disabled={!!progress || !activeGuide.points.length} onClick={() => editGuide((guide) => ({ ...guide, points: [] }))}>Reset marks</button>
            <p className="scan-guide-hint" role="status">{activeGuide.points.length < 4 ? `Tap the center of the ${guideLabels[activeGuide.points.length]}.` : validGuide(activeGuide) ? "Grid marked. Check the highlighted score cells." : "Markers overlap or are out of order. Reset and try again."}</p>
          </div>}
          {layout !== "auto" && <button type="button" className="secondary-button" aria-pressed={zoomPreview} onClick={() => setZoomPreview(!zoomPreview)}>{zoomPreview ? "Fit preview" : "Enlarge preview"}</button>}
          <div className={zoomPreview && layout !== "auto" ? "scan-preview-scroll zoomed" : "scan-preview-scroll"}>
            <div className="scan-preview-image">
              <ScanImage source={source} />
              <div className="scan-crop-outline" style={{ left: crop.left + "%", top: crop.top + "%", right: crop.right + "%", bottom: crop.bottom + "%" }} aria-hidden="true" />
              {layout !== "auto" && <button className="scan-guide-surface" aria-label="Mark scorecard grid" type="button" onClick={markGuide} disabled={!!progress}>
                <svg aria-hidden="true" viewBox={`0 0 ${source.width} ${source.height}`}>
                  {validGuide(activeGuide) && Array.from({ length: activeGuide.players }, (_, row) => Array.from({ length: activeGuide.count }, (_, col) => {
                    const box = guideBox(activeGuide, col, row + 1 + Number(activeGuide.parRow), .8);
                    return <rect key={`${row}-${col}`} x={box.x} y={box.y} width={box.width} height={box.height} />;
                  }))}
                  {activeGuide.points.map((point, index) => <circle key={index} cx={point.x} cy={point.y} r={Math.max(source.width / 120, 5)} />)}
                </svg>
              </button>}
            </div>
          </div>
          <details className="scan-crop-tools"><summary>Crop photo</summary><p>Keep the hole headers, PAR, player names, and score totals inside the frame.</p>
            <div>{(Object.keys(crop) as Edge[]).map((edge) => <label key={edge}>{edge}<input aria-label={`Crop ${edge}`} type="range" min="0" max="85" step=".5" value={crop[edge]} disabled={!!progress}
              onChange={(event) => {
                const paired = edge === "left" ? "right" : edge === "right" ? "left" : edge === "top" ? "bottom" : "top";
                const value = Number(event.target.value);
                setCrop((previous) => ({ ...previous, [edge]: Math.min(value, 88 - previous[paired]) }));
              }} /></label>)}</div>
            <button type="button" className="secondary-button" disabled={!!progress} onClick={() => setCrop(fullCrop)}>Reset crop</button>
          </details>
          {progress ? <div className="scan-progress" role="status"><span>{progress.label}</span><progress max={1} value={progress.fraction} /><button className="secondary-button" onClick={cancelScan} type="button">Cancel processing</button></div> :
            <button className="primary-button scan-run" type="button" disabled={!canScan || loadingImage} onClick={() => void scanPhoto()}>Read Scorecard</button>}
        </section>}
        {error && <p className="scan-warning" role="alert">{error}</p>}
      </>}
    </div>
  </dialog>;
}

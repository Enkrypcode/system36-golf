// Run against a local dev or production server with Admin Mode configured.
// Set GOLF_SCORING_ADMIN_PASSWORD and optionally SCAN_URL, SCORECARD_PHOTO, CHROME_BIN.
// The optional private photo is read from the user's path and never copied to this repo.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { loadCourseCatalog } from "./course-catalog.ts";
import { serializeTournament, TOURNAMENT_STORAGE_KEY } from "./tournament-storage.ts";

const base = process.env.SCAN_URL ?? "http://127.0.0.1:3000";
assert.ok(["127.0.0.1", "localhost"].includes(new URL(base).hostname), "Browser test only targets a local server");
const password = process.env.GOLF_SCORING_ADMIN_PASSWORD;
assert.ok(password, "Set the local server's admin password in the test process");
const course = loadCourseCatalog().find(({ name }) => /sedayu/i.test(name));
assert.ok(course?.pars);
const initialScores = {
  version: 1, step: 2, name: "Scan Browser Regression", roundCount: 1, rounds: [{ id: 1, courseId: course.id, players: 2 }],
  tournamentScores: { 1: [1, 2].map((id) => ({ id: "slot-" + id, name: "", pairing: "7A", scores: Array(18).fill(null) })) },
  flights: 2, flightLimits: [12],
};

const target = path.resolve("test-results");
await mkdir(target, { recursive: true });
const profile = await mkdtemp(path.join(target, "scorecard-scan-browser-"));
assert.equal(path.dirname(profile), target);
const binary = process.env.CHROME_BIN ?? (process.platform === "win32" ? "C:/Program Files/Google/Chrome/Application/chrome.exe" : "chromium");
const chrome = spawn(binary, ["--headless=new", "--disable-gpu", "--no-first-run", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--remote-debugging-port=0", "--user-data-dir=" + profile, "about:blank"], { stdio: ["ignore", "ignore", "ignore"], windowsHide: true });
chrome.on("error", (error) => console.error(error.message));
let socket;
const poll = async (condition, description, limit = 160) => {
  for (let attempt = 0; attempt < limit; attempt++) {
    const result = await condition().catch(() => undefined);
    if (result) return result;
    await sleep(125);
  }
  throw Error("Timed out: " + description);
};
const q = JSON.stringify;

try {
  const port = await poll(async () => Number((await readFile(path.join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]), "start Chromium");
  const tabs = await fetch("http://127.0.0.1:" + port + "/json/list").then((response) => response.json());
  socket = new WebSocket(tabs.find(({ type }) => type === "page").webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const requests = [];
  const pending = new Map();
  let serial = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === "Network.requestWillBeSent") requests.push(message.params.request);
    if (message.method === "Target.attachedToTarget") {
      const id = message.params.sessionId;
      void command("Network.enable", {}, id).finally(() => command("Runtime.runIfWaitingForDebugger", {}, id)).catch(() => {});
    }
    const task = pending.get(message.id);
    if (!task) return;
    pending.delete(message.id);
    if (message.error) task.reject(Error(message.error.message)); else task.resolve(message.result);
  };
  const command = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++serial;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params, sessionId }));
  });
  const evaluate = async (expression) => {
    const response = await command("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (response.exceptionDetails) throw Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
    return response.result.value;
  };
  const find = (selector) => `document.querySelector(${q(selector)})`;
  const wait = (expression, limit) => poll(() => evaluate(`Boolean(${expression})`), expression, limit);
  const click = (selector) => evaluate(`${find(selector)}.click()`);
  const press = (scope, label) => evaluate(`[...document.querySelectorAll(${q(scope + " button")})].find(button => button.textContent.trim() === ${q(label)}).click()`);
  const field = (selector, value) => evaluate(`(() => {
    const input = ${find(selector)};
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value").set.call(input, ${q(value)});
    input.dispatchEvent(new Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  })()`);
  const saved = `JSON.parse(localStorage.getItem(${q(TOURNAMENT_STORAGE_KEY)}))`;
  const modal = ".scan-dialog[open]";
  await command("Page.enable");
  await command("Network.enable");
  await command("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  const seed = await command("Page.addScriptToEvaluateOnNewDocument", {
    source: `if (location.origin === ${q(base)}) localStorage.setItem(${q(TOURNAMENT_STORAGE_KEY)}, ${q(serializeTournament(initialScores))});`,
  });
  await command("Page.navigate", { url: base });
  await wait('document.querySelector(".score-table tbody tr")', 480);
  await command("Page.removeScriptToEvaluateOnNewDocument", { identifier: seed.identifier });
  assert.equal(await evaluate('!!document.querySelector(".scan-open")'), false);
  assert.equal(requests.filter(({ url }) => url.includes("/scorecard-ocr/")).length, 0);
  await press(".simple-header", "Admin");
  await field('.admin-dialog input[type="password"]', password);
  await press(".admin-dialog", "Unlock");
  await wait(find(".scan-open"));
  const startScan = () => click(".scan-open");
  const fileInput = '.scan-file-input:not([capture])';
  const photo = async (file) => {
    const dom = await command("DOM.getDocument");
    const { nodeId } = await command("DOM.querySelector", { nodeId: dom.root.nodeId, selector: fileInput });
    await command("DOM.setFileInputFiles", { nodeId, files: [path.resolve(file)] });
    await wait(find(".scan-preview-image canvas"));
  };
  const recognize = async () => {
    await press(modal, "Read Scorecard");
    await wait(`${find(".scan-review-player")} || ${find(".scan-panel-body > [role=alert]")}`, 1000);
    return evaluate(`${find(".scan-panel-body > [role=alert]")}?.textContent ?? ""`);
  };
  const mark = async (points, width, height) => {
    for (const [x, y] of points) await evaluate(`(() => {
      const button = ${find(".scan-guide-surface")};
      const box = button.getBoundingClientRect();
      button.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: box.x + box.width * ${x / width}, clientY: box.y + box.height * ${y / height} }));
    })()`);
  };
  const rowsFromReview = () => evaluate(`[...document.querySelectorAll(".scan-review-player")].map(row => ({
    name: row.querySelector(".scan-player-fields input").value,
    raw: [...row.querySelectorAll(".scan-hole-grid input")].map(input => input.value),
    actual: [...row.querySelectorAll(".scan-hole-grid small")].map(cell => cell.textContent),
    printed: [...row.querySelectorAll(".scan-totals input")].map(input => input.value)
  }))`);
  const syntheticPhoto = async (values, mode, rotate = false) => {
    await evaluate(`(async () => {
      const card = document.createElement("canvas");
      card.width = 1300; card.height = 255;
      const ctx = card.getContext("2d");
      ctx.fillStyle = "white"; ctx.fillRect(0, 0, card.width, card.height);
      ctx.fillStyle = "#142c46"; ctx.font = "bold 36px Arial";
      ctx.fillText("Sedayu Indo Golf", 24, 48);
      ctx.font = "bold 26px Arial";
      const line = (name, values, y) => {
        ctx.textAlign = "left"; ctx.fillText(name, 24, y);
        ctx.textAlign = "center";
        values.forEach((value, index) => ctx.fillText(value, index === 18 ? 1225 : 255 + index * 51, y));
      };
      line("HOLE", Array.from({ length: 18 }, (_, index) => index + 1).concat("GROSS"), 104);
      line("PAR", ${q(course.pars)}, 149);
      line("Mira", ${q(values)}.concat(${mode === "actual" ? values.reduce((sum, score) => sum + score, 0) : values.reduce((sum, score, hole) => sum + score + course.pars[hole], 0)}), 198);
      let output = card;
      if (${rotate}) {
        output = document.createElement("canvas");
        output.width = card.height; output.height = card.width;
        const tilted = output.getContext("2d");
        tilted.translate(output.width, 0); tilted.rotate(Math.PI / 2); tilted.drawImage(card, 0, 0);
      }
      const blob = await new Promise(resolve => output.toBlob(resolve, "image/png"));
      const files = new DataTransfer();
      files.items.add(new File([blob], "printed-strokes.png", { type: "image/png" }));
      const input = ${find(fileInput)};
      input.files = files.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await wait(`${find(".scan-preview-image canvas")}?.width === ${rotate ? 255 : 1300}`);
  };

  if (!process.env.SCAN_REAL_ONLY) {
    await startScan();
    await wait(find(modal));
    assert.equal(requests.filter(({ url }) => url.includes("/scorecard-ocr/")).length, 0, "engine is still unloaded before a scan");
    await press(modal, "Take Photo");
    await wait(find(".scan-camera video"));
    await wait(`${find(".scan-camera video")}.videoWidth > 0`);
    await evaluate(`window.testCameraTracks = ${find(".scan-camera video")}.srcObject.getTracks()`);
    await press(modal, "Capture Photo");
    await wait(find(".scan-preview-image canvas"));
    assert.equal(await evaluate("window.testCameraTracks.every(track => track.readyState === 'ended')"), true);
    const actual = [2, 5, 4, 6, 3, 5, 5, 4, 5, 5, 6, 3, 4, 5, 4, 3, 10, 3];
    await syntheticPhoto(actual, "actual", true);
    await press(modal, "Rotate left");
    await wait(`${find(".scan-preview-image canvas")}.width > 1000`);
    await press(modal, "Read Scorecard");
    await wait(find(".scan-progress button"));
    await press(".scan-progress", "Cancel processing");
    assert.equal(await evaluate(`${saved}.tournamentScores[1][0].name`), "");
    const conventionalAuto = await recognize();
    if (conventionalAuto) {
      console.log("Conventional automatic hole mapping:", conventionalAuto);
      await field(".scan-preview-controls select", "wide");
      await field('.scan-guide-controls select', "1");
      await mark([[255, 95], [1122, 95], [255, 188], [1122, 188]], 1300, 255);
      assert.equal(await recognize(), "");
    }
    const conventional = (await rowsFromReview())[0];
    assert.equal(conventional.name, "Mira");
    assert.deepEqual(conventional.raw.map((value) => value === "" ? null : Number(value)), actual);
    assert.equal(Number(conventional.printed[2]), actual.reduce((sum, score) => sum + score, 0));
    assert.match(await evaluate(`${find(".scan-verification strong")}.textContent`), /Actual Strokes/);
    console.log("Conventional printed fixture: 1/1 name, 18/18 hole cells, 1/1 gross, actual format, quarter-turn correction", conventionalAuto ? "with guided mapping" : "with automatic mapping");

    await field(".scan-player-fields select", "scan:new-player");
    await click(".scan-confirmation .scan-check input");
    await press(modal, "Confirm & Import 1 Player");
    await wait(find(".scan-notice"));
    await wait(`${saved}.tournamentScores[1][0].scores[16] === 10`);
    assert.equal(await evaluate(`${saved}.tournamentScores[1][0].id`), "slot-1");
    assert.equal(await evaluate(`${saved}.tournamentScores[1][0].pairing`), "7A");
    await press(modal, "Return to Score Entry");
    await press(".score-view-controls", "Quick Entry");
    assert.match(await evaluate(`${find(".quick-roster-player")}.textContent`), /Mira.*18\/18/);
    await click(".quick-roster-player");
    assert.equal(await evaluate('document.querySelectorAll(".quick-hole-progress b")[16].textContent'), "10");
    await click('[aria-label="Close Quick Entry"]');
    await press(".scan-notice", "Undo Scan Import");
    await wait(`${saved}.tournamentScores[1][0].scores.every(value => value === null) && ${saved}.tournamentScores[1][0].name === ""`);
    console.log("Admin gating, capture stream, canonical import, Quick Entry and undo persistence passed");

    await startScan();
    await wait(find(modal));
    const relative = actual.map((strokes, hole) => strokes - course.pars[hole]);
    await syntheticPhoto(relative, "relative");
    const relativeError = await recognize();
    assert.equal(relativeError, "");
    let relativeReading = (await rowsFromReview())[0];
    const needsSignCorrection = relative.flatMap((expected, hole) => Number(relativeReading.raw[hole]) !== expected || relativeReading.raw[hole] === "" ? [hole] : []);
    assert.ok(needsSignCorrection.length <= 1, "At most one signed value may require review");
    for (const hole of needsSignCorrection) {
      assert.ok(relative[hole] < 0 && (relativeReading.raw[hole] === "" || Number(relativeReading.raw[hole]) === -relative[hole]));
      assert.match(await evaluate(`${find(".scan-verification strong")}.textContent`), /requires review/i);
      await field(`.scan-hole-grid label:nth-child(${hole + 1}) input`, String(relative[hole]));
    }
    relativeReading = (await rowsFromReview())[0];
    assert.deepEqual(relativeReading.raw.map((value) => value === "" ? null : Number(value)), relative);
    assert.deepEqual(relativeReading.actual.map(Number), actual);
    assert.match(await evaluate(`${find(".scan-verification strong")}.textContent`), /Relative to PAR/);
    for (const [width, height] of [[390, 844], [820, 1180], [1180, 820]]) {
      await command("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: true });
      await command("Emulation.setTouchEmulationEnabled", { enabled: true });
      assert.equal(await evaluate(`Math.abs(${find(modal)}.scrollWidth - ${find(modal)}.clientWidth) <= 1`), true, width + " viewport has no horizontal overflow");
      assert.deepEqual(await evaluate(`[...document.querySelectorAll(".scan-review-layout input, .scan-review-layout select, .scan-review-options select")]
        .filter(field => field.getClientRects().length && parseFloat(getComputedStyle(field).fontSize) < 16)
        .map(field => field.getAttribute("aria-label") || field.tagName)`), [], "Smart Scan review inputs use at least 16px");
      if (width === 390 && process.env.SCAN_SCREENSHOT) {
        const { data } = await command("Page.captureScreenshot", { format: "png" });
        await writeFile(process.env.SCAN_SCREENSHOT, Buffer.from(data, "base64"));
      }
    }
    await command("Emulation.clearDeviceMetricsOverride");
    await command("Emulation.setTouchEmulationEnabled", { enabled: false });
    await click('[aria-label="Close Smart Scan"]');
    assert.equal(await evaluate(`${saved}.tournamentScores[1][0].name`), "");
    console.log("Relative printed fixture:", (18 - needsSignCorrection.length) + "/18 raw scores before correction. Signed and zero values, PAR conversion, format detection, cancellation and mobile widths passed.");
  }

  if (process.env.SCORECARD_PHOTO) {
    await startScan();
    await wait(find(modal));
    await photo(process.env.SCORECARD_PHOTO);
    const autoError = await recognize();
    if (autoError) console.log("Real original automatic scan:", autoError);
    else {
      const autoRows = await rowsFromReview();
      console.log("Real original automatic scan:", autoRows.length, "player rows and", autoRows.reduce((n, row) => n + row.raw.filter(Boolean).length, 0), "nonblank scores");
      await press(modal, "Adjust photo or alignment");
    }
    await field(".scan-preview-controls select", "two-nines");
    await field('[aria-label="Crop left"]', "39.5");
    await mark([[556, 417], [797, 421], [556, 555], [797, 558]], 960, 1280);
    await press(".scan-guide-controls", "IN");
    await mark([[556, 590], [797, 591], [556, 727], [797, 726]], 960, 1280);
    assert.equal(await recognize(), "");
    const initialVerification = await evaluate(`${find(".scan-verification")}.textContent`);
    const neededParCheck = await evaluate(`!!${find(".scan-verification input[type=checkbox]")}`);
    if (neededParCheck) await click(".scan-verification input[type=checkbox]");
    const readings = await rowsFromReview();
    const expected = [
      ["Zaidi", [1, 0, 0, 1, 0, 0, 3, 0, 1, 0, 2, 0, 0, 0, 0, 0, 2, 1], [42, 41, 83]],
      ["SyamsuAlam", [1, 1, 0, 1, 1, 1, 1, 1, 2, 0, 2, 1, 0, 0, 0, 0, 0, 1], [45, 40, 85]],
      ["Kukuh", [2, 0, 0, 2, 0, 0, 2, 0, 1, 1, 2, 0, 0, 0, 0, 0, 1, 0], [43, 40, 83]],
      ["Panca", [1, 0, 2, 1, 0, 1, 2, 0, 1, 0, 2, 0, 0, 0, 0, 0, 0, -1], [44, 37, 81]],
    ];
    const byName = new Map(readings.map((row) => [row.name.toLowerCase().replace(/\s+/g, ""), row]));
    let names = 0, raw = 0, totals = 0, converted = 0, completed = 0;
    const corrections = [];
    const totalsToReview = [];
    for (const [name, holes, printed] of expected) {
      const read = byName.get(name.toLowerCase());
      if (!read) continue;
      names++;
      const right = holes.filter((value, index) => read.raw[index] !== "" && Number(read.raw[index]) === value);
      raw += right.length;
      if (right.length === 18) completed++;
      converted += holes.filter((value, index) => read.actual[index] && Number(read.actual[index]) === value + course.pars[index]).length;
      totals += printed.filter((value, index) => Number(read.printed[index]) === value).length;
      for (const [index, value] of holes.entries()) if (!read.raw[index] || Number(read.raw[index]) !== value) corrections.push(`${name} H${index + 1}`);
      for (const [index, value] of printed.entries()) if (Number(read.printed[index]) !== value) totalsToReview.push(name + " " + ["front", "back", "gross"][index]);
    }
    const verification = await evaluate(`${find(".scan-verification")}.textContent`);
    console.log("Real guided OCR before corrections:", JSON.stringify({ rows: readings.length, names, raw, converted, completed, totals, corrections, totalsToReview, format: verification.split("Course on photo:")[0], neededParCheck, par: initialVerification.split("Hole PAR sequence:")[1]?.split("I compared")[0] }));
    if (process.env.SCAN_DEBUG) console.log("Local OCR diagnostic:", JSON.stringify(readings));
    assert.equal(names, 4);
    assert.ok(raw >= 70 && converted >= 70 && totals >= 10, "Guide recognizes the printed scorecards with at most two score edits");
    assert.equal(byName.get("panca").raw[17], "", "Decorated H18 must stay unread until review");
    for (const [index, read] of readings.entries()) {
      const row = expected.find(([name]) => read.name.toLowerCase().replace(/\s+/g, "") === name.toLowerCase());
      assert.ok(row);
      for (const [hole, value] of row[1].entries()) {
        if (read.raw[hole] === "" || Number(read.raw[hole]) !== value) {
          await field(`.scan-review-player:nth-child(${index + 1}) .scan-hole-grid label:nth-child(${hole + 1}) input`, String(value));
        }
      }
      await field(`.scan-review-player:nth-child(${index + 1}) .scan-player-fields select`, "scan:new-player");
    }
    await click(".scan-confirmation .scan-check input");
    await press(modal, "Confirm & Import 4 Players");
    await wait(`${saved}.tournamentScores[1].length === 4`);
    await press(modal, "Return to Score Entry");
    const imported = await evaluate(`${saved}.tournamentScores[1]`);
    for (const [name, values] of expected) {
      const player = imported.find((item) => item.name.toLowerCase().replace(/\s+/g, "") === name.toLowerCase());
      assert.deepEqual(player?.scores, values.map((score, hole) => score + course.pars[hole]));
    }
    assert.equal(imported[0].id, "slot-1");
    assert.equal(imported[1].id, "slot-2");
    if (await evaluate(`Boolean(${find(".quick-roster")})`)) await press(".score-view-controls", "Table View");
    assert.equal(await evaluate('document.querySelectorAll(".score-table tbody tr").length'), 4);
    await press(".score-footer", "Continue to Winners →");
    await wait(find(".tournament-summary-panel"));
    assert.equal(await evaluate(`${find(".tournament-summary-panel dd")}.textContent`), "4");
    console.log("Real-photo review and import passed: all 72 canonical strokes, two preserved slots, two new players, four eligible players");
  }
  const scanDownloads = requests.filter(({ url }) => url.includes("/scorecard-ocr/"));
  assert.ok(scanDownloads.some(({ url }) => url.endsWith(".wasm.js")));
  assert.ok(scanDownloads.some(({ url }) => url.endsWith("eng.traineddata.gz")));
  assert.ok(scanDownloads.every(({ url, method, hasPostData }) => url.startsWith(base + "/") && method === "GET" && !hasPostData));
  assert.deepEqual(requests.filter(({ url }) => /^https?:/.test(url) && new URL(url).origin !== base), []);
  console.log("Network verified: only same-origin downloads. OCR assets:", [...new Set(scanDownloads.map(({ url }) => url.split("/").at(-1)))].join(", "));
} finally {
  socket?.close();
  if (chrome.exitCode === null && chrome.pid) {
    const exited = once(chrome, "exit");
    chrome.kill();
    await exited;
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
}

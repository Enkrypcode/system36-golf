// After npm run build, run node src/lib/quick-score-entry.browser.mjs.
// Set CHROME_BIN for another Chromium binary or QUICK_SCORE_SCREENSHOTS for PNGs.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { loadCourseCatalog } from "./course-catalog.ts";
import { serializeTournament, TOURNAMENT_STORAGE_KEY } from "./tournament-storage.ts";
import { calculateTournamentWinners } from "./winner-engine.ts";

const catalog = loadCourseCatalog();
const course = catalog.find(({ id }) => id === 29);
assert.ok(course?.pars);
const secondCourse = catalog.find(({ pars }) => pars && pars[0] !== course.pars[0]);
assert.ok(secondCourse);
const state = (size, alternate) => {
  const firstRound = Array.from({ length: size }, (_, index) => ({
    id: "quick-test-" + (index + 1),
    name: "Player " + String(index + 1).padStart(2, "0"),
    pairing: (1 + Math.floor(index / 4)) + "A",
    handicap: 8 + index % 20,
    jackpotTargetFront: 40,
    jackpotTargetBack: 41,
    scores: Array(18).fill(null),
  }));
  return {
    version: 1, step: 2, name: "Quick Entry Test Cup", roundCount: alternate === undefined ? 1 : 2,
    rounds: [{ id: 1, courseId: course.id, players: size }, ...(alternate === undefined ? [] : [{ id: 2, courseId: alternate?.id ?? null, players: size }])],
    tournamentScores: { 1: firstRound, ...(alternate === undefined ? {} : { 2: firstRound.map((player) => ({ ...player, pairing: "2B", scores: Array(18).fill(null) })) }) },
    flights: 2, flightLimits: [12],
  };
};

const workspace = path.resolve("test-results");
await mkdir(workspace, { recursive: true });
const profile = await mkdtemp(path.join(workspace, "quick-score-browser-"));
assert.equal(path.dirname(profile), workspace);
const port = 30000 + Math.floor(Math.random() * 10000);
const base = "http://127.0.0.1:" + port;
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(port)], { stdio: ["ignore", "ignore", "pipe"] });
let serverError = "";
server.stderr.on("data", (chunk) => { serverError += chunk; });
let chrome;
let socket;
const poll = async (operation, description) => {
  for (let attempt = 0; attempt < 100; attempt++) {
    const value = await operation().catch(() => undefined);
    if (value) return value;
    await sleep(100);
  }
  throw Error("Timed out while " + description);
};

try {
  await poll(async () => (await fetch(base)).ok, "starting the production server");
  const chromeBinary = process.env.CHROME_BIN ?? (process.platform === "win32" ? "C:/Program Files/Google/Chrome/Application/chrome.exe" : "chromium");
  chrome = spawn(chromeBinary, ["--headless=new", "--disable-gpu", "--no-first-run", "--remote-debugging-port=0", "--user-data-dir=" + profile, "about:blank"], { stdio: "ignore", windowsHide: true });
  chrome.on("error", (error) => console.error(error.message));
  const debugPort = await poll(async () => Number((await readFile(path.join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]), "starting Chromium");
  const tabs = await fetch("http://127.0.0.1:" + debugPort + "/json/list").then((response) => response.json());
  const tab = tabs.find(({ type }) => type === "page");
  assert.ok(tab);
  socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let serial = 0;
  const pending = new Map();
  const pageErrors = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === "Runtime.exceptionThrown") pageErrors.push(message.params.exceptionDetails);
    const command = pending.get(message.id);
    if (!command) return;
    pending.delete(message.id);
    if (message.error) command.reject(Error(message.error.message)); else command.resolve(message.result);
  };
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++serial;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ method, params, id }));
  });
  const evaluate = async (expression) => {
    const response = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (response.exceptionDetails) throw Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
    return response.result.value;
  };
  const wait = (expression) => poll(() => evaluate(`Boolean(${expression})`), expression);
  const reload = async () => {
    const previousPage = await evaluate("performance.timeOrigin");
    await call("Page.reload");
    await wait("performance.timeOrigin !== " + previousPage);
  };
  const literal = JSON.stringify;
  const element = (selector) => `document.querySelector(${literal(selector)})`;
  const click = (selector) => evaluate(`${element(selector)}.click()`);
  const button = (scope, name) => `[...document.querySelectorAll(${literal(scope + " button")})].find(b => b.textContent.trim() === ${literal(name)})`;
  const press = (scope, name) => evaluate(`${button(scope, name)}.click()`);
  const field = (selector, value) => evaluate(`(() => {
    const field = ${element(selector)};
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value").set.call(field, ${literal(value)});
    field.dispatchEvent(new Event(field.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  })()`);
  const open = (row = 0) => evaluate(`document.querySelectorAll(".quick-roster-player")[${row}].click()`);
  const card = ".quick-score-dialog[open]";
  const keypad = card + " .quick-keypad";
  const scoring = (value) => press(keypad, value);
  const activeHole = () => evaluate(`${element(card + " [aria-current=step] small")}.textContent`).then(Number);
  const playerName = () => evaluate(`${element(card + " h2")}.textContent`);
  const scoreAt = (hole) => evaluate(`document.querySelectorAll(".quick-hole-progress b")[${hole - 1}].textContent`);
  const chooseHole = (hole) => evaluate(`document.querySelectorAll(".quick-hole-progress button")[${hole - 1}].click()`);
  const saved = `JSON.parse(localStorage.getItem(${literal(TOURNAMENT_STORAGE_KEY)}))`;
  const closeCard = () => click('[aria-label="Close Quick Entry"]');
  const restore = async (fixture, navigate = false) => {
    const { identifier } = await call("Page.addScriptToEvaluateOnNewDocument", {
      source: `localStorage.setItem(${literal(TOURNAMENT_STORAGE_KEY)}, ${literal(serializeTournament(fixture))});`,
    });
    if (navigate) await call("Page.navigate", { url: base }); else await reload();
    await wait(`document.querySelector(".score-step-heading")?.textContent.includes(${literal(fixture.name)})`);
    await call("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  };
  await call("Runtime.enable");
  await call("Page.enable");

  const twelve = state(12);
  await restore(twelve, true);
  await wait("!document.querySelector('.welcome-splash')");
  assert.equal(await evaluate('document.querySelectorAll(".score-table tbody tr").length'), 12, "Table is the initial view");
  await press(".score-view-controls", "Quick Entry");
  await open();
  assert.equal(await activeHole(), 1);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll(${literal(keypad + " button")})].map(b => b.textContent)`),
    ["EAGLE", "BIRDIE", "PAR", "BOGEY", "DOUBLE", "TRIPLE", "QUAD", "+5", "MORE"]);

  for (const [name, width, height, mobile] of [
    ["iphone-portrait", 390, 844, true], ["iphone-landscape", 844, 390, true],
    ["ipad-portrait", 820, 1180, true], ["ipad-landscape", 1180, 820, true],
    ["android-phone", 360, 800, true], ["android-tablet", 800, 1280, true],
    ["desktop", 1440, 900, false],
  ]) {
    await call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile, screenOrientation: { type: width > height ? "landscapePrimary" : "portraitPrimary", angle: width > height ? 90 : 0 } });
    await call("Emulation.setTouchEmulationEnabled", { enabled: mobile });
    const bounds = await evaluate(`(() => {
      const dialog = ${element(card)};
      const buttons = [...dialog.querySelectorAll(".quick-keypad button")];
      const { x, y, width, height } = buttons[2].getBoundingClientRect();
      return { noHorizontalScroll: dialog.scrollWidth === dialog.clientWidth, fits: dialog.scrollHeight <= dialog.clientHeight,
        scrollHeight: dialog.scrollHeight, clientHeight: dialog.clientHeight,
        columns: new Set(buttons.map(b => Math.round(b.getBoundingClientRect().left))).size,
        labelsFit: buttons.every(b => b.scrollWidth <= b.clientWidth && getComputedStyle(b).lineHeight && b.getBoundingClientRect().height >= 44),
        footerVisible: dialog.querySelector(".quick-score-footer").getBoundingClientRect().bottom <= innerHeight,
        x: x + width / 2, y: y + height / 2 };
    })()`);
    if (process.env.QUICK_SCORE_SCREENSHOTS) {
      const { data } = await call("Page.captureScreenshot", { format: "png" });
      await writeFile(path.join(process.env.QUICK_SCORE_SCREENSHOTS, "quick-score-" + name + ".png"), Buffer.from(data, "base64"));
    }
    assert.ok(bounds.noHorizontalScroll && bounds.fits && bounds.labelsFit && bounds.footerVisible && bounds.columns === 3,
      name + " bounds: " + JSON.stringify(bounds));
    if (mobile) {
      await call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: bounds.x, y: bounds.y }] });
      await call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await wait(`${element(card + " h3")}.textContent === "HOLE 2"`);
      assert.equal(await scoreAt(1), String(course.pars[0]), name);
      assert.equal(await evaluate("document.activeElement.matches('input, textarea, [contenteditable=true]')"), false, name);
      await press(card + " footer", "Undo");
      assert.equal(await activeHole(), 1);
    }
    console.log("Rendered viewport passed:", name, width + "×" + height);
  }

  // Take two activations on a single render. Only the first may record a score.
  await evaluate(`(() => { const par = ${button(keypad, "PAR")}; par.click(); par.click(); })()`);
  assert.equal(await activeHole(), 2);
  assert.equal(await scoreAt(2), "–");
  await press(card + " footer", "Undo");
  await evaluate(`${button(keypad, "PAR")}.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 42, bubbles: true }))`);
  await chooseHole(2);
  await evaluate(`${button(keypad, "PAR")}.dispatchEvent(new PointerEvent("click", { pointerId: 42, bubbles: true }))`);
  assert.equal(await activeHole(), 2);
  assert.equal(await scoreAt(2), "–");
  await chooseHole(1);
  for (let hole = 1; hole <= 18; hole++) {
    assert.equal(await activeHole(), hole);
    await scoring("PAR");
    assert.equal(await scoreAt(hole), String(course.pars[hole - 1]));
  }
  assert.equal(await activeHole(), 18);
  assert.equal(await evaluate(`${element(card + " .quick-score-summary strong")}.textContent`), "Scorecard Complete");
  await press(card + " footer", "Undo");
  assert.equal(await scoreAt(18), "–");
  await chooseHole(4);
  await scoring("DOUBLE");
  await press(card + " .quick-score-controls", "Numbers");
  assert.deepEqual(await evaluate(`[...document.querySelectorAll(${literal(keypad + " button")})].map(b => b.textContent)`),
    ["2", "3", "4", "5", "6", "7", "8", "9", "MORE"]);
  if (process.env.QUICK_SCORE_SCREENSHOTS) {
    const { data } = await call("Page.captureScreenshot", { format: "png" });
    await writeFile(path.join(process.env.QUICK_SCORE_SCREENSHOTS, "quick-score-numbers-desktop.png"), Buffer.from(data, "base64"));
  }
  assert.equal(await playerName(), "Player 01");
  assert.equal(await activeHole(), 5);
  await press(card + " footer", "Undo");
  assert.equal(await activeHole(), 4);
  assert.equal(await scoreAt(4), String(course.pars[3]));
  await press(card + " footer", "Clear Hole");
  assert.equal(await scoreAt(4), "–");
  await press(card + " footer", "Undo");
  assert.equal(await scoreAt(4), String(course.pars[3]));
  await scoring("2");
  await chooseHole(18);
  await scoring("9");
  const expectedFirst = [...course.pars];
  expectedFirst[3] = 2;
  expectedFirst[17] = 9;
  await closeCard();

  await field('[aria-label="Filter by pairing"]', "1A");
  await press(".quick-score-toolbar", "Incomplete Players");
  assert.equal(await evaluate('document.querySelectorAll(".quick-roster-player").length'), 3);
  await open();
  assert.equal(await playerName(), "Player 02");
  await chooseHole(18);
  await scoring("MORE");
  await scoring("15");
  assert.equal(await activeHole(), 18);
  assert.equal(await scoreAt(18), "15");
  assert.equal(await evaluate(`!!${element(".quick-score-summary strong")}`), false);
  await click(".quick-missing-hole");
  assert.equal(await activeHole(), 1);
  await press(card + " footer", "Next Player →");
  assert.equal(await playerName(), "Player 03");
  assert.equal(await evaluate(`${button(card + " footer", "Undo")}.disabled`), true);
  await field('[aria-label="Switch player"]', "quick-test-2");
  assert.equal(await playerName(), "Player 02");
  assert.equal(await activeHole(), 1);
  await closeCard();
  await field('[aria-label="Filter by pairing"]', "");
  await open();
  assert.equal(await playerName(), "Player 02");
  await press(card + " .quick-score-controls", "Golf Terms");
  for (let player = 2; player <= 12; player++) {
    assert.equal(await playerName(), "Player " + String(player).padStart(2, "0"));
    for (let hole = 1; hole <= 18; hole++) await scoring(player === 2 ? "BOGEY" : "DOUBLE");
    assert.equal(await activeHole(), 18);
    if (player < 12) await press(card + " footer", "Next Player →");
  }
  assert.equal(await evaluate(`${element(card + " footer p")}.textContent`), "All scorecards completed");
  await closeCard();
  assert.equal(await evaluate('document.querySelector(".no-player-found").textContent'), "All scorecards completed");
  await press(".score-view-controls", "Table View");
  const tableScores = () => evaluate('[...document.querySelectorAll(".score-table tbody tr")].map(row => [...row.querySelectorAll(".score-cell input")].map(input => Number(input.value)))');
  const expected = twelve.tournamentScores[1].map((_, index) => index === 0 ? expectedFirst : course.pars.map((par) => par + (index === 1 ? 1 : 2)));
  assert.deepEqual(await tableScores(), expected);
  await wait(`${saved}.tournamentScores[1][11].scores[17] === ${expected[11][17]}`);
  await reload();
  await wait('document.querySelector(".score-table tbody tr")');
  assert.deepEqual(await tableScores(), expected);
  await field('[aria-label="Player 01, hole 2"]', "6");
  expectedFirst[1] = 6;
  await press(".score-view-controls", "Quick Entry");
  await open();
  assert.equal(await scoreAt(2), "6");
  assert.equal(await activeHole(), 1, "completed cards open for review");
  await press(card + " footer", "Continue to Winners →");
  assert.equal(await evaluate('document.querySelector(".tournament-summary-panel dd").textContent'), "12");
  const winners = calculateTournamentWinners([{ id: 1, pars: course.pars, players: twelve.tournamentScores[1].map((player, index) => ({ ...player, scores: expected[index] })) }], 2, [12]);
  assert.equal(await evaluate('[...document.querySelectorAll(".winner-results .award-result")].find(row => row.firstChild.textContent === "BGO").querySelector("strong").textContent'),
    winners.awards.find(({ code }) => code === "BGO").winner.name);
  console.log("12 players completed, 216 canonical scores verified after refresh, and Winners validated");

  const large = state(69, secondCourse);
  large.name = "Quick Entry Large Roster";
  await restore(large);
  assert.equal(await evaluate('document.querySelectorAll(".quick-roster-player").length'), 69, "Quick Entry preference survived reload");
  await field('[aria-label="Search player"]', "Player 69");
  assert.equal(await evaluate('document.querySelectorAll(".quick-roster-player").length'), 1);
  await open();
  assert.equal(await playerName(), "Player 69");
  await scoring("BOGEY");
  await closeCard();
  await click(".round-tabs button:nth-child(2)");
  await open(68);
  assert.match(await evaluate(`${element(card + " header p")}.textContent`), /Round 2 · Pairing 2B/);
  assert.equal(await evaluate(`${element(card + " h3 + p")}.textContent`), "PAR " + secondCourse.pars[0]);
  assert.equal(await evaluate(`${button(card + " footer", "Undo")}.disabled`), true);
  await scoring("BOGEY");
  await wait(`${saved}.tournamentScores[2][68].scores[0] === ${secondCourse.pars[0] + 1}`);
  assert.equal(await evaluate(`${saved}.tournamentScores[1][68].scores[0]`), course.pars[0] + 1);
  assert.equal(await evaluate(`${saved}.tournamentScores[2][68].id`), "quick-test-69");
  console.log("69-player search, stable identities, round-specific pairing, PAR and Undo scope passed");

  const missing = state(1, null);
  missing.name = "Missing PAR Test";
  await restore(missing);
  await click(".round-tabs button:nth-child(2)");
  await open();
  assert.equal(await evaluate(`[...document.querySelectorAll(${literal(keypad + " button")})].every(button => button.disabled)`), true);
  assert.match(await evaluate(`${element(card + " .quick-score-message")}.textContent`), /Use Numbers mode/);
  await press(card + " .quick-score-controls", "Numbers");
  await evaluate(`window.originalSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === ${literal(TOURNAMENT_STORAGE_KEY)}) throw Error("Test storage failure");
      return window.originalSetItem.call(this, key, value);
    };`);
  await scoring("2");
  assert.equal(await scoreAt(1), "2");
  await wait(`${element(card + " .autosave-status.failed")}`);
  await evaluate("Storage.prototype.setItem = window.originalSetItem");
  await press(card + " .quick-score-message", "Retry save");
  await wait(`${saved}.tournamentScores[2][0].scores[0] === 2 && ${element(card + " .autosave-status.saved")}`);
  await reload();
  await wait('document.querySelector(".quick-roster-player")');
  await click(".round-tabs button:nth-child(2)");
  await open();
  assert.equal(await activeHole(), 2);
  assert.equal(await evaluate(`${button(card + " .quick-score-controls", "Numbers")}.getAttribute("aria-pressed")`), "true");
  assert.equal(await scoreAt(1), "2");
  await scoring("9");
  await reload();
  await wait('document.querySelector(".quick-roster-player")');
  await click(".round-tabs button:nth-child(2)");
  await open();
  assert.equal(await activeHole(), 3, "reloading immediately flushes the pending score");
  assert.equal(await scoreAt(2), "9");
  assert.deepEqual(pageErrors, []);
  console.log("Missing PAR, save failure and retry, and persisted input mode passed");
} catch (error) {
  if (serverError) console.error(serverError.trim().slice(-1000));
  throw error;
} finally {
  socket?.close();
  for (const process of [chrome, server]) {
    if (process?.exitCode === null && process.pid) {
      const exited = once(process, "exit");
      process.kill();
      await exited;
    }
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
}

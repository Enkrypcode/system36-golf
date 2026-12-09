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
const adminPassword = "responsive-browser-check";
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)], {
  env: { ...process.env, GOLF_SCORING_ADMIN_PASSWORD: adminPassword }, stdio: ["ignore", "ignore", "pipe"],
});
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
  const consoleErrors = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === "Runtime.exceptionThrown") pageErrors.push(message.params.exceptionDetails);
    if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
      consoleErrors.push(message.params.args.map(({ value, description }) => value ?? description).join(" "));
    }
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

  const sizes = [[375, 667], [390, 844], [393, 852], [430, 932], [844, 390], [820, 1180], [1180, 820], [1440, 900]];
  const resize = async (width, height, mobile = true) => {
    await call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
    await call("Emulation.setTouchEmulationEnabled", { enabled: mobile });
  };
  const snapshot = async (name, full = false) => {
    if (!process.env.QUICK_SCORE_SCREENSHOTS) return;
    const { cssContentSize } = await call("Page.getLayoutMetrics");
    const capture = full ? { captureBeyondViewport: true, clip: { ...cssContentSize, scale: 1 } } : {};
    const { data } = await call("Page.captureScreenshot", { format: "png", ...capture });
    await writeFile(path.join(process.env.QUICK_SCORE_SCREENSHOTS, name + ".png"), Buffer.from(data, "base64"));
  };
  const visibleFonts = () => evaluate(`[...document.querySelectorAll('input:not([type="hidden"], [type="file"]), select, textarea')]
    .filter(field => field.getClientRects().length)
    .map(field => [field.getAttribute("aria-label") || field.placeholder || field.tagName, parseFloat(getComputedStyle(field).fontSize)])`);
  const assertNoPageOverflow = async (label) => {
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true, label + " has no page overflow");
  };

  await resize(390, 844);
  await call("Page.navigate", { url: base });
  await wait("document.querySelector('.round-setup input') && !document.querySelector('.welcome-splash')");
  for (const [width, height] of sizes) {
    await resize(width, height, width !== 1440);
    await assertNoPageOverflow("Setup at " + width);
    if (width !== 1440) assert.deepEqual((await visibleFonts()).filter(([, size]) => size < 16), []);
    if (width < 500) {
      assert.equal(await evaluate("getComputedStyle(document.querySelector('.round-setup')).gridTemplateColumns.split(' ').length"), 1);
      await evaluate("document.querySelector('.round-setup input').focus()");
      assert.equal(await evaluate("visualViewport.scale"), 1);
      assert.equal(await evaluate("document.activeElement.getBoundingClientRect().bottom <= visualViewport.height + visualViewport.offsetTop"), true);
    }
  }
  await resize(390, 844);
  await evaluate("document.activeElement.blur(); window.scrollTo(0, 0)");
  await snapshot("after-setup", true);
  await click(".mobile-header-menu");
  await click(".admin-mode-button");
  await wait("document.querySelector('.admin-dialog input')");
  assert.deepEqual((await visibleFonts()).filter(([, size]) => size < 16), []);
  await field('.admin-dialog input[type="password"]', adminPassword);
  await press(".admin-dialog", "Unlock");
  await wait("document.querySelector('.load-data-button')");
  const handicap = { ...state(2), name: "Mobile handicap controls", scoringSystem: "handicap",
    jackpot: { enabled: true, mode: "blind-hole", locked: false, revealed: false, blindHoles: [] },
  };
  await restore(handicap);
  for (const [width, height] of [[375, 667], [820, 1180], [1180, 820]]) {
    await resize(width, height);
    assert.ok(await evaluate('Boolean(document.querySelector(".handicap-cell input") && document.querySelector(".jackpot-target-cell input"))'));
    assert.deepEqual((await visibleFonts()).filter(([, size]) => size < 16), []);
    await assertNoPageOverflow("Handicap and targets at " + width);
  }

  const twelve = state(12);
  await restore(twelve);
  await wait("!document.querySelector('.welcome-splash')");
  assert.equal(await evaluate('document.querySelectorAll(".score-table tbody tr").length'), 12, "Table is the initial view");
  for (const [width, height] of sizes) {
    await resize(width, height, width !== 1440);
    await assertNoPageOverflow("Table at " + width);
    if (width !== 1440) assert.deepEqual((await visibleFonts()).filter(([, size]) => size < 16), []);
  }
  await resize(390, 844);
  await wait("document.querySelector('.scan-open')");
  await evaluate("window.scrollTo(0, 0)");
  await snapshot("after-table");
  const table = ".simple-score-table-wrap";
  assert.ok(await evaluate("document.querySelector('.score-table .column-row .sticky-player').getBoundingClientRect().width < 145"));
  assert.ok(await evaluate(`(() => { const table = ${element(table)}; table.scrollLeft = 600; return table.scrollLeft; })()`));
  await click(".score-mobile-filter");
  await field('[aria-label="Filter by pairing"]', "1A");
  assert.match(await evaluate("document.querySelector('.score-mobile-filter').textContent"), /1A/);
  await field('[aria-label="Filter by pairing"]', "");
  await click(".score-mobile-actions");
  assert.deepEqual((await visibleFonts()).filter(([, size]) => size < 16), []);
  await click(".score-export-button");
  assert.equal(await evaluate("document.querySelectorAll('.score-export-options button').length"), 4);
  await press(".score-view-controls", "Quick Entry");
  assert.ok(await evaluate("document.querySelector('.score-view-controls .scan-open').getClientRects().length"));
  await evaluate("window.scrollTo(0, 0)");
  await snapshot("after-roster");
  await open();
  await snapshot("after-golf");
  await press(card + " .quick-score-controls", "Strokes");
  await snapshot("workflow-strokes");
  await press(card + " .quick-score-controls", "Golf Terms");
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
  await press(card + " .quick-score-controls", "Strokes");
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
  assert.match(await evaluate(`${element(card + " .quick-score-message")}.textContent`), /Use Strokes mode/);
  await press(card + " .quick-score-controls", "To Par");
  assert.equal(await evaluate(`[...document.querySelectorAll(${literal(keypad + " button")})].every(button => button.disabled)`), true);
  await press(card + " .quick-score-controls", "Strokes");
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
  assert.equal(await evaluate(`${button(card + " .quick-score-controls", "Strokes")}.getAttribute("aria-pressed")`), "true");
  assert.equal(await scoreAt(1), "2");
  await scoring("9");
  await reload();
  await wait('document.querySelector(".quick-roster-player")');
  await click(".round-tabs button:nth-child(2)");
  await open();
  assert.equal(await activeHole(), 3, "reloading immediately flushes the pending score");
  assert.equal(await scoreAt(2), "9");
  await click('[aria-label="Scorecard actions"]');
  await click(".quick-card-actions-panel button:first-child");
  await press(".quick-card-confirmation", "Relative to PAR");
  assert.equal(await evaluate(`${button(".quick-card-confirmation", "Confirm Swap")}.disabled`), true);
  assert.match(await evaluate(`${element(".quick-card-issues")}.textContent`), /H1 → H10: PAR is unavailable/);
  await press(".quick-card-confirmation", "Cancel");

  const gading = catalog.find(({ name }) => name.includes("Gading Raya"));
  assert.ok(gading?.pars);
  assert.notDeepEqual(gading.pars.slice(0, 9), gading.pars.slice(9));
  const workflow = { ...state(2, secondCourse), name: "Gading Raya Scoring Workflow", scoringSystem: "system36" };
  workflow.rounds[0].courseId = gading.id;
  workflow.tournamentScores[1][1].scores = gading.pars.map((par) => par + 2);
  workflow.tournamentScores[2].forEach((player) => { player.scores = [...secondCourse.pars]; });
  const expectedCard = gading.pars.map((par, hole) => par + (hole === 2 || hole >= 9 ? 0 : 1));
  expectedCard[1] = 6;
  const jackpotFinals = [0, 9].map((start) => expectedCard.slice(start, start + 9).reduce((sum, score, offset) => {
    const hole = start + offset;
    return sum + (hole === 4 || hole === 17 ? gading.pars[hole] : score);
  }, 0));
  const entrant = workflow.tournamentScores[1][0];
  entrant.jackpotTargetFront = jackpotFinals[0];
  entrant.jackpotTargetBack = jackpotFinals[1];
  await restore(workflow);
  await press(".score-heading-actions", "← Edit tournament");
  await press('[aria-label="Jackpot / Blind Hole"]', "Yes");
  assert.equal(await evaluate(`${element('[aria-label="Number of OUT Blind Holes"]')}.value`), "2");
  assert.equal(await evaluate(`${button(".blind-hole-picker", "Lock Blind Holes")}.disabled`), true);
  await field('[aria-label="Number of OUT Blind Holes"]', "1");
  await field('[aria-label="Number of IN Blind Holes"]', "1");
  await click('[aria-label="Select hole 5"]');
  await click('[aria-label="Select hole 18"]');
  for (const [width, height] of [[360, 800], [390, 844], [844, 390], [820, 1180], [1180, 820], [1440, 900]]) {
    await resize(width, height, width !== 1440);
    await assertNoPageOverflow("Blind Hole setup at " + width);
    assert.ok(await evaluate('[...document.querySelectorAll(".blind-hole-grid button")].every(b => b.getBoundingClientRect().right <= innerWidth && b.textContent.trim())'));
    if (width !== 1440) assert.deepEqual((await visibleFonts()).filter(([, size]) => size < 16), []);
  }
  await resize(390, 844);
  await wait('!document.querySelector(".welcome-splash")');
  await evaluate('document.querySelector(".blind-hole-picker").scrollIntoView({ block: "center" })');
  await snapshot("workflow-blind-setup");
  await press(".blind-hole-picker", "Lock Blind Holes");
  assert.match(await evaluate('document.querySelector(".blind-hole-picker").textContent'), /Locked · OUT 1 · IN 1/);
  assert.equal(await evaluate('document.querySelector(".blind-hole-grid")'), null);
  await press(".setup-step", "Continue to Score Entry →");
  await wait('document.querySelector(".quick-roster-player")');
  await open();
  const controls = card + " .quick-score-controls";
  await press(controls, "Golf Terms");
  await scoring("BOGEY");
  await press(controls, "Strokes");
  assert.equal(await activeHole(), 2);
  await scoring("6");
  await press(controls, "To Par");
  assert.equal(await activeHole(), 3);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll(${literal(keypad + " button")})].map(b => b.textContent)`),
    ["-2", "-1", "0", "1", "2", "3", "4", "5", "MORE"]);
  await snapshot("workflow-to-par");
  for (let hole = 2; hole < 18; hole++) await scoring(String(expectedCard[hole] - gading.pars[hole]));
  const storedCard = `${saved}.tournamentScores[1][0].scores`;
  const cardSaved = (expected) => wait(`JSON.stringify(${storedCard}) === ${literal(JSON.stringify(expected))} && ${element(card + " .autosave-status.saved")}`);
  await cardSaved(expectedCard);
  assert.match(await evaluate(`${element(card + " .quick-score-summary")}.textContent`), /18\/18 completed/);
  const menu = '[aria-label="Scorecard actions"]';
  const confirmation = ".quick-card-confirmation[open]";
  const swap = async () => { await click(menu); await click(".quick-card-actions-panel button:first-child"); };
  const clear = async () => { await click(menu); await press(".quick-card-actions-panel", "Clear All Scores"); };
  const undoCard = () => press(card + " footer", "Undo");
  await swap();
  assert.equal(await evaluate(`${button(confirmation, "Actual Strokes")}.getAttribute("aria-pressed")`), "true");
  for (const [name, width, height] of [
    ["iphone-portrait", 390, 844], ["iphone-landscape", 844, 390], ["ipad-portrait", 820, 1180],
    ["ipad-landscape", 1180, 820], ["android", 360, 800], ["desktop", 1440, 900],
  ]) {
    await resize(width, height, width !== 1440);
    assert.ok(await evaluate(`[${element(confirmation)}, ${element(controls + " .quick-segmented")}].every(el => {
      const rect = el.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight && rect.top >= 0 && el.scrollWidth <= el.clientWidth;
    })`), "Score selector and swap fit " + name);
    assert.ok(await evaluate(`${element(confirmation + " .quick-card-confirmation-actions")}.getBoundingClientRect().bottom
      <= ${element(confirmation)}.getBoundingClientRect().bottom`), "Confirmation actions are visible on " + name);
    await snapshot("workflow-swap-" + name);
  }
  await resize(390, 844);
  await press(confirmation, "Cancel");
  assert.deepEqual(await evaluate(storedCard), expectedCard);
  await swap();
  await press(confirmation, "Confirm Swap");
  const actualSwap = [...expectedCard.slice(9), ...expectedCard.slice(0, 9)];
  await cardSaved(actualSwap);
  assert.equal(await evaluate(`${element(card + " .quick-score-summary dl div:last-child dd")}.textContent`), String(expectedCard.reduce((sum, score) => sum + score, 0)));
  await undoCard();
  await cardSaved(expectedCard);
  await swap();
  await press(confirmation, "Relative to PAR");
  const relativeSwap = gading.pars.map((par, hole) => {
    const source = (hole + 9) % 18;
    return par + expectedCard[source] - gading.pars[source];
  });
  assert.notDeepEqual(relativeSwap, actualSwap);
  await press(confirmation, "Confirm Swap");
  await cardSaved(relativeSwap);
  await undoCard();
  await cardSaved(expectedCard);

  await clear();
  await snapshot("workflow-clear");
  await press(confirmation, "Cancel");
  assert.deepEqual(await evaluate(storedCard), expectedCard);
  await clear();
  await press(confirmation, "Clear All Scores");
  const blank = Array(18).fill(null);
  await cardSaved(blank);
  assert.equal(await activeHole(), 1);
  assert.match(await evaluate(`${element(card + " .quick-score-summary")}.textContent`), /0\/18 completed/);
  assert.equal(await evaluate(`${button(controls, "To Par")}.getAttribute("aria-pressed")`), "true");
  await click(menu);
  assert.equal(await evaluate(`${button(".quick-card-actions-panel", "Clear All Scores")}.disabled`), true);
  await click(menu);
  await undoCard();
  await cardSaved(expectedCard);
  assert.equal(await activeHole(), 18);
  assert.deepEqual(await evaluate(`${saved}.tournamentScores`), {
    ...workflow.tournamentScores,
    1: [{ ...entrant, scores: expectedCard }, workflow.tournamentScores[1][1]],
  });
  await closeCard();
  await press(".score-view-controls", "Table View");
  assert.deepEqual((await tableScores())[0], expectedCard);
  await reload();
  await wait('document.querySelector(".score-table tbody tr")');
  assert.deepEqual((await tableScores())[0], expectedCard);
  await press(".score-view-controls", "Quick Entry");
  await open();
  assert.equal(await evaluate(`${button(controls, "To Par")}.getAttribute("aria-pressed")`), "true");
  await press(card + " footer", "Continue to Winners →");
  assert.equal(await evaluate('document.querySelector(".jackpot-result-grid")'), null);
  await press(".jackpot-results", "Reveal Blind Holes");
  await press('[aria-labelledby="reveal-jackpot-title"]', "Reveal Blind Holes");
  assert.match(await evaluate('document.querySelector(".jackpot-revealed-holes").textContent'), /H5 · H18/);
  assert.deepEqual(await evaluate('[...document.querySelectorAll(".jackpot-result-grid table")].map(t => [...t.querySelector("tbody tr").cells].slice(2).map(td => td.textContent))'),
    jackpotFinals.map((final) => [String(final), String(final), "0", "Leading"]));
  await wait(`${saved}.jackpot.revealed === true`);
  await reload();
  await wait('document.querySelector(".jackpot-revealed-holes")?.textContent.includes("H5 · H18")');
  console.log("Gading Raya workflow validated three modes, both swaps, Clear All, one-step Undo, saved scores and Jackpot H5/H18");

  await restore({ ...workflow, name: "Bulk Edit Reload Check", tournamentScores: {
    ...workflow.tournamentScores,
    1: [{ ...entrant, scores: expectedCard }, workflow.tournamentScores[1][1]],
  } });
  await open();
  await swap();
  await press(confirmation, "Confirm Swap");
  await cardSaved(actualSwap);
  await reload();
  await wait('document.querySelector(".quick-roster-player")');
  await open();
  assert.deepEqual(await evaluate(storedCard), actualSwap);
  await clear();
  await press(confirmation, "Clear All Scores");
  await cardSaved(blank);
  await reload();
  await wait('document.querySelector(".quick-roster-player")');
  await open();
  assert.equal(await activeHole(), 1);
  assert.match(await evaluate(`${element(card + " .quick-score-summary")}.textContent`), /0\/18 completed/);
  assert.deepEqual(await evaluate(storedCard), blank);
  console.log("Confirmed swaps and clears each survived a separate refresh");
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(consoleErrors.filter((error) => /hydration|didn't match/i.test(error)), []);
  if (process.env.QUICK_SCORE_DEV_CHECK === "1") {
    await resize(390, 844);
    const beforeDev = consoleErrors.length;
    await call("Page.navigate", { url: "http://127.0.0.1:3000" });
    await wait("document.querySelector('.round-setup input')");
    await sleep(1100);
    assert.deepEqual(consoleErrors.slice(beforeDev).filter((error) => /hydration|didn't match/i.test(error)), []);
    console.log("Clean Chromium development session reported no hydration mismatch");
  }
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

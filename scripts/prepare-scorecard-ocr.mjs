import { copyFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const engine = dirname(require.resolve("tesseract.js/package.json"));
const core = dirname(require.resolve("tesseract.js-core/package.json"));
const language = dirname(require.resolve("@tesseract.js-data/eng/package.json"));
const destination = fileURLToPath(new URL("../public/scorecard-ocr/v7/", import.meta.url));
await mkdir(destination, { recursive: true });
const files = [
  [join(engine, "dist/worker.min.js"), "worker.min.js"],
  [join(engine, "LICENSE.md"), "LICENSE-Tesseract-js.txt"],
  [join(core, "LICENSE"), "LICENSE-Tesseract-core.txt"],
  [join(language, "4.0.0_best_int/eng.traineddata.gz"), "eng.traineddata.gz"],
  ...["lstm", "simd-lstm", "relaxedsimd-lstm"].map((build) => {
    const filename = `tesseract-core-${build}.wasm.js`;
    return [join(core, filename), filename];
  }),
];
await Promise.all(files.map(([source, filename]) => copyFile(source, join(destination, filename))));

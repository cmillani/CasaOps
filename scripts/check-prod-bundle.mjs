import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const DIST_DIR = resolve(process.cwd(), "dist");
const FORBIDDEN_MARKERS = ["e2eSyncHarness", "FakeSyncAdapter", "__CASAOPS_E2E_SYNC_SCENARIO__"];

function collectJsFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectJsFiles(fullPath));
    } else if (
      entry.isFile() &&
      /\.(?:js|mjs|cjs)$/.test(entry.name) &&
      !entry.name.startsWith("pdf.worker")
    ) {
      results.push(fullPath);
    }
  }
  return results;
}

let distStats;
try {
  distStats = statSync(DIST_DIR);
} catch {
  console.error(
    "Production bundle check failed: dist/ directory not found. Run `npm run build` first.",
  );
  process.exit(1);
}

if (!distStats.isDirectory()) {
  console.error("Production bundle check failed: dist/ is not a directory.");
  process.exit(1);
}

const jsFiles = collectJsFiles(DIST_DIR);
if (jsFiles.length === 0) {
  console.error("Production bundle check failed: no built JavaScript assets found under dist/.");
  process.exit(1);
}

const leaks = [];
for (const filePath of jsFiles) {
  const content = readFileSync(filePath, "utf8");
  for (const marker of FORBIDDEN_MARKERS) {
    if (content.includes(marker)) {
      leaks.push({ file: relative(process.cwd(), filePath), marker });
    }
  }
}

if (leaks.length > 0) {
  console.error("Production bundle leak check FAILED — test/E2E symbols found in dist/:");
  for (const leak of leaks) {
    console.error(`  - ${leak.file}: found "${leak.marker}"`);
  }
  process.exit(1);
}

console.log(
  `Production bundle hygiene check passed (${jsFiles.length} JS assets scanned; 0 E2E/test leaks).`,
);

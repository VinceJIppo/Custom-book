/**
 * Puts the family photo finder's model and WASM files in public/family-finder/v1/, where the
 * browser downloads them from our own site (lib/familyPhotos/types.ts FINDER_BASE). The list of
 * files, where each comes from and its sha256 live in scripts/family-photo-assets.lock.json.
 *
 * - Offline: it only copies from node_modules and vendor/family-finder (no downloads).
 * - Safe to run again: a file already in place with the right sha256 is left alone.
 * - Strict: a source with a different sha256 (a changed package, a damaged file) stops the run
 *   with an error, so the site never serves a file we did not check. Files in the target folder
 *   that are not on the list are removed, so only checked files are served.
 *
 * Runs before `npm run dev`, `npm run build` and `npm run build:production` (package.json).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const lockPath = path.join(root, "scripts", "family-photo-assets.lock.json");
const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
const target = path.join(root, lock.target);

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

/** A path from the lock file, kept inside `base` (no absolute paths, no ".."). */
function inside(base, rel) {
  const full = path.resolve(base, rel);
  if (path.isAbsolute(rel) || !full.startsWith(base + path.sep)) {
    throw new Error(`family-photo-assets: ${rel} is outside ${base}`);
  }
  return full;
}

const problems = [];
let copied = 0;
let kept = 0;

for (const file of lock.files) {
  const dest = inside(target, file.path);
  const source = inside(root, file.source);
  if (fs.existsSync(dest) && sha256(fs.readFileSync(dest)) === file.sha256) {
    kept++;
    continue;
  }
  if (!fs.existsSync(source)) {
    problems.push(`${file.path}: its source ${file.source} is missing (run npm install, and check vendor/family-finder is in the checkout)`);
    continue;
  }
  const bytes = fs.readFileSync(source);
  const got = sha256(bytes);
  if (got !== file.sha256) {
    problems.push(`${file.path}: ${file.source} has sha256 ${got} but the lock file expects ${file.sha256}`);
    continue;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const temp = `${dest}.${process.pid}.tmp`;
  fs.writeFileSync(temp, bytes);
  fs.renameSync(temp, dest);
  copied++;
}

// Only listed files are served: remove anything else under the target folder.
const listed = new Set(lock.files.map((f) => inside(target, f.path)));
let removed = 0;
function sweep(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      sweep(full);
      if (fs.readdirSync(full).length === 0) fs.rmdirSync(full);
    } else if (!listed.has(full)) {
      fs.rmSync(full, { force: true });
      removed++;
    }
  }
}
sweep(target);

if (problems.length > 0) {
  console.error("family-photo-assets: FAILED. The family photo finder's files were not all put in place:");
  for (const p of problems) console.error(`  - ${p}`);
  console.error(`Fix the files above (or, after checking a new version, update ${path.relative(root, lockPath)}).`);
  process.exit(1);
}

const rel = path.relative(root, target);
const parts = [`${copied} copied`, `${kept} already in place`];
if (removed > 0) parts.push(`${removed} unlisted removed`);
console.log(`family-photo-assets: ${rel} is ready (${parts.join(", ")}; every sha256 checked)`);

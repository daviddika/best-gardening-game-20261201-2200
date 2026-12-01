// Sunnybrook Garden — submission packer (Node 22+, standard library only).
//
// This program turns the entry directory into the folder the make.fun
// judge reads. It copies the playable game (game/) and the four
// screenshots (screenshots/) into the output directory, then asks the
// vendored make.fun library to build dossier.json — the summary of the
// entry, its files, its limits and its screenshots — and writes it next
// to them.
//
// The output directory is /output by default, which is where the grader
// looks. For a local trial run, point it somewhere else instead:
//
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
//
// To play the game while developing, use the little static server
// instead: `node serve.ts`, then open http://localhost:8080.
//
// Nothing here reaches the network, and nothing here changes game/ or
// screenshots/ in place: the copy is one-way, entry directory in,
// output directory out. If the dossier library refuses the entry (too
// many screenshots, a file over a cap, a missing index.html, and so
// on), this program prints every refusal it can find — not just the
// first one the library stopped at — and exits with code 1, so a local
// run tells you everything to fix before you submit.

import { closeSync, cpSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier, DOSSIER_MAX_BYTES, DOSSIER_MAX_IMAGES, DossierError, GAME_PATH_MAX_BYTES, INDEX_HTML_MAX_BYTES, type DossierCaps } from './vendor/makefun-game.ts';

// ---------------------------------------------------------------- paths

// The directory this file lives in: the entry root, beside game/ and
// screenshots/. Everything is resolved from here so the program works
// no matter which working directory it is started from.
const ENTRY_ROOT = fileURLToPath(new URL('.', import.meta.url));

// The judge's output folder, or the local stand-in named by the
// environment. `??` (not `||`) so that an empty string, if anyone ever
// sets one, is honoured as given rather than silently replaced.
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---------------------------------------------------------------- caps
//
// The scorer's limits for a game entry. Only text_max_bytes changes
// the dossier's own size; the rest are the gates the scorer applies
// anyway, checked here up front so a bad entry fails loudly at build
// time instead of quietly at judging time:
//   - at most 4 screenshots, each at most 256 KiB;
//   - at most 993 files under game/, at most 48 MiB in total;
//   - no path under game/ longer than 1000 bytes.
const CAPS: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

// ---------------------------------------------------------------- copy

// Make sure the output folder exists, then mirror the two input trees
// into it. cpSync with recursive:true copies files, directories and
// their contents; the screenshots folder is created first so the copy
// works even when the entry has no screenshots yet (the dossier step
// below will then refuse, and say so, which is the correct outcome).
mkdirSync(OUTPUT_DIR, { recursive: true });
cpSync(join(ENTRY_ROOT, 'game'), join(OUTPUT_DIR, 'game'), { recursive: true });
mkdirSync(join(OUTPUT_DIR, 'screenshots'), { recursive: true });
if (existsSync(join(ENTRY_ROOT, 'screenshots'))) {
  cpSync(join(ENTRY_ROOT, 'screenshots'), join(OUTPUT_DIR, 'screenshots'), { recursive: true });
}

// ---------------------------------------------------------------- dossier

// Ask the vendored library to summarise the copied entry. It returns
// the dossier bytes; write them as /output/dossier.json (or the local
// equivalent). On success the program simply ends with code 0.
try {
  writeFileSync(join(OUTPUT_DIR, 'dossier.json'), buildDossier(OUTPUT_DIR, CAPS));
} catch (error) {
  if (!(error instanceof DossierError)) throw error;
  // The library stops at the first thing it refuses, which hides the
  // rest. Scan the output tree ourselves for every refusal, print them
  // all to stderr, and exit 1 so a scripted run can tell it failed.
  console.error(refusalReport(OUTPUT_DIR, CAPS, error));
  process.exitCode = 1;
}

// ---------------------------------------------------------------- refusals
//
// The helpers below re-derive, from the copied output tree, every
// refusal buildDossier could make — so that one run reports them all
// instead of making the entrant fix them one at a time. They only read
// directory listings and the first eight bytes of each screenshot, and
// they never write anything.

/** Format a count with thousands separators, for readable messages. */
function grouped(n: number): string {
  return n.toLocaleString('en-US');
}

/** True when `path` exists and is a directory; false for anything else, including a missing path. */
function isDir(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The entries of a directory, or an empty list (plus a refusal note) when it cannot be listed. */
function listDir(path: string, shown: string, notes: string[]): import('node:fs').Dirent[] {
  try {
    return readdirSync(path, { withFileTypes: true });
  } catch {
    notes.push(`dossier: ${shown} cannot be read`);
    return [];
  }
}

/**
 * Walk `game/` in the output tree and collect every refusal about it:
 * a missing or non-directory game/, a path over the path cap, more
 * entries than the file cap, more bytes than the byte cap, a symbolic
 * link or special file, or a missing / oversized / misplaced index.html.
 * The walk is depth-first, in directory order, and mirrors the order
 * buildDossier itself uses, so the messages line up with its own.
 */
function gameRefusals(outDir: string, caps: DossierCaps, notes: string[]): void {
  const root = join(outDir, 'game');
  const maxEntries = caps.game_max_files ?? Infinity;
  const maxBytes = caps.game_max_bytes ?? Infinity;
  const maxPath = caps.game_path_max_bytes ?? GAME_PATH_MAX_BYTES;

  if (!isDir(root)) {
    notes.push('dossier: game/ is missing or not a directory (it is a directory of static files, with index.html at its root)');
    return;
  }

  // Every plain file found, with its size, and every directory found,
  // each recorded by its path relative to game/.
  const files: Array<{ rel: string; bytes: number }> = [];
  const dirs: string[] = [];
  const overlong: string[] = [];
  // How many entries sit under each top-level folder, for the message
  // that explains where an over-cap count comes from.
  const perTop = new Map<string, number>();
  let entryCount = 0;

  const walk = (relDir: string): void => {
    const dirPath = relDir === '' ? root : join(root, relDir);
    const shown = relDir === '' ? 'game/' : `game/${relDir}/`;
    for (const entry of listDir(dirPath, shown, notes)) {
      const rel = relDir === '' ? entry.name : `${relDir}/${entry.name}`;
      if (Buffer.byteLength(rel) > maxPath) {
        overlong.push(`dossier cap: game/${rel} is a path of ${grouped(Buffer.byteLength(rel))} bytes (max ${grouped(maxPath)})`);
      }
      entryCount++;
      const top = rel.split('/')[0] as string;
      if (relDir !== '') perTop.set(top, (perTop.get(top) ?? 0) + 1);
      const full = join(root, rel);
      const stat = lstatSync(full);
      if (stat.isDirectory()) {
        dirs.push(rel);
        walk(rel);
      } else if (stat.isFile()) {
        files.push({ rel, bytes: stat.size });
      } else {
        notes.push(`dossier: game/${rel} is a symbolic link or special file (game/ holds plain files and directories only)`);
      }
    }
  };
  walk('');

  // Keep the report short: the first five overlong paths in full, then
  // a count of the rest.
  notes.push(...overlong.slice(0, 5));
  if (overlong.length > 5) {
    notes.push(`dossier cap: ... and ${grouped(overlong.length - 5)} more paths under game/ over ${grouped(maxPath)} bytes`);
  }
  if (entryCount > maxEntries) {
    const biggest = [...perTop.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([top, count]) => `game/${top}/ (${grouped(count)})`);
    notes.push(
      `dossier cap: game/ has ${grouped(entryCount)} files and directories (max ${grouped(maxEntries)})` +
        (biggest.length > 0 ? `; the most in ${biggest.join(', ')}` : ''),
    );
  }
  const totalBytes = files.reduce((sum, f) => sum + f.bytes, 0);
  if (totalBytes > maxBytes) {
    const largest = [...files]
      .sort((a, b) => b.bytes - a.bytes)
      .slice(0, 3)
      .map((f) => `game/${f.rel} (${grouped(f.bytes)} bytes)`);
    notes.push(`dossier cap: game/'s files come to ${grouped(totalBytes)} bytes (max ${grouped(maxBytes)}); the largest: ${largest.join(', ')}`);
  }

  const index = files.find((f) => f.rel === 'index.html');
  if (dirs.includes('index.html')) {
    notes.push('dossier: game/index.html is a directory, not the page');
  } else if (index === undefined) {
    notes.push("dossier: game/index.html is missing (the page a browser opens, at game/'s root)");
  } else if (index.bytes > INDEX_HTML_MAX_BYTES) {
    notes.push(`dossier cap: game/index.html is ${grouped(index.bytes)} bytes (max ${grouped(INDEX_HTML_MAX_BYTES)})`);
  }
}

/** The first eight bytes of a file: enough to tell a PNG from a JPEG. */
function readHead(path: string): Buffer {
  const head = Buffer.alloc(8);
  const fd = openSync(path, 'r');
  try {
    readSync(fd, head, 0, 8, 0);
  } finally {
    closeSync(fd);
  }
  return head;
}

/**
 * Collect every refusal about screenshots/: a missing folder, no
 * images at all, too many images, an oversized image, a bad file name,
 * or a file that is neither a PNG nor a JPEG. Only plain files whose
 * names do not start with '.' count, in name order — the same set
 * buildDossier reads, with the first by name as the cover image.
 */
function screenshotRefusals(outDir: string, caps: DossierCaps, notes: string[]): void {
  const shotsDir = join(outDir, 'screenshots');
  const maxShots = Math.min(caps.screenshots?.max ?? DOSSIER_MAX_IMAGES, DOSSIER_MAX_IMAGES);
  const maxShotBytes = Math.min(caps.screenshots?.max_bytes ?? DOSSIER_MAX_BYTES, DOSSIER_MAX_BYTES);

  if (!isDir(shotsDir)) {
    notes.push('dossier: screenshots/ is missing or not a directory (it holds your PNG or JPEG screenshots, the first by name the cover)');
    return;
  }
  const names = listDir(shotsDir, 'screenshots/', notes)
    .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort();
  if (names.length === 0) {
    notes.push('dossier: screenshots/ holds no image (the first by name is the cover)');
  }
  if (names.length > maxShots) {
    notes.push(`dossier cap: screenshots/ has ${grouped(names.length)} files (max ${grouped(maxShots)}): ${names.join(', ')}`);
  }

  // A PNG starts with its eight-byte signature; a JPEG starts with
  // FF D8 FF. Anything else is not a screenshot the judge can show.
  const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  for (const name of names) {
    if (!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(name)) {
      notes.push(`dossier: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters, not starting with . or -`);
    }
    const full = join(shotsDir, name);
    const bytes = lstatSync(full).size;
    if (bytes > maxShotBytes) {
      notes.push(`dossier cap: screenshots/${name} is ${grouped(bytes)} bytes (max ${grouped(maxShotBytes)})`);
    }
    const head = readHead(full);
    const isPng = head.equals(pngMagic);
    const isJpeg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
    if (!isPng && !isJpeg) {
      notes.push(`dossier: screenshots/${name} is neither a PNG nor a JPEG (screenshots/ holds only the images: keep a file such as shots.json beside it)`);
    }
  }
}

/**
 * The text main.ts prints on stderr when buildDossier refuses: every
 * refusal found by scanning the output tree, one per line, followed by
 * the library's own first refusal. When the scan itself finds nothing
 * (for example a file vanished mid-walk), the library's message stands
 * alone rather than printing an empty list.
 */
function refusalReport(outDir: string, caps: DossierCaps, err: Error): string {
  let found: string[] = [];
  try {
    gameRefusals(outDir, caps, found);
    screenshotRefusals(outDir, caps, found);
  } catch {
    // A file that went away mid-walk: buildDossier's own words below
    // still name what it refused, so keep whatever was found so far.
  }
  if (found.length === 0) return `main.ts: no dossier.json written: ${err.message}`;
  return [
    `main.ts: no dossier.json written: buildDossier refuses this entry (${found.length === 1 ? '1 reason' : `${found.length} reasons`}):`,
    ...found.map((line) => `  ${line}`),
    `(buildDossier stopped at the first it met: ${err.message})`,
  ].join('\n');
}


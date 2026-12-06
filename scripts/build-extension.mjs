// Builds the browser extension into extension/build/<target>/ for chrome,
// firefox and safari: one codebase, a manifest per browser.
//
//   node scripts/build-extension.mjs            all targets
//   node scripts/build-extension.mjs safari     one target
import { build } from "esbuild";
import { mkdir, rm, copyFile, writeFile, readFile } from "node:fs/promises";
import { deflateSync } from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXT = path.join(ROOT, "extension");
const pkg = JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8"));
const TARGETS = process.argv[2] ? [process.argv[2]] : ["chrome", "firefox", "safari"];
const X_SITES = ["https://x.com/*", "https://twitter.com/*"];

function manifest(target) {
  const m = {
    manifest_version: 3,
    name: "xhist — X handle history",
    short_name: "xhist",
    version: pkg.version,
    description: "Find the previous usernames of an X account, using your own X login. Read-only.",
    icons: { 16: "icons/icon-16.png", 32: "icons/icon-32.png", 48: "icons/icon-48.png", 96: "icons/icon-96.png", 128: "icons/icon-128.png", 512: "icons/icon-512.png" },
    action: { default_popup: "popup.html", default_title: "xhist", default_icon: { 16: "icons/icon-16.png", 32: "icons/icon-32.png" } },
    permissions: ["storage", "unlimitedStorage", "scripting", "tabs"],
    host_permissions: [...X_SITES, "https://api.memory.lol/*", "https://web.archive.org/*"],
    content_scripts: [
      { matches: X_SITES, js: ["hook.js"], run_at: "document_start", world: "MAIN" },
      { matches: X_SITES, js: ["content.js"], run_at: "document_start" },
    ],
  };
  if (target === "firefox") {
    m.background = { scripts: ["background.js"] };
    m.browser_specific_settings = {
      gecko: { id: "xhist@hwmnbn.me", strict_min_version: "128.0" },
      gecko_android: { strict_min_version: "128.0" },
    };
  } else {
    m.background = { service_worker: "background.js" };
  }
  return m;
}

/* ---------- icons: drawn here, no image tools needed ---------- */

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function png(size, pixel) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x, y, size);
      raw.set([r, g, b, a], y * (size * 4 + 1) + 1 + x * 4);
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

// A history clock: black rounded square, light ring with a gap, clock hands.
function iconPixel(px, py, size) {
  const S = 4; let cover = 0, ink = 0;
  for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) {
    const x = (px + (sx + 0.5) / S) / size, y = (py + (sy + 0.5) / S) / size;
    const r = 0.22, dx = Math.max(Math.abs(x - 0.5) - (0.5 - r), 0), dy = Math.max(Math.abs(y - 0.5) - (0.5 - r), 0);
    if (dx * dx + dy * dy > r * r) continue;
    cover++;
    const cx = x - 0.53, cy = y - 0.5, d = Math.hypot(cx, cy), ang = Math.atan2(cy, cx);
    const ring = d > 0.25 && d < 0.32 && !(ang > 2.3 && ang < 3.1);
    const arrow = Math.abs(cx + 0.285) + Math.abs(cy - 0.02) < 0.11 && cy > -0.02;
    const hand1 = Math.abs(cx) < 0.032 && cy > -0.17 && cy < 0.02;
    const hand2 = Math.abs(cy - cx * 0.55) < 0.032 && cx > -0.01 && cx < 0.12 && cy > -0.01;
    if (ring || arrow || hand1 || hand2) ink++;
  }
  const a = cover / (S * S), t = cover ? ink / cover : 0;
  const v = Math.round(231 * t);
  return [v, v, Math.round(234 * t), Math.round(255 * a)];
}

/* ---------- build ---------- */

for (const target of TARGETS) {
  const out = path.join(EXT, "build", target);
  await rm(out, { recursive: true, force: true });
  await mkdir(path.join(out, "icons"), { recursive: true });

  await build({
    entryPoints: {
      hook: path.join(EXT, "src/hook.js"),
      content: path.join(EXT, "src/content.js"),
      background: path.join(EXT, "src/background.js"),
      popup: path.join(EXT, "src/popup.js"),
      results: path.join(EXT, "src/results.js"),
    },
    outdir: out,
    bundle: true,
    format: "iife",
    target: ["chrome111", "firefox128", "safari16.4"],
    legalComments: "none",
    logLevel: "warning",
  });

  for (const f of ["popup.html", "results.html", "ext.css"]) await copyFile(path.join(EXT, "static", f), path.join(out, f));
  await copyFile(path.join(ROOT, "public/styles.css"), path.join(out, "styles.css"));
  for (const s of [16, 32, 48, 96, 128, 512]) await writeFile(path.join(out, `icons/icon-${s}.png`), png(s, iconPixel));
  await writeFile(path.join(out, "manifest.json"), JSON.stringify(manifest(target), null, 2) + "\n");
  console.log(`built extension/build/${target}`);
}

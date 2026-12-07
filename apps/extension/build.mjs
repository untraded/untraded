// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Builds the extension for both stores: dist/firefox, dist/chrome, and a zip of each. Not
// minified, and the same bytes at each build: a store's reviewer can compare.

import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";
import { build } from "esbuild";

const root = dirname(fileURLToPath(import.meta.url));
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

const FONT = join(root, "node_modules/@fontsource/ibm-plex-sans"); // SIL Open Font License
const INSTANCE = "https://app.untraded.gg/*";

/** Each permission is explained in README.md. */
function manifest(target) {
  return {
    manifest_version: 3,
    name: "__MSG_name__",
    description: "__MSG_description__",
    version,
    default_locale: "en",
    homepage_url: "https://github.com/untraded/untraded",
    icons: Object.fromEntries([16, 32, 48, 128].map((size) => [size, `icons/${size}.png`])),
    action: { default_popup: "popup.html", default_title: "__MSG_name__" },
    permissions: ["alarms", "downloads", "scripting", "storage"],
    host_permissions: [INSTANCE],
    optional_host_permissions: ["https://*/*", "http://*/*"],
    content_scripts: [
      { matches: ["https://www.faceit.com/*"], js: ["box.js"], run_at: "document_idle" },
      { matches: [INSTANCE], js: ["link.js"], run_at: "document_start" },
    ],
    // Written out: Firefox's default would turn a self-hosted http:// instance into https://.
    content_security_policy: {
      extension_pages: "default-src 'self'; connect-src http: https:; object-src 'none'",
    },
    ...(target === "firefox"
      ? {
          background: { scripts: ["background.js"] },
          browser_specific_settings: {
            gecko: {
              id: "faceit@untraded.gg",
              strict_min_version: "140.0",
              data_collection_permissions: { required: ["authenticationInfo", "websiteContent"] },
            },
          },
        }
      : { background: { service_worker: "background.js" }, minimum_chrome_version: "120" }),
  };
}

/** A zip of a folder, with no date in it. */
function zip(folder) {
  const names = readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      join(entry.parentPath, entry.name)
        .slice(folder.length + 1)
        .replaceAll("\\", "/"),
    )
    .sort();
  const files = [];
  const directory = [];
  let offset = 0;
  for (const name of names) {
    const data = readFileSync(join(folder, name));
    const packed = deflateRawSync(data, { level: 9 });
    const path = Buffer.from(name);
    // The fields a file's own header and its line in the directory share.
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0); // version needed
    common.writeUInt16LE(8, 4); // deflate
    common.writeUInt16LE(0x21, 8); // 1980-01-01
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(path.length, 22);
    const header = Buffer.concat([Buffer.from("PK\x03\x04"), common, path, packed]);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    directory.push(Buffer.concat([Buffer.from("PK\x01\x02\x14\x00"), common, tail, path]));
    files.push(header);
    offset += header.length;
  }
  const size = directory.reduce((sum, line) => sum + line.length, 0);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06");
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, ...directory, end]);
}

for (const target of ["firefox", "chrome"]) {
  const out = join(root, "dist", target);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  await build({
    absWorkingDir: root,
    entryPoints: ["background", "box", "link", "popup", "theme"].map((name) => `src/${name}.ts`),
    outdir: out,
    bundle: true,
    format: "iife",
    target: target === "firefox" ? "firefox140" : "chrome120",
    charset: "utf8",
    loader: { ".css": "text" }, // the box's, put into its own element
    define: { FIREFOX: String(target === "firefox") },
    logLevel: "warning",
  });
  for (const file of ["popup.html", "popup.css", "ui.css"]) {
    cpSync(join(root, "src", file), join(out, file));
  }
  mkdirSync(join(out, "fonts"));
  for (const weight of [400, 500, 600]) {
    const font = `ibm-plex-sans-latin-${weight}-normal.woff2`;
    cpSync(join(FONT, "files", font), join(out, "fonts", font));
  }
  cpSync(join(FONT, "LICENSE"), join(out, "fonts", "LICENSE.txt"));
  cpSync(join(root, "public"), out, { recursive: true });
  writeFileSync(join(out, "manifest.json"), `${JSON.stringify(manifest(target), null, 2)}\n`);
  writeFileSync(join(root, "dist", `untraded-${target}-${version}.zip`), zip(out));
}

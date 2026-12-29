// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// A fake FACEIT (match pages, a fake captcha, 250 MB demos) and a fake Untraded, under their real
// names: the browser goes through a proxy that knows only those. So the bench tries the very files
// the stores get, and nothing it does can reach the real sites.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { join } from "node:path";

export const CDN = "demos-europe-central-faceit-cdn.s3.eu-central-003.backblazeb2.com";
const HOSTS = ["www.faceit.com", "app.untraded.gg", CDN];
const SIZE = 250 * 1024 * 1024;

export const id = (n) => `1-00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const TOKEN = "utx_bench_token_0123456789";
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
/** The mark of that link, as the instance gives it to its page. */
const MARK = sha256(`untraded-link:${sha256(TOKEN)}`).slice(0, 16);

const listen = (server) =>
  new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });

function html(response, body, headers = {}) {
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", ...headers });
  response.end(`<!doctype html><meta charset="utf-8">${body}`);
}

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}

/** A match page, with a button for each of its `maps`. Match 2 asks for a captcha. Its policy is as
 * strict as a site's can be. */
function faceit(request, response, maps) {
  const [match, map = "1"] = request.url.split("/room/").pop().split("/download/").pop().split("/");
  if (request.method === "POST") {
    const path = `/cs2/${match}-${map}-1.dem.zst?X-Amz-Expires=299&X-Amz-Signature=bench`;
    return json(response, 200, { url: `https://${CDN}${path}` });
  }
  const script = `
    const go = async (map) => {
      const answer = await fetch("/download/${match}/" + map, { method: "POST" });
      location.href = (await answer.json()).url;
    };
    watch.onclick = () => {
      if (${match === id(2)}) captcha.hidden = false;
      else go(1);
    };
    for (const button of document.querySelectorAll("[data-map]")) {
      button.onclick = () => go(button.dataset.map);
    }
    human.onchange = () => go(1);`;
  const others = Array.from({ length: (maps[match] ?? 1) - 1 }, (_, i) => i + 2);
  html(
    response,
    `<title>match</title><style nonce="bench">body { background: #121212; color: #ddd; }</style>
     <h1>Match ${match}</h1><button id="watch">Watch demo</button>
     ${others.map((map) => `<button id="watch${map}" data-map="${map}">Watch demo</button>`).join("")}
     <p id="captcha" hidden><label><input type="checkbox" id="human"> I am human</label></p>
     <script nonce="bench">${script}</script>`,
    {
      // Half the matches: the browser may then not say where the download comes from.
      "Referrer-Policy": /[02468]$/.test(match) ? "no-referrer" : "origin",
      "Content-Security-Policy":
        "default-src 'self'; script-src 'nonce-bench'; style-src 'nonce-bench'",
    },
  );
}

/** A demo, slow enough to be cancelled half-way. */
function cdn(response) {
  response.writeHead(200, {
    "Content-Type": "application/octet-stream",
    "Content-Disposition": "attachment",
    "Content-Length": SIZE,
  });
  const block = Buffer.alloc(256 * 1024);
  let left = SIZE;
  const timer = setInterval(() => {
    response.write(block);
    left -= block.length;
    if (left <= 0) clearInterval(timer);
  }, 100);
  response.on("close", () => clearInterval(timer));
}

export async function startWorld(folder) {
  const world = {
    items: [1, 2, 3], // the oldest first; the instance lists the newest first
    refusal: null, // of GET /faceit/matches
    refuse: null, // [status, reason] of POST /faceit/links
    down: false,
    faceit: "ok",
    slow: 0, // ms before it answers
    links: [],
    maps: {}, // by match id, how many maps it has: 1 unless said
    strangers: new Set(), // hosts the proxy refused
    reset(items) {
      Object.assign(world, { items, refusal: null, refuse: null, down: false, links: [] });
      Object.assign(world, { faceit: "ok", slow: 0, maps: {} });
    },
  };

  /** The maps left of a best-of-three some of which are there; null for any other match. */
  const missing = (n) => {
    const all = Array.from({ length: world.maps[id(n)] ?? 1 }, (_, i) => i + 1);
    const left = all.filter(
      (map) => !world.links.some((url) => url.includes(`${id(n)}-${map}-1.`)),
    );
    return left.length < all.length ? left : null;
  };

  async function untraded(request, response) {
    if (!request.url.startsWith("/api/")) {
      return html(
        response,
        `<button id="link">Link</button><button id="start">Import my matches</button><script>
          window.seen = [];
          window.heard = [];
          addEventListener("message", (event) => {
            seen.push(event.data.type);
            heard.push(event.data);
          });
          const say = (message) => postMessage(message, location.origin);
          say({ type: "untraded:hello" });
          window.mark = "${MARK}";
          start.onclick = () => say({ type: "untraded:start", link: mark });
          // As the site: it asks its API for the token first.
          link.onclick = () =>
            setTimeout(() => say({ type: "untraded:link", token: "${TOKEN}" }), 1500);
        </script>`,
      );
    }
    if (world.down) return request.socket.destroy();
    await new Promise((resolve) => setTimeout(resolve, world.slow));
    if (request.headers.authorization !== `Bearer ${TOKEN}` || request.headers.cookie) {
      return json(response, 401, { detail: "not signed in" });
    }
    if (request.url === "/api/faceit/matches") {
      const items = world.items.toReversed().map((n) => ({
        faceit_id: id(n),
        url: `https://www.faceit.com/fr/cs2/room/${id(n)}`,
        finished_at: `2026-12-${String(n).padStart(2, "0")}T20:15:00Z`,
        map: null,
        maps_left: missing(n),
      }));
      return json(response, 200, { faceit: world.faceit, refusal: world.refusal, items });
    }
    if (request.method === "POST" && request.url === "/api/faceit/links") {
      let body = "";
      for await (const chunk of request) body += chunk;
      if (world.refuse)
        return json(response, world.refuse[0], { detail: { reason: world.refuse[1] } });
      const { url } = JSON.parse(body);
      world.links.push(url);
      world.items = world.items.filter((n) => !url.includes(id(n)) || missing(n)?.length > 0);
      return json(response, 202, { upload_id: `${world.links.length}` });
    }
    return json(response, 200, { state: "fetching", reason: null, match_id: null });
  }

  const names = HOSTS.map((host) => `DNS:${host}`).join();
  const [key, cert] = ["key.pem", "cert.pem"].map((name) => join(folder, name));
  execFileSync(
    "openssl",
    ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"].concat(
      ["-days", "2", "-subj", "/CN=bench", "-addext", `subjectAltName=${names}`],
      ["-keyout", key, "-out", cert],
    ),
    { stdio: "ignore", env: { ...process.env, MSYS_NO_PATHCONV: "1" } },
  );
  const sites = https.createServer(
    { key: readFileSync(key), cert: readFileSync(cert) },
    (request, response) => {
      const { host } = request.headers;
      if (host === "www.faceit.com") faceit(request, response, world.maps);
      else if (host === CDN) cdn(response);
      else untraded(request, response).catch(() => {}); // the browser left half-way
    },
  );
  const sitesPort = await listen(sites);

  const proxy = http.createServer((_request, response) => response.writeHead(403).end());
  proxy.on("connect", (request, client, head) => {
    client.on("error", () => {});
    const [host, port] = request.url.split(":");
    if (!HOSTS.includes(host) || port !== "443") {
      world.strangers.add(host);
      return client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    }
    const server = net.connect(sitesPort, "127.0.0.1", () => {
      client.write("HTTP/1.1 200 OK\r\n\r\n");
      server.write(head);
      server.pipe(client).pipe(server);
    });
    server.on("error", () => client.destroy());
  });
  world.proxyPort = await listen(proxy);
  // A self-hosted instance, without encryption.
  world.homePort = await listen(
    http.createServer((request, response) => untraded(request, response).catch(() => {})),
  );
  return world;
}

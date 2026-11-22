import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Plugin } from "vite";

/** Cache only build outputs. Account data and API responses never enter this cache. */
export function offlineShell(): Plugin {
  return {
    name: "offline-shell",
    apply: "build",
    enforce: "post",
    generateBundle(_options, bundle) {
      const files = Object.keys(bundle).filter(
        (file) => file === "index.html" || /\.(?:js|css|woff2?|svg|png|ico)$/.test(file),
      );
      const hash = createHash("sha256");
      for (const file of files.sort()) {
        const output = bundle[file];
        if (!output) throw new Error("Offline shell build output is missing.");
        hash.update(file);
        hash.update(output.type === "chunk" ? output.code : output.source);
      }
      files.push("favicon.svg");
      hash.update(readFileSync(new URL("../public/favicon.svg", import.meta.url)));
      const name = `melodytrack-shell-${hash.digest("hex").slice(0, 20)}`;
      this.emitFile({
        type: "asset",
        fileName: "sw.js",
        source: `
const cacheName = ${JSON.stringify(name)};
const files = ${JSON.stringify(files.map((file) => `/${file}`))};
self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(files.map((url) => new Request(url, {cache: "reload"})));
  })());
});
// The next version waits for old tabs to close, keeping each shell and its chunks together.
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith("melodytrack-shell-") && name !== cacheName) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;
  if (event.request.mode === "navigate" &&
      ["/", "/clients", "/workspace", "/learning", "/sign-in"].includes(url.pathname)) {
    event.respondWith(caches.open(cacheName).then((cache) => cache.match("/index.html"))
      .then((response) => response || fetch(event.request)));
  } else if (!url.search && files.includes(url.pathname)) {
    event.respondWith(caches.open(cacheName).then((cache) => cache.match(url.pathname))
      .then((response) => response || fetch(event.request)));
  }
});
`,
      });
    },
  };
}

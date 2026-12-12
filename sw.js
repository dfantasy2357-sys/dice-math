/* Only public, same-origin files listed in the release manifest enter Cache Storage. */
importScripts("precache.js");
const ROOT = new URL("./", self.location.href);
const NAME =
  "cnm-dice-" + encodeURIComponent(ROOT.pathname) + "-" + CNM_RELEASE;
self.addEventListener("install", (event) =>
  event.waitUntil(
    (async () => {
      const cache = await caches.open(NAME);
      for (const [file, hash] of Object.entries(CNM_FILES)) {
        const url = new URL(file, ROOT);
        const response = await fetch(url, {
          cache: "reload",
          credentials: "omit",
        });
        if (!response.ok) throw Error("Missing asset " + file);
        const data = await response.clone().arrayBuffer();
        const digest = Array.from(
          new Uint8Array(await crypto.subtle.digest("SHA-256", data)),
          (n) => n.toString(16).padStart(2, "0"),
        ).join("");
        if (digest !== hash) throw Error("Mixed release " + file);
        await cache.put(url, response);
      }
    })(),
  ),
);
self.addEventListener("activate", (event) =>
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys())
        if (
          name.startsWith(
            "cnm-dice-" + encodeURIComponent(ROOT.pathname) + "-",
          ) &&
          name !== NAME
        )
          await caches.delete(name);
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener("message", (event) => {
  if (event.data === "activate")
    event.waitUntil(
      self.clients
        .matchAll({ type: "window", includeUncontrolled: true })
        .then((tabs) => (tabs.length === 1 ? self.skipWaiting() : undefined)),
    );
});
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (
    event.request.method !== "GET" ||
    url.origin !== ROOT.origin ||
    !url.pathname.startsWith(ROOT.pathname)
  )
    return;
  let file = url.pathname.slice(ROOT.pathname.length);
  if (!file && event.request.mode === "navigate") file = "index.html";
  if (!Object.hasOwn(CNM_FILES, file)) return;
  event.respondWith(
    caches
      .open(NAME)
      .then(
        async (cache) =>
          (await cache.match(new URL(file, ROOT))) || fetch(event.request),
      ),
  );
});

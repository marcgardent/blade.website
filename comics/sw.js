// The offline copy of the application. The server first, so that a new
// build shows at the next launch (an unchanged file is not downloaded
// again); the copy when the server does not answer.
const CACHE = "blade";
const FILES = [
  "./", "blade.js", "blade_bg.wasm", "platform.js", "drive.js", "manifest.webmanifest",
  "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png",
];
// Past this without an answer, the server is taken as out of reach.
const TIMEOUT_MS = 4000;

self.addEventListener("install", (event) => {
  self.skipWaiting();
  const files = FILES.map((f) => new Request(f, { cache: "no-cache" }));
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(files)));
});

self.addEventListener("activate", (event) => event.waitUntil(clients.claim()));

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  const ours = url.origin === location.origin
    && FILES.some((f) => new URL(f, registration.scope).pathname === url.pathname);
  if (event.request.method === "GET" && ours) {
    event.respondWith(serve(event));
  }
});

async function serve(event) {
  // The wait for the answer is bounded, not the download that follows.
  const wait = new AbortController();
  const timer = setTimeout(() => wait.abort(), TIMEOUT_MS);
  try {
    const answer = await fetch(event.request.url, {
      cache: "no-cache",
      signal: wait.signal,
    });
    clearTimeout(timer);
    if (!answer.ok) throw new Error(answer.statusText);
    // Kept once wholly received: a download cut short leaves the old copy.
    const body = await answer.arrayBuffer();
    const { headers, status } = answer;
    const cache = await caches.open(CACHE);
    event.waitUntil(cache.put(event.request.url, new Response(body, { headers, status })));
    return new Response(body, { headers, status });
  } catch (e) {
    clearTimeout(timer);
    const copy = await caches.match(event.request.url, { cacheName: CACHE });
    if (copy) return copy;
    throw e;
  }
}

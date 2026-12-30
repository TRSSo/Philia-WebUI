import zlib from "node:zlib";
function pngChunk(type, data) {
    const typeBuf = Buffer.from(type, "ascii");
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcInput = Buffer.concat([typeBuf, data]);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(zlib.crc32(crcInput) >>> 0, 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}
/**
 * Pure-Node RGBA PNG icon generator (zero native/external dependencies).
 * Renders a rounded indigo square (#4f46e5) with a centered crisp white "P" glyph.
 */
export function generatePwaIconPng(size) {
    const stride = size * 4 + 1;
    const raw = Buffer.alloc(stride * size);
    const radius = size * 0.21;
    const insideRoundedRect = (x, y) => {
        const cx = Math.min(Math.max(x, radius), size - radius);
        const cy = Math.min(Math.max(y, radius), size - radius);
        const dx = x - cx;
        const dy = y - cy;
        return dx * dx + dy * dy <= radius * radius;
    };
    const insideGlyphP = (nx, ny) => {
        if (nx >= 0.31 && nx <= 0.43 && ny >= 0.22 && ny <= 0.78)
            return true;
        if (nx >= 0.31 && nx <= 0.56 && ny >= 0.22 && ny <= 0.33)
            return true;
        if (nx >= 0.31 && nx <= 0.56 && ny >= 0.46 && ny <= 0.57)
            return true;
        const bx = 0.56;
        const by = 0.395;
        const outerR = 0.175;
        const innerR = 0.068;
        const dx = nx - bx;
        const dy = ny - by;
        if (dx >= 0) {
            const d2 = dx * dx + dy * dy;
            if (d2 <= outerR * outerR && d2 >= innerR * innerR)
                return true;
        }
        return false;
    };
    for (let y = 0; y < size; y++) {
        const rowStart = y * stride;
        raw[rowStart] = 0;
        const ny = (y + 0.5) / size;
        for (let x = 0; x < size; x++) {
            const nx = (x + 0.5) / size;
            const off = rowStart + 1 + x * 4;
            if (!insideRoundedRect(x + 0.5, y + 0.5)) {
                raw[off] = 0;
                raw[off + 1] = 0;
                raw[off + 2] = 0;
                raw[off + 3] = 0;
            }
            else if (insideGlyphP(nx, ny)) {
                raw[off] = 255;
                raw[off + 1] = 255;
                raw[off + 2] = 255;
                raw[off + 3] = 255;
            }
            else {
                raw[off] = 0x4f;
                raw[off + 1] = 0x46;
                raw[off + 2] = 0xe5;
                raw[off + 3] = 0xff;
            }
        }
    }
    const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(size, 0);
    ihdr.writeUInt32BE(size, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;
    const idat = zlib.deflateSync(raw, { level: 6 });
    return Buffer.concat([
        signature,
        pngChunk("IHDR", ihdr),
        pngChunk("IDAT", idat),
        pngChunk("IEND", Buffer.alloc(0)),
    ]);
}
export const SERVICE_WORKER_JS = `// Philia WebUI Service Worker — network-first app shell with offline fallback
const CACHE_NAME = "philia-webui-shell-v1"
const SHELL_URLS = ["/", "/manifest.webmanifest", "/icon-192.png", "/icon-512.png"]

self.addEventListener("install", event => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(cache => cache.addAll(SHELL_URLS).catch(() => {}))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener("activate", event => {
  event.waitUntil(
    caches
      .keys()
      .then(keys =>
        Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  )
})

self.addEventListener("fetch", event => {
  const req = event.request
  if (req.method !== "GET") return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith("/api/")) return

  event.respondWith(
    fetch(req)
      .then(res => {
        if (res && res.ok && res.type === "basic") {
          const copy = res.clone()
          caches.open(CACHE_NAME).then(cache => cache.put(req, copy)).catch(() => {})
        }
        return res
      })
      .catch(() => caches.match(req).then(cached => cached || caches.match("/"))),
  )
})
`;

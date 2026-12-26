import zlib from "node:zlib";
// Precomputed CRC-32 lookup table (IEEE 802.3 polynomial)
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    CRC_TABLE[n] = c >>> 0;
}
function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
    const typeBuf = Buffer.from(type, "ascii");
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcInput = Buffer.concat([typeBuf, data]);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(crcInput), 0);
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
    // Rounded-rect SDF check
    const insideRoundedRect = (x, y) => {
        const cx = Math.min(Math.max(x, radius), size - radius);
        const cy = Math.min(Math.max(y, radius), size - radius);
        const dx = x - cx;
        const dy = y - cy;
        return dx * dx + dy * dy <= radius * radius;
    };
    // Normalized coordinates [0, 1] for a clean geometric "P" glyph
    const insideGlyphP = (nx, ny) => {
        // Vertical stem
        if (nx >= 0.31 && nx <= 0.43 && ny >= 0.22 && ny <= 0.78)
            return true;
        // Top horizontal bar
        if (nx >= 0.31 && nx <= 0.56 && ny >= 0.22 && ny <= 0.33)
            return true;
        // Middle horizontal bar
        if (nx >= 0.31 && nx <= 0.56 && ny >= 0.46 && ny <= 0.57)
            return true;
        // Right rounded bowl (outer circle minus inner cutout)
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
        raw[rowStart] = 0; // filter type: None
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
                // #4f46e5 (indigo-600)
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
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // color type: RGBA
    ihdr[10] = 0; // compression: deflate
    ihdr[11] = 0; // filter
    ihdr[12] = 0; // interlace: none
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

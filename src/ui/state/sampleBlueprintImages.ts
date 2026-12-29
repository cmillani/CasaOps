import type { EntityId, MediaRef } from "../../domain";
import type { BlueprintMediaStore } from "../../storage";

export interface SampleFloorPlanAsset {
  readonly media: MediaRef;
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly createBlob: () => Blob;
}

const PLAN_WIDTH = 480;
const PLAN_HEIGHT = 320;

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function sha256BytesSync(bytes: Uint8Array): string {
  const byteLen = bytes.length;
  const blockCount = Math.floor((byteLen + 9 + 63) / 64);
  const padded = new Uint8Array(blockCount * 64);
  padded.set(bytes);
  padded[byteLen] = 0x80;
  const view = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);
  view.setUint32(padded.length - 8, Math.floor(byteLen / 0x20000000), false);
  view.setUint32(padded.length - 4, (byteLen << 3) >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15] ?? 0;
      const w2 = w[i - 2] ?? 0;
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + (SHA256_K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => (v >>> 0).toString(16).padStart(8, "0"))
    .join("");
}

// 4-color palette (2-bit indexed PNG): paper background, subtle grid, soft fill, dark wall stroke
const PALETTE_RGB: readonly (readonly [number, number, number])[] = [
  [248, 250, 252], // 0: paper bg
  [226, 232, 240], // 1: drafting grid
  [241, 245, 249], // 2: room interior tint
  [51, 65, 85], // 3: architectural wall & fixture lines
];

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = (CRC32_TABLE[(c ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  const MOD = 65521;
  for (let i = 0; i < bytes.length; i += 1) {
    a = (a + (bytes[i] ?? 0)) % MOD;
    b = (b + a) % MOD;
  }
  return ((b << 16) | a) >>> 0;
}

function writeUint32BE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  writeUint32BE(chunk, 0, data.length);
  for (let i = 0; i < 4; i += 1) {
    chunk[4 + i] = type.charCodeAt(i);
  }
  chunk.set(data, 8);
  const crcInput = chunk.subarray(4, 8 + data.length);
  writeUint32BE(chunk, 8 + data.length, crc32(crcInput));
  return chunk;
}

function zlibStore(raw: Uint8Array): Uint8Array {
  const MAX_BLOCK = 65535;
  const blockCount = Math.max(1, Math.ceil(raw.length / MAX_BLOCK));
  const out = new Uint8Array(2 + raw.length + blockCount * 5 + 4);
  out[0] = 0x78; // CMF
  out[1] = 0x01; // FLG
  let outPos = 2;
  let inPos = 0;

  while (inPos < raw.length || outPos === 2) {
    const remaining = raw.length - inPos;
    const len = Math.min(MAX_BLOCK, remaining);
    const isFinal = inPos + len >= raw.length ? 1 : 0;
    out[outPos] = isFinal;
    out[outPos + 1] = len & 0xff;
    out[outPos + 2] = (len >>> 8) & 0xff;
    const nlen = ~len & 0xffff;
    out[outPos + 3] = nlen & 0xff;
    out[outPos + 4] = (nlen >>> 8) & 0xff;
    outPos += 5;
    out.set(raw.subarray(inPos, inPos + len), outPos);
    outPos += len;
    inPos += len;
  }

  writeUint32BE(out, outPos, adler32(raw));
  return out;
}

function encodeIndexed2BitPng(
  width: number,
  height: number,
  pixels: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const rowBytes = Math.ceil((width * 2) / 8);
  const scanlines = new Uint8Array((1 + rowBytes) * height);

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + rowBytes);
    scanlines[rowStart] = 0; // filter None
    for (let x = 0; x < width; x += 1) {
      const colorIndex = (pixels[y * width + x] ?? 0) & 0x03;
      const byteIdx = rowStart + 1 + (x >> 2);
      const shift = 6 - (x & 3) * 2;
      scanlines[byteIdx] = (scanlines[byteIdx] ?? 0) | (colorIndex << shift);
    }
  }

  const ihdr = new Uint8Array(13);
  writeUint32BE(ihdr, 0, width);
  writeUint32BE(ihdr, 4, height);
  ihdr[8] = 2; // bit depth 2
  ihdr[9] = 3; // color type 3 (indexed)
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const plte = new Uint8Array(PALETTE_RGB.length * 3);
  PALETTE_RGB.forEach(([r, g, b], idx) => {
    plte[idx * 3] = r;
    plte[idx * 3 + 1] = g;
    plte[idx * 3 + 2] = b;
  });

  const idatData = zlibStore(scanlines);
  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrChunk = makePngChunk("IHDR", ihdr);
  const plteChunk = makePngChunk("PLTE", plte);
  const idatChunk = makePngChunk("IDAT", idatData);
  const iendChunk = makePngChunk("IEND", new Uint8Array(0));

  const totalLength =
    signature.length + ihdrChunk.length + plteChunk.length + idatChunk.length + iendChunk.length;
  const buffer = new ArrayBuffer(totalLength);
  const png = new Uint8Array(buffer);
  let pos = 0;
  for (const part of [signature, ihdrChunk, plteChunk, idatChunk, iendChunk]) {
    png.set(part, pos);
    pos += part.length;
  }
  return png;
}

interface NormalizedRect {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

function fillRect(
  pixels: Uint8Array,
  width: number,
  height: number,
  rect: NormalizedRect,
  colorIdx: number,
): void {
  const x0 = Math.max(0, Math.round(rect.x0 * width));
  const y0 = Math.max(0, Math.round(rect.y0 * height));
  const x1 = Math.min(width - 1, Math.round(rect.x1 * width));
  const y1 = Math.min(height - 1, Math.round(rect.y1 * height));
  for (let y = y0; y <= y1; y += 1) {
    const row = y * width;
    for (let x = x0; x <= x1; x += 1) {
      pixels[row + x] = colorIdx;
    }
  }
}

function strokeRect(
  pixels: Uint8Array,
  width: number,
  height: number,
  rect: NormalizedRect,
  thickness: number,
  colorIdx: number,
): void {
  const x0 = Math.max(0, Math.round(rect.x0 * width));
  const y0 = Math.max(0, Math.round(rect.y0 * height));
  const x1 = Math.min(width - 1, Math.round(rect.x1 * width));
  const y1 = Math.min(height - 1, Math.round(rect.y1 * height));
  for (let t = 0; t < thickness; t += 1) {
    for (let x = x0; x <= x1; x += 1) {
      if (y0 + t < height) pixels[(y0 + t) * width + x] = colorIdx;
      if (y1 - t >= 0) pixels[(y1 - t) * width + x] = colorIdx;
    }
    for (let y = y0; y <= y1; y += 1) {
      if (x0 + t < width) pixels[y * width + x0 + t] = colorIdx;
      if (x1 - t >= 0) pixels[y * width + x1 - t] = colorIdx;
    }
  }
}

function drawSyntheticArchitecturalPlan(
  rooms: readonly NormalizedRect[],
  fixtures: readonly NormalizedRect[],
): Uint8Array<ArrayBuffer> {
  const pixels = new Uint8Array(PLAN_WIDTH * PLAN_HEIGHT);
  // Subtle drafting grid
  for (let y = 0; y < PLAN_HEIGHT; y += 20) {
    for (let x = 0; x < PLAN_WIDTH; x += 1) {
      pixels[y * PLAN_WIDTH + x] = 1;
    }
  }
  for (let x = 0; x < PLAN_WIDTH; x += 20) {
    for (let y = 0; y < PLAN_HEIGHT; y += 1) {
      pixels[y * PLAN_WIDTH + x] = 1;
    }
  }
  // Outer footprint & room walls
  for (const room of rooms) {
    fillRect(pixels, PLAN_WIDTH, PLAN_HEIGHT, room, 2);
    strokeRect(pixels, PLAN_WIDTH, PLAN_HEIGHT, room, 3, 3);
  }
  // Fixture outlines
  for (const fixture of fixtures) {
    strokeRect(pixels, PLAN_WIDTH, PLAN_HEIGHT, fixture, 2, 3);
  }
  return encodeIndexed2BitPng(PLAN_WIDTH, PLAN_HEIGHT, pixels);
}

function buildAsset(
  mediaId: EntityId,
  rooms: readonly NormalizedRect[],
  fixtures: readonly NormalizedRect[],
): SampleFloorPlanAsset {
  const bytes = drawSyntheticArchitecturalPlan(rooms, fixtures);
  const sha256 = sha256BytesSync(bytes);
  return {
    media: {
      id: mediaId,
      sha256,
      mime: "image/png",
      width: PLAN_WIDTH,
      height: PLAN_HEIGHT,
      byte_size: bytes.byteLength,
    },
    bytes,
    createBlob: () => new Blob([bytes], { type: "image/png" }),
  };
}

let cachedAssets: {
  readonly ground: SampleFloorPlanAsset;
  readonly upper: SampleFloorPlanAsset;
} | null = null;

export function getSampleBlueprintAssets(): {
  readonly ground: SampleFloorPlanAsset;
  readonly upper: SampleFloorPlanAsset;
} {
  if (cachedAssets !== null) {
    return cachedAssets;
  }
  cachedAssets = {
    ground: buildAsset(
      "sample_media_ground_floor",
      [
        { x0: 0.06, y0: 0.08, x1: 0.46, y1: 0.54 }, // Kitchen
        { x0: 0.48, y0: 0.08, x1: 0.88, y1: 0.54 }, // Primary Bath
        { x0: 0.06, y0: 0.58, x1: 0.56, y1: 0.9 }, // Backyard & Exterior patio (suggested)
        { x0: 0.58, y0: 0.58, x1: 0.92, y1: 0.9 }, // Utility Porch (needs_review)
      ],
      [
        { x0: 0.08, y0: 0.1, x1: 0.18, y1: 0.21 }, // Fridge
        { x0: 0.34, y0: 0.1, x1: 0.44, y1: 0.2 }, // Range Hood
        { x0: 0.54, y0: 0.12, x1: 0.72, y1: 0.24 }, // Double Vanity
        { x0: 0.89, y0: 0.62, x1: 0.96, y1: 0.76 }, // Utility Sink (outside confirmed rooms -> No room)
      ],
    ),
    upper: buildAsset(
      "sample_media_upper_floor",
      [
        { x0: 0.08, y0: 0.1, x1: 0.52, y1: 0.82 }, // Main Floor Loft / Studio
        { x0: 0.54, y0: 0.1, x1: 0.92, y1: 0.82 }, // Guest Room (suggested)
      ],
      [{ x0: 0.14, y0: 0.2, x1: 0.3, y1: 0.38 }], // Built-in Wardrobe
    ),
  };
  return cachedAssets;
}

export async function seedSampleBlueprintMedia(mediaStore: BlueprintMediaStore): Promise<void> {
  const assets = getSampleBlueprintAssets();
  await mediaStore.put(
    {
      id: assets.ground.media.id,
      sha256: assets.ground.media.sha256,
      mime: assets.ground.media.mime,
    },
    assets.ground.createBlob(),
  );
  await mediaStore.put(
    {
      id: assets.upper.media.id,
      sha256: assets.upper.media.sha256,
      mime: assets.upper.media.mime,
    },
    assets.upper.createBlob(),
  );
}

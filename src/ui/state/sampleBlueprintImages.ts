import type { EntityId, MediaRef } from "../../domain";
import { type BlueprintMediaStore, sha256BytesSync } from "../../storage";

export interface SampleFloorPlanAsset {
  readonly media: MediaRef;
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly createBlob: () => Blob;
}

const PLAN_WIDTH = 480;
const PLAN_HEIGHT = 320;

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

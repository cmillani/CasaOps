import { afterEach, describe, expect, it, vi } from "vitest";
import { sha256Hex, sha256HexSync } from "./checksum";

describe("SHA-256 checksum helpers (AC-9)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  // Official NIST FIPS 180-4 / RFC 6234 SHA-256 test vectors + UTF-8 multibyte cases
  const vectors: readonly {
    readonly label: string;
    readonly input: string;
    readonly expected: string;
  }[] = [
    {
      label: "empty string",
      input: "",
      expected: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    },
    {
      label: 'NIST single-block "abc"',
      input: "abc",
      expected: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    },
    {
      label: "NIST 448-bit / 56-byte boundary message (two blocks)",
      input: "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq",
      expected: "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
    },
    {
      label: "55-byte single-block upper boundary",
      input: "a".repeat(55),
      expected: "9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318",
    },
    {
      label: "NIST 896-bit multi-block message",
      input:
        "abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu",
      expected: "cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1",
    },
    {
      label: "UTF-8 multibyte characters and 4-byte emoji",
      input: "CasaOps 🏠 café 日本語",
      expected: "718eece0c5d3d7392e17e05a05b540b432cbd7c1db2be0b1a7128e5ab0823eb9",
    },
  ];

  it.each(vectors)("sha256HexSync matches SHA-256 vector for $label", ({ input, expected }) => {
    const digest = sha256HexSync(input);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(digest).toBe(expected);
  });

  it.each(vectors)("sha256Hex matches SHA-256 vector for $label", async ({ input, expected }) => {
    const digest = await sha256Hex(input);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(digest).toBe(expected);
  });

  it("produces identical digests for lone UTF-16 surrogates as TextEncoder + Web Crypto", async () => {
    const loneHigh = "prefix\uD800suffix";
    const loneLow = "prefix\uDC00suffix";

    expect(await sha256Hex(loneHigh)).toBe(sha256HexSync(loneHigh));
    expect(await sha256Hex(loneLow)).toBe(sha256HexSync(loneLow));
  });

  it("falls back to sha256HexSync when globalThis.crypto is undefined", async () => {
    vi.stubGlobal("crypto", undefined);

    const input = '{"synthetic":"house-plan","items":[1,2,3]}';
    const asyncDigest = await sha256Hex(input);
    expect(asyncDigest).toBe(sha256HexSync(input));
    expect(asyncDigest).toMatch(/^[0-9a-f]{64}$/);
  });

  it("falls back to sha256HexSync when crypto.subtle is absent (non-HTTPS context)", async () => {
    vi.stubGlobal("crypto", {});

    const asyncDigest = await sha256Hex("abc");
    expect(asyncDigest).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("falls back to sha256HexSync when crypto.subtle.digest throws or rejects", async () => {
    vi.stubGlobal("crypto", {
      subtle: {
        digest: vi.fn().mockRejectedValue(new Error("Operation not permitted")),
      },
    });

    const asyncDigest = await sha256Hex("abc");
    expect(asyncDigest).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("uses globalThis.crypto.subtle.digest when available", async () => {
    const digestSpy = vi.fn(async (_algorithm: string, data: BufferSource) => {
      const bytes =
        data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      const text = new TextDecoder().decode(bytes);
      const hex = sha256HexSync(text);
      const out = new Uint8Array(32);
      for (let i = 0; i < 32; i += 1) {
        out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
      }
      return out.buffer;
    });

    vi.stubGlobal("crypto", {
      subtle: {
        digest: digestSpy,
      },
    });

    const digest = await sha256Hex("abc");
    expect(digestSpy).toHaveBeenCalledTimes(1);
    expect(digest).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

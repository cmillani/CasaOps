import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const DOMAIN_DIR = resolve(process.cwd(), "src/domain");

const FORBIDDEN_IMPORT_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: "React", pattern: /(?:from|import)\s+["']react(?:\/|-dom)?[^"']*["']/ },
  { label: "Vite/PWA virtual module", pattern: /(?:from|import)\s+["']virtual:[^"']+["']/ },
  { label: "Node built-in", pattern: /(?:from|import)\s+["']node:[^"']+["']/ },
  {
    label: "Storage layer",
    pattern:
      /(?:from|import)\s+["'](?:\.\.\/)+storage(?:\/|["'])|(?:from|import)\s+["'][^"']*\/storage(?:\/|["'])/,
  },
  {
    label: "UI layer",
    pattern:
      /(?:from|import)\s+["'](?:\.\.\/)+ui(?:\/|["'])|(?:from|import)\s+["'][^"']*\/ui(?:\/|["'])/,
  },
  { label: "@xyflow/react", pattern: /(?:from|import)\s+["']@xyflow\/react(?:\/[^"']*)?["']/ },
  { label: "@dagrejs/dagre", pattern: /(?:from|import)\s+["']@dagrejs\/dagre(?:\/[^"']*)?["']/ },
  {
    label: "Firebase SDK",
    pattern: /(?:from|import)\s+["'](?:firebase(?:\/[^"']*)?|@firebase\/[^"']+)["']/,
  },
  {
    label: "Dynamic forbidden import",
    pattern:
      /import\(\s*["'](?:react|virtual:|node:|@xyflow\/react|@dagrejs\/dagre|firebase(?:\/|["'])|@firebase\/|(?:\.\.\/)+(?:storage|ui))/,
  },
];

function collectAllDomainFiles(dir: string): string[] {
  const entries = readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectAllDomainFiles(fullPath));
    } else if (entry.isFile()) {
      files.push(fullPath);
    }
  }

  return files;
}

describe("src/domain architectural boundary", () => {
  it("forbids JSX/TSX modules under src/domain/", () => {
    const allFiles = collectAllDomainFiles(DOMAIN_DIR);
    const jsxFiles = allFiles.filter(
      (filePath) => filePath.endsWith(".tsx") || filePath.endsWith(".jsx"),
    );
    expect(jsxFiles).toEqual([]);
  });

  it("contains only pure domain modules with zero React, UI, storage, virtual, or Node imports", () => {
    const domainFiles = collectAllDomainFiles(DOMAIN_DIR).filter(
      (filePath) => filePath.endsWith(".ts") && !filePath.endsWith(".test.ts"),
    );
    expect(domainFiles.length).toBeGreaterThan(0);

    for (const filePath of domainFiles) {
      const content = readFileSync(filePath, "utf8");
      for (const { label, pattern } of FORBIDDEN_IMPORT_PATTERNS) {
        expect(
          pattern.test(content),
          `Forbidden ${label} import detected in pure domain file: ${filePath}`,
        ).toBe(false);
      }
    }
  });

  it("explicitly forbids static and dynamic @xyflow/react and @dagrejs/dagre imports", () => {
    const forbiddenSamples = [
      'import { ReactFlow } from "@xyflow/react";',
      'import "@xyflow/react/dist/style.css";',
      'import dagre from "@dagrejs/dagre";',
      'const mod = await import("@xyflow/react");',
      'const layout = await import("@dagrejs/dagre");',
    ];

    for (const sample of forbiddenSamples) {
      const matched = FORBIDDEN_IMPORT_PATTERNS.some(({ pattern }) => pattern.test(sample));
      expect(matched, `Expected forbidden graph library sample to be rejected: ${sample}`).toBe(
        true,
      );
    }
  });

  it("explicitly forbids static and dynamic firebase and @firebase/* imports", () => {
    const forbiddenSamples = [
      'import firebase from "firebase";',
      'import { initializeApp } from "firebase/app";',
      'import { getFirestore } from "firebase/firestore";',
      'import { assertFails } from "@firebase/rules-unit-testing";',
      'const rootMod = await import("firebase");',
      'const appMod = await import("firebase/app");',
      'const rulesMod = await import("@firebase/rules-unit-testing");',
    ];

    for (const sample of forbiddenSamples) {
      const matched = FORBIDDEN_IMPORT_PATTERNS.some(({ pattern }) => pattern.test(sample));
      expect(matched, `Expected forbidden Firebase sample to be rejected: ${sample}`).toBe(true);
    }
  });
});

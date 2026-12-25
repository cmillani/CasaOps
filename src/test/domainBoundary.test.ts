import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const DOMAIN_DIR = resolve(process.cwd(), "src/domain");

const FORBIDDEN_IMPORT_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: "React", pattern: /from\s+["']react(?:\/|-dom)?[^"']*["']/ },
  { label: "Vite/PWA virtual module", pattern: /from\s+["']virtual:[^"']+["']/ },
  { label: "Node built-in", pattern: /from\s+["']node:[^"']+["']/ },
  { label: "Storage layer", pattern: /from\s+["'][^"']*(?:\/|\.\.)storage(?:\/|["'])/ },
  { label: "UI layer", pattern: /from\s+["'][^"']*(?:\/|\.\.)ui(?:\/|["'])/ },
  {
    label: "Dynamic forbidden import",
    pattern: /import\(\s*["'](?:react|virtual:|node:|\.\.\/(?:storage|ui))/,
  },
];

function collectDomainSourceFiles(dir: string): string[] {
  const entries = readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectDomainSourceFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      files.push(fullPath);
    }
  }

  return files;
}

describe("src/domain architectural boundary", () => {
  it("contains only pure domain modules with zero React, UI, storage, virtual, or Node imports", () => {
    const domainFiles = collectDomainSourceFiles(DOMAIN_DIR);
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
});

import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type CssFileDebtBudget,
  LEGACY_CONTRAST_PAIR_ALLOWLIST,
  LEGACY_CSS_DEBT_BUDGET,
} from "./designSystemLegacyDebt";

const REPO_ROOT = process.cwd();
const UI_DIR = resolve(REPO_ROOT, "src/ui");
const TOKENS_FILE = resolve(REPO_ROOT, "src/ui/styles/tokens.css");

/** Dynamic CSS custom properties injected inline by React components (not global design tokens). */
const ALLOWED_DYNAMIC_CSS_VARS: ReadonlySet<string> = new Set(["--depth"]);

const WCAG_AA_NORMAL_TEXT_MIN = 4.5;
const LITERAL_COLOR_RE = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/g;

interface CssAuditResult {
  readonly undefinedVars: readonly string[];
  readonly literalColors: readonly string[];
  readonly fixedWithoutZIndex: number;
  readonly magicZIndexValues: readonly string[];
}

interface TokensAuditResult {
  readonly lightTokens: ReadonlyMap<string, string>;
  readonly darkTokens: ReadonlyMap<string, string>;
  readonly missingInDark: readonly string[];
  readonly extraInDark: readonly string[];
  readonly failingContrastPairs: readonly string[];
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function parseCustomProperties(css: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const match of css.matchAll(/(--[a-zA-Z0-9-]+)\s*:\s*([^;]+);/g)) {
    const name = match[1];
    const value = match[2];
    if (name !== undefined && value !== undefined) {
      map.set(name, value.trim());
    }
  }
  return map;
}

function parseHexColor(color: string): readonly [number, number, number] | null {
  const normalized = color.trim();
  if (!normalized.startsWith("#")) {
    return null;
  }
  const hex = normalized.slice(1);
  if (hex.length === 3) {
    const r = Number.parseInt(`${hex[0]}${hex[0]}`, 16);
    const g = Number.parseInt(`${hex[1]}${hex[1]}`, 16);
    const b = Number.parseInt(`${hex[2]}${hex[2]}`, 16);
    return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) ? null : [r, g, b];
  }
  if (hex.length === 6) {
    const r = Number.parseInt(hex.slice(0, 2), 16);
    const g = Number.parseInt(hex.slice(2, 4), 16);
    const b = Number.parseInt(hex.slice(4, 6), 16);
    return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) ? null : [r, g, b];
  }
  return null;
}

function relativeLuminance(rgb: readonly [number, number, number]): number {
  const [r, g, b] = rgb.map((channel) => {
    const srgb = channel / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

function computeContrastRatio(colorA: string, colorB: string): number | null {
  const rgbA = parseHexColor(colorA);
  const rgbB = parseHexColor(colorB);
  if (rgbA === null || rgbB === null) {
    return null;
  }
  const l1 = relativeLuminance(rgbA);
  const l2 = relativeLuminance(rgbB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function auditTokensSource(rawTokensCss: string): TokensAuditResult {
  const stripped = stripCssComments(rawTokensCss);
  const darkMarker = "@media (prefers-color-scheme: dark)";
  const darkIdx = stripped.indexOf(darkMarker);
  const lightSection = darkIdx >= 0 ? stripped.slice(0, darkIdx) : stripped;
  const darkSection = darkIdx >= 0 ? stripped.slice(darkIdx) : "";

  const lightTokens = parseCustomProperties(lightSection);
  const darkTokens = parseCustomProperties(darkSection);

  const lightColorNames = [...lightTokens.keys()].filter((name) => name.startsWith("--color-"));
  const darkColorNames = [...darkTokens.keys()].filter((name) => name.startsWith("--color-"));

  const missingInDark = lightColorNames.filter((name) => !darkTokens.has(name));
  const extraInDark = darkColorNames.filter((name) => !lightTokens.has(name));

  const contrastPairs: Array<readonly [string, string]> = [
    ["--color-bg", "--color-ink"],
    ["--color-surface", "--color-ink"],
    ["--color-surface-subtle", "--color-ink"],
    ["--color-surface-elevated", "--color-ink"],
    ["--color-bg", "--color-ink-muted"],
    ["--color-surface", "--color-ink-muted"],
    ["--color-accent", "--color-accent-ink"],
    ["--color-accent-strong", "--color-accent-ink"],
  ];

  for (const tokenName of lightColorNames) {
    if (tokenName.endsWith("-bg")) {
      const inkName = tokenName.replace(/-bg$/, "-ink");
      if (lightTokens.has(inkName)) {
        contrastPairs.push([tokenName, inkName]);
      }
    }
  }

  const failingContrastPairs: string[] = [];
  for (const [bgToken, inkToken] of contrastPairs) {
    for (const [themeName, map] of [
      ["light", lightTokens] as const,
      ["dark", darkTokens] as const,
    ]) {
      const bgHex = map.get(bgToken);
      const inkHex = map.get(inkToken);
      if (bgHex === undefined || inkHex === undefined) {
        continue;
      }
      const ratio = computeContrastRatio(bgHex, inkHex);
      if (ratio === null) {
        failingContrastPairs.push(
          `${themeName}:${bgToken}/${inkToken} (unparseable non-hex color value: ${bgHex} / ${inkHex})`,
        );
      } else if (ratio < WCAG_AA_NORMAL_TEXT_MIN) {
        failingContrastPairs.push(
          `${themeName}:${bgToken}/${inkToken} (${ratio.toFixed(2)}:1 < ${WCAG_AA_NORMAL_TEXT_MIN}:1)`,
        );
      }
    }
  }

  return {
    lightTokens,
    darkTokens,
    missingInDark,
    extraInDark,
    failingContrastPairs,
  };
}

function auditCssModule(rawCss: string, allowedVars: ReadonlySet<string>): CssAuditResult {
  const stripped = stripCssComments(rawCss);

  const undefinedVars: string[] = [];
  for (const match of stripped.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)) {
    const varName = match[1];
    if (varName !== undefined && !allowedVars.has(varName)) {
      undefinedVars.push(varName);
    }
  }

  const literalColors = [...(stripped.match(LITERAL_COLOR_RE) ?? [])];

  let fixedWithoutZIndex = 0;
  const magicZIndexValues: string[] = [];
  for (const block of stripped.matchAll(/\{([^{}]*)\}/g)) {
    const body = block[1] ?? "";
    if (/position\s*:\s*fixed\b/.test(body) && !/z-index\s*:/.test(body)) {
      fixedWithoutZIndex += 1;
    }
    for (const zMatch of body.matchAll(/z-index\s*:\s*([^;}\n]+)/g)) {
      const value = (zMatch[1] ?? "").trim();
      if (/^\d+$/.test(value) && Number(value) > 2) {
        magicZIndexValues.push(value);
      }
    }
  }

  return {
    undefinedVars,
    literalColors,
    fixedWithoutZIndex,
    magicZIndexValues,
  };
}

function collectCssFiles(dir: string): string[] {
  const entries = readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectCssFiles(fullPath));
    } else if (entry.isFile() && fullPath.endsWith(".css")) {
      files.push(fullPath);
    }
  }
  return files.sort();
}

const ZERO_BUDGET: CssFileDebtBudget = {
  undefinedVars: 0,
  literalColors: 0,
  fixedWithoutZIndex: 0,
  magicZIndex: 0,
};

describe("src/ui design-system boundary (docs/design-system.md)", () => {
  const tokensCss = readFileSync(TOKENS_FILE, "utf8");
  const tokensAudit = auditTokensSource(tokensCss);
  const allowedCssVars = new Set<string>([
    ...tokensAudit.lightTokens.keys(),
    ...tokensAudit.darkTokens.keys(),
    ...ALLOWED_DYNAMIC_CSS_VARS,
  ]);

  it("enforces 100% light/dark parity for all --color-* tokens in src/ui/styles/tokens.css", () => {
    expect(
      tokensAudit.missingInDark,
      "Every --color-* token in :root must have an explicit dark-mode override in @media (prefers-color-scheme: dark).",
    ).toEqual([]);
    expect(
      tokensAudit.extraInDark,
      "Dark-mode --color-* tokens must correspond to a light-mode token in :root.",
    ).toEqual([]);
  });

  it("declares the official --z-* elevation scale and --mobile-bottom-clearance in tokens.css", () => {
    const requiredTokens = [
      "--mobile-bottom-clearance",
      "--z-sticky",
      "--z-header",
      "--z-bottom-nav",
      "--z-fab",
      "--z-dropdown",
      "--z-sheet",
      "--z-drawer",
      "--z-toast",
      "--z-modal",
      "--z-picker",
    ];
    for (const token of requiredTokens) {
      expect(
        tokensAudit.lightTokens.has(token),
        `Missing required canonical token ${token} in src/ui/styles/tokens.css`,
      ).toBe(true);
    }
  });

  it("enforces WCAG AA (>= 4.5:1) contrast on all semantic token pairs in both light and dark themes", () => {
    const unallowlistedFailures = tokensAudit.failingContrastPairs.filter((entry) => {
      const key = entry.split(" ")[0] ?? "";
      return !LEGACY_CONTRAST_PAIR_ALLOWLIST.has(key);
    });
    expect(unallowlistedFailures).toEqual([]);
  });

  it("enforces zero new undefined CSS variables, hardcoded literal colors, unlayered position:fixed, or magic z-index across src/ui/", () => {
    const cssFiles = collectCssFiles(UI_DIR).filter((filePath) => filePath !== TOKENS_FILE);
    expect(cssFiles.length).toBeGreaterThan(0);

    const existingRelPaths = new Set(
      cssFiles.map((filePath) => relative(REPO_ROOT, filePath).replaceAll("\\", "/")),
    );
    const staleBudgetKeys = Object.keys(LEGACY_CSS_DEBT_BUDGET).filter(
      (key) => !existingRelPaths.has(key),
    );
    expect(
      staleBudgetKeys,
      `Stale entries in LEGACY_CSS_DEBT_BUDGET that do not map to an existing CSS file: ${staleBudgetKeys.join(", ")}`,
    ).toEqual([]);

    for (const filePath of cssFiles) {
      const relPath = relative(REPO_ROOT, filePath).replaceAll("\\", "/");
      const budget = LEGACY_CSS_DEBT_BUDGET[relPath] ?? ZERO_BUDGET;
      const audit = auditCssModule(readFileSync(filePath, "utf8"), allowedCssVars);

      expect(
        audit.undefinedVars.length,
        `Undefined CSS custom properties in ${relPath}: ${audit.undefinedVars.join(", ")}. Use canonical tokens from src/ui/styles/tokens.css (docs/design-system.md).`,
      ).toBeLessThanOrEqual(budget.undefinedVars);

      expect(
        audit.literalColors.length,
        `Hardcoded literal colors in ${relPath}: ${audit.literalColors.slice(0, 10).join(", ")}. Use semantic --color-* tokens from src/ui/styles/tokens.css.`,
      ).toBeLessThanOrEqual(budget.literalColors);

      expect(
        audit.fixedWithoutZIndex,
        `Found position: fixed without an explicit z-index in ${relPath}. Use an official --z-* token from docs/design-system.md.`,
      ).toBeLessThanOrEqual(budget.fixedWithoutZIndex);

      expect(
        audit.magicZIndexValues.length,
        `Magic global z-index values in ${relPath}: ${audit.magicZIndexValues.join(", ")}. Use official --z-* tokens from src/ui/styles/tokens.css.`,
      ).toBeLessThanOrEqual(budget.magicZIndex);
    }
  });

  it("self-tests that the static scanner catches every design-system violation class", () => {
    const brokenTokens = `
      :root {
        --color-bg: #ffffff;
        --color-ink: #cccccc;
        --color-only-light: #111111;
        --color-custom-bg: rgb(255 255 255);
        --color-custom-ink: #0f172a;
      }
      @media (prefers-color-scheme: dark) {
        :root {
          --color-bg: #0b1120;
          --color-ink: #0f172a;
          --color-custom-bg: #0f172a;
          --color-custom-ink: #f8fafc;
        }
      }
    `;
    const brokenTokensAudit = auditTokensSource(brokenTokens);
    expect(brokenTokensAudit.missingInDark).toEqual(["--color-only-light"]);
    expect(brokenTokensAudit.failingContrastPairs.length).toBeGreaterThanOrEqual(3);
    expect(
      brokenTokensAudit.failingContrastPairs.some((entry) =>
        entry.includes("unparseable non-hex color value"),
      ),
    ).toBe(true);

    const brokenCss = `
      .heading { color: var(--co-text, #0f172a); background: rgb(255 255 255); }
      .toast { position: fixed; bottom: 1rem; }
      .modal { position: fixed; z-index: 99 }
    `;
    const brokenCssAudit = auditCssModule(brokenCss, allowedCssVars);
    expect(brokenCssAudit.undefinedVars).toEqual(["--co-text"]);
    expect(brokenCssAudit.literalColors).toEqual(["#0f172a", "rgb("]);
    expect(brokenCssAudit.fixedWithoutZIndex).toBe(1);
    expect(brokenCssAudit.magicZIndexValues).toEqual(["99"]);
  });
});

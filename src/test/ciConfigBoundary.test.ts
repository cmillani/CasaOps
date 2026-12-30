import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();

function readRepoFile(relativePath: string): string {
  return readFileSync(resolve(REPO_ROOT, relativePath), "utf8");
}

function stripVersionPrefix(versionRange: string): string {
  return versionRange.replace(/^[~^=<>]+/, "").trim();
}

describe("CI & deploy workflow guardrails", () => {
  it("keeps the CI Playwright container image tag in exact lockstep with @playwright/test in package.json and package-lock.json", () => {
    const pkg = JSON.parse(readRepoFile("package.json")) as {
      devDependencies?: Record<string, string>;
    };
    const pkgLock = JSON.parse(readRepoFile("package-lock.json")) as {
      packages?: Record<string, { version?: string }>;
    };
    const ciYml = readRepoFile(".github/workflows/ci.yml");

    const declaredRange = pkg.devDependencies?.["@playwright/test"];
    expect(declaredRange, "Expected @playwright/test in package.json devDependencies").toBeTruthy();

    const lockedVersion = pkgLock.packages?.["node_modules/@playwright/test"]?.version;
    expect(
      lockedVersion,
      "Expected locked @playwright/test version in package-lock.json",
    ).toBeTruthy();

    const declaredVersion = stripVersionPrefix(declaredRange ?? "");
    expect(
      lockedVersion,
      `Declared @playwright/test (${declaredVersion}) and locked version (${lockedVersion}) diverged`,
    ).toBe(declaredVersion);

    const imageMatch = /mcr\.microsoft\.com\/playwright:v([0-9]+\.[0-9]+\.[0-9]+)-noble/.exec(
      ciYml,
    );
    expect(
      imageMatch,
      "Expected pinned mcr.microsoft.com/playwright:v<version>-noble container image in .github/workflows/ci.yml",
    ).not.toBeNull();
    expect(imageMatch?.[1]).toBe(lockedVersion);
  });

  it("preserves the required PR Quality Gate status check name in ci.yml", () => {
    const ciYml = readRepoFile(".github/workflows/ci.yml");
    expect(ciYml).toMatch(/^\s+name:\s+PR Quality Gate\s*$/m);
  });

  it("keeps Pages deploy concurrency non-cancellable in deploy.yml", () => {
    const deployYml = readRepoFile(".github/workflows/deploy.yml");
    expect(deployYml).toMatch(/group:\s*pages/);
    expect(deployYml).toMatch(/cancel-in-progress:\s*false/);
  });

  it("wires dead-code, duplication, and production bundle hygiene guardrails into ci.yml", () => {
    const ciYml = readRepoFile(".github/workflows/ci.yml");
    expect(ciYml).toContain("npm run check:deadcode");
    expect(ciYml).toContain("npm run check:duplication");
    expect(ciYml).toContain("npm run check:prod-bundle");
  });
});

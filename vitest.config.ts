import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const STORAGE_JSDOM_TESTS = [
  "src/storage/blueprintMediaStore.test.ts",
  "src/storage/indexedDbStorageAdapter.test.ts",
  "src/storage/reminderPreferences.test.ts",
  "src/storage/syncCoordinator.test.ts",
];

const UI_NODE_TESTS = [
  "src/ui/blueprint/viewportEngine.test.ts",
  "src/ui/capture/quickCaptureLogic.test.ts",
  "src/ui/discovery/discoveryExpansionLogic.test.ts",
  "src/ui/explore/sessionState.test.ts",
  "src/ui/format/**/*.test.ts",
  "src/ui/graph/focus.test.ts",
  "src/ui/graph/layout.test.ts",
  "src/ui/graph/projection.test.ts",
  "src/ui/pickers/blockingImpactPreview.test.ts",
  "src/ui/pickers/relationshipBatch.test.ts",
  "src/ui/precedence/cycleFormatting.test.ts",
  "src/ui/state/sampleHousehold.test.ts",
  "src/ui/timeline/timelineFormatting.test.ts",
];

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "virtual:pwa-register/react": resolve(process.cwd(), "src/test/pwaRegisterStub.ts"),
    },
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          environment: "node",
          isolate: false,
          css: false,
          include: [
            "src/domain/**/*.test.ts",
            "src/test/**/*.test.ts",
            "src/storage/**/*.test.ts",
            ...UI_NODE_TESTS,
          ],
          exclude: STORAGE_JSDOM_TESTS,
        },
      },
      {
        extends: true,
        test: {
          name: "jsdom",
          environment: "jsdom",
          setupFiles: ["./src/test/setup.ts"],
          css: {
            include: [/\?raw$/],
          },
          include: ["src/ui/**/*.test.{ts,tsx}", ...STORAGE_JSDOM_TESTS],
          exclude: UI_NODE_TESTS,
        },
      },
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov", "json-summary"],
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/main.tsx", "src/**/*.d.ts", "src/**/*.test.{ts,tsx}", "src/test/**"],
      thresholds: {
        statements: 80,
        branches: 80,
        functions: 80,
        lines: 80,
        "src/domain/**": {
          statements: 90,
          branches: 90,
          functions: 90,
          lines: 90,
        },
      },
    },
  },
});

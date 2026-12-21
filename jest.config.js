// Treat production membership settings from the application .env as opt-in
// for tests. The enforcement suites select enforce mode explicitly.
process.env.ORG_MEMBERSHIP_ENFORCEMENT ??= "shadow";
require("dotenv").config({ path: ".env" });

module.exports = {
  preset: "ts-jest",
  testEnvironment: "node",
  setupFiles: ["<rootDir>/tests/organizationLegacyFixtures.cjs"],
  // Generated .js siblings can be stale; tests must exercise the TypeScript source.
  moduleFileExtensions: ["ts", "tsx", "js", "jsx", "json", "node"],
  roots: ["<rootDir>/src", "<rootDir>/tests"],
  testMatch: ["**/*.test.ts", "**/*.test.tsx", "**/*.spec.ts"],
  moduleDirectories: ["node_modules", "<rootDir>/apps/web/node_modules"],
  // Full studio migration chain (through 029+) exceeds Jest's 5s default under
  // MEMORY_TEST_DATABASE_URL load; keep unit-only runs on the default timeout.
  testTimeout: process.env.MEMORY_TEST_DATABASE_URL ? 60_000 : 5_000,
  transform: {
    "^.+\\.tsx?$": ["ts-jest", { tsconfig: "<rootDir>/tsconfig.test.json" }],
  },
  moduleNameMapper: {
    "^@/(.*)$": "<rootDir>/apps/web/src/$1",
    "^@multi-agent/types$": "<rootDir>/packages/types/src/index.ts",
    // pnpm keeps app-only dependencies in the workspace package. Map them
    // explicitly so root-level integration tests can resolve the web auth code.
    "^next-auth$": "<rootDir>/apps/web/node_modules/next-auth",
    "^next-auth/(.*)$": "<rootDir>/apps/web/node_modules/next-auth/$1",
    "^react-markdown$": "<rootDir>/tests/helpers/reactMarkdownStub.tsx",
    "\\.(css|less|scss)$": "<rootDir>/tests/helpers/styleMock.cjs",
  },
};

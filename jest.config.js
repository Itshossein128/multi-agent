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
  },
};

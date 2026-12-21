import { findUsableSecrets, readRepoFile } from "./helpers/grokBuildConfig";

const ENGLISH_OPERATOR_DOCS = [
  "docs/development.md",
  "docs/cli-worker-image.md",
  ".env.example",
  "apps/docs/content/docs/agents.mdx",
  "apps/docs/content/docs/workers.mdx",
  "apps/docs/content/docs/running-the-platform.mdx",
] as const;

const REQUIRED_SETUP_MARKERS = [
  "Grok Build",
  "cursor",
  "agent",
  "CURSOR_API_KEY",
  "https://cursor.com/install",
  "/opt/cursor-agent",
  "2026.09.18-9a7762b",
  "-p",
  "--output-format text",
  "--trust",
  "--force",
] as const;

function assertOperatorSetup(path: string): void {
  const content = readRepoFile(path);
  for (const marker of REQUIRED_SETUP_MARKERS) {
    expect(content).toContain(marker);
  }
  expect(content).toMatch(/provider [`']?cursor[`']?|provider: cursor|provider `cursor`/i);
  expect(findUsableSecrets(content)).toEqual([]);
}

describe("Grok Build Studio operator docs", () => {
  it.each(ENGLISH_OPERATOR_DOCS)("documents current Grok Build setup in %s", (path) => {
    assertOperatorSetup(path);
  });
});

describe("Grok Build bilingual operator docs", () => {
  it("keeps Persian agent and worker docs aligned with English setup rules", () => {
    const englishAgents = readRepoFile("apps/docs/content/docs/agents.mdx");
    const persianAgents = readRepoFile("apps/docs/content/docs/agents.fa.mdx");
    const englishWorkers = readRepoFile("apps/docs/content/docs/workers.mdx");
    const persianWorkers = readRepoFile("apps/docs/content/docs/workers.fa.mdx");

    for (const content of [englishAgents, persianAgents, englishWorkers, persianWorkers]) {
      expect(content).toContain("Grok Build");
      expect(content).toContain("CURSOR_API_KEY");
      expect(content).toContain("-p");
      expect(content).toContain("--output-format text");
      expect(content).toContain("--trust");
      expect(content).toContain("--force");
      expect(content).toMatch(/cursor/);
      expect(content).toMatch(/\bagent\b/);
    }
  });
});

describe("Grok Build Studio compatibility identifiers", () => {
  it("keeps the Studio cursor provider mapped to executable agent", () => {
    const defaults = readRepoFile("src/agents/runtime/cliProviderDefaults.ts");
    expect(defaults).toMatch(/provider === ["']cursor["']/);
    expect(defaults).toMatch(/return ["']agent["']/);
  });

  it("keeps CURSOR_API_KEY as a server-side placeholder in .env.example", () => {
    const example = readRepoFile(".env.example");
    expect(example).toContain("CURSOR_API_KEY");
    expect(example).toMatch(/CURSOR_API_KEY=cursor_\.\.\./);
    expect(example).toMatch(/server-side only|never commit/i);
    expect(findUsableSecrets(example)).toEqual([]);
  });

  it("keeps the worker pin and compatibility install path", () => {
    const dockerfile = readRepoFile("infrastructure/docker/worker.Dockerfile");
    expect(dockerfile).toContain("2026.09.18-9a7762b");
    expect(dockerfile).toContain("/opt/cursor-agent");
    expect(dockerfile).toContain("/usr/local/bin/agent");
  });
});

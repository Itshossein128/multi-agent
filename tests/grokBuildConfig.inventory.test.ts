import {
  findUsableSecrets,
  INVENTORY_DISPOSITIONS,
  INVENTORY_KINDS,
  parseInventoryTable,
  readRepoFile,
} from "./helpers/grokBuildConfig";

const INVENTORY_PATH = "specs/026-align-grok-policies/contracts/review-inventory.md";

const REQUIRED_PATHS = [
  "AGENTS.md",
  "CLAUDE.md",
  "apps/web/AGENTS.md",
  "apps/web/CLAUDE.md",
  "apps/docs/AGENTS.md",
  "apps/docs/CLAUDE.md",
  ".cursor/skills/",
  ".agents/skills/",
  ".cursorignore",
  ".cursor/plans/",
  ".specify/init-options.json",
  ".specify/integration.json",
  ".specify/integrations/cursor-agent.manifest.json",
  ".env.example",
  "docs/development.md",
  "docs/cli-worker-image.md",
  "docs/production-saas-readiness-gaps.md",
  "apps/docs/content/docs/agents.mdx",
  "apps/docs/content/docs/agents.fa.mdx",
  "apps/docs/content/docs/workers.mdx",
  "apps/docs/content/docs/workers.fa.mdx",
  "apps/docs/content/docs/running-the-platform.mdx",
  "infrastructure/docker/worker.Dockerfile",
  ".dockerignore",
];

const RETAINED_IDENTIFIERS = [
  "cursor",
  "CURSOR_API_KEY",
  "agent",
  ".cursorignore",
  "cursor.com/install",
];

describe("Grok Build configuration inventory shape", () => {
  const inventory = () => parseInventoryTable(readRepoFile(INVENTORY_PATH));

  it("records every item with the required fields and one allowed disposition", () => {
    const records = inventory();
    expect(records.length).toBeGreaterThan(0);

    const ids = new Set<string>();
    const paths = new Set<string>();
    for (const record of records) {
      expect(record.id).toBeTruthy();
      expect(ids.has(record.id)).toBe(false);
      ids.add(record.id);

      expect(record.path).toBeTruthy();
      expect(paths.has(record.path)).toBe(false);
      paths.add(record.path);

      expect(INVENTORY_KINDS).toContain(record.kind);
      expect(record.currentPurpose).toBeTruthy();
      expect(record.surfaces).toBeTruthy();
      expect(record.grokPolicy).toBeTruthy();
      expect(INVENTORY_DISPOSITIONS).toContain(record.disposition);
      expect(record.reason).toBeTruthy();
      expect(record.secretSafe.toLowerCase()).toBe("true");
    }
  });
});

describe("Grok Build configuration inventory coverage", () => {
  it("includes every required Cursor-related repository path once", () => {
    const records = parseInventoryTable(readRepoFile(INVENTORY_PATH));
    const paths = records.map((record) => record.path);
    for (const required of REQUIRED_PATHS) {
      expect(paths).toContain(required);
    }
  });

  it("marks retained compatibility identifiers with retained-compatibility and a reason", () => {
    const markdown = readRepoFile(INVENTORY_PATH);
    const records = parseInventoryTable(markdown);
    const retained = records.filter((record) => record.disposition === "retained-compatibility");
    expect(retained.length).toBeGreaterThan(0);
    for (const identifier of RETAINED_IDENTIFIERS) {
      expect(markdown).toContain(identifier);
    }
    for (const record of retained) {
      expect(record.reason.length).toBeGreaterThan(10);
    }
  });

  it("records .cursor/plans as retained historical plans rather than active agent policy", () => {
    const plan = parseInventoryTable(readRepoFile(INVENTORY_PATH)).find(
      (record) => record.path === ".cursor/plans/",
    );
    expect(plan).toBeDefined();
    expect(plan?.kind).toBe("plan");
    expect(`${plan?.currentPurpose} ${plan?.reason} ${plan?.grokPolicy}`).toMatch(/historical/i);
  });
});

describe("Grok Build configuration inventory exclusions and secret safety", () => {
  it("records exclusions for UI cursor styles, cursor-named packages, historical specs, and out-of-scope settings", () => {
    const records = parseInventoryTable(readRepoFile(INVENTORY_PATH));
    const exclusions = records.filter(
      (record) => record.kind === "exclusion" || record.disposition === "excluded",
    );
    const blob = exclusions
      .map((record) => `${record.id} ${record.path} ${record.currentPurpose} ${record.reason}`)
      .join("\n")
      .toLowerCase();

    expect(blob).toMatch(/ui cursor|cursor style|pointer/);
    expect(blob).toMatch(/cli-cursor|restore-cursor/);
    expect(blob).toMatch(/specs\/00|historical/);
    expect(blob).toMatch(/user-home|user home|home settings/);
    expect(blob).toMatch(/team dashboard|team-admin|team admin/);
    expect(blob).toMatch(/device-management|device management|organization/);
  });

  it("contains no usable secrets", () => {
    const markdown = readRepoFile(INVENTORY_PATH);
    expect(findUsableSecrets(markdown)).toEqual([]);
    const records = parseInventoryTable(markdown);
    for (const record of records) {
      expect(findUsableSecrets(Object.values(record).join(" "))).toEqual([]);
    }
  });
});

import fs from "node:fs";
import {
  existsRepoPath,
  hashSkillTree,
  listSkillFolders,
  parseFrontmatter,
  readRepoFile,
  repoPath,
  REQUIRED_SKILL_NAMES,
} from "./helpers/grokBuildConfig";

const NEXTJS_GENERATED_WARNING = "This is NOT the Next.js you know";
const BROKER_REPORT_HEADING = "Credential Broker — completed work";

describe("Grok Build instruction discovery", () => {
  it("loads durable project guidance from root AGENTS.md", () => {
    const agents = readRepoFile("AGENTS.md");
    expect(agents).toMatch(/Grok Build/);
    expect(agents).toMatch(/pnpm install/);
    expect(agents).toMatch(/pnpm test --runInBand/);
    expect(agents).toMatch(/docs\/development\.md/);
    expect(agents).toMatch(/apps\/server\/\.env/);
    expect(agents).not.toMatch(/CURSOR_API_KEY\s*=\s*(?!cursor_\.\.\.)\S+/);
  });

  it("keeps the broker completion report out of always-loaded instruction files", () => {
    expect(readRepoFile("AGENTS.md")).not.toContain(BROKER_REPORT_HEADING);
    expect(readRepoFile("CLAUDE.md")).not.toContain(BROKER_REPORT_HEADING);
    expect(existsRepoPath("docs/history/credential-broker-completed-work.md")).toBe(true);
    expect(readRepoFile("docs/history/credential-broker-completed-work.md")).toContain(
      BROKER_REPORT_HEADING,
    );
  });

  it("uses Grok Build naming in AGENTS.md except retained compatibility identifiers", () => {
    const agents = readRepoFile("AGENTS.md");
    const cursorProductMentions = agents.match(/\bCursor\b/g) ?? [];
    for (const _mention of cursorProductMentions) {
      expect(agents).toMatch(/compatib/i);
    }
    expect(agents).not.toContain(NEXTJS_GENERATED_WARNING);
  });

  it("converts root CLAUDE.md to an include of AGENTS.md", () => {
    const claude = readRepoFile("CLAUDE.md").trim();
    expect(claude === "@AGENTS.md" || claude.includes("@AGENTS.md")).toBe(true);
    expect(claude).not.toMatch(/pnpm test --runInBand/);
  });

  it("leaves nested Next.js AGENTS.md files framework-managed and not repository policy", () => {
    for (const nested of ["apps/web/AGENTS.md", "apps/docs/AGENTS.md"]) {
      const content = readRepoFile(nested);
      expect(content).toContain("BEGIN:nextjs-agent-rules");
      expect(content).toContain(NEXTJS_GENERATED_WARNING);
    }
    expect(readRepoFile("AGENTS.md")).not.toContain(NEXTJS_GENERATED_WARNING);
    expect(readRepoFile("apps/web/CLAUDE.md").trim()).toBe("@AGENTS.md");
    expect(readRepoFile("apps/docs/CLAUDE.md").trim()).toBe("@AGENTS.md");
  });
});

describe("Grok Build skill discovery", () => {
  it("places every project skill on both canonical trees with description frontmatter", () => {
    const agentsSkills = listSkillFolders(".agents/skills");
    const grokSkills = listSkillFolders(".grok/skills");
    for (const name of REQUIRED_SKILL_NAMES) {
      expect(agentsSkills).toContain(name);
      expect(grokSkills).toContain(name);
      expect(existsRepoPath(`.agents/skills/${name}/SKILL.md`)).toBe(true);
      expect(existsRepoPath(`.grok/skills/${name}/SKILL.md`)).toBe(true);
      const agentsFrontmatter = parseFrontmatter(readRepoFile(`.agents/skills/${name}/SKILL.md`));
      const grokFrontmatter = parseFrontmatter(readRepoFile(`.grok/skills/${name}/SKILL.md`));
      expect(agentsFrontmatter.description).toBeTruthy();
      expect(grokFrontmatter.description).toBeTruthy();
    }
  });

  it("keeps one content hash per skill name across the two surfaces", () => {
    for (const name of REQUIRED_SKILL_NAMES) {
      expect(hashSkillTree(`.agents/skills/${name}`)).toBe(hashSkillTree(`.grok/skills/${name}`));
    }
  });

  it("removes duplicate Spec Kit copies from .cursor/skills", () => {
    const cursorSkills = existsRepoPath(".cursor/skills") ? listSkillFolders(".cursor/skills") : [];
    expect(cursorSkills.filter((name) => name.startsWith("speckit-"))).toEqual([]);
  });
});

describe("Grok Build workspace policy", () => {
  it("keeps .cursorignore exclusions for generated and dependency paths", () => {
    const ignore = readRepoFile(".cursorignore");
    expect(ignore).toMatch(/^\.vscode\/$/m);
    expect(ignore).toMatch(/^dist\/$/m);
    expect(ignore).toMatch(/^graphify-out\/$/m);
    expect(ignore).toMatch(/^node_modules\/$/m);
  });

  it("keeps optional Cursor-era policy files absent as the Grok Build default", () => {
    for (const file of [
      ".cursor/sandbox.json",
      ".cursor/permissions.json",
      ".cursor/mcp.json",
      ".cursor/hooks.json",
    ]) {
      expect(existsRepoPath(file)).toBe(false);
    }
    expect(existsRepoPath(".grok/config.toml")).toBe(false);
  });

  it("excludes agent config trees from the Docker context", () => {
    const dockerignore = readRepoFile(".dockerignore");
    const lines = dockerignore.split(/\r?\n/).map((line) => line.trim());
    expect(lines).toEqual(expect.arrayContaining([".cursor", ".agents", ".grok"]));
  });
});

describe("skill folder helper sanity", () => {
  it("lists skill folders only from existing directories", () => {
    expect(fs.existsSync(repoPath(".agents/skills"))).toBe(true);
  });
});

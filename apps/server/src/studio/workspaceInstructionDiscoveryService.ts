import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  sanitizePreviewText,
  type WorkspaceInstructionDiscoveryResult,
  type WorkspaceInstructionFile,
  type WorkspaceInstructionKind,
  type WorkspaceRepositoryInstructionsGroup,
} from "@multi-agent/types";
import type { ProjectRepository, StudioPrincipal, StudioStore } from "../../../../src/studio/contracts";
import {
  assertWorkspacePathBelongsToOrganization,
  resolveWorkspaceRepoPath,
} from "../../../../src/studio/infrastructure/workspace-storage";
import { SandboxExecutionBarrier } from "../../../../src/security/sandboxExecutionBarrier";
import { ApiError } from "../api/shared/http";

export const MAX_SCAN_DEPTH = 4;
export const MAX_DISCOVERED_FILES = 64;
export const MAX_FILE_READ_BYTES = 64 * 1024; // 64 KB per file
export const MAX_PREVIEW_EXCERPT_BYTES = 1024; // 1 KB preview excerpt
export const MAX_INJECTED_AGENTS_MD_BYTES = 32 * 1024; // 32 KB aggregate AGENTS.md injection cap

const SKIPPED_DIRS = new Set([".git", "node_modules", ".next", "dist", "build", "coverage"]);

export const PROVIDER_COMPATIBILITY_MAP = {
  agents_md: ["codex", "agy", "cursor", "grok"],
  claude_md: ["claude-code"],
  agents_rules: ["agy", "grok"],
  cursor_rules: ["cursor"],
  agents_skills: ["codex", "agy", "cursor", "grok"],
  claude_skills: ["claude-code"],
  grok_skills: ["grok"],
} as const;

export interface WorkspaceInstructionFileContent {
  kind: WorkspaceInstructionKind;
  repositoryId?: string;
  repositoryName?: string;
  branch?: string;
  relativePath: string;
  byteSize: number;
  sha256: string;
  truncated: boolean;
  discoveredForProviders: string[];
  content: string;
}

export interface InjectedAgentsMdResult {
  text: string;
  byteSize: number;
  truncated: boolean;
  files: WorkspaceInstructionFile[];
  warnings: string[];
}

export interface WorkspaceInstructionDiscoveryOptions {
  barrier?: SandboxExecutionBarrier;
  env?: Readonly<Record<string, string | undefined>>;
}

function toPosix(relPath: string): string {
  return relPath.split(path.sep).join("/");
}

function isInsideCanonicalRoot(candidate: string, canonicalRoot: string): boolean {
  const rootWithSep = canonicalRoot.endsWith(path.sep) ? canonicalRoot : canonicalRoot + path.sep;
  return candidate === canonicalRoot || candidate.startsWith(rootWithSep);
}

/**
 * Match a POSIX repo-relative path against exact v1 deterministic instruction/rule/skill patterns.
 * Returns null for any path outside the allowed allowlist (e.g. .env, source files, traversal).
 */
export function matchInstructionPattern(posixRelativePath: string): {
  kind: WorkspaceInstructionKind;
  discoveredForProviders: string[];
} | null {
  if (
    !posixRelativePath ||
    posixRelativePath.startsWith("/") ||
    posixRelativePath.includes("\0") ||
    posixRelativePath.includes("\\")
  ) {
    return null;
  }
  const parts = posixRelativePath.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) return null;

  const fileName = parts[parts.length - 1];
  const depth = parts.length - 1;

  if (fileName === "AGENTS.md" && depth <= MAX_SCAN_DEPTH) {
    return { kind: "agents_md", discoveredForProviders: [...PROVIDER_COMPATIBILITY_MAP.agents_md] };
  }
  if (fileName === "CLAUDE.md" && depth <= MAX_SCAN_DEPTH) {
    return { kind: "claude_md", discoveredForProviders: [...PROVIDER_COMPATIBILITY_MAP.claude_md] };
  }
  if (parts.length === 3 && parts[0] === ".agents" && parts[1] === "rules" && fileName.endsWith(".md")) {
    return { kind: "rules", discoveredForProviders: [...PROVIDER_COMPATIBILITY_MAP.agents_rules] };
  }
  if (parts.length === 3 && parts[0] === ".cursor" && parts[1] === "rules" && fileName.endsWith(".mdc")) {
    return { kind: "rules", discoveredForProviders: [...PROVIDER_COMPATIBILITY_MAP.cursor_rules] };
  }
  if (parts.length === 4 && parts[0] === ".agents" && parts[1] === "skills" && parts[3] === "SKILL.md") {
    return { kind: "skill", discoveredForProviders: [...PROVIDER_COMPATIBILITY_MAP.agents_skills] };
  }
  if (parts.length === 4 && parts[0] === ".claude" && parts[1] === "skills" && parts[3] === "SKILL.md") {
    return { kind: "skill", discoveredForProviders: [...PROVIDER_COMPATIBILITY_MAP.claude_skills] };
  }
  if (parts.length === 4 && parts[0] === ".grok" && parts[1] === "skills" && parts[3] === "SKILL.md") {
    return { kind: "skill", discoveredForProviders: [...PROVIDER_COMPATIBILITY_MAP.grok_skills] };
  }
  return null;
}

/**
 * Passive scalar YAML frontmatter parser extracting `name` and `description` only.
 * Zero code execution; gracefully falls back to folder name on malformed frontmatter.
 */
function parsePassiveFrontmatter(
  text: string,
  fallbackFolderName?: string,
): { title?: string; description?: string; warning?: string } {
  if (!text.startsWith("---\n") && !text.startsWith("---\r\n")) {
    return fallbackFolderName ? { title: fallbackFolderName } : {};
  }
  const endFenceIdx = text.indexOf("\n---", 3);
  if (endFenceIdx === -1) {
    return {
      ...(fallbackFolderName ? { title: fallbackFolderName } : {}),
      warning: "Malformed frontmatter (missing closing ---); used fallback title.",
    };
  }
  const header = text.slice(4, endFenceIdx).replace(/\r\n/g, "\n");
  let title: string | undefined;
  let description: string | undefined;
  for (const rawLine of header.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    let value = line.slice(colon + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    if (key === "name" && value) title = sanitizePreviewText(value).slice(0, 120);
    if (key === "description" && value) description = sanitizePreviewText(value).slice(0, 300);
  }
  return {
    ...(title ? { title } : fallbackFolderName ? { title: fallbackFolderName } : {}),
    ...(description ? { description } : {}),
  };
}

function trimIncompleteUtf8Tail(buf: Buffer): Buffer {
  if (buf.length === 0) return buf;
  let idx = buf.length - 1;
  // Walk back across any UTF-8 continuation bytes (0b10xxxxxx)
  while (idx >= 0 && (buf[idx]! & 0xc0) === 0x80) {
    idx -= 1;
  }
  if (idx < 0) return Buffer.alloc(0);
  const lead = buf[idx]!;
  let expectedLen = 1;
  if ((lead & 0x80) === 0) expectedLen = 1;
  else if ((lead & 0xe0) === 0xc0) expectedLen = 2;
  else if ((lead & 0xf0) === 0xe0) expectedLen = 3;
  else if ((lead & 0xf8) === 0xf0) expectedLen = 4;
  else return buf.subarray(0, idx);
  return idx + expectedLen > buf.length ? buf.subarray(0, idx) : buf;
}

function readBoundedUtf8(filePath: string, maxBytes: number): {
  buffer: Buffer;
  totalBytes: number;
  truncated: boolean;
  isBinary: boolean;
  sha256: string;
} {
  const stat = fs.statSync(filePath);
  const totalBytes = stat.size;
  const rawFull = totalBytes <= 4 * 1024 * 1024 ? fs.readFileSync(filePath) : null;
  let buffer: Buffer;
  let sha256: string;
  if (rawFull) {
    sha256 = createHash("sha256").update(rawFull).digest("hex");
    buffer = rawFull.subarray(0, maxBytes);
  } else {
    const hash = createHash("sha256");
    const fd = fs.openSync(filePath, "r");
    try {
      const chunks: Buffer[] = [];
      let readTotal = 0;
      const chunkBuf = Buffer.allocUnsafe(64 * 1024);
      while (true) {
        const bytesRead = fs.readSync(fd, chunkBuf, 0, chunkBuf.length, null);
        if (bytesRead === 0) break;
        const slice = chunkBuf.subarray(0, bytesRead);
        hash.update(slice);
        if (readTotal < maxBytes) {
          const take = Math.min(bytesRead, maxBytes - readTotal);
          chunks.push(Buffer.from(slice.subarray(0, take)));
          readTotal += take;
        }
      }
      sha256 = hash.digest("hex");
      buffer = Buffer.concat(chunks);
    } finally {
      fs.closeSync(fd);
    }
  }
  const isBinary = buffer.includes(0);
  const truncated = totalBytes > maxBytes;
  if (!isBinary && truncated) {
    buffer = trimIncompleteUtf8Tail(buffer);
  }
  return {
    buffer,
    totalBytes,
    truncated,
    isBinary,
    sha256,
  };
}

function sliceUtf8Bytes(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, "utf8");
  if (buf.byteLength <= maxBytes) return { text, truncated: false };
  let end = maxBytes;
  // Back off UTF-8 continuation bytes (0b10xxxxxx)
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end -= 1;
  return { text: buf.subarray(0, end).toString("utf8"), truncated: true };
}

interface RepoTarget {
  repositoryId?: string;
  repositoryName: string;
  branch?: string;
  rootDir: string;
  mode: "workspace" | "agent_root";
}

export class WorkspaceInstructionDiscoveryService {
  private readonly barrier: SandboxExecutionBarrier;
  private readonly env: Readonly<Record<string, string | undefined>>;

  constructor(
    private readonly store?: StudioStore,
    options: WorkspaceInstructionDiscoveryOptions = {},
  ) {
    this.barrier = options.barrier ?? new SandboxExecutionBarrier();
    this.env = options.env ?? process.env;
  }

  private requireStore(): StudioStore {
    if (!this.store) {
      throw new ApiError(500, "Studio store is required for workspace repository discovery.");
    }
    return this.store;
  }

  private assertCanonicalRoot(
    target: RepoTarget,
    tenantId: string,
  ): { canonicalRoot: string } {
    if (target.mode === "workspace") {
      // 1. Lexical org storage prefix check
      assertWorkspacePathBelongsToOrganization(target.rootDir, tenantId, this.env as NodeJS.ProcessEnv);
      // 2. Canonicalize root (fail closed if symlink escapes org root)
      const canonicalRoot = fs.realpathSync.native(target.rootDir);
      assertWorkspacePathBelongsToOrganization(canonicalRoot, tenantId, this.env as NodeJS.ProcessEnv);
      // 3. Forbidden host paths check
      this.barrier.assertPathAllowed(canonicalRoot, "read");
      return { canonicalRoot };
    }
    // Agent workspaceRoot mode
    const canonicalRoot = fs.realpathSync.native(target.rootDir);
    this.barrier.assertWorkspaceConfinement(canonicalRoot);
    return { canonicalRoot };
  }

  private assertCanonicalEntry(
    entryPath: string,
    canonicalRoot: string,
    mode: "workspace" | "agent_root",
    tenantId: string,
  ): { canonical: string; isSymlink: boolean } {
    const lstat = fs.lstatSync(entryPath);
    const canonical = fs.realpathSync.native(entryPath);
    if (!isInsideCanonicalRoot(canonical, canonicalRoot)) {
      throw new ApiError(403, "Instruction path escapes repository root boundary.");
    }
    if (mode === "workspace") {
      assertWorkspacePathBelongsToOrganization(canonical, tenantId, this.env as NodeJS.ProcessEnv);
    }
    this.barrier.assertPathAllowed(canonical, "read");
    return { canonical, isSymlink: lstat.isSymbolicLink() };
  }

  private scanTarget(
    target: RepoTarget,
    tenantId: string,
    remainingBudget: number,
  ): { group: WorkspaceRepositoryInstructionsGroup; truncatedByCaps: boolean } {
    const warnings: string[] = [];
    const files: WorkspaceInstructionFile[] = [];
    let truncatedByCaps = false;

    if (!fs.existsSync(target.rootDir)) {
      return {
        group: {
          ...(target.repositoryId ? { repositoryId: target.repositoryId } : {}),
          repositoryName: target.repositoryName,
          ...(target.branch ? { branch: target.branch } : {}),
          availability: "unavailable",
          files: [],
          warnings: ["Repository working copy is not currently available on disk."],
        },
        truncatedByCaps: false,
      };
    }

    let canonicalRoot: string;
    try {
      canonicalRoot = this.assertCanonicalRoot(target, tenantId).canonicalRoot;
    } catch {
      return {
        group: {
          ...(target.repositoryId ? { repositoryId: target.repositoryId } : {}),
          repositoryName: target.repositoryName,
          ...(target.branch ? { branch: target.branch } : {}),
          availability: "error",
          files: [],
          warnings: ["Repository path failed security boundary validation and was skipped."],
        },
        truncatedByCaps: false,
      };
    }

    const pushCandidate = (relPosix: string, fullPath: string, kind: WorkspaceInstructionKind, providers: string[]) => {
      if (files.length >= remainingBudget) {
        truncatedByCaps = true;
        return;
      }
      let canonicalEntry: string;
      try {
        const checked = this.assertCanonicalEntry(fullPath, canonicalRoot, target.mode, tenantId);
        canonicalEntry = checked.canonical;
      } catch {
        warnings.push(`Skipped escaping or restricted path: ${relPosix}`);
        return;
      }

      let stat: fs.Stats;
      try {
        stat = fs.statSync(canonicalEntry);
      } catch {
        return;
      }
      if (!stat.isFile()) return;

      let readResult: ReturnType<typeof readBoundedUtf8>;
      try {
        readResult = readBoundedUtf8(canonicalEntry, MAX_FILE_READ_BYTES);
      } catch {
        warnings.push(`Unable to read instruction file: ${relPosix}`);
        return;
      }
      if (readResult.isBinary) {
        warnings.push(`Skipped binary file: ${relPosix}`);
        return;
      }

      const rawText = readResult.buffer.toString("utf8");
      const redactedFull = sanitizePreviewText(rawText);
      const excerptSlice = sliceUtf8Bytes(redactedFull, MAX_PREVIEW_EXCERPT_BYTES);
      const folderFallback = kind === "skill" ? relPosix.split("/")[2] : undefined;
      const fm = kind === "skill" || kind === "rules" ? parsePassiveFrontmatter(rawText, folderFallback) : {};
      const fileWarnings = fm.warning ? [fm.warning] : undefined;

      files.push({
        kind,
        relativePath: relPosix,
        ...(target.repositoryId ? { repositoryId: target.repositoryId } : {}),
        ...(target.repositoryName ? { repositoryName: target.repositoryName } : {}),
        ...(target.branch ? { branch: target.branch } : {}),
        ...(fm.title ? { title: fm.title } : {}),
        ...(fm.description ? { description: fm.description } : {}),
        byteSize: readResult.totalBytes,
        sha256: readResult.sha256,
        truncated: readResult.truncated || excerptSlice.truncated,
        previewExcerpt: excerptSlice.text,
        discoveredForProviders: providers,
        ...(fileWarnings ? { warnings: fileWarnings } : {}),
      });
    };

    // 1. Recursive scan for AGENTS.md and CLAUDE.md up to MAX_SCAN_DEPTH
    const walkDirs = (dirPath: string, depth: number) => {
      if (files.length >= remainingBudget) {
        truncatedByCaps = true;
        return;
      }
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dirPath, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (files.length >= remainingBudget) {
          truncatedByCaps = true;
          return;
        }
        const entryFull = path.join(dirPath, entry.name);
        const relPosix = toPosix(path.relative(canonicalRoot, entryFull));

        if (entry.name === "AGENTS.md" || entry.name === "CLAUDE.md") {
          const matched = matchInstructionPattern(relPosix);
          if (matched) pushCandidate(relPosix, entryFull, matched.kind, matched.discoveredForProviders);
          continue;
        }

        if (entry.isDirectory() || entry.isSymbolicLink()) {
          if (SKIPPED_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
          if (depth >= MAX_SCAN_DEPTH) {
            truncatedByCaps = true;
            continue;
          }
          try {
            const checked = this.assertCanonicalEntry(entryFull, canonicalRoot, target.mode, tenantId);
            if (checked.isSymlink) {
              // Do not follow symlinks during recursive traversal to prevent cycles or surprises.
              warnings.push(`Skipped symlink directory: ${relPosix}`);
              continue;
            }
            if (fs.statSync(checked.canonical).isDirectory()) {
              walkDirs(checked.canonical, depth + 1);
            }
          } catch {
            warnings.push(`Skipped escaping or restricted directory: ${relPosix}`);
          }
        }
      }
    };

    walkDirs(canonicalRoot, 0);

    // 2. Deterministic rule folders: .agents/rules/*.md, .cursor/rules/*.mdc
    const scanRuleDir = (segments: string[], ext: string, providers: readonly string[]) => {
      const dirFull = path.join(canonicalRoot, ...segments);
      if (!fs.existsSync(dirFull)) return;
      try {
        const checkedDir = this.assertCanonicalEntry(dirFull, canonicalRoot, target.mode, tenantId);
        if (!fs.statSync(checkedDir.canonical).isDirectory()) return;
        const entries = fs.readdirSync(checkedDir.canonical).sort();
        for (const name of entries) {
          if (!name.endsWith(ext)) continue;
          const relPosix = [...segments, name].join("/");
          pushCandidate(relPosix, path.join(checkedDir.canonical, name), "rules", [...providers]);
        }
      } catch {
        warnings.push(`Skipped restricted rules directory: ${segments.join("/")}`);
      }
    };

    scanRuleDir([".agents", "rules"], ".md", PROVIDER_COMPATIBILITY_MAP.agents_rules);
    scanRuleDir([".cursor", "rules"], ".mdc", PROVIDER_COMPATIBILITY_MAP.cursor_rules);

    // 3. Deterministic skill folders: .{agents,claude,grok}/skills/*/SKILL.md
    const scanSkillDir = (rootSegment: string, providers: readonly string[]) => {
      const skillsDir = path.join(canonicalRoot, rootSegment, "skills");
      if (!fs.existsSync(skillsDir)) return;
      try {
        const checkedDir = this.assertCanonicalEntry(skillsDir, canonicalRoot, target.mode, tenantId);
        if (!fs.statSync(checkedDir.canonical).isDirectory()) return;
        const subdirs = fs.readdirSync(checkedDir.canonical).sort();
        for (const subdir of subdirs) {
          const skillFile = path.join(checkedDir.canonical, subdir, "SKILL.md");
          if (!fs.existsSync(skillFile)) continue;
          const relPosix = [rootSegment, "skills", subdir, "SKILL.md"].join("/");
          pushCandidate(relPosix, skillFile, "skill", [...providers]);
        }
      } catch {
        warnings.push(`Skipped restricted skills directory: ${rootSegment}/skills`);
      }
    };

    scanSkillDir(".agents", PROVIDER_COMPATIBILITY_MAP.agents_skills);
    scanSkillDir(".claude", PROVIDER_COMPATIBILITY_MAP.claude_skills);
    scanSkillDir(".grok", PROVIDER_COMPATIBILITY_MAP.grok_skills);

    files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));

    return {
      group: {
        ...(target.repositoryId ? { repositoryId: target.repositoryId } : {}),
        repositoryName: target.repositoryName,
        ...(target.branch ? { branch: target.branch } : {}),
        availability: "ready",
        files,
        warnings,
      },
      truncatedByCaps,
    };
  }

  async resolveWorkspaceTargets(
    workspaceId: string,
    principal: StudioPrincipal,
  ): Promise<RepoTarget[]> {
    const store = this.requireStore();
    const workspace = await store.getWorkspace(workspaceId, principal);
    if (!workspace) {
      throw new ApiError(404, "Workspace not found");
    }
    const [memberships, projectRepos, repoStates] = await Promise.all([
      store.listWorkspaceRepositories(workspace.id, principal),
      store.listProjectRepositories(workspace.projectId, principal),
      store.listWorkspaceRepoStates({
        tenantId: principal.tenantId,
        projectId: workspace.projectId,
        workspaceId: workspace.id,
      }),
    ]);

    const repoById = new Map<string, ProjectRepository>(projectRepos.map((r) => [r.id, r]));
    const stateByRepoId = new Map(repoStates.map((s) => [s.projectRepositoryId, s]));
    const targets: RepoTarget[] = [];

    for (const membership of memberships) {
      const repo = repoById.get(membership.projectRepositoryId);
      if (!repo || repo.status === "removed") continue;
      const state = stateByRepoId.get(repo.id);
      let rootDir: string;
      if (state?.storagePath) {
        rootDir = state.storagePath;
      } else {
        try {
          rootDir = resolveWorkspaceRepoPath(
            {
              tenantId: principal.tenantId,
              projectId: workspace.projectId,
              workspaceId: workspace.id,
              repoId: repo.id,
            },
            this.env as NodeJS.ProcessEnv,
          );
        } catch {
          continue;
        }
      }
      targets.push({
        repositoryId: repo.id,
        repositoryName: repo.name,
        branch: membership.branch || repo.defaultBranch,
        rootDir,
        mode: "workspace",
      });
    }
    return targets;
  }

  async resolveDefaultProjectTargets(
    projectId: string,
    principal: StudioPrincipal,
  ): Promise<RepoTarget[]> {
    const store = this.requireStore();
    const projectRepos = await store.listProjectRepositories(projectId, principal);
    const repoStates = await store.listWorkspaceRepoStates({
      tenantId: principal.tenantId,
      projectId,
      workspaceId: null,
    });
    const stateByRepoId = new Map(repoStates.map((s) => [s.projectRepositoryId, s]));
    const targets: RepoTarget[] = [];
    for (const repo of projectRepos) {
      if (repo.status === "removed") continue;
      const state = stateByRepoId.get(repo.id);
      let rootDir: string;
      if (state?.storagePath) {
        rootDir = state.storagePath;
      } else {
        try {
          rootDir = resolveWorkspaceRepoPath(
            {
              tenantId: principal.tenantId,
              projectId,
              workspaceId: null,
              repoId: repo.id,
            },
            this.env as NodeJS.ProcessEnv,
          );
        } catch {
          continue;
        }
      }
      targets.push({
        repositoryId: repo.id,
        repositoryName: repo.name,
        branch: repo.defaultBranch,
        rootDir,
        mode: "workspace",
      });
    }
    return targets;
  }

  private runTargets(
    source: "workspace" | "agent_root",
    targets: RepoTarget[],
    tenantId: string,
    workspaceId?: string | null,
  ): WorkspaceInstructionDiscoveryResult {
    const repositories: WorkspaceRepositoryInstructionsGroup[] = [];
    const allFiles: WorkspaceInstructionFile[] = [];
    const topWarnings: string[] = [];
    let truncatedByCaps = false;

    for (const target of targets) {
      const remaining = MAX_DISCOVERED_FILES - allFiles.length;
      if (remaining <= 0) {
        truncatedByCaps = true;
        topWarnings.push(`Discovery capped at ${MAX_DISCOVERED_FILES} files.`);
        break;
      }
      const { group, truncatedByCaps: groupTrunc } = this.scanTarget(target, tenantId, remaining);
      repositories.push(group);
      allFiles.push(...group.files);
      for (const warning of group.warnings) {
        if (!topWarnings.includes(warning)) topWarnings.push(warning);
      }
      if (groupTrunc) truncatedByCaps = true;
    }

    allFiles.sort((a, b) => {
      const repoCmp = (a.repositoryName ?? "").localeCompare(b.repositoryName ?? "");
      return repoCmp !== 0 ? repoCmp : a.relativePath.localeCompare(b.relativePath);
    });

    return {
      source,
      ...(workspaceId !== undefined ? { workspaceId } : {}),
      repositories,
      files: allFiles,
      truncatedByCaps,
      warnings: topWarnings,
    };
  }

  async discoverWorkspace(
    workspaceId: string,
    principal: StudioPrincipal,
  ): Promise<WorkspaceInstructionDiscoveryResult> {
    const targets = await this.resolveWorkspaceTargets(workspaceId, principal);
    return this.runTargets("workspace", targets, principal.tenantId, workspaceId);
  }

  async discoverDefaultProjectWorkspace(
    projectId: string,
    principal: StudioPrincipal,
  ): Promise<WorkspaceInstructionDiscoveryResult> {
    const targets = await this.resolveDefaultProjectTargets(projectId, principal);
    return this.runTargets("workspace", targets, principal.tenantId, null);
  }

  discoverAgentRoot(
    workspaceRoot: string | undefined,
    tenantId: string,
  ): WorkspaceInstructionDiscoveryResult {
    if (!workspaceRoot || !workspaceRoot.trim()) {
      return {
        source: "unbound",
        repositories: [],
        files: [],
        truncatedByCaps: false,
        warnings: [],
      };
    }
    try {
      const canonical = fs.realpathSync.native(workspaceRoot);
      this.barrier.assertWorkspaceConfinement(canonical);
      return this.runTargets(
        "agent_root",
        [{ repositoryName: "Workspace Root", rootDir: canonical, mode: "agent_root" }],
        tenantId,
      );
    } catch {
      throw new ApiError(403, "Configured agent workspace root is outside allowed sandbox boundaries.");
    }
  }

  async discoverForAgent(
    agentId: string,
    principal: StudioPrincipal,
  ): Promise<WorkspaceInstructionDiscoveryResult> {
    const agent = await this.requireStore().getAgent(agentId, principal);
    if (!agent) {
      throw new ApiError(404, "Agent not found");
    }
    return this.discoverAgentRoot(agent.executionPolicy?.workspaceRoot, principal.tenantId);
  }

  async readWorkspaceInstructionFile(
    workspaceId: string,
    rawRelativePath: string,
    repoId: string | undefined,
    principal: StudioPrincipal,
  ): Promise<WorkspaceInstructionFileContent> {
    if (
      typeof rawRelativePath !== "string" ||
      !rawRelativePath.trim() ||
      rawRelativePath.startsWith("/") ||
      rawRelativePath.startsWith("\\") ||
      /^[A-Za-z]:/.test(rawRelativePath)
    ) {
      throw new ApiError(
        400,
        "Requested path must be a relative workspace instruction, rule, or repository skill file.",
      );
    }
    const normalizedRel = rawRelativePath.trim();
    const matched = matchInstructionPattern(normalizedRel);
    if (!matched) {
      throw new ApiError(
        400,
        "Requested path is not an allowed workspace instruction, rule, or repository skill file.",
      );
    }

    const targets = await this.resolveWorkspaceTargets(workspaceId, principal);
    if (targets.length === 0) {
      throw new ApiError(404, "No repositories attached to this workspace.");
    }

    let target: RepoTarget | undefined;
    if (repoId) {
      target = targets.find((t) => t.repositoryId === repoId);
      if (!target) throw new ApiError(404, "Repository not found in this workspace.");
    } else if (targets.length === 1) {
      target = targets[0];
    } else {
      throw new ApiError(400, "repoId query parameter is required when workspace has multiple repositories.");
    }

    if (!fs.existsSync(target.rootDir)) {
      throw new ApiError(404, "Repository working copy is unavailable.");
    }

    let canonicalRoot: string;
    try {
      canonicalRoot = this.assertCanonicalRoot(target, principal.tenantId).canonicalRoot;
    } catch {
      throw new ApiError(403, "Repository path violates security boundary.");
    }

    const candidatePath = path.resolve(canonicalRoot, ...normalizedRel.split("/"));
    if (!isInsideCanonicalRoot(candidatePath, canonicalRoot)) {
      throw new ApiError(403, "Instruction path escapes repository root boundary.");
    }
    if (!fs.existsSync(candidatePath)) {
      throw new ApiError(404, "Instruction file not found.");
    }

    let canonicalFile: string;
    try {
      canonicalFile = this.assertCanonicalEntry(candidatePath, canonicalRoot, target.mode, principal.tenantId).canonical;
    } catch {
      throw new ApiError(403, "Instruction file escapes repository or sandbox boundary.");
    }

    const stat = fs.statSync(canonicalFile);
    if (!stat.isFile()) {
      throw new ApiError(400, "Requested path is not a regular file.");
    }

    const readResult = readBoundedUtf8(canonicalFile, MAX_FILE_READ_BYTES);
    if (readResult.isBinary) {
      throw new ApiError(400, "Binary files cannot be read as workspace instructions.");
    }

    return {
      kind: matched.kind,
      ...(target.repositoryId ? { repositoryId: target.repositoryId } : {}),
      repositoryName: target.repositoryName,
      ...(target.branch ? { branch: target.branch } : {}),
      relativePath: normalizedRel,
      byteSize: readResult.totalBytes,
      sha256: readResult.sha256,
      truncated: readResult.truncated,
      discoveredForProviders: matched.discoveredForProviders,
      content: sanitizePreviewText(readResult.buffer.toString("utf8")),
    };
  }

  /**
   * Loads bounded, secret-redacted AGENTS.md content (<= 32 KB aggregate) from a discovery
   * target list for opt-in Studio injection on API and local agents.
   */
  loadInjectedAgentsMd(
    source: "workspace" | "agent_root",
    targets: RepoTarget[],
    tenantId: string,
    workspaceId?: string | null,
  ): InjectedAgentsMdResult {
    const discovery = this.runTargets(source, targets, tenantId, workspaceId);
    const agentsFiles = discovery.files.filter((f) => f.kind === "agents_md");
    if (agentsFiles.length === 0) {
      return {
        text: "",
        byteSize: 0,
        truncated: false,
        files: [],
        warnings: discovery.warnings,
      };
    }

    const chunks: string[] = [];
    const includedFiles: WorkspaceInstructionFile[] = [];
    let usedBytes = 0;
    let truncated = false;
    const warnings = [...discovery.warnings];

    const targetByRepoId = new Map<string, RepoTarget>();
    for (const t of targets) {
      targetByRepoId.set(t.repositoryId ?? t.repositoryName, t);
    }

    for (const file of agentsFiles) {
      if (usedBytes >= MAX_INJECTED_AGENTS_MD_BYTES) {
        truncated = true;
        warnings.push("AGENTS.md injection reached the 32 KB aggregate limit; remaining files were omitted.");
        break;
      }
      const target =
        (file.repositoryId ? targetByRepoId.get(file.repositoryId) : undefined) ??
        targetByRepoId.get(file.repositoryName ?? "Workspace Root");
      if (!target) continue;

      try {
        const { canonicalRoot } = this.assertCanonicalRoot(target, tenantId);
        const fullPath = path.resolve(canonicalRoot, ...file.relativePath.split("/"));
        const { canonical } = this.assertCanonicalEntry(fullPath, canonicalRoot, target.mode, tenantId);
        const remaining = MAX_INJECTED_AGENTS_MD_BYTES - usedBytes;
        const readResult = readBoundedUtf8(canonical, remaining);
        if (readResult.isBinary) continue;
        const header = file.repositoryName && targets.length > 1
          ? `### [${file.repositoryName}] ${file.relativePath}\n`
          : `### ${file.relativePath}\n`;
        const redacted = sanitizePreviewText(readResult.buffer.toString("utf8"));
        const section = sliceUtf8Bytes(header + redacted, remaining);
        if (section.text.length === 0) {
          truncated = true;
          break;
        }
        chunks.push(section.text);
        usedBytes += Buffer.byteLength(section.text, "utf8");
        includedFiles.push(file);
        if (readResult.truncated || section.truncated) {
          truncated = true;
        }
      } catch {
        warnings.push(`Skipped restricted AGENTS.md: ${file.relativePath}`);
      }
    }

    const body = chunks.length > 0 ? `## Workspace Instructions (AGENTS.md)\n\n${chunks.join("\n\n")}` : "";
    const finalSlice = sliceUtf8Bytes(body, MAX_INJECTED_AGENTS_MD_BYTES);
    return {
      text: finalSlice.text,
      byteSize: Buffer.byteLength(finalSlice.text, "utf8"),
      truncated: truncated || finalSlice.truncated,
      files: includedFiles,
      warnings,
    };
  }
}

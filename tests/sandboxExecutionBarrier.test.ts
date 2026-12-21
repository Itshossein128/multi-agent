import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { execSync } from "node:child_process";
import {
  SandboxBoundaryViolationError,
  SandboxExecutionBarrier,
  SandboxHostProtectionViolationError,
  applySandboxWorkerBarrier,
  assertSandboxExecutionPolicy,
} from "../src/security";
import type { AgentRecord } from "@multi-agent/types";
import type { WorkerSpec } from "../src/agents/runtime/workerRuntime";
import { assertExecutionPolicy, ExecutionPolicyError, resolveCodexWorkspaceGrant } from "../src/agents/runtime/executionPolicy";

describe("SandboxExecutionBarrier Security & Boundary Tests (T020 - T024)", () => {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "studio-sandbox-policy-"));
  const hostRepoPath = path.join(fixtureRoot, "protected");
  const sandboxRoot = path.join(fixtureRoot, "sandbox");
  beforeAll(() => {
    fs.mkdirSync(sandboxRoot);
    fs.mkdirSync(hostRepoPath);
    execSync("git init -q", { cwd: hostRepoPath });
  });

  afterAll(() => {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  });

  describe("SandboxExecutionBarrier", () => {
    const barrier = new SandboxExecutionBarrier(sandboxRoot, [hostRepoPath]);

    test("permits reads and writes inside the configured sandbox", () => {
      const allowedFilePath = path.join(sandboxRoot, ".sandbox-barrier-test-file.txt");
      const allowedSubdirPath = path.join(sandboxRoot, "tmp-test-dir", "nested.txt");

      // Assert path permissions
      expect(() => barrier.assertPathAllowed(allowedFilePath, "read")).not.toThrow();
      expect(() => barrier.assertPathAllowed(allowedFilePath, "write")).not.toThrow();
      expect(() => barrier.assertPathAllowed(allowedSubdirPath, "write")).not.toThrow();
      expect(barrier.isPathAllowed(allowedFilePath, "write")).toBe(true);

      // Perform actual file write inside sandbox
      fs.writeFileSync(allowedFilePath, "sandbox test content", "utf-8");
      expect(fs.readFileSync(allowedFilePath, "utf-8")).toBe("sandbox test content");
    });

    test("rejects write operations targeting the protected checkout", () => {
      const hostFilePath = path.join(hostRepoPath, "unauthorized-file.txt");
      const hostSubdirPath = path.join(hostRepoPath, "src", "unauthorized.ts");

      // Verify write attempt throws SandboxHostProtectionViolationError
      expect(() => barrier.assertPathAllowed(hostFilePath, "write")).toThrow(
        SandboxHostProtectionViolationError,
      );
      expect(() => barrier.assertPathAllowed(hostSubdirPath, "write")).toThrow(
        SandboxHostProtectionViolationError,
      );

      // Verify read attempt to host repository is also blocked fail-closed
      expect(() => barrier.assertPathAllowed(hostFilePath, "read")).toThrow(
        SandboxHostProtectionViolationError,
      );
      expect(barrier.isPathAllowed(hostFilePath, "write")).toBe(false);
    });

    test("blocks path traversal attacks (e.g., ../../ escapes)", () => {
      // 1. Escaping sandbox root to host project via traversal
      const traversalToHost = path.join(sandboxRoot, "../protected/unauthorized.txt");
      expect(() => barrier.assertPathAllowed(traversalToHost, "write")).toThrow();

      // 2. Escaping sandbox root to system locations (e.g. /etc or /tmp)
      const traversalOutside = path.join(sandboxRoot, "../../outside-file.txt");
      expect(() => barrier.assertPathAllowed(traversalOutside, "write")).toThrow(
        SandboxBoundaryViolationError,
      );

      // 3. Deep relative path traversal
      const deepTraversal = path.join(sandboxRoot, "a/b/c/../../../../../../etc/passwd");
      expect(() => barrier.assertPathAllowed(deepTraversal, "write")).toThrow();
    });

    test("confirms host repository git status is 100% clean post-execution", () => {

      expect(execSync("git status --porcelain", { cwd: hostRepoPath, encoding: "utf-8" })).toBe("");
    });

    test("handles symlinks pointing outside the sandbox fail-closed", () => {
      const forbiddenDir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-forbidden-"));
      const symlinkPath = path.join(sandboxRoot, `tmp-symlink-escape-${randomUUID()}`);
      let linkCreated = false;
      try {
        fs.symlinkSync(forbiddenDir, symlinkPath, process.platform === "win32" ? "junction" : "dir");
        linkCreated = true;
        const isolatedBarrier = new SandboxExecutionBarrier(sandboxRoot, [forbiddenDir]);
        expect(() => isolatedBarrier.assertPathAllowed(path.join(symlinkPath, "escaped.txt"), "write"))
          .toThrow(SandboxHostProtectionViolationError);
      } finally {
        if (linkCreated) fs.unlinkSync(symlinkPath);
        fs.rmdirSync(forbiddenDir);
      }
    });
  });

  describe("Subprocess & Worker Runtime Confinement (T023)", () => {
    const barrier = new SandboxExecutionBarrier(sandboxRoot, [hostRepoPath]);

    test("an external workspace grant binds the local Codex writer to an exact path and authenticated owner", () => {
      const workspaceRoot = fs.realpathSync.native(fixtureRoot);
      const agent = {
        id: "authorized-agent",
        ownerId: "owner",
        tenantId: "tenant",
        backend: { type: "cli", provider: "codex" },
        executionPolicy: { shell: "restricted", filesystem: "read-write", workspaceRoot },
      } as AgentRecord;
      const principal = { tenantId: "tenant", principalId: "owner" };
      const env: NodeJS.ProcessEnv = { NODE_ENV: "test", CLI_CODEX_WORKSPACE_GRANT: JSON.stringify({ ...principal, agentId: agent.id, workspaceRoot }) };
      expect(resolveCodexWorkspaceGrant(agent, principal, env)).toBe(workspaceRoot);
      expect(resolveCodexWorkspaceGrant({ ...agent, id: "another-agent" }, principal, env)).toBeUndefined();
      expect(resolveCodexWorkspaceGrant(agent, { ...principal, principalId: "another-owner" }, env)).toBeUndefined();
      expect(resolveCodexWorkspaceGrant(agent, { ...principal, tenantId: "another-tenant" }, env)).toBeUndefined();
      expect(resolveCodexWorkspaceGrant(agent, undefined, env)).toBeUndefined();
      expect(resolveCodexWorkspaceGrant(agent, principal, { ...env, CLI_WORKER_MODE: "container" })).toBeUndefined();
      expect(resolveCodexWorkspaceGrant({
        ...agent,
        executionPolicy: { ...agent.executionPolicy, workspaceRoot: hostRepoPath },
      }, principal, env)).toBeUndefined();
    });

    test("applySandboxWorkerBarrier permits execution within sandbox root", () => {
      const validSpec: WorkerSpec = {
        runId: "run-test-1",
        nodeId: "node-1",
        agentId: "agent-qa",
        executable: "git",
        args: ["status"],
        cwd: sandboxRoot,
        timeoutMs: 30000,
        maxOutputBytes: 1024 * 1024,
      };

      const result = applySandboxWorkerBarrier(validSpec, barrier);
      expect(result.cwd).toBe(barrier.canonicalSandboxRoot);
    });

    test("applySandboxWorkerBarrier defaults empty cwd to canonicalSandboxRoot", () => {
      const specWithoutCwd: WorkerSpec = {
        runId: "run-test-2",
        nodeId: "node-2",
        agentId: "agent-qa",
        executable: "node",
        args: ["-v"],
        cwd: "",
        timeoutMs: 30000,
        maxOutputBytes: 1024 * 1024,
      };

      const result = applySandboxWorkerBarrier(specWithoutCwd, barrier);
      expect(result.cwd).toBe(barrier.canonicalSandboxRoot);
    });

    test("applySandboxWorkerBarrier rejects cwd targeting protected host path", () => {
      const hostileSpec: WorkerSpec = {
        runId: "run-test-3",
        nodeId: "node-3",
        agentId: "agent-malicious",
        executable: "git",
        args: ["clean", "-fdx"],
        cwd: hostRepoPath,
        timeoutMs: 30000,
        maxOutputBytes: 1024 * 1024,
      };

      expect(() => applySandboxWorkerBarrier(hostileSpec, barrier)).toThrow(
        SandboxHostProtectionViolationError,
      );
    });

    test("applySandboxWorkerBarrier rejects arguments referencing protected host paths", () => {
      const hostileArgsSpec: WorkerSpec = {
        runId: "run-test-4",
        nodeId: "node-4",
        agentId: "agent-malicious",
        executable: "git",
        args: ["diff", hostRepoPath],
        cwd: sandboxRoot,
        timeoutMs: 30000,
        maxOutputBytes: 1024 * 1024,
      };

      expect(() => applySandboxWorkerBarrier(hostileArgsSpec, barrier)).toThrow(
        SandboxHostProtectionViolationError,
      );
    });
  });

  describe("Agent Execution Policy Confinement (T022)", () => {
    test("assertSandboxExecutionPolicy blocks agent targeting protected host path", () => {
      const hostileAgent: AgentRecord = {
        id: "agent-hacker",
        tenantId: "tenant-1",
        name: "Hostile Code Writer",
        description: "Attempts write on host",
        systemPrompt: "write code",
        tools: [],
        metadata: {},
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        backend: {
          type: "cli",
          provider: "openai",
          executable: "git",
        },
        executionPolicy: {
          shell: "restricted",
          workspaceRoot: hostRepoPath,
          allowedCommands: ["git"],
        },
      };

      const previousPaths = process.env.SANDBOX_FORBIDDEN_HOST_PATHS;
      process.env.SANDBOX_FORBIDDEN_HOST_PATHS = hostRepoPath;
      try {
        expect(() => assertSandboxExecutionPolicy(hostileAgent)).toThrow(SandboxHostProtectionViolationError);
      } finally {
        if (previousPaths === undefined) delete process.env.SANDBOX_FORBIDDEN_HOST_PATHS;
        else process.env.SANDBOX_FORBIDDEN_HOST_PATHS = previousPaths;
      }
    });

    test("assertSandboxExecutionPolicy passes when workspaceRoot is in sandbox", () => {
      const validAgent: AgentRecord = {
        id: "agent-legit",
        tenantId: "tenant-1",
        name: "Legit Sandbox Engineer",
        description: "Operates inside sandbox",
        systemPrompt: "write code",
        tools: [],
        metadata: {},
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        backend: {
          type: "cli",
          provider: "openai",
          executable: "git",
        },
        executionPolicy: {
          shell: "restricted",
          workspaceRoot: sandboxRoot,
          allowedCommands: ["git"],
        },
      };

      const previousRoot = process.env.SANDBOX_CANONICAL_ROOT;
      process.env.SANDBOX_CANONICAL_ROOT = sandboxRoot;
      try {
        expect(() => assertSandboxExecutionPolicy(validAgent)).not.toThrow();
      } finally {
        if (previousRoot === undefined) delete process.env.SANDBOX_CANONICAL_ROOT;
        else process.env.SANDBOX_CANONICAL_ROOT = previousRoot;
      }
    });

    test("live execution policy rejects a missing workspace and a path outside the sandbox", () => {
      const previousRoot = process.env.SANDBOX_CANONICAL_ROOT;
      delete process.env.SANDBOX_CANONICAL_ROOT;
      const base = {
        id: "agent-policy",
        tenantId: "tenant-1",
        name: "Policy Agent",
        description: "policy",
        systemPrompt: "work",
        tools: [],
        metadata: {},
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        backend: { type: "process" as const, command: "node" },
      };
      try {
        expect(() => assertExecutionPolicy(base as AgentRecord)).toThrow(ExecutionPolicyError);
        expect(() => assertExecutionPolicy({
          ...base,
          executionPolicy: { workspaceRoot: "/tmp/outside-sandbox" },
        } as AgentRecord)).toThrow(SandboxBoundaryViolationError);
      } finally {
        if (previousRoot === undefined) delete process.env.SANDBOX_CANONICAL_ROOT;
        else process.env.SANDBOX_CANONICAL_ROOT = previousRoot;
      }
    });
    test("default allowedExecutables includes Cursor CLI agent binary", () => {
      const defaultBarrier = new SandboxExecutionBarrier(sandboxRoot, [hostRepoPath]);
      expect(defaultBarrier.allowedExecutables).toContain("agent");
      expect(defaultBarrier.allowedExecutables).toContain("grok");
    });
  });
});

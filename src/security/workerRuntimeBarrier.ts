import path from "node:path";
import type { WorkerHandle, WorkerRuntime, WorkerSpec } from "../agents/runtime/workerRuntime";
import type { WorkerLaunchSecrets } from "../agents/runtime/workerCredentials";
import { SandboxExecutionBarrier } from "./sandboxExecutionBarrier";
import { SandboxHostProtectionViolationError } from "./types";

export interface OsProcessIsolationOptions {
  /** When true (default), Node CLI processes receive --permission FS write jail. */
  enableNodePermissionJail?: boolean;
}

/**
 * Validates and confines a WorkerSpec so subprocess execution cannot escape
 * the designated sandbox root or access forbidden host paths.
 */
export function applySandboxWorkerBarrier(
  spec: WorkerSpec,
  barrier: SandboxExecutionBarrier = new SandboxExecutionBarrier(),
  isolation: OsProcessIsolationOptions = {},
): WorkerSpec {
  const cwd = spec.cwd ? path.resolve(spec.cwd) : barrier.canonicalSandboxRoot;

  if (spec.workspaceGrant && !path.relative(cwd, spec.workspaceGrant)) {
    barrier = new SandboxExecutionBarrier({
      canonicalSandboxRoot: spec.workspaceGrant,
      allowedRoots: [spec.workspaceGrant],
      forbiddenHostPaths: [...barrier.forbiddenPaths],
      allowedExecutables: [...barrier.allowedExecutables],
      processTimeoutMs: barrier.processTimeoutMs,
    });
  }

  // 1. Assert cwd is allowed and within sandbox root
  barrier.assertExecutionAllowed(cwd, spec.executable);

  if (barrier.forbiddenPaths.length > 0) {
    for (const arg of spec.args ?? []) {
      const optionValue = /^--[^=]+=(.*)$/.exec(arg)?.[1];
      try {
        barrier.assertPathAllowed(path.resolve(cwd, optionValue ?? arg), "read");
      } catch (error) {
        if (error instanceof SandboxHostProtectionViolationError) {
          throw new SandboxHostProtectionViolationError(arg, "execute");
        }
        throw error;
      }
    }
  }

  const confined: WorkerSpec = {
    ...spec,
    cwd,
  };

  return applyOsProcessIsolation(confined, barrier, isolation);
}

/**
 * Operating-system isolation boundary for 009 CLI processes.
 * Node executables are launched under the permission model with write access
 * limited to the sandbox root so a real subprocess cannot create files outside.
 */
export function applyOsProcessIsolation(
  spec: WorkerSpec,
  barrier: SandboxExecutionBarrier = new SandboxExecutionBarrier(),
  isolation: OsProcessIsolationOptions = {},
): WorkerSpec {
  if (isolation.enableNodePermissionJail === false) {
    return spec;
  }

  const executableName = path.basename(spec.executable).toLowerCase();
  const isNode = executableName === "node" || executableName === "node.exe";
  if (!isNode) {
    return spec;
  }

  const sandboxRoot = barrier.canonicalSandboxRoot;
  const existingArgs = Array.isArray(spec.args) ? [...spec.args] : [];
  if (existingArgs.includes("--permission")) {
    return spec;
  }

  return {
    ...spec,
    args: [
      "--permission",
      `--allow-fs-write=${sandboxRoot}`,
      "--allow-fs-read=*",
      ...existingArgs,
    ],
  };
}

/**
 * Decorates a WorkerRuntime instance with mandatory sandbox execution barrier enforcement.
 */
export class SandboxedWorkerRuntime implements WorkerRuntime {
  constructor(
    private readonly inner: WorkerRuntime,
    private readonly barrier: SandboxExecutionBarrier = new SandboxExecutionBarrier(),
  ) {}

  start(
    spec: WorkerSpec,
    signal?: AbortSignal,
    input?: string,
    launchSecrets?: WorkerLaunchSecrets,
  ): Promise<WorkerHandle> {
    const confinedSpec = applySandboxWorkerBarrier(spec, this.barrier);
    return this.inner.start(confinedSpec, signal, input, launchSecrets);
  }

  stream(workerId: string) {
    return this.inner.stream(workerId);
  }

  wait(workerId: string) {
    return this.inner.wait(workerId);
  }

  cancel(workerId: string, reason?: string) {
    return this.inner.cancel(workerId, reason);
  }

  cleanup(workerId: string) {
    return this.inner.cleanup(workerId);
  }
}

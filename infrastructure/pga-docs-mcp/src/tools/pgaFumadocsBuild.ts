import { execFile } from "node:child_process";
import { cp, lstat, mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const runFile = promisify(execFile);
const entries = ["src", "app", "content", "public", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml",
  ".gitignore", "next.config.mjs", "tsconfig.json", "postcss.config.mjs", "next-env.d.ts"];

const localNetworkOnly = `
const { Socket } = require("node:net");
const connect = Socket.prototype.connect;
Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = first && typeof first === "object" ? first.host : args[1];
  if (typeof host === "string" && !["localhost", "127.0.0.1", "::1"].includes(host)) {
    throw new Error("Remote network access is disabled during Fumadocs verification.");
  }
  return connect.apply(this, args);
};
`;

export async function buildPgaFumadocs(
  project: string, privateDirectory: string, pages: { slug: string; mdx: string }[], signal?: AbortSignal,
) {
  // Stage on the docs drive. On Windows, Next's webpack entry resolver cannot use a cross-drive junction.
  if (path.parse(path.resolve(project)).root.toLowerCase() !== path.parse(path.resolve(privateDirectory)).root.toLowerCase()) {
    throw new Error("Fumadocs and the private build directory must be on the same drive.");
  }
  const staging = await mkdtemp(path.join(privateDirectory, "build-"));
  try {
    for (const entry of entries) {
      signal?.throwIfAborted();
      const original = path.join(project, entry);
      const exists = await lstat(original).catch(error => {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      });
      if (!exists) continue;
      await cp(original, path.join(staging, entry), {
        recursive: true,
        filter: async source => !(await lstat(source)).isSymbolicLink(),
      });
    }
    await symlink(path.join(project, "node_modules"), path.join(staging, "node_modules"),
      process.platform === "win32" ? "junction" : "dir");
    const config = path.join(staging, "next.config.mjs");
    await rename(config, path.join(staging, "next.config.source.mjs"));
    let workspaceRoot = project;
    while (path.relative(workspaceRoot, staging).startsWith(".." + path.sep)) workspaceRoot = path.dirname(workspaceRoot);
    await writeFile(config, `
import original from "./next.config.source.mjs";
export default async (...args) => {
  const config = await (typeof original === "function" ? original(...args) : original);
  return { ...config, turbopack: { ...config.turbopack, root: ${JSON.stringify(workspaceRoot)} } };
};
`);
    const docs = path.join(staging, "content", "docs");
    for (const page of pages) {
      if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(page.slug)) throw new Error("Invalid preview slug.");
      const directory = path.join(docs, page.slug);
      await mkdir(directory, { recursive: true });
      // Replace the canonical page only in staging so the exact candidate is built.
      for (const alternate of [page.slug + ".md", page.slug + ".mdx", page.slug + "/index.md"]) {
        await rm(path.join(docs, alternate), { force: true });
      }
      await writeFile(path.join(directory, "index.mdx"), page.mdx, { encoding: "utf8", signal });
    }
    const networkGuard = path.join(staging, "local-network-only.cjs");
    await writeFile(networkGuard, localNetworkOnly, { flag: "wx" });
    const environmentKeys = /^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|HOME|USERPROFILE|APPDATA|LOCALAPPDATA)$/i;
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => environmentKeys.test(key)));
    const binary = path.join(staging, "node_modules", "next", "dist", "bin", "next");
    await runFile(process.execPath, [binary, "build", "--turbopack"], {
      cwd: staging, env: { ...env, NEXT_TELEMETRY_DISABLED: "1",
        NODE_OPTIONS: '--require="' + networkGuard.replace(/\\/g, "/") + '"' },
      timeout: 175_000, signal, maxBuffer: 512 * 1024, windowsHide: true,
    });
  } finally {
    // The target is a directory returned by mkdtemp within the private audit directory.
    await rm(staging, { recursive: true, force: true, maxRetries: 2 });
  }
}

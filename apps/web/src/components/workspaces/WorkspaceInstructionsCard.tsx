"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronRight, FileText, FolderGit2, RefreshCw } from "lucide-react";
import type {
  WorkspaceInstructionDiscoveryResult,
  WorkspaceInstructionFile,
  WorkspaceInstructionKind,
} from "@multi-agent/types";
import { scopedApiPath } from "@/lib/orgRoute";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

const PROVIDER_LABELS: Record<string, string> = {
  codex: "Codex",
  "claude-code": "Claude Code",
  agy: "Antigravity",
  cursor: "Cursor",
  grok: "Grok",
};

const KIND_LABELS: Record<WorkspaceInstructionKind, string> = {
  agents_md: "AGENTS.md",
  claude_md: "CLAUDE.md",
  rules: "Rule",
  skill: "Repo Skill",
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function fileKey(file: WorkspaceInstructionFile): string {
  return `${file.repositoryId ?? "root"}:${file.relativePath}`;
}

export function WorkspaceInstructionsCard({ workspaceId }: { workspaceId: string }) {
  const [data, setData] = useState<WorkspaceInstructionDiscoveryResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [fullContent, setFullContent] = useState<Record<string, { content: string; truncated: boolean }>>({});
  const [loadingFile, setLoadingFile] = useState<Record<string, boolean>>({});
  const [fileError, setFileError] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        scopedApiPath(`/api/workspaces/${encodeURIComponent(workspaceId)}/instructions`),
      );
      const body = (await res.json()) as WorkspaceInstructionDiscoveryResult & { error?: string };
      if (!res.ok) {
        throw new Error(body.error ?? "Failed to discover workspace instructions.");
      }
      setData(body);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to discover workspace instructions.");
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function loadFullFile(file: WorkspaceInstructionFile) {
    const key = fileKey(file);
    if (loadingFile[key]) return;
    setLoadingFile((prev) => ({ ...prev, [key]: true }));
    setFileError((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    try {
      const params = new URLSearchParams({ path: file.relativePath });
      if (file.repositoryId) params.set("repoId", file.repositoryId);
      const res = await fetch(
        scopedApiPath(`/api/workspaces/${encodeURIComponent(workspaceId)}/instructions/file?${params.toString()}`),
      );
      const body = (await res.json()) as {
        file?: { content: string; truncated: boolean };
        error?: string;
      };
      if (!res.ok || !body.file) {
        throw new Error(body.error ?? "Failed to load instruction file.");
      }
      setFullContent((prev) => ({
        ...prev,
        [key]: { content: body.file!.content, truncated: body.file!.truncated },
      }));
    } catch (err) {
      setFileError((prev) => ({
        ...prev,
        [key]: err instanceof Error ? err.message : "Unable to load file.",
      }));
    } finally {
      setLoadingFile((prev) => ({ ...prev, [key]: false }));
    }
  }

  return (
    <section
      aria-label="Discovered Instructions & Repo Skills"
      className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileText className="h-4 w-4 text-indigo-400" aria-hidden="true" />
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">
              Discovered Instructions &amp; Repo Skills
            </h2>
            <p className="text-[11px] text-zinc-500">
              Read-only server scan of Layer 3 repository instruction files and skills.
              Secret patterns are redacted before display.
            </p>
          </div>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => void load()} disabled={loading} className="gap-1.5 text-xs">
          <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
          Rescan
        </Button>
      </div>

      {loading && !data ? (
        <p className="text-xs text-zinc-400">Scanning workspace repositories…</p>
      ) : error ? (
        <div className="rounded-lg border border-red-500/40 bg-red-950/20 px-3 py-2 text-xs text-red-300">
          {error}
        </div>
      ) : data ? (
        <div className="space-y-4">
          {data.truncatedByCaps ? (
            <div className="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-950/20 px-3 py-2 text-xs text-amber-200">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Discovery results were capped for safety. Some nested files may be omitted.</span>
            </div>
          ) : null}

          {data.warnings.length > 0 ? (
            <ul className="space-y-1 text-xs text-amber-300">
              {data.warnings.map((w, idx) => (
                <li key={idx}>• {w}</li>
              ))}
            </ul>
          ) : null}

          {data.repositories.length === 0 ? (
            <p className="text-xs text-zinc-500">No repositories attached to this workspace yet.</p>
          ) : (
            data.repositories.map((repo) => (
              <div
                key={repo.repositoryId ?? repo.repositoryName}
                className="rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-3 space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs">
                    <FolderGit2 className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
                    <span className="font-semibold text-zinc-100">{repo.repositoryName}</span>
                    {repo.branch ? (
                      <code className="rounded bg-zinc-900 px-1.5 py-0.5 text-[10px] text-zinc-400">
                        {repo.branch}
                      </code>
                    ) : null}
                  </div>
                  <Badge variant="outline" className="text-[10px]">
                    {repo.availability === "ready"
                      ? `${repo.files.length} file${repo.files.length === 1 ? "" : "s"}`
                      : repo.availability}
                  </Badge>
                </div>

                {repo.warnings.length > 0 ? (
                  <ul className="space-y-0.5 text-[11px] text-amber-300/90">
                    {repo.warnings.map((w, idx) => (
                      <li key={idx}>⚠ {w}</li>
                    ))}
                  </ul>
                ) : null}

                {repo.files.length === 0 ? (
                  <p className="text-[11px] text-zinc-500">
                    No AGENTS.md, CLAUDE.md, rules, or SKILL.md files discovered.
                  </p>
                ) : (
                  <div className="divide-y divide-zinc-800/70">
                    {repo.files.map((file) => {
                      const key = fileKey(file);
                      const isOpen = Boolean(expanded[key]);
                      const loadedFull = fullContent[key];
                      return (
                        <div key={key} className="py-2 first:pt-1 last:pb-0 space-y-2">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => setExpanded((prev) => ({ ...prev, [key]: !isOpen }))}
                              className="flex min-w-0 items-start gap-1.5 text-left text-xs hover:text-indigo-300"
                            >
                              {isOpen ? (
                                <ChevronDown className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500" aria-hidden="true" />
                              ) : (
                                <ChevronRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500" aria-hidden="true" />
                              )}
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                                    {KIND_LABELS[file.kind]}
                                  </Badge>
                                  <code className="truncate font-mono text-[11px] text-zinc-200">
                                    {file.relativePath}
                                  </code>
                                  {file.title ? (
                                    <span className="text-[11px] text-zinc-400">({file.title})</span>
                                  ) : null}
                                </div>
                                {file.description ? (
                                  <p className="mt-0.5 text-[11px] text-zinc-400">{file.description}</p>
                                ) : null}
                                {file.warnings && file.warnings.length > 0 ? (
                                  <ul className="mt-0.5 space-y-0.5 text-[10px] text-amber-300/90" data-testid="workspace-instruction-file-warnings">
                                    {file.warnings.map((w, idx) => (
                                      <li key={idx}>⚠ {w}</li>
                                    ))}
                                  </ul>
                                ) : null}
                              </div>
                            </button>

                            <div className="flex shrink-0 flex-wrap items-center gap-1.5 text-[10px] text-zinc-500">
                              <span>{formatBytes(file.byteSize)}</span>
                              <code title={file.sha256} className="rounded bg-zinc-900 px-1 py-0.5">
                                sha256:{file.sha256.slice(0, 8)}
                              </code>
                              {file.truncated ? (
                                <Badge variant="outline" className="border-amber-500/40 text-amber-300 text-[9px] px-1 py-0">
                                  Truncated
                                </Badge>
                              ) : null}
                            </div>
                          </div>

                          <div className="flex flex-wrap gap-1 pl-5">
                            {file.discoveredForProviders.map((provider) => (
                              <span
                                key={provider}
                                className="rounded border border-zinc-800 bg-zinc-900/80 px-1.5 py-0.5 text-[10px] text-zinc-400"
                              >
                                {PROVIDER_LABELS[provider] ?? provider}
                              </span>
                            ))}
                          </div>

                          {isOpen ? (
                            <div className="ml-5 space-y-2 rounded-md border border-zinc-800 bg-zinc-950 p-3">
                              <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-500">
                                <span>
                                  {loadedFull
                                    ? loadedFull.truncated
                                      ? "Bounded content (64 KB limit, redacted)"
                                      : "Full content (redacted)"
                                    : "Preview excerpt (1 KB limit, redacted)"}
                                </span>
                                {!loadedFull ? (
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="h-6 px-2 text-[10px]"
                                    disabled={Boolean(loadingFile[key])}
                                    onClick={() => void loadFullFile(file)}
                                  >
                                    {loadingFile[key] ? "Loading…" : "Load full file (≤ 64 KB)"}
                                  </Button>
                                ) : null}
                              </div>
                              {fileError[key] ? (
                                <p className="text-[11px] text-red-300">{fileError[key]}</p>
                              ) : null}
                              <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-zinc-300">
                                {loadedFull ? loadedFull.content : file.previewExcerpt}
                              </pre>
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      ) : null}
    </section>
  );
}

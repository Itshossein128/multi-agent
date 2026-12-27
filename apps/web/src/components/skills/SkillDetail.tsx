"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, ArrowLeft, Lock, Save, Trash2 } from "lucide-react";
import {
  MAX_SKILL_DESCRIPTION_LENGTH,
  MAX_SKILL_INSTRUCTIONS_BYTES,
  MAX_SKILL_SLUG_LENGTH,
  type SkillRecord,
} from "@multi-agent/types";
import { useOptionalOrg, useOrgPath } from "@/components/organization/OrgProvider";
import { PageContainer } from "@/components/layout/PageContainer";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { fieldClass } from "@/components/agents/AgentFields";
import { useSkillDetail } from "@/hooks/useSkillDetail";

export function SkillDetail({ skillId }: { skillId: string }) {
  const org = useOptionalOrg();
  const orgUrl = useOrgPath();
  const router = useRouter();
  const { detail, save, remove } = useSkillDetail(skillId);

  const canWrite =
    org?.org.role === "owner" ||
    org?.org.role === "admin" ||
    org?.org.role === "member";

  const [draft, setDraft] = useState<SkillRecord | null>(null);
  const [tagsDraft, setTagsDraft] = useState<string | null>(null);
  const [toolsDraft, setToolsDraft] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [confirmRemoveRefs, setConfirmRemoveRefs] = useState(false);

  if (detail.isPending) {
    return (
      <PageContainer>
        <p className="text-sm text-zinc-400">Loading skill…</p>
      </PageContainer>
    );
  }

  if (detail.isError) {
    return (
      <PageContainer>
        <div className="rounded-xl border border-red-500/40 bg-red-950/20 p-4 text-sm text-red-300">
          Failed to load skill: {detail.error.message}
        </div>
      </PageContainer>
    );
  }

  if (!detail.data) {
    return (
      <PageContainer>
        <p className="text-sm text-zinc-400">Skill not found.</p>
        <Link href={orgUrl("/org/skills")} className="mt-2 inline-block text-xs text-indigo-300 hover:underline">
          Back to Skills registry
        </Link>
      </PageContainer>
    );
  }

  const persisted = detail.data.skill;
  const usage = detail.data.usage;
  const current = draft ?? persisted;
  const readOnly = !canWrite || current.isSystem === true;
  const tagsValue = tagsDraft ?? current.tags.join(", ");
  const toolsValue = toolsDraft ?? (current.recommendedToolIds ?? []).join(", ");
  const instructionBytes = new TextEncoder().encode(current.instructions).byteLength;
  const hasReferences = usage.agents.length > 0 || usage.workflows.length > 0;

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (readOnly) return;
    setError("");
    setMessage("");
    const tags = tagsValue
      .split(",")
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    const recommendedToolIds = toolsValue
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    try {
      const saved = await save.mutateAsync({
        ...current,
        tags,
        recommendedToolIds,
      });
      setDraft(saved);
      setTagsDraft(null);
      setToolsDraft(null);
      setMessage(`Saved v${saved.version}.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  async function handleDelete(removeReferences: boolean) {
    if (readOnly) return;
    setError("");
    try {
      await remove.mutateAsync({ removeReferences });
      router.push(orgUrl("/org/skills"));
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : String(cause);
      const status = (cause as { status?: number } | undefined)?.status;
      if (!removeReferences && (status === 409 || /referenced by|removeReferences=true/i.test(msg))) {
        setConfirmRemoveRefs(true);
      }
      setError(msg);
    }
  }

  return (
    <PageContainer>
      <nav aria-label="Breadcrumbs" className="flex items-center justify-between gap-2 text-xs text-zinc-400">
        <div className="flex items-center gap-2">
          <Link href={orgUrl("/org/skills")} className="inline-flex items-center gap-1 text-indigo-300 hover:underline">
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Skills registry
          </Link>
          <span>/</span>
          <span className="font-medium text-zinc-200">{current.name}</span>
        </div>
        <div className="flex items-center gap-2">
          {current.isSystem ? (
            <Badge
              variant="outline"
              className="gap-1 border-indigo-500/35 bg-indigo-500/10 text-indigo-300 text-[10px]"
            >
              <Lock className="h-3 w-3" aria-hidden="true" /> Default · System (read-only)
            </Badge>
          ) : null}
          <Badge variant="secondary" className="text-[10px]">
            v{persisted.version}
          </Badge>
          <Badge
            variant={current.enabled ? "secondary" : "outline"}
            className={!current.enabled ? "border-amber-500/40 text-amber-300 text-[10px]" : "text-[10px]"}
          >
            {current.enabled ? "Enabled" : "Disabled"}
          </Badge>
        </div>
      </nav>

      <div className="mt-4 grid gap-6 lg:grid-cols-3">
        <form onSubmit={(e) => void handleSave(e)} className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-950/70 p-5 lg:col-span-2">
          <div className="flex items-center justify-between gap-2">
            <h1 className="text-lg font-semibold text-zinc-100">{persisted.name}</h1>
            {!readOnly ? (
              <label className="flex items-center gap-2 text-xs text-zinc-300">
                <input
                  type="checkbox"
                  checked={current.enabled}
                  onChange={(e) => setDraft({ ...current, enabled: e.target.checked })}
                  className="h-4 w-4 rounded border-zinc-700 bg-zinc-900 accent-indigo-500"
                />
                Enabled
              </label>
            ) : null}
          </div>

          {error ? (
            <div className="flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-950/30 px-3 py-2 text-xs text-red-300">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          ) : null}
          {message ? (
            <p className="rounded-lg border border-emerald-500/30 bg-emerald-950/20 px-3 py-2 text-xs text-emerald-300">
              {message}
            </p>
          ) : null}

          <fieldset disabled={readOnly} className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <label className="space-y-1 text-xs">
                <span className="font-medium text-zinc-300">Name</span>
                <input
                  className={fieldClass}
                  value={current.name}
                  onChange={(e) => setDraft({ ...current, name: e.target.value })}
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-zinc-300">Slug (max {MAX_SKILL_SLUG_LENGTH})</span>
                <input
                  className={`${fieldClass} font-mono`}
                  value={current.slug}
                  onChange={(e) => setDraft({ ...current, slug: e.target.value.toLowerCase() })}
                />
              </label>
            </div>

            <label className="block space-y-1 text-xs">
              <span className="font-medium text-zinc-300">
                Short catalog description ({current.description.length}/{MAX_SKILL_DESCRIPTION_LENGTH})
              </span>
              <input
                maxLength={MAX_SKILL_DESCRIPTION_LENGTH}
                className={fieldClass}
                value={current.description}
                onChange={(e) => setDraft({ ...current, description: e.target.value })}
              />
            </label>

            <label className="block space-y-1 text-xs">
              <span className="font-medium text-zinc-300">
                Instructions ({instructionBytes.toLocaleString()} / {MAX_SKILL_INSTRUCTIONS_BYTES.toLocaleString()} bytes)
              </span>
              <textarea
                rows={16}
                className={`${fieldClass} min-h-72 font-mono text-xs leading-relaxed`}
                value={current.instructions}
                onChange={(e) => setDraft({ ...current, instructions: e.target.value })}
              />
            </label>

            <div className="grid gap-4 md:grid-cols-2">
              <label className="space-y-1 text-xs">
                <span className="font-medium text-zinc-300">Tags (comma-separated)</span>
                <input
                  className={fieldClass}
                  value={tagsValue}
                  onChange={(e) => setTagsDraft(e.target.value)}
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-zinc-300">Recommended tool IDs (advisory only)</span>
                <input
                  className={`${fieldClass} font-mono`}
                  value={toolsValue}
                  placeholder="tool_git_diff"
                  onChange={(e) => setToolsDraft(e.target.value)}
                />
              </label>
            </div>
          </fieldset>

          {!readOnly ? (
            <div className="flex items-center justify-between border-t border-zinc-800 pt-4">
              <div className="flex items-center gap-2">
                {!hasReferences && !confirmRemoveRefs ? (
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    disabled={remove.isPending}
                    onClick={() => void handleDelete(false)}
                    className="gap-1.5"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Delete skill
                  </Button>
                ) : confirmRemoveRefs ? (
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      disabled={remove.isPending}
                      onClick={() => void handleDelete(true)}
                    >
                      Confirm detach &amp; delete
                    </Button>
                    <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmRemoveRefs(false)}>
                      Cancel
                    </Button>
                  </div>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setConfirmRemoveRefs(true)}
                    className="gap-1.5 border-amber-500/40 text-amber-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Detach &amp; delete
                  </Button>
                )}
              </div>
              <Button type="submit" size="sm" disabled={save.isPending} className="gap-1.5">
                <Save className="h-3.5 w-3.5" aria-hidden="true" />
                {save.isPending ? "Saving…" : "Save changes"}
              </Button>
            </div>
          ) : null}
        </form>

        <aside className="space-y-4">
          <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-4">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-400">Usage</h2>
            <div className="mt-3 space-y-3 text-xs">
              <div>
                <p className="font-medium text-zinc-300">Agents ({usage.agents.length})</p>
                {usage.agents.length === 0 ? (
                  <p className="mt-1 text-zinc-500">Not attached to any agent.</p>
                ) : (
                  <ul className="mt-1 space-y-1">
                    {usage.agents.map((agent) => (
                      <li key={agent.id}>
                        <Link
                          href={orgUrl(`/org/agents/${agent.id}`)}
                          className="text-indigo-300 hover:underline"
                        >
                          {agent.name}
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div>
                <p className="font-medium text-zinc-300">Workflow steps ({usage.workflows.length})</p>
                {usage.workflows.length === 0 ? (
                  <p className="mt-1 text-zinc-500">Not explicitly scoped on any workflow node.</p>
                ) : (
                  <ul className="mt-1 space-y-1">
                    {usage.workflows.map((wf) => (
                      <li key={wf.id} className="text-zinc-300">
                        <Link href={orgUrl(`/org?workflowId=${encodeURIComponent(wf.id)}`)} className="text-indigo-300 hover:underline">
                          {wf.name}
                        </Link>{" "}
                        <span className="text-zinc-500">({wf.nodeIds.length} step{wf.nodeIds.length === 1 ? "" : "s"})</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-4 text-xs text-zinc-400 space-y-1">
            <p className="font-semibold uppercase tracking-wide text-zinc-300">Delivery</p>
            <p>
              Editing slug, name, description, or instructions increments the skill version. In-flight
              runs use an immutable snapshot captured when the run started.
            </p>
          </div>
        </aside>
      </div>
    </PageContainer>
  );
}

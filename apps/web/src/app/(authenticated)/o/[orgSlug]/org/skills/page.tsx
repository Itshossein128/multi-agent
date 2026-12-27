"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowLeft,
  ArrowUpRight,
  Plus,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import {
  MAX_SKILL_DESCRIPTION_LENGTH,
  MAX_SKILL_INSTRUCTIONS_BYTES,
  MAX_SKILL_SLUG_LENGTH,
  validateSkill,
  createSkillRecord,
} from "@multi-agent/types";
import { useOptionalOrg, useOrgPath } from "@/components/organization/OrgProvider";
import { PageContainer } from "@/components/layout/PageContainer";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { workflowService } from "@/services/workflowService";
import { fieldClass } from "@/components/agents/AgentFields";

function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SKILL_SLUG_LENGTH);
}

export default function SkillRegistryPage() {
  const org = useOptionalOrg();
  const orgId = org?.org.id ?? "none";
  const orgUrl = useOrgPath();
  const router = useRouter();
  const queryClient = useQueryClient();

  const canWrite =
    org?.org.role === "owner" ||
    org?.org.role === "admin" ||
    org?.org.role === "member";

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "enabled" | "disabled">("all");
  const [sourceFilter, setSourceFilter] = useState<"all" | "default" | "custom">("all");
  const [tagFilter, setTagFilter] = useState("all");
  const [showCreate, setShowCreate] = useState(false);

  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState("");
  const [tagsInput, setTagsInput] = useState("");
  const [recommendedToolsInput, setRecommendedToolsInput] = useState("");
  const [formError, setFormError] = useState("");

  const skillsQuery = useQuery({
    queryKey: ["org", orgId, "skill-registry"],
    queryFn: () => workflowService.listSkills(),
    refetchOnMount: "always",
  });

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const skill of skillsQuery.data ?? []) {
      for (const tag of skill.tags) set.add(tag);
    }
    return Array.from(set).sort();
  }, [skillsQuery.data]);

  const filteredSkills = useMemo(() => {
    const rows = skillsQuery.data ?? [];
    const q = search.trim().toLowerCase();
    return rows.filter((skill) => {
      if (statusFilter === "enabled" && !skill.enabled) return false;
      if (statusFilter === "disabled" && skill.enabled) return false;
      if (sourceFilter === "default" && !skill.isSystem) return false;
      if (sourceFilter === "custom" && skill.isSystem) return false;
      if (tagFilter !== "all" && !skill.tags.includes(tagFilter)) return false;
      if (!q) return true;
      return (
        skill.name.toLowerCase().includes(q) ||
        skill.slug.toLowerCase().includes(q) ||
        skill.description.toLowerCase().includes(q) ||
        skill.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [skillsQuery.data, search, statusFilter, sourceFilter, tagFilter]);

  const createMutation = useMutation({
    mutationFn: async () => {
      const tags = tagsInput
        .split(",")
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);
      const recommendedToolIds = recommendedToolsInput
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const candidate = createSkillRecord({
        name: name.trim(),
        slug: (slug || slugify(name)).trim().toLowerCase(),
        description: description.trim(),
        instructions,
        tags,
        ...(recommendedToolIds.length > 0 ? { recommendedToolIds } : {}),
        enabled: true,
      });
      const validationErrors = validateSkill(candidate);
      if (validationErrors.length > 0) {
        throw new Error(validationErrors[0]!);
      }
      return workflowService.createSkill({
        slug: candidate.slug,
        name: candidate.name,
        description: candidate.description,
        instructions: candidate.instructions,
        tags: candidate.tags,
        ...(candidate.recommendedToolIds?.length ? { recommendedToolIds: candidate.recommendedToolIds } : {}),
        enabled: true,
      });
    },
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ["org", orgId, "skill-registry"] });
      setShowCreate(false);
      setName("");
      setSlug("");
      setSlugEdited(false);
      setDescription("");
      setInstructions("");
      setTagsInput("");
      setRecommendedToolsInput("");
      setFormError("");
      router.push(orgUrl(`/org/skills/${created.id}`));
    },
    onError: (cause) => {
      setFormError(cause instanceof Error ? cause.message : String(cause));
    },
  });

  const instructionBytes = useMemo(() => new TextEncoder().encode(instructions).byteLength, [instructions]);

  return (
    <PageContainer>
      <nav aria-label="Breadcrumbs" className="breadcrumb flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
        <ol className="flex flex-wrap items-center">
          <li>
            <Link
              className="inline-flex min-h-7 items-center rounded px-1 text-indigo-300 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              href={orgUrl("/org")}
            >
              Graph Editor
            </Link>
          </li>
          <li>
            <Link
              href={orgUrl("/org/skills")}
              aria-current="page"
              className="inline-flex min-h-7 items-center rounded px-1 font-medium text-zinc-200 hover:underline"
            >
              Skills registry
            </Link>
          </li>
        </ol>
        <Link
          className="inline-flex min-h-7 items-center gap-1.5 rounded-md px-2 text-xs text-indigo-300 transition-colors hover:bg-zinc-900 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
          href={orgUrl("/org")}
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to editor
        </Link>
      </nav>

      <header className="mt-4 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-indigo-400" aria-hidden="true" />
            <h1 className="text-xl font-semibold tracking-tight text-zinc-100">Skills Registry</h1>
            {skillsQuery.data ? (
              <span className="inline-flex items-center rounded-full border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-xs font-medium text-zinc-400">
                {filteredSkills.length === skillsQuery.data.length
                  ? `${skillsQuery.data.length}`
                  : `${filteredSkills.length} of ${skillsQuery.data.length}`}
              </span>
            ) : null}
          </div>
          <p className="mt-1 max-w-2xl text-sm text-zinc-400">
            Reusable markdown playbooks (Layer 2), including built-in Studio default skills and custom
            organization playbooks. Keep agent base role prompts concise and attach focused skills that
            API agents load on demand via <code>read_skill</code>.
          </p>
        </div>
        {canWrite ? (
          <Button type="button" onClick={() => { setShowCreate((v) => !v); setFormError(""); }} className="gap-1.5">
            {showCreate ? <X className="h-4 w-4" aria-hidden="true" /> : <Plus className="h-4 w-4" aria-hidden="true" />}
            {showCreate ? "Cancel" : "New skill"}
          </Button>
        ) : (
          <Badge variant="outline" className="text-xs text-zinc-400">
            Read-only ({org?.org.role ?? "viewer"})
          </Badge>
        )}
      </header>

      {showCreate && canWrite ? (
        <form
          className="mt-6 space-y-4 rounded-xl border border-zinc-800 bg-zinc-950/80 p-5"
          onSubmit={(e) => {
            e.preventDefault();
            setFormError("");
            createMutation.mutate();
          }}
        >
          <h2 className="text-sm font-semibold text-zinc-100">Create reusable skill</h2>
          {formError ? (
            <div className="flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-950/30 px-3 py-2 text-xs text-red-300">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{formError}</span>
            </div>
          ) : null}

          <div className="grid gap-4 md:grid-cols-2">
            <label className="space-y-1 text-xs">
              <span className="font-medium text-zinc-300">Name</span>
              <input
                required
                className={fieldClass}
                value={name}
                placeholder="Security Review Checklist"
                onChange={(e) => {
                  const next = e.target.value;
                  setName(next);
                  if (!slugEdited) setSlug(slugify(next));
                }}
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="font-medium text-zinc-300">Slug (lowercase kebab-case)</span>
              <input
                required
                className={`${fieldClass} font-mono`}
                value={slug}
                placeholder="security-review-checklist"
                onChange={(e) => {
                  setSlugEdited(true);
                  setSlug(e.target.value.toLowerCase());
                }}
              />
              <span className="text-[11px] text-zinc-500">
                1–{MAX_SKILL_SLUG_LENGTH} chars matching <code>^[a-z0-9]+(?:-[a-z0-9]+)*$</code>
              </span>
            </label>
          </div>

          <label className="block space-y-1 text-xs">
            <span className="font-medium text-zinc-300">
              Short catalog description ({description.length}/{MAX_SKILL_DESCRIPTION_LENGTH})
            </span>
            <input
              required
              maxLength={MAX_SKILL_DESCRIPTION_LENGTH}
              className={fieldClass}
              value={description}
              placeholder="Structured checklist for auditing auth, RLS, and input validation in PRs."
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>

          <label className="block space-y-1 text-xs">
            <span className="font-medium text-zinc-300">
              Instructions (Markdown playbook · {instructionBytes.toLocaleString()} / {MAX_SKILL_INSTRUCTIONS_BYTES.toLocaleString()} bytes)
            </span>
            <textarea
              required
              rows={8}
              className={`${fieldClass} font-mono text-xs leading-relaxed`}
              value={instructions}
              placeholder={"# Security Review Checklist\n\n1. Verify tenant isolation and RLS.\n2. Confirm secrets never appear in logs."}
              onChange={(e) => setInstructions(e.target.value)}
            />
          </label>

          <div className="grid gap-4 md:grid-cols-2">
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-zinc-300">Tags (comma-separated, optional)</span>
              <input
                className={fieldClass}
                value={tagsInput}
                placeholder="security, review, rls"
                onChange={(e) => setTagsInput(e.target.value)}
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-zinc-300">Recommended tool IDs (advisory, optional)</span>
              <input
                className={`${fieldClass} font-mono`}
                value={recommendedToolsInput}
                placeholder="tool_git_diff"
                onChange={(e) => setRecommendedToolsInput(e.target.value)}
              />
            </label>
          </div>

          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setShowCreate(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={createMutation.isPending}>
              {createMutation.isPending ? "Creating…" : "Create skill"}
            </Button>
          </div>
        </form>
      ) : null}

      <section className="mt-6 flex flex-wrap items-center gap-3">
        <div className="relative min-w-60 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" aria-hidden="true" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search skills by name, slug, description, or tag…"
            className={`${fieldClass} pl-8`}
          />
        </div>
        <select
          aria-label="Filter by source"
          className={`studio-select ${fieldClass} w-auto`}
          value={sourceFilter}
          onChange={(e) => setSourceFilter(e.target.value as "all" | "default" | "custom")}
        >
          <option value="all">All sources</option>
          <option value="default">Default skills</option>
          <option value="custom">Organization custom</option>
        </select>
        <select
          aria-label="Filter by status"
          className={`studio-select ${fieldClass} w-auto`}
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as "all" | "enabled" | "disabled")}
        >
          <option value="all">All statuses</option>
          <option value="enabled">Enabled</option>
          <option value="disabled">Disabled</option>
        </select>
        {allTags.length > 0 ? (
          <select
            aria-label="Filter by tag"
            className={`studio-select ${fieldClass} w-auto`}
            value={tagFilter}
            onChange={(e) => setTagFilter(e.target.value)}
          >
            <option value="all">All tags</option>
            {allTags.map((tag) => (
              <option key={tag} value={tag}>
                #{tag}
              </option>
            ))}
          </select>
        ) : null}
      </section>

      {skillsQuery.isPending ? (
        <p className="mt-6 text-sm text-zinc-400">Loading skills…</p>
      ) : skillsQuery.isError ? (
        <div className="mt-6 rounded-xl border border-red-500/40 bg-red-950/20 p-4 text-sm text-red-300">
          Failed to load skills: {skillsQuery.error.message}
        </div>
      ) : filteredSkills.length === 0 ? (
        <div className="mt-6 rounded-xl border border-dashed border-zinc-800 p-8 text-center text-sm text-zinc-400">
          {skillsQuery.data.length === 0
            ? "No skills yet. Create your first reusable playbook to share across agents."
            : "No skills match the current filters."}
        </div>
      ) : (
        <div className="mt-6 grid gap-3 md:grid-cols-2">
          {filteredSkills.map((skill) => (
            <Link
              key={skill.id}
              href={orgUrl(`/org/skills/${skill.id}`)}
              className="group flex flex-col justify-between rounded-xl border border-zinc-800 bg-zinc-950/70 p-4 transition-colors hover:border-indigo-500/40 hover:bg-zinc-900/60"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="truncate text-sm font-semibold text-zinc-100 group-hover:text-indigo-300">
                      {skill.name}
                    </h3>
                    <code className="text-[11px] text-zinc-500">{skill.slug}</code>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {skill.isSystem ? (
                      <Badge
                        variant="outline"
                        className="border-indigo-500/35 bg-indigo-500/10 text-indigo-300 text-[10px]"
                      >
                        Default
                      </Badge>
                    ) : null}
                    <Badge
                      variant={skill.enabled ? "secondary" : "outline"}
                      className={!skill.enabled ? "border-amber-500/40 text-amber-300 text-[10px]" : "text-[10px]"}
                    >
                      {skill.enabled ? "Enabled" : "Disabled"}
                    </Badge>
                    <span className="text-[11px] text-zinc-500">v{skill.version}</span>
                    <ArrowUpRight className="h-3.5 w-3.5 text-zinc-600 group-hover:text-indigo-400" aria-hidden="true" />
                  </div>
                </div>
                <p className="mt-2 line-clamp-2 text-xs text-zinc-400">{skill.description}</p>
              </div>
              {skill.tags.length > 0 ? (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {skill.tags.slice(0, 6).map((tag) => (
                    <span key={tag} className="rounded bg-zinc-900 px-2 py-0.5 text-[10px] text-zinc-400">
                      #{tag}
                    </span>
                  ))}
                </div>
              ) : null}
            </Link>
          ))}
        </div>
      )}
    </PageContainer>
  );
}

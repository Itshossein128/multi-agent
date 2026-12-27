"use client";

import type { SkillRecord } from "@multi-agent/types";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

interface AgentSkillsPanelProps {
  skills: SkillRecord[];
  selectedSkillIds: string[];
  onChange: (skillIds: string[]) => void;
  disabled?: boolean;
  emptyMessage?: string;
}

export function AgentSkillsPanel({
  skills,
  selectedSkillIds,
  onChange,
  disabled = false,
  emptyMessage = "No organization skills created yet. Create reusable playbooks under Studio → Skills.",
}: AgentSkillsPanelProps) {
  const selectedSet = new Set(selectedSkillIds);
  const missingSelectedIds = selectedSkillIds.filter(
    (id) => !skills.some((skill) => skill.id === id),
  );

  function toggleSkill(skillId: string) {
    if (disabled) return;
    if (selectedSet.has(skillId)) {
      onChange(selectedSkillIds.filter((id) => id !== skillId));
    } else {
      onChange([...selectedSkillIds, skillId]);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-300">
            Attached Skills (Layer 2 Playbooks)
          </h3>
          <p className="text-[11px] text-zinc-500">
            API agents load a compact catalog and fetch full playbooks on demand via{" "}
            <code className="rounded bg-zinc-900 px-1 py-0.5 text-zinc-300">read_skill</code>.
            Recommended tools are advisory and are never auto-granted.
          </p>
        </div>
        <Badge variant="outline" className="shrink-0 text-[10px]">
          {selectedSkillIds.length} attached
        </Badge>
      </div>

      {skills.length === 0 && missingSelectedIds.length === 0 ? (
        <p className="rounded-lg border border-dashed border-zinc-800 px-3 py-3 text-xs text-zinc-500">
          {emptyMessage}
        </p>
      ) : (
        <div className="space-y-1.5">
          {skills.map((skill) => {
            const checked = selectedSet.has(skill.id);
            return (
              <label
                key={skill.id}
                className={cn(
                  "flex items-start gap-2.5 rounded-lg border px-3 py-2 text-xs transition-colors",
                  checked
                    ? "border-indigo-500/40 bg-indigo-500/10 text-zinc-100"
                    : "border-zinc-800 bg-zinc-950/60 text-zinc-300 hover:border-zinc-700",
                  disabled ? "cursor-not-allowed opacity-70" : "cursor-pointer",
                )}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={disabled}
                  onChange={() => toggleSkill(skill.id)}
                  className="mt-0.5 h-3.5 w-3.5 rounded border-zinc-700 bg-zinc-900 accent-indigo-500"
                />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-zinc-100">{skill.name}</span>
                    <code className="rounded bg-zinc-900 px-1.5 py-0.5 text-[10px] text-zinc-400">
                      {skill.slug}
                    </code>
                    {skill.isSystem ? (
                      <Badge
                        variant="outline"
                        className="border-indigo-500/35 bg-indigo-500/10 px-1.5 py-0 text-[10px] text-indigo-300"
                      >
                        Default
                      </Badge>
                    ) : null}
                    <Badge
                      variant={skill.enabled ? "secondary" : "outline"}
                      className={cn(
                        "text-[10px] px-1.5 py-0",
                        !skill.enabled && "border-amber-500/40 text-amber-300",
                      )}
                    >
                      {skill.enabled ? "Enabled" : "Disabled"}
                    </Badge>
                    <span className="text-[10px] text-zinc-500">v{skill.version}</span>
                  </div>
                  <p className="text-[11px] text-zinc-400 line-clamp-2">{skill.description}</p>
                  {skill.recommendedToolIds && skill.recommendedToolIds.length > 0 ? (
                    <p className="text-[10px] text-zinc-500">
                      Recommended tools (not auto-granted): {skill.recommendedToolIds.join(", ")}
                    </p>
                  ) : null}
                </div>
              </label>
            );
          })}

          {missingSelectedIds.map((missingId) => (
            <div
              key={missingId}
              className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-200"
            >
              <span className="truncate">
                Unavailable skill ID: <code>{missingId}</code>
              </span>
              {!disabled ? (
                <button
                  type="button"
                  onClick={() => toggleSkill(missingId)}
                  className="text-[11px] font-medium text-amber-300 underline hover:text-amber-100"
                >
                  Detach
                </button>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

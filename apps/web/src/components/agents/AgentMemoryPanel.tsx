"use client";

import Link from "next/link";
import { ArrowRight } from "lucide-react";
import type {
  AgentMemoryConfig,
  LongTermMemoryConfig,
  MemoryKind,
  MemoryNamespace,
} from "@multi-agent/types";
import { useOrgPath, useOptionalOrg } from "@/components/organization/OrgProvider";
import { Field, fieldClass, Section } from "./AgentFields";

export function AgentMemoryPanel({
  memory,
  agentId,
  workflows = [],
  onChange,
}: {
  memory?: AgentMemoryConfig;
  agentId: string;
  workflows?: { id: string; name: string }[];
  onChange: (value: AgentMemoryConfig) => void;
}) {
  const orgUrl = useOrgPath();
  const currentOrg = useOptionalOrg()?.org;
  const org = ["false", "0"].includes(process.env.NEXT_PUBLIC_ORG_MEMORY_SCOPE ?? "") ? undefined : currentOrg;
  const canPublish = org?.role === "admin" || org?.role === "owner";
  const value: AgentMemoryConfig = memory ?? {
    enabled: false,
    type: "run",
    scope: "agent",
    mode: "read_write",
    maxEntries: 10,
  };
  const own: MemoryNamespace = { scope: "agent", id: agentId };
  const longTerm: LongTermMemoryConfig = value.longTerm ?? { enabled: false, kinds: ["semantic"] };
  // Older saved agents without an explicit filter recall all three kinds.
  const kinds: MemoryKind[] = longTerm.kinds ?? ["semantic", "episodic", "procedural"];
  const readable = longTerm.readableNamespaces ?? [own];
  const writable = longTerm.writableNamespace ?? own;

  const update = (patch: Partial<AgentMemoryConfig>) => onChange({ ...value, ...patch });
  const updateLongTerm = (patch: Partial<LongTermMemoryConfig>) =>
    update({ longTerm: { ...longTerm, ...patch } });
  const setRetrieval = (patch: NonNullable<LongTermMemoryConfig["retrieval"]>) =>
    updateLongTerm({ retrieval: { ...longTerm.retrieval, ...patch } });

  const explorerHref = orgUrl(`/org/memory?scope=agent&scopeId=${encodeURIComponent(agentId)}`);

  return (
    <Section
      title="Agent memory"
      description="Configure short-term thread context and cross-run long-term memory scopes."
      action={
        <Link
          href={explorerHref}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-purple-500/30 bg-purple-500/10 px-3 text-xs font-medium text-purple-200 transition-colors hover:border-purple-400/50 hover:bg-purple-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
        >
          <span>Explore stored memories</span>
          <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        </Link>
      }
    >
      <label className="flex min-h-7 cursor-pointer items-center gap-2 text-sm text-zinc-200">
        <input
          type="checkbox"
          checked={value.enabled}
          onChange={(event) => update({ enabled: event.target.checked })}
          className="h-4 w-4 rounded accent-indigo-500"
        />
        <span>Enable memory</span>
      </label>

      <fieldset
        disabled={!value.enabled}
        className="space-y-5 rounded-xl border border-zinc-800/80 bg-zinc-950/40 p-4 disabled:opacity-60"
      >
        <legend className="px-1 text-xs font-semibold uppercase tracking-wider text-zinc-400">
          Short-term execution context
        </legend>

        <label className="flex min-h-7 cursor-pointer items-center gap-2 text-sm text-zinc-200">
          <input
            type="checkbox"
            checked={value.shortTerm?.enabled ?? true}
            onChange={(event) =>
              update({ shortTerm: { ...value.shortTerm, enabled: event.target.checked } })
            }
            className="h-4 w-4 rounded accent-indigo-500"
          />
          <span>Enable short-term memory</span>
        </label>

        <p className="text-xs text-zinc-400">
          Bounded input/output history belongs to the current execution thread. Agent scope shares history between sequential instances; node scope isolates them. It is not automatically promoted to long-term memory.
        </p>

        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Short-term scope">
            <select
              className={fieldClass}
              value={value.scope}
              onChange={(event) =>
                update({ scope: event.target.value as AgentMemoryConfig["scope"] })
              }
            >
              <option value="agent">Agent within run</option>
              <option value="node">Node within run</option>
            </select>
          </Field>
          <Field label="Read/write mode for both memory types">
            <select
              className={fieldClass}
              value={value.mode}
              onChange={(event) =>
                update({ mode: event.target.value as AgentMemoryConfig["mode"] })
              }
            >
              <option value="read_write">Read and write</option>
              <option value="read">Read only</option>
              <option value="write">Write only</option>
            </select>
          </Field>
          <Field label="Maximum history entries">
            <input
              type="number"
              min={1}
              max={100}
              step={1}
              className={fieldClass}
              value={value.maxEntries}
              onChange={(event) => update({ maxEntries: Number(event.target.value) })}
            />
          </Field>
          <Field label="Short-term context budget">
            <input
              type="number"
              min={64}
              max={8192}
              step={1}
              className={fieldClass}
              value={value.shortTerm?.maxTokens ?? 4096}
              onChange={(event) =>
                update({
                  shortTerm: {
                    enabled: value.shortTerm?.enabled ?? true,
                    maxTokens: Number(event.target.value),
                  },
                })
              }
            />
          </Field>
        </div>

        <div className="border-t border-zinc-800 pt-5">
          <label className="flex min-h-7 cursor-pointer items-center gap-2 text-sm font-medium text-zinc-200">
            <input
              type="checkbox"
              checked={longTerm.enabled}
              onChange={(event) => updateLongTerm({ enabled: event.target.checked })}
              className="h-4 w-4 rounded accent-indigo-500"
            />
            <span>Enable long-term memory</span>
          </label>
          <p className="mt-1.5 text-xs text-zinc-400">
            Durable facts, useful experiences, and reusable procedures survive runs in backend storage. These settings request scopes; the server must separately authorize them. Memory-enabled execution requires authenticated access.
          </p>
        </div>

        <fieldset disabled={!longTerm.enabled} className="space-y-4 disabled:opacity-60">
          <legend className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
            Long-term settings
          </legend>

          <div className="flex flex-wrap gap-5">
            {(["semantic", "episodic", "procedural"] as MemoryKind[]).map((kind) => (
              <label
                key={kind}
                className="flex min-h-7 cursor-pointer items-center gap-2 text-sm capitalize text-zinc-200"
              >
                <input
                  type="checkbox"
                  checked={kinds.includes(kind)}
                  onChange={(event) => {
                    updateLongTerm({
                      kinds: event.target.checked
                        ? [...kinds, kind]
                        : kinds.filter((item) => item !== kind),
                    });
                  }}
                  className="h-4 w-4 rounded accent-indigo-500"
                />
                <span>{kind}</span>
              </label>
            ))}
          </div>

          <Field label="Write scope">
            <select
              className={fieldClass}
              value={`${writable.scope}:${writable.id}`}
              onChange={(event) => {
                const separator = event.target.value.indexOf(":");
                updateLongTerm({
                  writableNamespace: {
                    scope: event.target.value.slice(0, separator) as MemoryNamespace["scope"],
                    id: event.target.value.slice(separator + 1),
                  },
                });
              }}
            >
              <option value={`agent:${agentId}`}>This agent (private)</option>
              {org && canPublish && <option value={`organization:${org.id}`}>{org.name} (organization)</option>}
              {workflows.map((workflow) => (
                <option key={workflow.id} value={`workflow:${workflow.id}`}>
                  {workflow.name} (workflow)
                </option>
              ))}
              {writable.scope !== "agent" && !(canPublish && writable.scope === "organization" && writable.id === org?.id) &&
              !workflows.some(
                (workflow) => writable.scope === "workflow" && workflow.id === writable.id,
              ) ? (
                <option value={`${writable.scope}:${writable.id}`}>
                  {writable.scope}/{writable.id} (configured)
                </option>
              ) : null}
            </select>
          </Field>

          <fieldset className="space-y-2">
            <legend className="mb-1.5 text-xs font-medium text-zinc-300">Readable scopes</legend>
            {[
              { ...own, label: "This agent (private)" },
              ...(org ? [{ scope: "organization" as const, id: org.id, label: org.name + " (organization)" }] : []),
              ...workflows.map((workflow) => ({
                scope: "workflow" as const,
                id: workflow.id,
                label: workflow.name,
              })),
            ].map((namespace) => (
              <label
                key={`${namespace.scope}:${namespace.id}`}
                className="flex min-h-7 cursor-pointer items-center gap-2 text-sm text-zinc-200"
              >
                <input
                  type="checkbox"
                  checked={readable.some(
                    (item) => item.scope === namespace.scope && item.id === namespace.id,
                  )}
                  onChange={(event) =>
                    updateLongTerm({
                      readableNamespaces: event.target.checked
                        ? [...readable, { scope: namespace.scope, id: namespace.id }]
                        : readable.filter(
                            (item) => item.scope !== namespace.scope || item.id !== namespace.id,
                          ),
                    })
                  }
                  className="h-4 w-4 rounded accent-indigo-500"
                />
                <span>{namespace.label}</span>
              </label>
            ))}
            {readable
              .filter(
                (item) =>
                  !(item.scope === "agent" && item.id === agentId) &&
                  !(item.scope === "organization" && item.id === org?.id) &&
                  !workflows.some(
                    (workflow) => item.scope === "workflow" && workflow.id === item.id,
                  ),
              )
              .map((item) => (
                <p
                  key={`${item.scope}:${item.id}`}
                  className="break-all font-mono text-xs text-zinc-400"
                >
                  Configured scope: {item.scope}/{item.id}
                </p>
              ))}
          </fieldset>

          <div className="grid gap-4 md:grid-cols-2">
            <Field label="Maximum retrieved memories">
              <input
                type="number"
                min={1}
                max={50}
                step={1}
                className={fieldClass}
                value={longTerm.retrieval?.maxMemories ?? 5}
                onChange={(event) =>
                  setRetrieval({ maxMemories: Number(event.target.value) })
                }
              />
            </Field>
            <Field label="Long-term context budget">
              <input
                type="number"
                min={64}
                max={8192}
                step={1}
                className={fieldClass}
                value={longTerm.retrieval?.maxTokens ?? 2048}
                onChange={(event) =>
                  setRetrieval({ maxTokens: Number(event.target.value) })
                }
              />
            </Field>
            <Field label="Minimum relevance score">
              <input
                type="number"
                min={0}
                max={1}
                step={0.05}
                className={fieldClass}
                value={longTerm.retrieval?.minScore ?? 0}
                onChange={(event) => setRetrieval({ minScore: Number(event.target.value) })}
              />
            </Field>
            <Field label="Memory write timing">
              <select
                className={fieldClass}
                value={longTerm.writeMode ?? "background"}
                onChange={(event) =>
                  updateLongTerm({
                    writeMode: event.target.value as LongTermMemoryConfig["writeMode"],
                  })
                }
              >
                <option value="background">After execution</option>
                <option value="hot_path">Before execution completes</option>
              </select>
            </Field>
          </div>

          <label className="flex min-h-7 cursor-pointer items-center gap-2 text-sm text-zinc-200">
            <input
              type="checkbox"
              checked={longTerm.required ?? false}
              onChange={(event) => updateLongTerm({ required: event.target.checked })}
              className="h-4 w-4 rounded accent-indigo-500"
            />
            <span>Require memory availability (fail execution if unavailable)</span>
          </label>
        </fieldset>
      </fieldset>
    </Section>
  );
}

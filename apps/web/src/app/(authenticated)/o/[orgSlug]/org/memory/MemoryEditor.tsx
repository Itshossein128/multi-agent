"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Memory, MemoryKind, MemoryNamespace } from "@multi-agent/types";
import { memoryService, type MemoryFields } from "@/services/memoryService";
import { Field, fieldClass } from "@/components/agents/AgentFields";
import { Button } from "@/components/ui/button";

export function MemoryEditor({ orgSlug, namespace, targetName, memory, initialKind, onClose, onSaved }: {
  orgSlug: string;
  namespace: MemoryNamespace;
  targetName: string;
  memory?: Memory;
  initialKind: MemoryKind;
  onClose: () => void;
  onSaved: (item: Memory, duplicate: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [kind, setKind] = useState(memory?.kind ?? initialKind);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const data = new FormData(event.currentTarget);
    const text = (name: string) => String(data.get(name) ?? "").trim();
    const content = text("content");
    if (!content) return setError("Enter a memory before saving.");
    const fields: MemoryFields = { content };
    for (const name of ["subject", "situation", "action", "result", "lesson", "title", "trigger", "procedure"] as const) {
      if (data.has(name) && (text(name) || memory?.[name])) fields[name] = text(name);
    }
    if (text("success")) fields.success = text("success") === "yes";
    setSaving(true);
    setError("");
    try {
      if (memory) {
        const updated = await memoryService.updateMemory({ orgSlug }, memory, fields);
        onSaved(updated, false);
      } else {
        const result = await memoryService.createMemory({ orgSlug }, namespace, kind, fields);
        onSaved(result.memory, result.action === "duplicate");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save this memory.");
      setSaving(false);
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="memory-editor-title"
      onCancel={event => { event.preventDefault(); if (!saving) onClose(); }}
      className="m-auto max-h-[90dvh] w-[min(36rem,94vw)] overflow-y-auto rounded-xl border border-zinc-700 bg-zinc-900 p-5 text-zinc-100 shadow-xl backdrop:bg-black/65">
      <form onSubmit={submit}>
        <h2 className="text-lg font-semibold" id="memory-editor-title">{memory ? "Edit memory" : "Add memory"}</h2>
        <p className="mb-4 break-words text-sm text-zinc-400">{namespace.scope} · {targetName}</p>
        <fieldset disabled={saving} className="space-y-3">
          <Field label="Memory kind">
            <select className={fieldClass} value={kind} disabled={!!memory} onChange={event => setKind(event.target.value as MemoryKind)}>
              <option value="semantic">Semantic · fact</option>
              <option value="episodic">Episodic · experience</option>
              <option value="procedural">Procedural · instructions</option>
            </select>
          </Field>
          <Field label="Memory content">
            <textarea name="content" className={fieldClass} dir="auto" rows={4} required maxLength={16000}
              defaultValue={memory?.content} placeholder="What should an agent recall? Leave out credentials and sensitive data." />
          </Field>
          {kind === "semantic" && <Field label="Subject">
            <input name="subject" dir="auto" className={fieldClass} defaultValue={memory?.subject} />
          </Field>}
          {kind === "episodic" && <>
            <div className="grid gap-3 sm:grid-cols-2">
              {(["situation", "action", "result", "lesson"] as const).map(name => (
                <Field key={name} label={name[0].toUpperCase() + name.slice(1)}>
                  <input name={name} dir="auto" className={fieldClass} defaultValue={memory?.[name]} />
                </Field>
              ))}
            </div>
            <Field label="Outcome">
              <select name="success" className={fieldClass} defaultValue={memory?.success === undefined ? "" : memory.success ? "yes" : "no"}>
                {memory?.success === undefined && <option value="">Unspecified</option>}
                <option value="yes">Succeeded</option>
                <option value="no">Failed</option>
              </select>
            </Field>
          </>}
          {kind === "procedural" && <>
            <Field label="Title"><input className={fieldClass} dir="auto" name="title" defaultValue={memory?.title} /></Field>
            <Field label="When to apply"><input className={fieldClass} dir="auto" name="trigger" defaultValue={memory?.trigger} /></Field>
            <Field label="Steps"><textarea className={fieldClass} dir="auto" name="procedure" rows={3} defaultValue={memory?.procedure} /></Field>
          </>}
          {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit">{saving ? "Saving…" : "Save memory"}</Button>
          </div>
        </fieldset>
      </form>
    </dialog>
  );
}

"use client";

import { useRef, useState } from "react";
import type { JsonSchema } from "@multi-agent/types";
import { buildRunInput, readFields } from "@/lib/workflow/inputFields";
import { inputClass } from "./properties/fields";

export function RunInputFields({ schema, initial, onApply }: {
  schema: JsonSchema;
  initial: Record<string, unknown>;
  onApply: (value: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState("");
  const fields = readFields(schema);
  if (!fields?.length) return null;
  return <>
    <button type="button" className="shrink-0 rounded-lg border border-zinc-700 px-2 py-1.5 text-xs text-indigo-200"
      onClick={() => { setError(""); dialog.current?.showModal(); }}>
      Fill fields
    </button>
    <dialog ref={dialog} aria-label="Run input fields"
      className="m-auto w-96 rounded-xl border border-zinc-700 bg-zinc-950 p-5 text-zinc-100 backdrop:bg-black/60">
      <form className="space-y-4" onSubmit={event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const values = Object.fromEntries(fields.map((field, i) => [field.name, String(data.get(String(i)) ?? "")]));
        try {
          const result = buildRunInput(schema, values);
          const extras = Object.entries(initial).filter(([name]) => !fields.some(field => field.name === name));
          onApply(JSON.stringify({ ...Object.fromEntries(extras), ...result }));
          dialog.current?.close();
        } catch (err) {
          setError((err as Error).message);
        }
      }}>
        <h2 className="font-semibold">Run input fields</h2>
        {fields.map((field, i) => {
          const value = Object.hasOwn(initial, field.name) ? String(initial[field.name]) : "";
          return <label key={field.name} className="block space-y-1 break-all text-sm">
            <span>{field.name} · {field.type}{field.required ? " *" : ""}</span>
            {field.type === "boolean" ? (
              <select className={inputClass} name={String(i)} defaultValue={value} required={field.required}>
                <option value="">Choose…</option><option>true</option><option>false</option>
              </select>
            ) : <input className={inputClass} name={String(i)} defaultValue={value} required={field.required}
              type={field.type === "string" ? "text" : "number"} step={field.type === "integer" ? 1 : "any"} />}
          </label>;
        })}
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        <div className="flex justify-end gap-3 text-sm">
          <button type="button" onClick={() => { dialog.current?.close(); dialog.current?.querySelector("form")?.reset(); }}>Cancel</button>
          <button type="submit" className="rounded-lg bg-indigo-600 px-3 py-2">Use values</button>
        </div>
      </form>
    </dialog>
  </>;
}

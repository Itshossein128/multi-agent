"use client";

import { useState } from "react";
import type { JsonSchema } from "@multi-agent/types";
import { fieldTypes, readFields, writeFields, type FieldType } from "@/lib/workflow/inputFields";
import { Field, inputClass, JsonField } from "./fields";

export function SchemaEditor({ label, value, onChange }: {
  label: string;
  value: JsonSchema;
  onChange: (schema: JsonSchema) => void;
}) {
  const [advanced, setAdvanced] = useState(false);
  const [name, setName] = useState("");
  const [type, setType] = useState<FieldType>("string");
  const fields = readFields(value);
  const duplicate = fields?.some(f => f.name === name.trim());
  return <Field label={label}>
    <div className="space-y-2 text-xs text-zinc-300">
      {advanced || !fields ? <JsonField label="Advanced JSON" value={value} onChange={onChange} /> : <>
        {fields.map((field, index) => <div key={field.name} className="rounded border border-zinc-800 p-2">
          <div className="flex items-center justify-between gap-2">
            <span className="break-all">{field.name} · {field.type}</span>
            <button type="button" className="text-red-300" aria-label={`Remove ${field.name}`}
              onClick={() => onChange(writeFields(value, fields.filter(f => f !== field)))}>Remove</button>
          </div>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={field.required} onChange={() => onChange(writeFields(value,
              fields.map((f, i) => i === index ? { ...f, required: !f.required } : f)))} />
            Required
          </label>
        </div>)}
        <input aria-label={label + " field name"} placeholder="Field name" className={inputClass}
          value={name} onChange={e => setName(e.target.value)} />
        {duplicate && <p role="alert">This field already exists.</p>}
        <div className="flex gap-2">
          <select aria-label={label + " field type"} className={inputClass} value={type} onChange={e => setType(e.target.value as FieldType)}>
            {fieldTypes.map(t => <option key={t}>{t}</option>)}
          </select>
          <button type="button" className="shrink-0 text-indigo-300 disabled:text-zinc-500"
            disabled={!name.trim() || duplicate} onClick={() => {
              onChange(writeFields(value, [...fields, { name: name.trim(), type, required: true }]));
              setName("");
            }}>Add field</button>
        </div>
        {!!Object.keys(value).length && <button type="button" onClick={() => onChange({})}>Clear schema</button>}
      </>}
      {fields && <button type="button" className="block text-indigo-300" onClick={() => setAdvanced(!advanced)}>
        {advanced ? "Use fields" : "Advanced JSON"}
      </button>}
    </div>
  </Field>;
}

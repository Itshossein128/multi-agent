"use client";

import React from "react";
import { WorkflowEditor } from "@/components/workflow/WorkflowEditor";

export default function OrgPage() {
  return (
    <div className="studio-editor flex h-[calc(100dvh-4rem-1px)] min-h-0 flex-none flex-col overflow-hidden bg-zinc-950 text-zinc-100">
      <WorkflowEditor />
    </div>
  );
}

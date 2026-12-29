/** @jest-environment jsdom */
import React from "react";
import { renderUi } from "./renderUi";
import { DocumentationRunContext } from "../apps/web/src/components/runs/DocumentationRunContext";

test("explains an old rejected run with actionable feedback and destination paths", async () => {
  const view = await renderUi(<DocumentationRunContext input={{ scope: "base-command-center" }}
    workflowUrl="/o/pga/org?workflowId=wf-pga-modules-topic" output={{ receipts: [{
      topic: "base-command-center", delivered: false, review: ["Correct loading precedence"],
      issues: [], pages: [["base-command-center", "skipped_review"]],
    }] }} />);
  try {
    expect(view.container.textContent).toContain("base-command-center");
    expect(view.container.textContent).toContain("Correct loading precedence");
    expect(view.container.textContent).toContain("content/docs/base-command-center/index.mdx");
    expect(view.container.textContent).toContain("پیش‌نویس ذخیره نشده");
    expect(view.container.querySelector("a")?.getAttribute("href")).toContain("wf-pga-modules-topic");
  } finally { await view.unmount(); }
});

test("shows the private repair artifact without rendering draft content", async () => {
  const view = await renderUi(<DocumentationRunContext workflowUrl="/workflow" output={{ receipts: [{
    topic: "dashboard", delivered: false, repair: { draftPath: "E:/private/run-draft.json", description: "Dashboard" },
  }] }} />);
  try { expect(view.container.textContent).toContain("E:/private/run-draft.json"); }
  finally { await view.unmount(); }
});

test("provider failure is visible independently of review feedback", async () => {
  const view = await renderUi(<DocumentationRunContext workflowUrl="/workflow" output={{ receipts: [{
    topic: "dashboard", status: "failed", error: "Usage limit reached", delivered: false,
  }] }} />);
  try {
    expect(view.container.textContent).toContain("خطای اجرای سرویس");
    expect(view.container.querySelector('[role="alert"]')?.textContent).toBe("Usage limit reached");
    expect(view.container.textContent).not.toContain("در این اجرای قدیمی");
  } finally { await view.unmount(); }
});


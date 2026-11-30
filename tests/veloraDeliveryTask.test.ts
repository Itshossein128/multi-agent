import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { validateWorkflow } from "../apps/server/src/compiler/validation";
import { buildAgenticVeloraPackage } from "../src/studio/seeds/agenticVeloraOrgSeed";
import { DELIVERY_TASK_NODES, executeVeloraDeliveryTask } from "../src/tools/veloraDeliveryTask";

test("selects a single task from canonical plan order and verifies its own evidence", () => {
  const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "velora-plan-test-"));
  try {
    const planFile = path.join(projectRoot, "apps/web/src/app/data/delivery-plan.ts");
    fs.mkdirSync(path.dirname(planFile), { recursive: true });
    const phases = [
      { id: "R.0", title: "Setup", tasks: [{ id: "R.0.01", title: "Ready", status: "implemented" }] },
      { id: "A.7", title: "Import", tasks: [{ id: "A.7.01", title: "Import files", status: "remaining" }] },
      { id: "A.1", title: "Reports", tasks: [{ id: "A.1.01", title: "Daily report", status: "remaining" }] },
    ];
    const writePlan = () => fs.writeFileSync(planFile, `export const deliveryPlan: { phases: unknown[] } = ${JSON.stringify({ phases })};`);
    writePlan();
    const select = (input = {}) => executeVeloraDeliveryTask({ projectRoot, action: "select" }, input);
    expect(select()).toMatchObject({ taskId: "A.7.01" });
    expect(select({ input: "A.1" })).toMatchObject({ taskId: "A.1.01" });
    expect(select({ taskId: "R.0.01" })).toMatchObject({ selectionStatus: "no_work", reason: "already_implemented" });
    expect(() => select({ phaseId: "A.7", taskId: "A.1.01" })).toThrow("Unknown delivery task");
    const nodeResults = {
      [DELIVERY_TASK_NODES.select]: select({ taskId: "A.1.01" }),
      [DELIVERY_TASK_NODES.qa]: { taskId: "A.7.01", qaStatus: "qa_passed", evidencePath: "evidence.txt" },
      [DELIVERY_TASK_NODES.disposition]: { taskId: "A.1.01", status: "completed" },
    };
    const verify = (action: string) => executeVeloraDeliveryTask({ projectRoot, action }, { nodeResults });
    fs.writeFileSync(path.join(projectRoot, "evidence.txt"), "Verified report");
    expect(() => verify("verify_qa")).toThrow("QA has not passed");
    nodeResults[DELIVERY_TASK_NODES.qa].taskId = "A.1.01";
    expect(verify("verify_qa")).toMatchObject({ evidencePath: "evidence.txt" });
    expect(() => verify("verify_completion")).toThrow("implemented row");
    Object.assign(phases[2].tasks[0], { status: "implemented", note: "Verified in evidence.txt" });
    writePlan();
    expect(verify("verify_completion")).toMatchObject({ taskId: "A.1.01", phaseComplete: true, nextTask: "A.7.01" });
  } finally {
    fs.rmSync(projectRoot, { recursive: true, force: true });
  }
});

test("the seeded master has validated selection and verification nodes", () => {
  const pkg = buildAgenticVeloraPackage();
  const master = pkg.workflows.find(workflow => workflow.id === "wf-agentic-velora-master")!;
  expect(validateWorkflow(master, pkg.agents, undefined, pkg.tools).filter(issue => issue.level === "error")).toEqual([]);
  expect(master.edges).toEqual(expect.arrayContaining([
    expect.objectContaining({ source: "node-verify-delivery-qa", target: DELIVERY_TASK_NODES.disposition }),
    expect.objectContaining({ source: "node-verify-delivery-completion", target: "node-output" }),
  ]));
});

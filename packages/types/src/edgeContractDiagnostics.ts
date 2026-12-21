import {
  resolveBranchRoute,
  type BranchRouteConfig,
} from "./branching";
import {
  MAX_CONTRACT_DIAGNOSTICS,
  type JsonSchema,
} from "./nodeContract";
import {
  findUnsupportedSchemaKeywords,
  isUsableSchema,
} from "./schemaValidation";
import type {
  ConditionNodeConfig,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowNode,
} from "./index";

export const EDGE_CONTRACT_ISSUE_CODES = {
  ROOT_TYPE_MISMATCH: "EDGE_CONTRACT_ROOT_TYPE_MISMATCH",
  MISSING_REQUIRED_FIELD: "EDGE_CONTRACT_MISSING_REQUIRED_FIELD",
  PROPERTY_TYPE_MISMATCH: "EDGE_CONTRACT_PROPERTY_TYPE_MISMATCH",
  ENUM_MISMATCH: "EDGE_CONTRACT_ENUM_MISMATCH",
  CONDITION_NON_OBJECT_SOURCE: "CONDITION_CONTRACT_NON_OBJECT_SOURCE",
  CONDITION_MISSING_FIELD: "CONDITION_CONTRACT_MISSING_FIELD",
  CONDITION_UNMAPPED_ENUM_VALUE: "CONDITION_CONTRACT_UNMAPPED_ENUM_VALUE",
  CONDITION_NO_REACHABLE_BRANCH: "CONDITION_CONTRACT_NO_REACHABLE_BRANCH",

  PARTIAL_COVERAGE: "EDGE_CONTRACT_PARTIAL_COVERAGE",
  OPEN_OBJECT_UNVERIFIED: "EDGE_CONTRACT_OPEN_OBJECT_UNVERIFIED",
  ENUM_SUPERSET: "EDGE_CONTRACT_ENUM_SUPERSET",
  TYPE_NARROWING: "EDGE_CONTRACT_TYPE_NARROWING",
  CONDITION_OPEN_FIELD_UNVERIFIED: "CONDITION_CONTRACT_OPEN_FIELD_UNVERIFIED",
  CONDITION_UNREACHABLE_BRANCH: "CONDITION_CONTRACT_UNREACHABLE_BRANCH",
  CONDITION_ENUM_FALLBACK_USED: "CONDITION_CONTRACT_ENUM_FALLBACK_USED",
} as const;

export type EdgeContractIssueCode =
  (typeof EDGE_CONTRACT_ISSUE_CODES)[keyof typeof EDGE_CONTRACT_ISSUE_CODES];

export type EdgeContractStatus = "none" | "compatible" | "warning" | "incompatible";

export interface EdgeContractFinding {
  code: EdgeContractIssueCode;
  severity: "error" | "warning";
  message: string;
  path?: string;
  sourceKind: "edge_schema" | "condition_last_value" | "condition_input";
  sourceNodeId: string;
  targetNodeId: string;
  edgeId: string;
}

export interface EdgeContractDiagnostic {
  edgeId: string;
  sourceNodeId: string;
  targetNodeId: string;
  contractSourceNodeId: string;
  status: EdgeContractStatus;
  summary: string;
  upstreamHasSchema: boolean;
  downstreamHasSchema: boolean;
  findings: EdgeContractFinding[];
}

export interface WorkflowEdgeContractReport {
  byEdgeId: Record<string, EdgeContractDiagnostic>;
  issues: EdgeContractFinding[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function decodePointerPart(part: string): string {
  return part.replace(/~1/g, "/").replace(/~0/g, "~");
}

function resolveRef(root: JsonSchema, ref: unknown): JsonSchema | undefined {
  if (typeof ref !== "string" || !ref.startsWith("#/") || ref.length > 512) return undefined;
  let current: unknown = root;
  for (const part of ref.slice(2).split("/")) {
    if (!isPlainObject(current)) return undefined;
    current = current[decodePointerPart(part)];
  }
  return isPlainObject(current) ? current : undefined;
}

function resolveEffectiveSchema(
  schema: JsonSchema,
  root: JsonSchema,
  depth = 0,
): JsonSchema {
  if (depth > 12) return schema;
  let current: JsonSchema = schema;
  if (typeof current.$ref === "string") {
    const target = resolveRef(root, current.$ref);
    if (target) {
      const { $ref: _ignored, ...rest } = current;
      current = { ...resolveEffectiveSchema(target, root, depth + 1), ...rest };
    }
  }
  if (Array.isArray(current.allOf) && current.allOf.length > 0) {
    const mergedProps: Record<string, unknown> = isPlainObject(current.properties)
      ? { ...current.properties }
      : {};
    const mergedRequired = new Set<string>(
      Array.isArray(current.required)
        ? current.required.filter((k): k is string => typeof k === "string")
        : [],
    );
    let type = current.type;
    let additionalProperties = current.additionalProperties;
    let enumVals = current.enum;
    let constVal = "const" in current ? current.const : undefined;
    let hasConst = "const" in current;

    for (const part of current.allOf) {
      if (!isPlainObject(part)) continue;
      const resolved = resolveEffectiveSchema(part, root, depth + 1);
      if (type === undefined && resolved.type !== undefined) type = resolved.type;
      if (additionalProperties === undefined && resolved.additionalProperties !== undefined) {
        additionalProperties = resolved.additionalProperties;
      }
      if (enumVals === undefined && Array.isArray(resolved.enum)) enumVals = resolved.enum;
      if (!hasConst && "const" in resolved) {
        constVal = resolved.const;
        hasConst = true;
      }
      if (isPlainObject(resolved.properties)) {
        for (const [k, v] of Object.entries(resolved.properties)) {
          mergedProps[k] = v;
        }
      }
      if (Array.isArray(resolved.required)) {
        for (const req of resolved.required) {
          if (typeof req === "string") mergedRequired.add(req);
        }
      }
    }

    return {
      ...current,
      ...(type !== undefined ? { type } : {}),
      ...(Object.keys(mergedProps).length > 0 ? { properties: mergedProps } : {}),
      ...(mergedRequired.size > 0 ? { required: [...mergedRequired] } : {}),
      ...(additionalProperties !== undefined ? { additionalProperties } : {}),
      ...(enumVals !== undefined ? { enum: enumVals } : {}),
      ...(hasConst ? { const: constVal } : {}),
    };
  }
  return current;
}

function inferLiteralType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function extractTypes(schema: JsonSchema): string[] | null {
  if (typeof schema.type === "string" && schema.type.trim()) {
    return [schema.type.trim()];
  }
  if (Array.isArray(schema.type) && schema.type.length > 0) {
    return schema.type.map((t) => String(t).trim()).filter(Boolean);
  }
  if ("const" in schema) {
    return [inferLiteralType(schema.const)];
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return [...new Set(schema.enum.map(inferLiteralType))];
  }
  return null;
}

function singleTypeSatisfies(upstream: string, downstream: string): "exact" | "narrowing" | "none" {
  if (upstream === downstream) return "exact";
  if (upstream === "integer" && downstream === "number") return "exact";
  if (upstream === "number" && downstream === "integer") return "narrowing";
  return "none";
}

function compareTypeSets(
  upTypes: string[] | null,
  downTypes: string[] | null,
): "exact" | "narrowing" | "open" | "mismatch" {
  if (!upTypes && !downTypes) return "open";
  if (!upTypes || !downTypes) return "open";

  let allSatisfied = true;
  let anySatisfied = false;
  let sawNarrowing = false;

  for (const up of upTypes) {
    let bestForUp: "exact" | "narrowing" | "none" = "none";
    for (const down of downTypes) {
      const rel = singleTypeSatisfies(up, down);
      if (rel === "exact") {
        bestForUp = "exact";
        break;
      }
      if (rel === "narrowing") {
        bestForUp = "narrowing";
      }
    }
    if (bestForUp === "none") {
      allSatisfied = false;
    } else {
      anySatisfied = true;
      if (bestForUp === "narrowing") sawNarrowing = true;
    }
  }

  if (!anySatisfied) return "mismatch";
  if (!allSatisfied || sawNarrowing) return "narrowing";
  return "exact";
}

function extractEnumValues(schema: JsonSchema): unknown[] | null {
  if ("const" in schema) return [schema.const];
  if (Array.isArray(schema.enum)) return schema.enum;
  return null;
}

function valueSignature(value: unknown): string {
  try {
    return typeof value === "object" && value !== null ? JSON.stringify(value) : `${typeof value}:${String(value)}`;
  } catch {
    return String(value);
  }
}

function formatEnumOption(value: unknown): string {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  return value === null ? "null" : typeof value;
}

interface CompareContext {
  findings: EdgeContractFinding[];
  edgeId: string;
  sourceNodeId: string;
  targetNodeId: string;
}

function pushFinding(
  ctx: CompareContext,
  finding: Omit<EdgeContractFinding, "edgeId" | "sourceNodeId" | "targetNodeId">,
): void {
  if (ctx.findings.length >= MAX_CONTRACT_DIAGNOSTICS) return;
  ctx.findings.push({
    ...finding,
    edgeId: ctx.edgeId,
    sourceNodeId: ctx.sourceNodeId,
    targetNodeId: ctx.targetNodeId,
  });
}

function compareSchemas(
  upRaw: JsonSchema,
  downRaw: JsonSchema,
  upRoot: JsonSchema,
  downRoot: JsonSchema,
  path: string,
  depth: number,
  ctx: CompareContext,
): void {
  if (depth > 10 || ctx.findings.length >= MAX_CONTRACT_DIAGNOSTICS) return;

  const upstream = resolveEffectiveSchema(upRaw, upRoot);
  const downstream = resolveEffectiveSchema(downRaw, downRoot);

  const upTypes = extractTypes(upstream);
  const downTypes = extractTypes(downstream);
  const typeRel = compareTypeSets(upTypes, downTypes);

  if (typeRel === "mismatch") {
    const isRoot = path === "$";
    pushFinding(ctx, {
      code: isRoot
        ? EDGE_CONTRACT_ISSUE_CODES.ROOT_TYPE_MISMATCH
        : EDGE_CONTRACT_ISSUE_CODES.PROPERTY_TYPE_MISMATCH,
      severity: "error",
      path,
      sourceKind: "edge_schema",
      message: `${isRoot ? "Incompatible root type" : `Type mismatch at ${path}`}: upstream produces ${upTypes?.join(" | ") ?? "unknown"}, downstream requires ${downTypes?.join(" | ") ?? "unknown"}.`,
    });
    return;
  }

  if (typeRel === "narrowing") {
    pushFinding(ctx, {
      code: EDGE_CONTRACT_ISSUE_CODES.TYPE_NARROWING,
      severity: "warning",
      path,
      sourceKind: "edge_schema",
      message: `Type narrowing at ${path}: upstream produces ${upTypes?.join(" | ") ?? "unknown"} while downstream expects ${downTypes?.join(" | ") ?? "unknown"}.`,
    });
  } else if (typeRel === "open" && (upTypes || downTypes)) {
    pushFinding(ctx, {
      code: EDGE_CONTRACT_ISSUE_CODES.OPEN_OBJECT_UNVERIFIED,
      severity: "warning",
      path,
      sourceKind: "edge_schema",
      message: `Partial type constraint at ${path}: one side does not declare an explicit type.`,
    });
  }

  // Enum / const compatibility
  const upEnum = extractEnumValues(upstream);
  const downEnum = extractEnumValues(downstream);
  if (downEnum !== null) {
    if (upEnum === null) {
      pushFinding(ctx, {
        code: EDGE_CONTRACT_ISSUE_CODES.OPEN_OBJECT_UNVERIFIED,
        severity: "warning",
        path,
        sourceKind: "edge_schema",
        message: `Unconstrained upstream value at ${path} may fall outside downstream allowed values (${downEnum.slice(0, 5).map(formatEnumOption).join(", ")}).`,
      });
    } else {
      const downSet = new Set(downEnum.map(valueSignature));
      const matched = upEnum.filter((v) => downSet.has(valueSignature(v)));
      const extra = upEnum.filter((v) => !downSet.has(valueSignature(v)));
      if (matched.length === 0) {
        pushFinding(ctx, {
          code: EDGE_CONTRACT_ISSUE_CODES.ENUM_MISMATCH,
          severity: "error",
          path,
          sourceKind: "edge_schema",
          message: `Incompatible allowed values at ${path}: upstream options (${upEnum.slice(0, 5).map(formatEnumOption).join(", ")}) do not intersect downstream options (${downEnum.slice(0, 5).map(formatEnumOption).join(", ")}).`,
        });
      } else if (extra.length > 0) {
        pushFinding(ctx, {
          code: EDGE_CONTRACT_ISSUE_CODES.ENUM_SUPERSET,
          severity: "warning",
          path,
          sourceKind: "edge_schema",
          message: `Upstream at ${path} allows additional values (${extra.slice(0, 4).map(formatEnumOption).join(", ")}) not accepted downstream.`,
        });
      }
    }
  }

  // Object property & required compatibility
  const upIsObject = !upTypes || upTypes.includes("object");
  const downIsObject = !downTypes || downTypes.includes("object");
  if (upIsObject && downIsObject) {
    const upProps = isPlainObject(upstream.properties) ? upstream.properties : undefined;
    const downProps = isPlainObject(downstream.properties) ? downstream.properties : undefined;
    const upRequired = new Set(
      Array.isArray(upstream.required)
        ? upstream.required.filter((k): k is string => typeof k === "string")
        : [],
    );
    const downRequired = Array.isArray(downstream.required)
      ? downstream.required.filter((k): k is string => typeof k === "string")
      : [];
    const upClosed = upstream.additionalProperties === false;

    for (const reqKey of downRequired) {
      const fieldPath = `${path}.${reqKey}`;
      if (upProps && Object.prototype.hasOwnProperty.call(upProps, reqKey)) {
        if (!upRequired.has(reqKey)) {
          pushFinding(ctx, {
            code: EDGE_CONTRACT_ISSUE_CODES.OPEN_OBJECT_UNVERIFIED,
            severity: "warning",
            path: fieldPath,
            sourceKind: "edge_schema",
            message: `Optional upstream property "${reqKey}" at ${fieldPath} is required by downstream.`,
          });
        }
      } else if (upClosed) {
        pushFinding(ctx, {
          code: EDGE_CONTRACT_ISSUE_CODES.MISSING_REQUIRED_FIELD,
          severity: "error",
          path: fieldPath,
          sourceKind: "edge_schema",
          message: `Required property "${reqKey}" at ${fieldPath} is missing from closed upstream output schema.`,
        });
      } else {
        pushFinding(ctx, {
          code: EDGE_CONTRACT_ISSUE_CODES.OPEN_OBJECT_UNVERIFIED,
          severity: "warning",
          path: fieldPath,
          sourceKind: "edge_schema",
          message: `Required property "${reqKey}" at ${fieldPath} is not explicitly declared in open upstream output schema.`,
        });
      }
    }

    if (upProps && downProps) {
      for (const [key, downChild] of Object.entries(downProps)) {
        if (!Object.prototype.hasOwnProperty.call(upProps, key)) continue;
        const upChild = upProps[key];
        if (!isPlainObject(upChild) || !isPlainObject(downChild)) continue;
        compareSchemas(upChild, downChild, upRoot, downRoot, `${path}.${key}`, depth + 1, ctx);
      }
    }
  }

  // Array items compatibility
  const upIsArray = upTypes?.includes("array") ?? false;
  const downIsArray = downTypes?.includes("array") ?? false;
  if (upIsArray && downIsArray && isPlainObject(upstream.items) && isPlainObject(downstream.items)) {
    compareSchemas(
      upstream.items,
      downstream.items,
      upRoot,
      downRoot,
      `${path}[]`,
      depth + 1,
      ctx,
    );
  }
}

function getNodeProducerSchema(node: WorkflowNode): JsonSchema | undefined {
  if (node.type === "input") {
    return node.contract?.outputSchema ?? node.contract?.inputSchema;
  }
  return node.contract?.outputSchema;
}

function isSchemaValidAndUsable(schema: unknown): schema is JsonSchema {
  return isPlainObject(schema) && isUsableSchema(schema) && findUnsupportedSchemaKeywords(schema).length === 0;
}

function resolveFieldSchema(
  rootSchema: JsonSchema,
  valueField: string,
): { found: boolean; closedParent: boolean; fieldSchema?: JsonSchema; parentTypes: string[] | null } {
  const segments = valueField.split(".").filter(Boolean);
  let current = resolveEffectiveSchema(rootSchema, rootSchema);

  for (let i = 0; i < segments.length; i++) {
    const key = segments[i]!;
    const currentTypes = extractTypes(current);
    if (currentTypes && !currentTypes.includes("object")) {
      return { found: false, closedParent: true, parentTypes: currentTypes };
    }
    const props = isPlainObject(current.properties) ? current.properties : undefined;
    const closed = current.additionalProperties === false;
    if (!props || !Object.prototype.hasOwnProperty.call(props, key)) {
      return { found: false, closedParent: closed, parentTypes: currentTypes };
    }
    const next = props[key];
    if (!isPlainObject(next)) {
      return { found: true, closedParent: closed, parentTypes: currentTypes };
    }
    const resolvedNext = resolveEffectiveSchema(next, rootSchema);
    if (i === segments.length - 1) {
      return { found: true, closedParent: closed, fieldSchema: resolvedNext, parentTypes: currentTypes };
    }
    current = resolvedNext;
  }
  return { found: false, closedParent: false, parentTypes: extractTypes(current) };
}

function checkConditionRouting(
  edge: WorkflowEdge,
  conditionNode: WorkflowNode,
  producerNode: WorkflowNode,
  producerSchema: JsonSchema,
  sourceKind: "condition_last_value" | "condition_input",
  ctx: CompareContext,
): void {
  const config = conditionNode.config as ConditionNodeConfig;
  const valueField = typeof config.valueField === "string" ? config.valueField.trim() : "";
  if (!valueField) return;

  const sourceLabel = sourceKind === "condition_input" ? "Workflow Input contract" : "Upstream output contract";
  const resolvedRoot = resolveEffectiveSchema(producerSchema, producerSchema);
  const rootTypes = extractTypes(resolvedRoot);
  if (rootTypes && !rootTypes.includes("object")) {
    pushFinding(ctx, {
      code: EDGE_CONTRACT_ISSUE_CODES.CONDITION_NON_OBJECT_SOURCE,
      severity: "error",
      path: "$",
      sourceKind,
      message: `${sourceLabel} has type ${rootTypes.join(" | ")}, so Condition field "${valueField}" cannot be read.`,
    });
    return;
  }

  const lookup = resolveFieldSchema(producerSchema, valueField);
  const fieldPath = `$.${valueField}`;

  if (!lookup.found) {
    if (lookup.parentTypes && !lookup.parentTypes.includes("object")) {
      pushFinding(ctx, {
        code: EDGE_CONTRACT_ISSUE_CODES.CONDITION_NON_OBJECT_SOURCE,
        severity: "error",
        path: fieldPath,
        sourceKind,
        message: `${sourceLabel} cannot resolve Condition field "${valueField}" because parent value is ${lookup.parentTypes.join(" | ")}.`,
      });
    } else if (lookup.closedParent) {
      pushFinding(ctx, {
        code: EDGE_CONTRACT_ISSUE_CODES.CONDITION_MISSING_FIELD,
        severity: "error",
        path: fieldPath,
        sourceKind,
        message: `Condition routing field "${valueField}" is missing from closed ${sourceKind === "condition_input" ? "Input" : "upstream output"} schema.`,
      });
    } else {
      pushFinding(ctx, {
        code: EDGE_CONTRACT_ISSUE_CODES.CONDITION_OPEN_FIELD_UNVERIFIED,
        severity: "warning",
        path: fieldPath,
        sourceKind,
        message: `Condition routing field "${valueField}" is not declared in open ${sourceKind === "condition_input" ? "Input" : "upstream output"} schema.`,
      });
    }
    return;
  }

  if (!lookup.fieldSchema) return;

  const branches = Array.isArray(config.branches) ? config.branches : [];
  if (branches.length === 0) return;

  const enumValues = extractEnumValues(lookup.fieldSchema);
  if (enumValues === null) {
    const fieldTypes = extractTypes(lookup.fieldSchema);
    if (fieldTypes && !fieldTypes.includes("string") && !fieldTypes.includes("number") && !fieldTypes.includes("integer") && !fieldTypes.includes("boolean")) {
      pushFinding(ctx, {
        code: EDGE_CONTRACT_ISSUE_CODES.CONDITION_OPEN_FIELD_UNVERIFIED,
        severity: "warning",
        path: fieldPath,
        sourceKind,
        message: `Condition field "${valueField}" has type ${fieldTypes.join(" | ")}; branch alignment cannot be statically verified.`,
      });
    }
    return;
  }

  const routeConfig: BranchRouteConfig = {
    branches: branches.map((b) => ({ key: b.key })),
    unknownRoute: config.unknownRoute,
    errorRoute: config.errorRoute,
  };

  const fallbackKeys = new Set(
    [config.unknownRoute, config.errorRoute].filter(
      (k): k is string => typeof k === "string" && k.trim().length > 0,
    ),
  );
  const primaryBranches = branches
    .map((b) => b.key)
    .filter((k) => typeof k === "string" && k.trim().length > 0 && !fallbackKeys.has(k));

  const matchedPrimaryBranches = new Set<string>();
  const unmappedNoFallback: unknown[] = [];
  const unmappedWithFallback: unknown[] = [];

  for (const candidate of enumValues) {
    const resolution = resolveBranchRoute(routeConfig, candidate);
    if (resolution.status === "routed") {
      if (resolution.viaUnknownRoute || resolution.viaErrorRoute) {
        unmappedWithFallback.push(candidate);
      } else if (resolution.branch) {
        matchedPrimaryBranches.add(resolution.branch);
      }
    } else {
      unmappedNoFallback.push(candidate);
    }
  }

  if (unmappedNoFallback.length > 0) {
    pushFinding(ctx, {
      code: EDGE_CONTRACT_ISSUE_CODES.CONDITION_UNMAPPED_ENUM_VALUE,
      severity: "error",
      path: fieldPath,
      sourceKind,
      message: `${sourceLabel} allows ${unmappedNoFallback.map(formatEnumOption).join(", ")} for "${valueField}", which has no matching branch and no unknownRoute fallback.`,
    });
  }

  if (unmappedWithFallback.length > 0) {
    pushFinding(ctx, {
      code: EDGE_CONTRACT_ISSUE_CODES.CONDITION_ENUM_FALLBACK_USED,
      severity: "warning",
      path: fieldPath,
      sourceKind,
      message: `${sourceLabel} value(s) ${unmappedWithFallback.map(formatEnumOption).join(", ")} for "${valueField}" will route to fallback branch "${config.unknownRoute ?? config.errorRoute}".`,
    });
  }

  const unreachableBranches = primaryBranches.filter((key) => !matchedPrimaryBranches.has(key));
  if (primaryBranches.length > 0 && matchedPrimaryBranches.size === 0 && !config.unknownRoute) {
    pushFinding(ctx, {
      code: EDGE_CONTRACT_ISSUE_CODES.CONDITION_NO_REACHABLE_BRANCH,
      severity: "error",
      path: fieldPath,
      sourceKind,
      message: `No declared branch on Condition node can match ${sourceLabel} values for "${valueField}".`,
    });
  } else {
    for (const deadKey of unreachableBranches) {
      pushFinding(ctx, {
        code: EDGE_CONTRACT_ISSUE_CODES.CONDITION_UNREACHABLE_BRANCH,
        severity: "warning",
        path: fieldPath,
        sourceKind,
        message: `Condition branch "${deadKey}" cannot match any declared value of "${valueField}".`,
      });
    }
  }
}

/**
 * Statically evaluate edge-level contract compatibility and Condition routing
 * alignment across a WorkflowDefinition. Legacy contract-free workflows return
 * status "none" and zero issues.
 */
export function evaluateWorkflowEdgeContracts(
  definition: WorkflowDefinition,
): WorkflowEdgeContractReport {
  const byEdgeId: Record<string, EdgeContractDiagnostic> = {};
  const issues: EdgeContractFinding[] = [];

  if (!definition || !Array.isArray(definition.nodes) || !Array.isArray(definition.edges)) {
    return { byEdgeId, issues };
  }

  const nodesById = new Map(definition.nodes.map((n) => [n.id, n]));
  const inputNodes = definition.nodes.filter((n) => n.type === "input");
  const singleInputNode = inputNodes.length === 1 ? inputNodes[0] : undefined;

  for (const edge of definition.edges) {
    const sourceNode = nodesById.get(edge.source);
    const targetNode = nodesById.get(edge.target);
    if (!sourceNode || !targetNode) continue;

    const rawUpSchema = getNodeProducerSchema(sourceNode);
    const rawDownSchema = targetNode.contract?.inputSchema;
    const upDeclared = rawUpSchema !== undefined;
    const downDeclared = rawDownSchema !== undefined;
    const upUsable = isSchemaValidAndUsable(rawUpSchema);
    const downUsable = isSchemaValidAndUsable(rawDownSchema);

    let contractSourceNodeId = sourceNode.id;
    let conditionProducerUsable = false;
    let conditionSourceKind: "condition_last_value" | "condition_input" | null = null;
    let conditionProducerNode: WorkflowNode | undefined;
    let conditionProducerSchema: JsonSchema | undefined;

    if (targetNode.type === "condition") {
      const condConfig = targetNode.config as ConditionNodeConfig;
      const valueField = typeof condConfig.valueField === "string" ? condConfig.valueField.trim() : "";
      if (valueField) {
        const isLastValue = condConfig.valueSource === "last_value";
        conditionSourceKind = isLastValue ? "condition_last_value" : "condition_input";
        conditionProducerNode = isLastValue ? sourceNode : singleInputNode;
        if (conditionProducerNode) {
          contractSourceNodeId = conditionProducerNode.id;
          const rawCondSchema = getNodeProducerSchema(conditionProducerNode);
          if (isSchemaValidAndUsable(rawCondSchema)) {
            conditionProducerUsable = true;
            conditionProducerSchema = rawCondSchema;
          }
        }
      }
    }

    const ctx: CompareContext = {
      findings: [],
      edgeId: edge.id,
      sourceNodeId: contractSourceNodeId,
      targetNodeId: targetNode.id,
    };

    const upHasInvalidDeclared = upDeclared && !upUsable;
    const downHasInvalidDeclared = downDeclared && !downUsable;

    if (upHasInvalidDeclared || downHasInvalidDeclared) {
      pushFinding(ctx, {
        code: EDGE_CONTRACT_ISSUE_CODES.OPEN_OBJECT_UNVERIFIED,
        severity: "warning",
        sourceKind: "edge_schema",
        message: "Cannot verify edge compatibility because one or both node contracts contain invalid or unsupported schema keywords.",
      });
    } else if (upUsable && downUsable) {
      compareSchemas(rawUpSchema, rawDownSchema, rawUpSchema, rawDownSchema, "$", 0, ctx);
    } else if (upUsable && !downDeclared && !conditionProducerUsable) {
      pushFinding(ctx, {
        code: EDGE_CONTRACT_ISSUE_CODES.PARTIAL_COVERAGE,
        severity: "warning",
        sourceKind: "edge_schema",
        message: "Upstream declares an output contract, but the downstream node has no input contract.",
      });
    } else if (!upDeclared && downUsable) {
      pushFinding(ctx, {
        code: EDGE_CONTRACT_ISSUE_CODES.PARTIAL_COVERAGE,
        severity: "warning",
        sourceKind: "edge_schema",
        message: "Downstream declares an input contract, but the upstream node has no output contract.",
      });
    }

    if (conditionSourceKind && conditionProducerNode && conditionProducerSchema && conditionProducerUsable) {
      checkConditionRouting(
        edge,
        targetNode,
        conditionProducerNode,
        conditionProducerSchema,
        conditionSourceKind,
        ctx,
      );
    }

    const hasAnyRelevantContract = upDeclared || downDeclared || conditionProducerUsable;
    let status: EdgeContractStatus = "none";
    if (hasAnyRelevantContract) {
      if (ctx.findings.some((f) => f.severity === "error")) {
        status = "incompatible";
      } else if (ctx.findings.length > 0) {
        status = "warning";
      } else {
        status = "compatible";
      }
    }

    const summary =
      status === "none"
        ? "No contracts declared on this edge."
        : status === "compatible"
          ? "Contracts are statically compatible."
          : ctx.findings[0]?.message ?? "Contract compatibility warning.";

    byEdgeId[edge.id] = {
      edgeId: edge.id,
      sourceNodeId: sourceNode.id,
      targetNodeId: targetNode.id,
      contractSourceNodeId,
      status,
      summary,
      upstreamHasSchema: upUsable || conditionProducerUsable,
      downstreamHasSchema: downUsable || Boolean(conditionProducerUsable && targetNode.type === "condition"),
      findings: ctx.findings,
    };

    issues.push(...ctx.findings);
  }

  return { byEdgeId, issues };
}

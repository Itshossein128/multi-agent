import path from "node:path";
import { mkdir, readFile, realpath } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  assertDirectory, canonicalFumadocsPages, compileFumadocsPage, installNewFile, publishFumadocsPage,
} from "./pgaFumadocsPublisher";
import {
  assessDraft, authoringBrief, documentationTypes, inventory, list, moduleSlug, parseAgent, record, text,
  type RecordValue,
} from "./pgaDocumentationContracts";
import { buildPgaFumadocs } from "./pgaFumadocsBuild";

const runFile = promisify(execFile);
type Settings = { organizationId: string; roots: string[]; embeddingRoot: string; retrievalAdapter: string; docsRoot?: string; auditRoot: string };

export type ToolExecutionInput = {
  tool:{id:string;category:string;impact:string;configuration:Record<string,string|number|boolean>};
  input:Record<string,unknown>;signal?:AbortSignal;runId?:string;
  credentialPrincipal?:{tenantId:string};agentId?:string;idempotencyKey?:string;approvalGranted?:boolean;
};
export const PGA_DOCS_FINALIZE_NODE_ID = "pga-docs-finalize";

function isPgaFumadocsFinalizer(tool: ToolExecutionInput["tool"]): boolean {
  return tool.id === "tool-pga-docs-finalize" && tool.category === "function" && tool.impact === "write" &&
    tool.configuration.kind === "pga-docs-finalize" && tool.configuration.publishToFumadocs === true;
}

async function settings(context: ToolExecutionInput): Promise<Settings> {
  const file = process.env.PGA_DOCS_SETTINGS;
  if (!file || !path.isAbsolute(file)) throw new Error("PGA_DOCS_SETTINGS must be an absolute path.");
  const config = JSON.parse(await readFile(file, "utf8")) as Settings;
  if (!config.organizationId || !context.runId || context.credentialPrincipal?.tenantId !== config.organizationId) {
    throw new Error("PGA documentation tools require an authenticated run in the configured organization.");
  }
  return { ...config, auditRoot: path.join(path.dirname(file), "documentation-audit"), retrievalAdapter: path.resolve(__dirname, "../../scripts/pga-publication-search.py") };
}

const sourcePath = /^(?:src|app|apps|lib|packages|test|tests)\/(?:[a-z0-9_.@-]+\/)*[a-z0-9_.@-]+\.(?:cs|tsx?|jsx?|go|java|kt|py|rs|sql|vue)$/i;
const openApiPath = /^(?:[a-z0-9_.-]+\/)*(?:openapi|swagger)(?:[._-][a-z0-9_-]+)?\.(?:json|ya?ml)$/i;
const localizationPath = /^src\/(?:common\.json|data\/menu\.json|(?:locales|translations)\/(?:[a-z0-9_.-]+\/)*[a-z0-9_.-]+\.json)$/i;
const secretPath = /(?:^|[/_.-])(?:env|secrets?|credentials?|passwords?|privatekeys?)(?:$|[/_.-])/i;
const sensitiveLine = /(?:password|passwd|api[_-]?key|client[_-]?secret|access[_-]?token|connection[_-]?string|authorization|private[_-]?key)\b.{0,48}(?:=|:)\s*(?:["']|bearer\b)|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:https?:\/\/)[^\s/]+:[^\s/@]+@/i;

function excerpt(value: string): string {
  return value.split(/\r?\n/).map(line => sensitiveLine.test(line) ? "[sensitive value omitted]" : line).join("\n");
}

async function repositoryHead(config: Settings, repo: string, signal?: AbortSignal) {
  if (!/^[a-z0-9][a-z0-9_.-]*$/i.test(repo) || repo.endsWith(".")) throw new Error("Invalid repository name.");
  for (const root of config.roots) {
    const base = await realpath(root);
    const directory = await realpath(path.join(base, repo)).catch(() => undefined);
    if (!directory || path.relative(base, directory).toLowerCase() !== repo.toLowerCase()) continue;
    const options = { cwd: directory, signal, timeout: 7000, windowsHide: true };
    const top = (await runFile("git", ["rev-parse", "--show-toplevel"], options).catch(() => undefined))?.stdout.trim();
    if (!top || path.relative(directory, top) !== "") continue;
    const commit = (await runFile("git", ["rev-parse", "--verify", "HEAD"], options)).stdout.trim();
    return { directory, commit };
  }
  signal?.throwIfAborted();
  throw new Error("Repository is absent from the configured roots.");
}

async function codeEvidence(input: RecordValue, config: Settings, signal?: AbortSignal) {
  const module = text(input.module, 64);
  if (!moduleSlug.test(module)) throw new Error("Module must be an English kebab-case slug.");
  const query = text(input.query, 240);
  const types = documentationTypes(input);
  const sources = list(input.sources, 6);
  if (!sources.length) throw new Error("Provide one to six source ranges from the microservice or frontend.");
  const revisions = new Map<string, { directory: string; commit: string }>();

  const code = [];
  for (const sourceInput of sources) {
    const source = record(sourceInput);
    const repo = text(source.repo, 80);
    const relative = text(source.path, 260);
    if ((!sourcePath.test(relative) && !openApiPath.test(relative) && !localizationPath.test(relative)) ||
        secretPath.test(relative) || relative.split("/").some(part => part === "." || part === "..")) {
      throw new Error("Select a repository-relative code or test source path.");
    }
    const start = Number(source.start ?? 1);
    const end = Number(source.end ?? start + 29);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end - start >= 55) {
      throw new Error("Each source range must contain between 1 and 55 lines.");
    }
    let revision = revisions.get(repo);
    if (!revision) {
      revision = await repositoryHead(config, repo, signal);
      revisions.set(repo, revision);
    }
    const options = { cwd: revision.directory, signal, timeout: 7000, windowsHide: true, maxBuffer: 512 * 1024 };
    const object = revision.commit + ":" + relative;
    const entry = (await runFile("git", ["ls-tree", revision.commit, "--", relative], options)).stdout;
    if (!/^100(?:644|755) blob /.test(entry)) throw new Error("The selected path must be a regular tracked file at HEAD.");
    const lines = (await runFile("git", ["cat-file", "blob", object], options)).stdout.split(/\r?\n/);
    if (start > lines.length) throw new Error("Source range starts beyond the file.");
    const sampled = lines.slice(start - 1, end);
    const body = excerpt(sampled.join("\n"));
    // Keep the character budget aligned with the 55-line source cap so typical
    // application code (often >60 chars/line) is not rejected after passing the
    // line-count check.
    if (body.length > 8_000) throw new Error("Source range exceeds 8,000 characters. Select a smaller range.");
    const symbol = source.symbol === undefined ? undefined : text(source.symbol, 100);
    if (symbol && !body.includes(symbol)) throw new Error("The requested symbol is absent from the source range.");
    code.push({ ...(symbol ? { symbol } : {}), id: "C" + (code.length + 1), repo, commit: revision.commit, path: relative,
      start, end: start + sampled.length - 1, excerpt: body });
  }
  return { module, query, documentationTypes: types, code };
}

async function legacyEvidence(input: RecordValue, config: Settings, signal?: AbortSignal) {
  const results = record(input.nodeResults);
  const scope = record(results["pga-docs-code"]);
  const discovery = inventory(results["pga-docs-discovery"], list(scope.code, 6).map(record));
  const query = text(scope.query, 240);
  const terms = discovery.searchTerms.filter(term => !query.toLowerCase().includes(term.toLowerCase()));
  const followup = terms.length ? terms.join(" ") : undefined;
  const searches = followup ? [query, followup] : [query];
  const base = { ...scope, discovery };
  const index = "Publication / multilingual-e5-small";
  try {
    const python = path.join(config.embeddingRoot, ".venv", "Scripts", "python.exe");
    const { stdout } = await runFile(python, ["-I", "-B", config.retrievalAdapter, "--", config.embeddingRoot, ...searches], {
      cwd: config.embeddingRoot, signal, timeout: 24000, maxBuffer: 48_000, windowsHide: true,
    });
    const legacy = list(JSON.parse(stdout), 4).map((item, index) => {
      const hit = record(item);
      if (typeof hit.score !== "number" || !Number.isInteger(hit.part)) throw new Error("Invalid vector result.");
      return { id: "L" + (index + 1), path: text(hit.path, 512), part: hit.part, score: hit.score,
        ...(hit.section ? { section: text(hit.section, 200) } : {}),
        ...(hit.date ? { date: text(hit.date, 32) } : {}),
        excerpt: excerpt(text(hit.snippet, 750)) };
    });
    return { ...base, legacySearch: { index, passes: searches.length, status: legacy.length ? "ok" : "empty" }, legacy };
  } catch {
    signal?.throwIfAborted();
    return { ...base, legacySearch: { index, passes: searches.length, status: "unavailable" }, legacy: [] };
  }
}

async function prepare(input: RecordValue, config: Settings, review: boolean) {
  const results = record(input.nodeResults);
  const catalog = await canonicalFumadocsPages(config.docsRoot);
  const brief = authoringBrief(results, catalog.slice(0, 100));
  const revised = results["pga-docs-writer-revised"] !== undefined;
  const draft = results[revised ? "pga-docs-writer-revised" : "pga-docs-writer"];
  if (review) {
    const assessment = checkDraft(results, catalog);
    let readerDraft: RecordValue | undefined;
    try { readerDraft = parseAgent(draft); } catch { /* The reviewer receives the parsing failure below. */ }
    return { ...record(results["pga-docs-legacy"]), ...brief, draft: readerDraft, machineIssues: assessment.verificationIssues };
  }
  const feedback = results["pga-docs-review"];
  if (feedback === undefined) return brief;
  return { ...brief, previousDraft: draft,
    feedback: { ...reviewResult(feedback), machineIssues: checkDraft(results, catalog).verificationIssues } };
}

function reviewResult(value: unknown) {
  if (value !== undefined) {
    try {
      const review = parseAgent(value);
      const issues = list(review.issues, 6).map(issue => text(issue, 500));
      if (review.verdict === "pass" || review.verdict === "revise") return { verdict: review.verdict, issues };
    } catch { /* Fall back to an explicit rejection. */ }
  }
  return { verdict: "revise", issues: ["The independent review response was missing or malformed."] };
}

function checkDraft(results: RecordValue, catalog: string[]): ReturnType<typeof assessDraft> {
  try {
    return assessDraft(results, catalog);
  } catch (error) {
    const { features, ledger, gaps } = authoringBrief(results, catalog);
    return { pages: [], covered: [], omissions: [], features, ledger, gaps,
      verificationIssues: [error instanceof SyntaxError ? "Writer response is invalid JSON." : (error as Error).message],
      revised: results["pga-docs-writer-revised"] !== undefined };
  }
}

async function privateAuditDirectory(config: Settings) {
  if (!config.docsRoot) throw new Error("Fumadocs root was not configured.");
  const project = await realpath(config.docsRoot);
  const parent = await realpath(path.dirname(config.auditRoot));
  const audit = path.join(parent, path.basename(config.auditRoot));
  const relative = path.relative(project, audit);
  if (!relative || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep))) {
    throw new Error("Audit storage must be outside the Fumadocs project.");
  }
  await mkdir(audit, { recursive: true, mode: 0o700 });
  await assertDirectory(audit);
  return audit;
}

async function saveAudit(audit: string, runId: string, value: RecordValue, signal?: AbortSignal) {
  if (!/^[a-z0-9][a-z0-9-]{0,80}$/i.test(runId)) throw new Error("Invalid documentation run identifier.");
  const file = path.join(audit, runId + ".json");
  const contents = JSON.stringify(value, null, 2) + "\n";
  if (!await installNewFile(file, contents, signal) && await readFile(file, "utf8") !== contents) {
    throw new Error("The documentation audit already exists with different contents.");
  }
  return { id: runId, filename: runId + ".json" };
}

async function finalize(
  input: RecordValue, config: Settings, runId: string, publish: boolean, verifyBuild: boolean, signal?: AbortSignal,
) {
  const results = record(input.nodeResults);
  const request = record(results["pga-docs-input"]);
  const evidence = record(results["pga-docs-legacy"]);
  const module = text(evidence.module, 64);
  if (module !== request.module || !moduleSlug.test(module)) throw new Error("Invalid draft scope.");
  const catalog = await canonicalFumadocsPages(config.docsRoot);
  const originalReview = reviewResult(results["pga-docs-review"]);
  const second = results["pga-docs-review-revised"];
  const reviewer = second === undefined ? originalReview : reviewResult(second);
  const sources = [...list(evidence.code, 6), ...list(evidence.legacy, 4)]
    .map(item => { const { excerpt: _excerpt, ...metadata } = record(item); return metadata; });
  const assessment = checkDraft(results, catalog);
  const { pages, covered, omissions, ledger, features, gaps, verificationIssues, revised } = assessment;
  if (revised !== (second !== undefined)) verificationIssues.push("A revised draft requires a new independent review.");
  const discovery = record(evidence.discovery);
  const auditDirectory = publish ? await privateAuditDirectory(config) : undefined;
  let projectBuild = "skipped";
  if (record(evidence.legacySearch).status === "unavailable") verificationIssues.push("Legacy retrieval was unavailable.");
  if (reviewer.verdict === "pass" && !reviewer.issues.length && !verificationIssues.length) {
    try {
      for (const page of pages) await compileFumadocsPage(config.docsRoot!, page.mdx);
    } catch {
      verificationIssues.push("Fumadocs frontmatter or MDX validation failed.");
    }
  }
  if (auditDirectory && verifyBuild && reviewer.verdict === "pass" && !reviewer.issues.length && !verificationIssues.length) {
    try {
      await buildPgaFumadocs(await realpath(config.docsRoot!), auditDirectory, pages, signal);
      projectBuild = "passed";
    } catch (error) {
      signal?.throwIfAborted();
      const failure = error as NodeJS.ErrnoException;
      projectBuild = "failed";
      verificationIssues.push("Isolated Fumadocs build failed" + (failure.code === undefined ? "." : " (" + failure.code + ")."));
    }
  }
  if (auditDirectory && reviewer.verdict === "pass" && !reviewer.issues.length && !verificationIssues.length) {
    if (projectBuild !== "passed") verificationIssues.push("A successful Fumadocs build is required before publication.");
    const checkedHeads = new Map<string, string>();
    for (const item of list(evidence.code, 6)) {
      const source = record(item);
      const repo = text(source.repo, 80);
      if (!checkedHeads.has(repo)) {
        const head = await repositoryHead(config, repo, signal).catch(() => undefined);
        signal?.throwIfAborted();
        checkedHeads.set(repo, head?.commit ?? "");
      }
      if (checkedHeads.get(repo) !== source.commit) {
        const issue = "Source revision changed or is no longer readable: " + repo;
        if (!verificationIssues.includes(issue)) verificationIssues.push(issue);
      }
    }
  }
  const approved = reviewer.verdict === "pass" && !reviewer.issues.length && !verificationIssues.length;
  const status = approved ? "review_passed" : "needs_review";
  const audit = auditDirectory ? await saveAudit(auditDirectory, runId, {
    schema: "pga.documentation.audit.v2", runId, module, status, documentationTypes: documentationTypes(request),
    sourceRevisions: [...new Set(sources.filter(source => typeof source.commit === "string").map(source => source.repo + "@" + source.commit))],
    legacySearch: evidence.legacySearch, sources, ledger, conflicts: ledger.filter(claim => claim.status === "conflicting"),
    unknowns: { discovery: discovery.gaps, reconciliation: gaps, claims: ledger.filter(claim => ["unknown", "inferred"].includes(claim.status)) },
    coverage: { features, covered, omissions }, pages: pages.map(({ mdx: _mdx, ...page }) => page),
    reviews: second === undefined ? [originalReview] : [originalReview, reviewer], verificationIssues, projectBuild,
    verificationScope: "source evidence and independent automated review; no human or runtime verification",
  }, signal) : undefined;
  const readyPages = [] as RecordValue[];
  for (const page of pages) {
    const suggestedPath = "content/docs/" + page.slug + "/index.mdx";
    const publication = publish && approved
      ? await publishFumadocsPage(config.docsRoot, page.slug, page.mdx, signal)
      : { status: approved ? "preview" : "skipped_review", path: suggestedPath };
    readyPages.push({ slug: page.slug, type: page.type, audience: page.audience, suggestedPath, mdx: approved ? page.mdx : null, publication });
  }
  return { status, pages: readyPages, audit, reviewer, attempts: revised ? 2 : 1, verificationIssues, projectBuild,
    coverage: { discovered: features.length, covered: covered.length, omitted: omissions.length }, legacySearch: evidence.legacySearch };
}

export async function executePgaDocumentation(context: ToolExecutionInput): Promise<RecordValue> {
  const config = await settings(context);
  const { tool, input, signal } = context;
  switch (tool.configuration.kind) {
    case "pga-docs-code": return codeEvidence(input, config, signal);
    case "pga-docs-legacy": return legacyEvidence(input, config, signal);
    case "pga-docs-reconcile-input": return prepare(input, config, false);
    case "pga-docs-review-input": return prepare(input, config, true);
    case "pga-docs-finalize": {
      const publish = tool.configuration.publishToFumadocs === true;
      if (publish && (!isPgaFumadocsFinalizer(tool) || context.agentId || !context.approvalGranted ||
          context.idempotencyKey !== context.runId + ":" + PGA_DOCS_FINALIZE_NODE_ID)) {
        throw new Error("Fumadocs publication is restricted to the approved PGA workflow finalizer.");
      }
      return finalize(input, config, context.runId!, publish, tool.configuration.verifyProjectBuild === true, signal);
    }
    default: throw new Error("Unknown PGA documentation tool.");
  }
}

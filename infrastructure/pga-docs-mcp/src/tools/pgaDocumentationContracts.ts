export type RecordValue = Record<string, unknown>;

export function record(value: unknown): RecordValue {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected an object.");
  return value as RecordValue;
}

export function list(value: unknown, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) throw new Error("Invalid list or list exceeds its limit.");
  return value;
}

export function text(value: unknown, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\u0000-\u0008\u000b-\u001f]/.test(value)) {
    throw new Error("Missing, invalid, or oversized text.");
  }
  return value.trim();
}

export function parseAgent(value: unknown): RecordValue {
  if (typeof value !== "string") return record(value);
  const match = /^\x60\x60\x60(?:json)?\s*([\s\S]*?)\s*\x60\x60\x60$/i.exec(value.trim());
  return record(JSON.parse(match?.[1] ?? value.trim()));
}

export const moduleSlug = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const layers = ["domain", "user", "functional", "qa", "technical", "api"];
const audiences = ["analyst", "end-user", "qa", "developer", "agent"];
const currentStatuses = ["corroborated", "code-supported"];
const statuses = [...currentStatuses, "legacy-only", "conflicting", "inferred", "unknown"];
const knowledgeKinds = ["implemented", "intended", "observed", "historical", "suggested"];
const implementationNoise = /\b(?:\w+(?:Controller|Handler|Repository|Command|Query|Dto)|ControllerBase|IRequest|FromRoute|HttpGet|HttpPost|CustomAuthorize|EndpointInfo|mediator|SwaggerIgnore|JsonIgnore|BusinessException)\b|(?:^|\s)(?:src|apps?)\/\S+|\b[CL]\d+\b/i;
const apiRoute = /\/[a-z][\w.-]*(?:\/(?:[\w.-]+|:[a-z]\w*|\{[a-z]\w*\}|\[[a-z]\w*\]))+/gi;

function strings(value: unknown, count: number, length: number) {
  return list(value, count).map(item => text(item, length));
}

function ids(value: unknown, max: number, allowed: ReadonlySet<unknown>) {
  const values = strings(value, max, 16);
  if (new Set(values).size !== values.length || values.some(id => !allowed.has(id))) {
    throw new Error("Invalid or duplicate claim, feature, or evidence references.");
  }
  return values;
}

function escapeMdx(value: string) {
  return value.replace(/[\\&<>#*_\x60{}\[\]!|]/g, character => "&#" + character.charCodeAt(0) + ";").replace(/\s*\n\s*/g, " ");
}

export function documentationTypes(request: RecordValue) {
  const requested = request.documentationTypes === undefined ? ["functional"] : strings(request.documentationTypes, 3, 16);
  if (!requested.length || new Set(requested).size !== requested.length || requested.some(type => !layers.includes(type))) {
    throw new Error("Invalid documentation types.");
  }
  return requested;
}

export function inventory(value: unknown, code: RecordValue[]) {
  const discovery = parseAgent(value);
  const codeIds = new Set(code.map(source => source.id));
  const seen = new Set<string>();
  const features = list(discovery.features, 4).map(item => {
    const feature = record(item);
    const id = text(feature.id, 16);
    const refs = ids(feature.refs, 6, codeIds);
    if (!/^F[1-9]\d?$/.test(id) || seen.has(id) || !refs.length) throw new Error("Invalid discovery feature.");
    seen.add(id);
    return { id, name: text(feature.name, 240), refs };
  });
  return { features, searchTerms: strings(discovery.searchTerms, 4, 55), gaps: strings(discovery.gaps, 5, 400) };
}

function reconcile(value: unknown, featureIds: Set<string>, code: RecordValue[], legacy: RecordValue[]) {
  const analysis = parseAgent(value);
  const sources = [...code, ...legacy];
  const allIds = new Set(sources.map(source => source.id));
  const codeIds = new Set(code.map(source => source.id));
  const seen = new Set<string>();
  const ledger = list(analysis.ledger, 12).map(item => {
    const claim = record(item);
    const id = text(claim.id, 16);
    const status = text(claim.status, 20);
    const knowledge = text(claim.knowledge, 20);
    const feature = text(claim.feature, 16);
    const refs = ids(claim.refs, 6, allIds);
    const hasCode = refs.some(ref => codeIds.has(ref));
    const hasLegacy = refs.some(ref => !codeIds.has(ref));
    if (!/^R[1-9]\d?$/.test(id) || seen.has(id) || !statuses.includes(status) || !knowledgeKinds.includes(knowledge) || !featureIds.has(feature)) {
      throw new Error("Invalid reconciliation claim.");
    }
    const distinctSources = new Set(sources.filter(source => refs.includes(String(source.id)))
      .map(source => JSON.stringify([source.repo, source.path])));
    if ((currentStatuses.includes(status) && (!hasCode || knowledge !== "implemented")) ||
        (status === "corroborated" && distinctSources.size < 2) ||
        (status === "legacy-only" && (hasCode || !hasLegacy || !["historical", "intended"].includes(knowledge))) ||
        (status === "conflicting" && (!hasCode || !hasLegacy)) || knowledge === "observed") {
      throw new Error("Claim classification exceeds its available evidence.");
    }
    seen.add(id);
    const alternatives = status === "conflicting" ? record(claim.alternatives) : undefined;
    return {
      id, feature, status, knowledge, refs, statement: text(claim.statement, 600),
      ...(alternatives ? { alternatives: {
        implemented: text(alternatives.implemented, 600), historical: text(alternatives.historical, 600),
      } } : {}),
    };
  });
  return { ledger, gaps: strings(analysis.gaps, 8, 400) };
}

export function authoringBrief(results: RecordValue, catalog: string[]) {
  const request = record(results["pga-docs-input"]);
  const evidence = record(results["pga-docs-legacy"]);
  const discovery = record(evidence.discovery);
  const features = list(discovery.features, 4).map(record);
  const analysis = reconcile(results["pga-docs-reconcile"], new Set(features.map(feature => String(feature.id))),
    list(evidence.code, 6).map(record), list(evidence.legacy, 4).map(record));
  const publishableClaimIds = analysis.ledger.filter(claim => currentStatuses.includes(claim.status)).map(claim => claim.id);
  return { module: request.module, documentationTypes: documentationTypes(request), features, ...analysis, publishableClaimIds, canonicalPages: catalog };
}

function renderBlock(block: RecordValue) {
  if (block.kind === "steps") {
    const items = strings(block.items, 8, 350);
    if (!items.length) throw new Error("A workflow requires at least one step.");
    return items.map((item, index) => (index + 1) + ". " + escapeMdx(item)).join("\n");
  }
  if (block.kind === "table") {
    const headers = strings(block.headers, 5, 70);
    const rows = list(block.rows, 8).map(row => strings(row, 5, 260));
    if (!headers.length || !rows.length || rows.some(row => row.length !== headers.length)) throw new Error("Invalid table dimensions.");
    return [headers, headers.map(() => "---"), ...rows].map(row => "| " + row.map(escapeMdx).join(" | ") + " |").join("\n");
  }
  const body = escapeMdx(text(block.text, 700));
  if (block.kind === "paragraph") return body.replace(/\n+/g, " ");
  if (block.kind === "callout") return "<Callout>\n\n" + body + "\n\n</Callout>";
  if (block.kind === "suggestion") return "**پیشنهاد آزمون:** " + body;
  throw new Error("Invalid writer block kind.");
}

export function assessDraft(results: RecordValue, catalog: string[]) {
  const evidence = record(results["pga-docs-legacy"]);
  const { module, features, documentationTypes: requested, ledger, gaps } = authoringBrief(results, catalog);
  const revised = results["pga-docs-writer-revised"] !== undefined;
  const draft = parseAgent(results[revised ? "pga-docs-writer-revised" : "pga-docs-writer"]);
  const draftPages = list(draft.pages, 3).map(record);
  const slugs = new Set(draftPages.map(page => text(page.slug, 64)));
  const featureIds = new Set(features.map(feature => String(feature.id)));
  const supported = new Map(ledger.filter(claim => currentStatuses.includes(claim.status)).map(claim => [claim.id, claim]));
  const covered = new Set<string>();
  const code = list(evidence.code, 6).map(record);
  const verificationIssues: string[] = [];
  if (!draftPages.length) verificationIssues.push("No reader page was proposed.");
  if (slugs.size !== draftPages.length || (draftPages.length && draftPages[0].slug !== module)) throw new Error("Invalid canonical page plan.");
  if (new Set(draftPages.map(page => page.type)).size !== draftPages.length) throw new Error("Use at most one page per documentation type.");

  const pages = draftPages.map(page => {
    const slug = text(page.slug, 64);
    const type = text(page.type, 16);
    const audience = text(page.audience, 16);
    if (!moduleSlug.test(slug) || (slug !== module && slug !== module + "-" + type) || !requested.includes(type) || !audiences.includes(audience)) {
      throw new Error("Invalid page destination, type, or audience.");
    }
    const title = text(page.title, 100);
    const description = text(page.description, 240);
    const pageFeatures = ids(page.features, 4, featureIds);
    if (!pageFeatures.length) throw new Error("A page requires at least one feature.");
    const represented = new Set<string>();
    const blockEvidence: { section: string; block: number; kind: unknown; claims: string[] }[] = [];
    const readerText = [title, description];
    const sectionNames = new Set<string>();

    const sections = list(page.sections, 8).map(sectionInput => {
      const section = record(sectionInput);
      const heading = text(section.heading, 90);
      if (sectionNames.has(heading)) throw new Error("Duplicate documentation section.");
      sectionNames.add(heading);
      readerText.push(heading);
      const blocks = list(section.blocks, 6);
      if (!blocks.length) throw new Error("Empty documentation section.");
      const body = blocks.map((blockInput, index) => {
        const block = record(blockInput);
        const location = slug + " / " + heading + " / block " + (index + 1);
        const allowed = new Set([...supported.values()].filter(claim => pageFeatures.includes(claim.feature)).map(claim => claim.id));
        let refs: string[];
        try {
          refs = ids(block.refs, 6, allowed);
          if (!refs.length) throw new Error();
        } catch {
          throw new Error(location + ": use nonempty refs selected from [" + [...allowed].join(", ") + "].");
        }
        for (const ref of refs) represented.add(supported.get(ref)!.feature);
        blockEvidence.push({ section: heading, block: index + 1, kind: block.kind, claims: refs });
        readerText.push(JSON.stringify([block.text, block.items, block.headers, block.rows]));
        try {
          return renderBlock(block);
        } catch (error) {
          throw new Error(location + ": " + (error as Error).message);
        }
      });
      return ["## " + escapeMdx(heading), ...body].join("\n\n");
    });
    if (!sections.length || pageFeatures.some(feature => !represented.has(feature))) throw new Error("Page is missing feature coverage.");
    pageFeatures.forEach(feature => covered.add(feature));
    const linkIds = new Set<string>();
    const related = list(page.related, 5).map(item => {
      const link = record(item);
      const target = text(link.slug, 64);
      const label = text(link.label, 130);
      if (target === slug || !moduleSlug.test(target) || linkIds.has(target) || (!slugs.has(target) && !catalog.includes(target))) {
        throw new Error("Invalid Fumadocs internal link.");
      }
      linkIds.add(target);
      readerText.push(label);
      return "- [" + escapeMdx(label) + "](/docs/" + target + ")";
    });
    if (related.length) sections.push("## مطالب مرتبط\n\n" + related.join("\n"));
    const proposedText = readerText.join("\n");
    if (/https?:\/\//i.test(proposedText)) verificationIssues.push(slug + ": use checked internal related links.");
    if (!["technical", "api"].includes(type) && implementationNoise.test(proposedText)) {
      verificationIssues.push(slug + ": unnecessary implementation narration.");
    }
    const routes = new Set(proposedText.match(apiRoute) ?? []);
    const suppliedRoutes = new Set(code.flatMap(source => String(source.excerpt).match(apiRoute) ?? []));
    for (const route of routes) {
      if (!suppliedRoutes.has(route)) {
        verificationIssues.push(slug + ": API route missing from source evidence: " + route);
      }
    }
    const mdx = ["---", "title: " + JSON.stringify(title), "description: " + JSON.stringify(description), "---", "",
      sections.join("\n\n"), ""].join("\n");
    return { slug, type, audience, features: pageFeatures, related: [...linkIds], blockEvidence, mdx };
  });

  const omissionIds = new Set<string>();
  const omissions = list(draft.omissions, 4).map(item => {
    const omission = record(item);
    const feature = text(omission.feature, 16);
    if (!featureIds.has(feature) || omissionIds.has(feature) || covered.has(feature)) throw new Error("Invalid feature omission.");
    omissionIds.add(feature);
    return { feature, reason: text(omission.reason, 400) };
  });
  for (const feature of featureIds) {
    if (!covered.has(feature) && !omissionIds.has(feature)) verificationIssues.push("Missing feature coverage or explicit omission: " + feature);
  }
  return { pages, covered: [...covered], omissions, ledger, features, gaps, verificationIssues, revised };
}

import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, readFile, readdir, realpath, unlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Keep native ESM loading when TypeScript emits this module as CommonJS.
const importModule = new Function("url", "return import(url)") as (url: string) => Promise<Record<string, unknown>>;

type Publication = {
  status: "created" | "already_current" | "existing_page";
  path: string;
};

async function statIfPresent(file: string) {
  try {
    return await lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export async function assertDirectory(directory: string) {
  if (!(await lstat(directory)).isDirectory() || path.relative(directory, await realpath(directory)) !== "") {
    throw new Error("Fumadocs publication requires ordinary directories inside the configured project.");
  }
}

export async function compileFumadocsPage(project: string, mdx: string) {
  const projectRequire = createRequire(path.join(project, "package.json"));
  const fumadocsRequire = createRequire(projectRequire.resolve("fumadocs-mdx"));
  const compiler = await importModule(pathToFileURL(fumadocsRequire.resolve("@mdx-js/mdx")).href);
  const schema = await importModule(pathToFileURL(projectRequire.resolve("fumadocs-core/source/schema")).href);
  const frontmatter = /^---\ntitle: (.+)\ndescription: (.+)\n---\n/.exec(mdx);
  if (!frontmatter) throw new Error("Missing required Fumadocs frontmatter.");
  (schema.pageSchema as { parse(value: unknown): unknown }).parse({
    title: JSON.parse(frontmatter[1]), description: JSON.parse(frontmatter[2]),
  });
  await (compiler.compile as (source: string) => Promise<unknown>)(mdx.slice(frontmatter[0].length));
}

export async function canonicalFumadocsPages(docsRoot: string | undefined) {
  if (!docsRoot || !path.isAbsolute(docsRoot)) throw new Error("Set docsRoot to the absolute Fumadocs project path.");
  const docs = path.join(await realpath(docsRoot), "content", "docs");
  await assertDirectory(docs);
  const entries = await readdir(docs, { withFileTypes: true });
  const slugs = new Set<string>();
  for (const entry of entries) {
    const slug = entry.name.replace(/\.mdx?$/, "");
    if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(slug) || slug === "index") continue;
    if (entry.isFile() && slug !== entry.name) slugs.add(slug);
    if (entry.isDirectory() && ((await statIfPresent(path.join(docs, slug, "index.mdx")))?.isFile() ||
        (await statIfPresent(path.join(docs, slug, "index.md")))?.isFile())) slugs.add(slug);
  }
  return [...slugs].sort();
}

export async function installNewFile(target: string, contents: string, signal?: AbortSignal): Promise<boolean> {
  const temporary = path.join(path.dirname(target), ".pga-" + randomUUID() + ".tmp");
  try {
    await writeFile(temporary, contents, { flag: "wx", encoding: "utf8", signal });
    signal?.throwIfAborted();
    await link(temporary, target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  } finally {
    await unlink(temporary).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    });
  }
}

export async function publishFumadocsPage(
  docsRoot: string | undefined, slug: string, mdx: string, signal?: AbortSignal,
): Promise<Publication> {
  if (!docsRoot || !path.isAbsolute(docsRoot)) throw new Error("Set docsRoot to the absolute Fumadocs project path.");
  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(slug) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(slug)) {
    throw new Error("Invalid Fumadocs page slug.");
  }

  const project = await realpath(docsRoot);
  const content = path.join(project, "content");
  const docs = path.join(content, "docs");
  await assertDirectory(content);
  await assertDirectory(docs);

  const directory = path.join(docs, slug);
  const target = path.join(directory, "index.mdx");
  const relative = "content/docs/" + slug + "/index.mdx";
  const conflict = { status: "existing_page", path: relative } as const;
  for (const alternate of [slug + ".md", slug + ".mdx"]) {
    if (await statIfPresent(path.join(docs, alternate))) return conflict;
  }

  await compileFumadocsPage(project, mdx);
  signal?.throwIfAborted();

  await mkdir(directory, { recursive: true });
  await assertDirectory(directory);
  if (await statIfPresent(path.join(directory, "index.md"))) return conflict;
  const compareExisting = async (): Promise<Publication> => {
    if (!(await statIfPresent(target))?.isFile()) return conflict;
    return { status: await readFile(target, "utf8") === mdx ? "already_current" : "existing_page", path: relative };
  };
  if (await statIfPresent(target)) return compareExisting();

  return await installNewFile(target, mdx, signal) ? { status: "created", path: relative } : compareExisting();
}

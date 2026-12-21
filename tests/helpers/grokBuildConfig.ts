import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const REPO_ROOT = path.resolve(__dirname, "..", "..");

export const REQUIRED_SKILL_NAMES = [
  "speckit-analyze",
  "speckit-checklist",
  "speckit-clarify",
  "speckit-constitution",
  "speckit-converge",
  "speckit-implement",
  "speckit-plan",
  "speckit-specify",
  "speckit-tasks",
  "speckit-taskstoissues",
  "banner-design",
  "brand",
  "design",
  "design-system",
  "slides",
  "ui-styling",
  "ui-ux-pro-max",
] as const;

export const INVENTORY_KINDS = [
  "instruction",
  "skill",
  "ignore",
  "speckit",
  "plan",
  "env-example",
  "worker-setup",
  "operator-doc",
  "exclusion",
] as const;

export const INVENTORY_DISPOSITIONS = [
  "updated",
  "retained-compatibility",
  "relocated",
  "excluded",
] as const;

export type InventoryRecord = {
  id: string;
  path: string;
  kind: string;
  currentPurpose: string;
  surfaces: string;
  grokPolicy: string;
  disposition: string;
  reason: string;
  secretSafe: string;
};

const USABLE_SECRET_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9]{20,}\b/g,
  /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /-----BEGIN (?:RSA |OPENSSH |EC |DSA )?PRIVATE KEY-----/g,
  /\bcursor_[A-Za-z0-9]{16,}\b/g,
  /\bghp_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
];

export function repoPath(...parts: string[]): string {
  return path.join(REPO_ROOT, ...parts);
}

export function existsRepoPath(relativePath: string): boolean {
  return fs.existsSync(repoPath(relativePath));
}

export function readRepoFile(relativePath: string): string {
  return fs.readFileSync(repoPath(relativePath), "utf8");
}

export function listSkillFolders(relativeRoot: string): string[] {
  const directory = repoPath(relativeRoot);
  if (!fs.existsSync(directory)) return [];
  return fs
    .readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

function walkFiles(directory: string): string[] {
  if (!fs.existsSync(directory)) return [];
  const files: string[] = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walkFiles(fullPath));
    else if (entry.isFile()) files.push(fullPath);
  }
  return files;
}

export function hashSkillTree(relativeSkillDir: string): string {
  const root = repoPath(relativeSkillDir);
  const files = walkFiles(root)
    .map((file) => path.relative(root, file).split(path.sep).join("/"))
    .sort();
  const hash = crypto.createHash("sha256");
  for (const relativeFile of files) {
    hash.update(relativeFile);
    hash.update("\0");
    hash.update(fs.readFileSync(path.join(root, relativeFile)));
    hash.update("\0");
  }
  return hash.digest("hex");
}

export function parseFrontmatter(markdown: string): Record<string, string> {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return {};
  const fields: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const separator = line.indexOf(":");
    if (separator === -1) continue;
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    fields[key] = value;
  }
  return fields;
}

function isPlaceholderSecret(value: string): boolean {
  return (
    value.includes("...") ||
    value.includes("dummy") ||
    value.includes("example") ||
    value.endsWith("_...")
  );
}

export function findUsableSecrets(text: string): string[] {
  const hits = new Set<string>();
  for (const pattern of USABLE_SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const value = match[0];
      if (isPlaceholderSecret(value)) continue;
      hits.add(value);
    }
  }
  return [...hits];
}

export function parseInventoryTable(markdown: string): InventoryRecord[] {
  const lines = markdown.split(/\r?\n/);
  const headerIndex = lines.findIndex((line) => /^\|\s*id\s*\|/i.test(line));
  if (headerIndex < 0) return [];

  const headers = lines[headerIndex]
    .split("|")
    .map((cell) => cell.trim())
    .filter(Boolean);

  const records: InventoryRecord[] = [];
  for (let index = headerIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.trim().startsWith("|")) break;
    const cells = line.split("|").map((cell) => cell.trim());
    const values = cells.slice(1, cells[cells.length - 1] === "" ? -1 : undefined);
    if (values.every((value) => /^:?-+:?$/.test(value))) continue;
    const record = {} as InventoryRecord;
    headers.forEach((header, headerIndex) => {
      (record as Record<string, string>)[header] = values[headerIndex] ?? "";
    });
    if (record.id) records.push(record);
  }
  return records;
}

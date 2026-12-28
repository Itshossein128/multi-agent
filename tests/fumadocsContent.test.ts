import fs from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "..");
const content = path.join(root, "apps/docs/content/docs");

function navigation(suffix: string): string[] {
  const file = path.join(content, `meta${suffix}.json`);
  const { pages }: { pages: string[] } = JSON.parse(fs.readFileSync(file, "utf8"));
  return pages.filter((entry) => !entry.startsWith("---"));
}

describe("Fumadocs guides", () => {
  const slugs = navigation("");

  it("lists every guide once in both languages and in the same order", () => {
    expect(navigation(".fa")).toEqual(slugs);
    const files = fs.readdirSync(content).filter((file) => file.endsWith(".mdx"));
    expect(files.sort()).toEqual(slugs.flatMap((slug) => [`${slug}.mdx`, `${slug}.fa.mdx`]).sort());
  });

  it.each(slugs)("%s links to existing sources and guides in its own language", (slug) => {
    for (const [suffix, prefix] of [["", "/docs/"], [".fa", "/fa/docs/"]]) {
      const body = fs.readFileSync(path.join(content, `${slug}${suffix}.mdx`), "utf8");
      const source = body.match(/^source: "([^"]+)"/m)?.[1];
      expect(source).toBeDefined();
      expect(fs.statSync(path.join(root, source!)).isFile()).toBe(true);
      for (const [, url] of body.matchAll(/\]\((\/(?:fa\/)?docs\/[^)#?]+)/g)) {
        expect(url.startsWith(prefix)).toBe(true);
        expect(slugs).toContain(url.slice(prefix.length));
      }
    }
  });
});

import { defineDocs } from "fumadocs-mdx/macro";
import { loader } from "fumadocs-core/source";
import { metaSchema, pageSchema } from "fumadocs-core/source/schema";
import { z } from "zod";
import { i18n } from "@/lib/i18n";

const docs = defineDocs({
  dir: "content/docs",
  docs: {
    schema: pageSchema.extend({
      source: z.string().optional(),
      status: z.enum(["Current", "Planned", "Reference"]).optional(),
      group: z.string().optional(),
      order: z.number().optional(),
    }),
  },
  meta: {
    schema: metaSchema,
  },
});

export const source = loader(docs.toFumadocsSource(), {
  baseUrl: "/docs",
  i18n,
});

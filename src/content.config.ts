// Defines the "projects" collection: one Markdown file per project in src/content/projects/.
// The schema checks each file's frontmatter at build time, so a typo fails the build loudly.
import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";

const projects = defineCollection({
  loader: glob({ pattern: "**/*.{md,mdx}", base: "./src/content/projects" }),
  schema: z.object({
    title: z.string(),
    // Shown on the card, e.g. "2018, 2021" or "2026 – present".
    dates: z.string(),
    // Used only for ordering: newest first.
    sortDate: z.coerce.date(),
    // One or two sentences for the projects list.
    summary: z.string(),
    status: z.enum(["in progress", "done"]),
    tags: z.array(z.string()).default([]),
    repo: z.string().url().optional(),
  }),
});

export const collections = { projects };

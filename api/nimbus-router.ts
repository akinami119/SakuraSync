import { z } from "zod";
import { createRouter, publicQuery } from "./middleware";
import { resolveSenkuro } from "./nimbus/senkuro";
import { parseProfileUrl, siteAdapters } from "./nimbus/sites";
import { aiInstall, aiRemove, aiStatus, aiStop, verifyCard, verifyTitle } from "./nimbus/ai";
import { fetchKeiyoushiExtensions } from "./nimbus/keiyoushi";

const entrySchema = z.object({
  id: z.string(), category: z.string(), title: z.string().min(1), altTitles: z.array(z.string()),
  read: z.number().nonnegative(), total: z.number().nonnegative(), readChapters: z.array(z.number()),
  truncated: z.boolean(), site: z.string().optional(), slug: z.string().optional(), url: z.string().optional(),
  isNsfw: z.boolean(), history: z.object({ lastReadAt: z.number().optional(), lastChapter: z.number().optional(), readDuration: z.number().optional() }).optional(),
  origins: z.array(z.object({ source: z.string(), value: z.string(), read: z.number(), total: z.number() })),
});

export const nimbusRouter = createRouter({
  resolveSenkuro: publicQuery
    .input(z.object({ entry: entrySchema, sourceId: z.string().min(1) }))
    .mutation(({ input }) => resolveSenkuro(input.entry, input.sourceId)),
  manualSearch: publicQuery
    .input(z.object({ query: z.string().trim().min(1), sourceId: z.string().min(1) }))
    .mutation(({ input }) => resolveSenkuro({
      id: "manual", title: input.query, category: "Сортировка", altTitles: [], read: 0, total: 0,
      readChapters: [], truncated: false, isNsfw: false, origins: [],
    }, input.sourceId)),
  importProfile: publicQuery
    .input(z.object({ url: z.string().url() }))
    .mutation(async ({ input }) => {
      const profile = parseProfileUrl(input.url);
      const entries = await siteAdapters[profile.site].fetchLibrary(profile);
      return { site: profile.site, entries };
    }),
  aiStatus: publicQuery.query(() => aiStatus()),
  aiInstall: publicQuery.mutation(() => aiInstall()),
  aiRemove: publicQuery.mutation(() => aiRemove()),
  aiStop: publicQuery.mutation(() => aiStop()),
  aiVerifyTitle: publicQuery
    .input(z.object({ title: z.string().min(1) }))
    .mutation(({ input }) => verifyTitle(input.title)),
  aiVerifyCard: publicQuery
    .input(z.object({ image: z.string().min(1) }))
    .mutation(({ input }) => verifyCard(input.image)),
  keiyoushiExtensions: publicQuery.query(() => fetchKeiyoushiExtensions()),
});

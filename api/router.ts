import { authRouter } from "./auth-router";
import { createRouter, publicQuery } from "./middleware";
import { nimbusRouter } from "./nimbus-router";

export const appRouter = createRouter({
  ping: publicQuery.query(() => ({ ok: true, ts: Date.now() })),
  auth: authRouter,
  nimbus: nimbusRouter,
});

export type AppRouter = typeof appRouter;

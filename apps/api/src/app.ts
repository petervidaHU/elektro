import fastify, { type FastifyInstance, type FastifyServerOptions } from "fastify";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import { ERROR_CODES } from "@elektro/shared";
import { env, type Env } from "./env.js";
import authPlugin from "./plugins/auth.js";
import { installErrorHandler } from "./lib/error-handler.js";
import { adminRoutes } from "./routes/admin.js";
import { authRoutes } from "./routes/auth.js";
import { calcRoutes } from "./routes/calc.js";
import { calculatorRoutes } from "./routes/calculators.js";
import { contentRoutes } from "./routes/content.js";
import { glossaryRoutes } from "./routes/glossary.js";
import { topicIntroRoutes } from "./routes/topic-intros.js";
import { healthRoutes } from "./routes/health.js";
import { learningRoutes } from "./routes/learning.js";
import { monitoringRoutes } from "./routes/monitoring.js";
import { referenceTableRoutes } from "./routes/reference-tables.js";
import { reportRoutes } from "./routes/reports.js";
import { reviewRoutes } from "./routes/review.js";
import { meRoutes } from "./routes/me.js";
import { practiceRoutes } from "./routes/practice.js";
import { progressRoutes } from "./routes/progress.js";
import { drizzlePracticeRepository } from "./practice/drizzle-repository.js";
import { drizzleProgress } from "./lib/progress.js";
import { topicRoutes } from "./routes/topics.js";
import { gameRoutes } from "./routes/game.js";
import { drizzleGameRunRepository } from "./game/drizzle-repository.js";
import { loadLevelFiles } from "./content/game-levels.js";
import { POWER_DEFENCE_LEVELS_ROOT } from "./scripts/content-root.js";
import { allowUnapprovedDrafts } from "./lib/settings.js";
import { listTableStates } from "./lib/table-states.js";

/** JSON logs in production, pretty logs in development, silence in tests. */
function loggerOptions(nodeEnv: Env["NODE_ENV"]): FastifyServerOptions["logger"] {
  switch (nodeEnv) {
    case "production":
      return { level: "info" };
    case "test":
      return false;
    default:
      return {
        level: "debug",
        transport: { target: "pino-pretty", options: { translateTime: "HH:MM:ss" } },
      };
  }
}

/**
 * Builds the Fastify instance that serves the API under `/api/*`.
 *
 * In production the same instance also serves the React Router SSR handler for
 * every other route (see `main.ts`): one process, one port, one container.
 */
export async function buildApp(): Promise<FastifyInstance> {
  const config = env();

  const app = fastify({
    trustProxy: config.TRUST_PROXY,
    logger: loggerOptions(config.NODE_ENV),
  });

  await app.register(helmet, {
    // The SSR pages and Mantine ship inline styles; a tailored CSP is a
    // deployment task, not a default.
    contentSecurityPolicy: false,
  });
  await app.register(cookie);
  await app.register(rateLimit, {
    global: false,
    max: 20,
    timeWindow: "1 minute",
  });

  installErrorHandler(app);

  // Everything the API owns lives under /api, in its own encapsulated context
  // so that unknown /api paths answer with a code instead of the SSR page.
  await app.register(
    async (api) => {
      api.setNotFoundHandler(async (_request, reply) =>
        reply.code(404).send({ code: ERROR_CODES.NOT_FOUND }),
      );

      // better-auth's own handler, rate limited; it reads the raw body itself.
      await api.register(
        async (scope) => {
          scope.addHook("onRequest", scope.rateLimit());
          await scope.register(authRoutes);
        },
        { prefix: "/auth" },
      );

      await api.register(authPlugin);
      await api.register(healthRoutes);
      await api.register(meRoutes);
      await api.register(topicRoutes);
      await api.register(calcRoutes);
      await api.register(calculatorRoutes);
      await api.register(contentRoutes);
      await api.register(adminRoutes);
      await api.register(practiceRoutes, {
        repo: drizzlePracticeRepository,
        progress: drizzleProgress,
      });
      await api.register(progressRoutes);
      await api.register(learningRoutes);
      await api.register(monitoringRoutes);
      await api.register(reportRoutes);
      await api.register(reviewRoutes);
      await api.register(referenceTableRoutes);
      await api.register(glossaryRoutes);
      await api.register(topicIntroRoutes);
      // Level files are validated by content:check; only valid ones load.
      const { levels } = loadLevelFiles(POWER_DEFENCE_LEVELS_ROOT);
      await api.register(gameRoutes, {
        levels: () => levels,
        draftsVisible: allowUnapprovedDrafts,
        tableStates: listTableStates,
        runs: drizzleGameRunRepository,
        progress: drizzleProgress,
      });
    },
    { prefix: "/api" },
  );

  return app;
}

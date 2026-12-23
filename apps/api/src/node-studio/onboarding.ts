import { captureAccountTimezone, readPlanValueState } from "../node-billing/plan-value.js";
import type { FastifyInstance } from "fastify";
import { db } from "../db/index.js";
import { sql } from "drizzle-orm";
import { requireUser } from "./access.js";
import { StudioError } from "./types.js";
import { SURVEY_OPTIONS, readSurvey } from "./onboarding-state.js";
export function registerOnboardingRoutes(app: FastifyInstance) {
  app.get("/api/studio/onboarding/timezone", async (req) => readPlanValueState((await requireUser(req)).id));
  app.post("/api/studio/onboarding/timezone", async (req: any) =>
    captureAccountTimezone((await requireUser(req)).id, req.body?.timezone),
  );
  app.get("/api/studio/onboarding/survey", async (req) => readSurvey((await requireUser(req)).id));
  app.post("/api/studio/onboarding/survey", async (req: any) => {
    const u = await requireUser(req),
      body = req.body;
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).sort().join(",") !== "discovery,experience,goal" ||
      Object.entries(SURVEY_OPTIONS).some(
        ([k, options]) => typeof body[k] !== "string" || !(options as readonly string[]).includes(body[k]),
      )
    )
      throw new StudioError(400, "invalid_survey", "3つの質問に回答してください。");
    await db.execute(
      sql`INSERT INTO studio_onboarding_surveys(user_id,discovery,experience,goal) VALUES(${u.id},${body.discovery},${body.experience},${body.goal}) ON CONFLICT DO NOTHING`,
    );
    return readSurvey(u.id);
  });
}

import { db } from "../db/index.js";
import { sql } from "drizzle-orm";
import { StudioError } from "./types.js";
export type SurveyAnswers = { discovery: string; experience: string; goal: string };

// Stable answer keys and options are shared through the authenticated read response.
export const SURVEY_OPTIONS = {
  discovery: ["google_search", "social_media", "youtube", "referral", "other"],
  experience: ["first_time", "some_experience", "regular_user"],
  goal: ["video", "image", "audio", "undecided"],
} as const;

export async function initializeOnboarding() {
  await db.execute(
    sql`CREATE TABLE IF NOT EXISTS studio_onboarding_surveys(user_id text PRIMARY KEY REFERENCES "user"(id),discovery text NOT NULL,experience text NOT NULL,goal text NOT NULL,completed_at timestamptz NOT NULL DEFAULT now())`,
  );
}

export async function readSurvey(userId: string) {
  const r = await db.execute(
    sql`SELECT discovery,experience,goal,completed_at FROM studio_onboarding_surveys WHERE user_id=${userId}`,
  );
  const row = r[0];
  return {
    completed: !!row,
    answers: row
      ? { discovery: String(row.discovery), experience: String(row.experience), goal: String(row.goal) }
      : null,
    completedAt: row ? new Date(String(row.completed_at)).toISOString() : null,
    options: SURVEY_OPTIONS,
  };
}

export async function hasAnsweredSurvey(userId: string) {
  const r = await db.execute(sql`SELECT 1 FROM studio_onboarding_surveys WHERE user_id=${userId}`);
  return r.length > 0;
}

export async function requireSurvey(userId: string) {
  if (!(await hasAnsweredSurvey(userId)))
    throw new StudioError(403, "survey_required", "はじめにアンケートにご回答ください。");
}

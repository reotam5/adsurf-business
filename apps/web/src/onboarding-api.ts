import { api } from "./api";
export type SurveyAnswers = {
  discovery: "google_search" | "social_media" | "youtube" | "referral" | "other";
  experience: "first_time" | "some_experience" | "regular_user";
  goal: "video" | "image" | "audio" | "undecided";
};

export type SurveyState = { completed: boolean; answers: SurveyAnswers | null; completedAt: string | null };

export const onboarding = {
  read: () => api<SurveyState>("/api/studio/onboarding/survey"),
  save: (answers: SurveyAnswers) =>
    api<SurveyState>("/api/studio/onboarding/survey", { method: "POST", body: JSON.stringify(answers) }),
};

import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db } from "./db/index.js";
import { speechCalibrationSamples } from "./db/schema.js";

export type SpeechPace = "slow" | "standard" | "fast";

export function speechPaceBucket(value: unknown): SpeechPace {
  const pace = String(value ?? "");
  return /ゆっくり|slow/i.test(pace) ? "slow" : /テンポよく|速|fast/i.test(pace) ? "fast" : "standard";
}

export function speechVoiceCohort(creator: any): string {
  const id = String(creator?.id ?? "").trim().toLowerCase();
  return ["mio", "hina", "ren"].includes(id) ? id : "custom";
}

// Bracketed audio directions stay in prompts but are excluded from spoken-word
// duration estimates and pronunciation guides.
export function stripAudioTags(value: unknown): string {
  return String(value ?? "").replace(/\[[^\]]*\]/gu, " ").replace(/\s+/gu, " ").trim();
}

export function formatAudioTags(value: unknown): string {
  const text = String(value ?? "").trim();
  if (!text) return "";
  if (/^(?:\s*\[[^\]]+\]\s*)+$/u.test(text)) return text;
  return `[${text.replace(/[\[\]]/gu, "").trim()}]`;
}

export function audioScriptForScene(scene: any): string {
  const line = String(scene?.onCameraLine || scene?.voLine || scene?.dialogue || "").trim();
  const explicit = String(scene?.audioScript ?? "").trim();
  const explicitSpeech = spokenTextForTts(stripAudioTags(explicit)).replace(/\s+/gu, " ").trim();
  const expectedSpeech = spokenTextForTts(line).replace(/\s+/gu, " ").trim();
  if (explicit && explicitSpeech === expectedSpeech) {
    const missingDirections = [scene?.voiceDirection, scene?.sfxPrompt]
      .map(formatAudioTags)
      .filter((tag) => tag && !explicit.includes(tag));
    return [spokenTextForTts(explicit).trim(), ...missingDirections].filter(Boolean).join(" ");
  }
  return [formatAudioTags(scene?.voiceDirection), spokenTextForTts(line).trim(), formatAudioTags(scene?.sfxPrompt)].filter(Boolean).join(" ");
}

// Planning and TTS use the same interpretation of parenthetical katakana
// readings: they replace the annotated kanji in the spoken form.
export function spokenTextForTts(value: unknown): string {
  // Parenthetical katakana is a pronunciation annotation for the preceding
  // term. Replace the printed form with that reading before sending text to
  // TTS (for example, `UV（ユーブイ）` becomes `ユーブイ`).
  return String(value ?? "")
    .replace(/(?:[A-Za-zＡ-Ｚａ-ｚ][A-Za-zＡ-Ｚａ-ｚ0-9.-]*[ 　]+)+[A-Za-zＡ-Ｚａ-ｚ][A-Za-zＡ-Ｚａ-ｚ0-9.-]*[（(]([ァ-ヶー　 ]+)[）)]/gu, " $1 ")
    .replace(/[\u3400-\u9fff々A-Za-zＡ-Ｚａ-ｚ0-9０-９]+(?:[+＋%％$＄¥￥&／/.-][\u3400-\u9fff々A-Za-zＡ-Ｚａ-ｚ0-9０-９]+)*[+＋%％$＄¥￥]?[（(]([ァ-ヶー　 ]+)[）)]/gu, " $1 ")
    .replace(/\s+/gu, " ")
    .trim();
}

// Keep planning validation and generation on the exact same speech fields and
// precedence. A scene contributes only one spoken line to the continuous ad.
export function speechTextFromScenes(scenes: unknown[]): string {
  return scenes.map((scene: any) => String(scene?.onCameraLine || scene?.voLine || scene?.dialogue || "").trim())
    .filter(Boolean)
    .join(" ");
}

export function estimateJapaneseMora(value: string): number {
  const chars = [...stripAudioTags(spokenTextForTts(value)).normalize("NFKC")];
  let units = 0;
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i];
    if (/[\u3040-\u30ff]/u.test(char)) {
      if (/[ぁぃぅぇぉゃゅょゎァィゥェォャュョヮヵヶ]/u.test(char)) continue;
      units += 1;
      continue;
    }
    if (/[\u3400-\u9fff]/u.test(char)) {
      units += 2.1;
      continue;
    }
    if (/[A-Za-z]/u.test(char)) {
      let word = "";
      while (i < chars.length && /[A-Za-z]/u.test(chars[i])) word += chars[i++];
      i--;
      units += Math.max(1, (word.toLowerCase().match(/[aeiouy]+/g) ?? []).length);
      continue;
    }
    if (/[0-9]/u.test(char)) units += 1.7;
    else if (/[、。，．！？!?.,:;]/u.test(char)) units += 0.28;
    else if (/\s/u.test(char)) units += 0.08;
  }
  return Math.max(1, Math.round(units));
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function robustSpeechRate(samples: any[], cohort?: string) {
  const filtered = samples.filter((sample: any) => !cohort || sample.voiceCohort === cohort);
  const rates = filtered.map((sample: any) => Number(sample.speechUnits) / (Number(sample.durationMs) / 1000)).filter((rate: number) => Number.isFinite(rate) && rate >= 2 && rate <= 18);
  if (!rates.length) return { rate: 0, seconds: 0 };
  const center = median(rates);
  const kept = filtered.map((sample: any) => ({ units: Number(sample.speechUnits), seconds: Number(sample.durationMs) / 1000, rate: Number(sample.speechUnits) / (Number(sample.durationMs) / 1000) })).filter((sample: any) => sample.seconds > 0 && sample.rate >= 2 && sample.rate <= 18 && sample.rate >= center * 0.55 && sample.rate <= center * 1.8);
  const seconds = kept.reduce((sum: number, sample: any) => sum + sample.seconds, 0);
  return { rate: seconds ? kept.reduce((sum: number, sample: any) => sum + sample.units, 0) / seconds : 0, seconds };
}

export async function estimateSpeechMoraRate(pace: SpeechPace, cohort: string) {
  const defaults: Record<SpeechPace, number> = { slow: 5.6, standard: 6.8, fast: 8.0 };
  let samples: any[];
  try {
    samples = await db.select().from(speechCalibrationSamples)
      .where(and(eq(speechCalibrationSamples.model, "eleven_v4"), eq(speechCalibrationSamples.pace, pace)))
      .orderBy(sql`${speechCalibrationSamples.createdAt} desc`).limit(600);
  } catch (error) {
    console.warn("Speech duration calibration unavailable; using initial estimate", error);
    return { rate: defaults[pace], samples: 0, cohortSamples: 0 };
  }
  const global = robustSpeechRate(samples);
  const globalRate = global.rate ? (global.rate * global.seconds + defaults[pace] * 18) / (global.seconds + 18) : defaults[pace];
  const own = robustSpeechRate(samples, cohort);
  const rate = cohort === "custom" || !own.rate ? globalRate : (own.rate * own.seconds + globalRate * 12) / (own.seconds + 12);
  return { rate: Math.max(3.5, Math.min(14, rate)), samples: samples.length, cohortSamples: samples.filter((sample: any) => sample.voiceCohort === cohort).length };
}

export async function recordSpeechCalibration(generationId: string, pace: SpeechPace, cohort: string, text: string, durationSeconds: number) {
  const speechUnits = estimateJapaneseMora(text);
  if (!Number.isFinite(durationSeconds) || durationSeconds < 0.5 || durationSeconds > 120) return;
  const sampleKey = createHash("sha256").update(`${generationId}:seedance-initial-tts`).digest("hex");
  await db.insert(speechCalibrationSamples).values({ sampleKey, model: "eleven_v4", voiceCohort: cohort, pace, speechUnits, durationMs: Math.round(durationSeconds * 1000) }).onConflictDoNothing();
}

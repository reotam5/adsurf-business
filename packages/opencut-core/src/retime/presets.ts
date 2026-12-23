import type { RetimeConfig } from "../timeline/index.js";
import { clampRetimeRate } from "./rate.js";

export function buildConstantRetime({
  rate,
  maintainPitch = false,
}: {
  rate: number;
  maintainPitch?: boolean;
}): RetimeConfig {
  return { rate: clampRetimeRate({ rate }), maintainPitch };
}

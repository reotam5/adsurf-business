// Default-OFF read admission; no upload/provider/storage-write switch changes.
export function filesReuseEnabled(): boolean {
  return process.env.STUDIO_FILES_LIBRARY_ENABLED === "1" && process.env.STUDIO_FILES_REUSE_ENABLED === "1";
}

// Generated-only admission separates existing output reuse from uploaded-original policy.
export function filesGeneratedOnly(): boolean {
  return process.env.STUDIO_FILES_GENERATED_ONLY === "1";
}

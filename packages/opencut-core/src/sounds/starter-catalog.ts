import { STARTER_CATALOG } from "./starter-catalog-data.js";
import type { SoundEffect } from "./types.js";

export type StarterSound = (typeof STARTER_CATALOG.items)[number];

export const starterSounds = STARTER_CATALOG.items;

export function starterSoundById(id: number): StarterSound | undefined {
  return starterSounds.find((item) => item.numericId === id);
}

export function starterSoundEffect(item: StarterSound): SoundEffect {
  return {
    id: item.numericId,
    name: item.name,
    description: `${item.category} | ${item.creator} | CC0 starter`,
    url: item.sourceUrl,
    previewUrl: item.assetPath,
    downloadUrl: item.assetPath,
    duration: item.durationSeconds,
    filesize: item.bytes,
    type: "mp3",
    channels: item.channels,
    bitrate: item.bitrate,
    samplerate: item.sampleRate,
    username: item.creator,
    tags: [...item.tags],
    license: item.licenseUrl,
  };
}

// This starter has no popularity/rating data. Do not invent statistics.
export async function searchStarterSounds(path: string): Promise<Response> {
  const params = new URL(path, "https://catalog.invalid").searchParams;
  const query = (params.get("q") ?? "").trim().toLocaleLowerCase();
  const words = query.split(/\s+/).filter(Boolean);
  const page = Math.max(1, Number.parseInt(params.get("page") ?? "1", 10) || 1);
  const pageSize = 20;
  const matches = starterSounds
    .filter((item) =>
      words.every((word) => `${item.name} ${item.category} ${item.tags.join(" ")}`.toLocaleLowerCase().includes(word)),
    )
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1));
  const results = matches.slice((page - 1) * pageSize, page * pageSize).map(starterSoundEffect);
  return new Response(
    JSON.stringify({ count: matches.length, results, next: page * pageSize < matches.length ? page + 1 : null }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

export async function loadStarterSoundFile(item: StarterSound): Promise<File> {
  const response = await fetch(item.assetPath, { credentials: "same-origin" });
  if (!response.ok) throw new Error(`Sound download failed (${response.status})`);
  const bytes = await response.arrayBuffer();
  const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");
  if (bytes.byteLength !== item.bytes || digest !== item.sha256)
    throw new Error("Sound content does not match the verified catalog");
  return new File([bytes], `${item.id}.mp3`, { type: item.mimeType });
}

type Importer = (item: StarterSound) => Promise<boolean>;

let importer: Importer | null = null;

export function setStarterSoundImporter(value: Importer): () => void {
  importer = value;
  return () => {
    if (importer === value) importer = null;
  };
}

export async function importStarterSound(id: number): Promise<boolean> {
  const item = starterSoundById(id);
  const captured = importer;
  if (!item || !captured) throw new Error("Verified sound import is not available in this editor session");
  return captured(item);
}

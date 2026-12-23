import { MediaDownload } from "./media-download";
// Compact audio player with an ASSET-DERIVED waveform (real WebAudio decode of the
// actual output bytes - never random bars, never the native browser audio chrome),
// matching the ElevenLabs Flows reference row: play button, time, waveform, download,
// overflow menu, with a voice chip below. Keyboard: play button is a real <button>;
// the waveform is a role="slider" (arrows seek +/-1s, shift +/-5s, Home/End).
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Download, MoreHorizontal, Play, Pause, RefreshCw, AudioLines } from "lucide-react";
import { useTranslation } from "react-i18next";

const BAR_COUNT = 72;

// PRV: R2 presigned URLs carry no CORS headers, so fetch() must go through the
// same-origin API proxy; direct <audio> playback keeps the signed URL.
function waveformFetchUrl(url: string): string {
  try {
    const u = new URL(url, window.location.origin);
    if (u.origin !== window.location.origin && u.hostname.endsWith(".r2.cloudflarestorage.com")) {
      return `/api/studio/media/${u.pathname.replace(/^\/+/, "")}`;
    }
  } catch {
    /* keep original URL */
  }

  return url;
}

async function decodePeaks(url: string, bars: number): Promise<Float32Array> {
  const res = await fetch(waveformFetchUrl(url));
  if (!res.ok) throw new Error(`http ${res.status}`);
  const buf = await res.arrayBuffer();
  const Ctx: typeof AudioContext | undefined =
    window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) throw new Error("no AudioContext");
  const ctx = new Ctx();
  try {
    const audio = await ctx.decodeAudioData(buf.slice(0));
    const ch = audio.getChannelData(0);
    const block = Math.max(1, Math.floor(ch.length / bars));
    const peaks = new Float32Array(bars);
    for (let i = 0; i < bars; i++) {
      let max = 0;
      const start = i * block;
      const end = Math.min(ch.length, start + block);
      for (let j = start; j < end; j += Math.max(1, Math.floor(block / 64))) {
        const v = Math.abs(ch[j]);
        if (v > max) max = v;
      }

      peaks[i] = max;
    }

    return peaks;
  } finally {
    void ctx.close().catch(() => undefined);
  }
}

export function formatClock(sec: number): string {
  if (!Number.isFinite(sec)) return "0:00";
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

type PeaksState = { status: "loading" | "ready" | "error"; peaks: Float32Array | null };

export function usePeaks(url: string | null, bars: number = BAR_COUNT): PeaksState & { retry: () => void } {
  const [state, setState] = useState<PeaksState>({ status: "loading", peaks: null });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    if (!url) {
      setState({ status: "error", peaks: null });
      return;
    }

    let live = true;
    setState({ status: "loading", peaks: null });
    decodePeaks(url, bars)
      .then((peaks) => {
        if (live) setState({ status: "ready", peaks });
      })
      .catch(() => {
        if (live) setState({ status: "error", peaks: null });
      });
    return () => {
      live = false;
    };
  }, [url, nonce, bars]);
  const retry = useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, retry };
}

export function WaveformBars({
  peaks,
  played,
  onSeek,
  onSeekBy,
  duration,
  currentTime,
}: {
  peaks: Float32Array | null;
  played: number; // 0..1
  onSeek: (frac: number) => void;
  // relative seek read from the live element - repeated key presses must accumulate
  // even when React has not re-rendered between them (stale-prop seeks collapse).
  onSeekBy: (deltaSec: number) => void;
  duration: number;
  currentTime: number;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const seekFromClientX = (clientX: number) => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.width <= 0) return;
    onSeek(Math.min(1, Math.max(0, (clientX - r.left) / r.width)));
  };
  const bars = peaks ?? new Float32Array(BAR_COUNT);
  return (
    <div
      ref={ref}
      className={`au-wave nodrag${peaks ? "" : " loading"}`}
      role="slider"
      aria-label={t("再生位置")}
      aria-valuemin={0}
      aria-valuemax={Math.max(1, Math.round(duration))}
      aria-valuenow={Math.round(currentTime)}
      aria-valuetext={`${formatClock(currentTime)} / ${formatClock(duration)}`}
      tabIndex={0}
      onPointerDown={(e) => {
        try {
          (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
        } catch {
          /* synthetic pointers */
        }

        seekFromClientX(e.clientX);
      }}
      onPointerMove={(e) => {
        if (e.buttons & 1) seekFromClientX(e.clientX);
      }}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 5 : 1;
        if (e.key === "ArrowLeft") {
          onSeekBy(-step);
          e.preventDefault();
          e.stopPropagation();
        } else if (e.key === "ArrowRight") {
          onSeekBy(step);
          e.preventDefault();
          e.stopPropagation();
        } else if (e.key === "Home") {
          onSeek(0);
          e.preventDefault();
          e.stopPropagation();
        } else if (e.key === "End") {
          onSeek(1);
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      {Array.from(bars).map((v, i) => {
        const frac = i / bars.length;
        return (
          <span
            key={i}
            className={`au-bar${frac <= played ? " played" : ""}`}
            style={{ height: `${Math.max(12, Math.round(v * 100))}%` }}
          />
        );
      })}
    </div>
  );
}

export function AudioPlayer({
  url,
  downloadUrl,
  voiceName,
  compact,
}: {
  url: string;
  downloadUrl?: string | null;
  voiceName?: string | null;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const { status, peaks, retry } = usePeaks(url);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [playError, setPlayError] = useState(false);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const openMenu = () => {
    const b = moreRef.current?.getBoundingClientRect();
    if (b) setAnchor({ x: b.right, y: b.bottom });
    setMenuOpen((o) => !o);
  };

  useEffect(() => {
    const el = new Audio();
    el.preload = "metadata";
    el.src = url;
    el.ontimeupdate = () => setTime(el.currentTime);
    el.ondurationchange = () => {
      if (Number.isFinite(el.duration)) setDuration(el.duration);
    };
    el.onloadedmetadata = () => {
      if (Number.isFinite(el.duration)) setDuration(el.duration);
    };
    el.onended = () => setPlaying(false);
    el.onpause = () => setPlaying(false);
    el.onplay = () => {
      setPlaying(true);
      setPlayError(false);
    };
    el.onerror = () => {
      setPlaying(false);
      setPlayError(true);
    };
    // URL replacement resets all playback state - no stale time/duration/error
    // survives a new asset.
    setTime(0);
    setDuration(0);
    setPlaying(false);
    setPlayError(false);
    audioRef.current = el;
    return () => {
      el.ontimeupdate = null;
      el.ondurationchange = null;
      el.onloadedmetadata = null;
      el.onended = null;
      el.onpause = null;
      el.onplay = null;
      el.onerror = null;
      el.pause();
      el.removeAttribute("src");
      el.load();
      audioRef.current = null;
    };
  }, [url]);

  const toggle = () => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      setPlayError(false);
      // A rejected play() must never fail silently: the icon reverts AND an
      // inline message says playback could not start.
      void el.play().catch(() => {
        setPlaying(false);
        setPlayError(true);
      });
    } else el.pause();
  };
  const seek = (frac: number) => {
    const el = audioRef.current;
    if (!el || !Number.isFinite(el.duration) || el.duration <= 0) return;
    el.currentTime = frac * el.duration;
    setTime(el.currentTime);
  };
  const seekBy = (delta: number) => {
    const el = audioRef.current;
    if (!el || !Number.isFinite(el.duration) || el.duration <= 0) return;
    el.currentTime = Math.min(el.duration, Math.max(0, el.currentTime + delta));
    setTime(el.currentTime);
  };

  if (status === "error") {
    return (
      <div className="au-player au-error nodrag">
        <span>{t("音声を読み込めませんでした")}</span>
        <button className="run-recheck" onClick={retry}>
          <RefreshCw size={11} /> {t("再試行")}
        </button>
      </div>
    );
  }

  return (
    <div className={`au-player${compact ? " compact" : ""}`}>
      <div className={`au-row${status === "loading" ? " loading" : ""}`}>
        <button
          className="au-play nodrag"
          onClick={toggle}
          aria-label={playing ? t("一時停止") : t("再生")}
          disabled={status === "loading"}
        >
          {playing ? <Pause size={13} /> : <Play size={13} />}
        </button>
        <span className="au-time">
          {formatClock(time)}
          <i>/</i>
          {formatClock(duration)}
        </span>
        {/* ONE persistent slider element across loading/ready: swapping the element
            on decode completion would drop focus (and pending keyboard interaction). */}
        <WaveformBars
          peaks={status === "loading" ? null : peaks}
          played={duration > 0 ? time / duration : 0}
          onSeek={seek}
          onSeekBy={seekBy}
          duration={duration}
          currentTime={time}
        />
        <MediaDownload className="icon-btn nodrag" url={url} downloadUrl={downloadUrl} title={t("ダウンロード")}>
          <Download size={13} />
        </MediaDownload>
        <div className="au-more-wrap">
          <button ref={moreRef} className="icon-btn nodrag" aria-label={t("その他")} onClick={openMenu}>
            <MoreHorizontal size={13} />
          </button>
          {menuOpen &&
            anchor &&
            createPortal(
              // Portal to document.body: a fixed-position descendant of the TRANSFORMED
              // ReactFlow viewport uses that ancestor's coordinate space and stays inside
              // the clipping subtree. Portaling out makes viewport coordinates truthful.
              <>
                <button
                  style={{
                    position: "fixed",
                    inset: 0,
                    zIndex: 39,
                    background: "none",
                    border: "none",
                    cursor: "default",
                  }}
                  onClick={() => setMenuOpen(false)}
                  aria-hidden
                />
                <div
                  className="ctx-menu au-menu"
                  style={{
                    left: Math.max(8, Math.min(anchor.x - 200, window.innerWidth - 216)),
                    top: Math.max(8, Math.min(anchor.y + 6, window.innerHeight - 100)),
                  }}
                >
                  <MediaDownload
                    className="ctx-item"
                    url={url}
                    downloadUrl={downloadUrl}
                    onClick={() => setMenuOpen(false)}
                  >
                    <Download size={14} />
                    {t("ダウンロード")}
                  </MediaDownload>
                  <a
                    className="ctx-item"
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    onClick={() => setMenuOpen(false)}
                  >
                    <MoreHorizontal size={14} />
                    {t("新しいタブで開く")}
                  </a>
                </div>
              </>,
              document.body,
            )}
        </div>
      </div>
      {playError ? (
        <div className="au-play-error nodrag">{t("再生を開始できませんでした。もう一度お試しください。")}</div>
      ) : null}
      {voiceName ? (
        <div className="au-voice-chip nodrag" title={t("ボイス: {{name}}", { name: voiceName })}>
          <AudioLines size={11} />
          <span>{voiceName}</span>
        </div>
      ) : null}
    </div>
  );
}

import { MediaLoadingSurface } from "./media-loading";
import { MediaDownload } from "./media-download";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Play, Pause, Volume2, VolumeX, Maximize, Minimize, Download } from "lucide-react";
import { formatClock } from "./audio-player";
import { useTranslation } from "react-i18next";

// Controls reflect only the actual loaded video, never a planned composition.
export function VideoPlayer({
  url,
  downloadUrl,
  volume = 1,
  muted = false,
  onPosition,
  overlay = false,
  mediaAction,
  onSurfaceClick,
  onRefreshUrl,
  refreshNonce = null,
  sourceId = null,
  loadingPresentation = false,
  onPresentationState,
  presentationIdentity,
}: {
  url: string;
  downloadUrl?: string | null;
  volume?: number;
  muted?: boolean;
  onPosition?: (p: { t: number; d: number }) => void;
  overlay?: boolean;
  mediaAction?: ReactNode;
  onSurfaceClick?: () => void;
  onRefreshUrl?: (nonce: number) => Promise<void>;
  refreshNonce?: number | null;
  sourceId?: string | null;
  presentationIdentity?: string;
  loadingPresentation?: boolean;
  onPresentationState?: (state: "loading" | "ready" | "failed") => void;
}) {
  const { t } = useTranslation();
  const presentedElement = useRef<HTMLVideoElement | null>(null);
  const [presented, setPresented] = useState<string | null>(null);
  const presentationKey = JSON.stringify([presentationIdentity, sourceId, url]);
  const presentationNow = useRef(presentationKey);
  presentationNow.current = presentationKey;
  const reportPresentation = useRef(onPresentationState);
  reportPresentation.current = onPresentationState;
  useEffect(() => {
    reportPresentation.current?.("loading");
    if (video.current?.readyState && video.current.readyState >= 2) frameReady(video.current);
  }, [presentationKey]);
  const video = useRef<HTMLVideoElement>(null);
  const box = useRef<HTMLDivElement>(null);
  // PRV: optional surface click (large preview). Guarded by press position so a
  // press that turns into a node drag never fires it.
  const surfaceDown = useRef<{ x: number; y: number } | null>(null);
  const generation = useRef(0);
  const live = useRef(false);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState(false);
  const [fullscreenError, setFullscreenError] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [quiet, setQuiet] = useState(muted);
  const [level, setLevel] = useState(volume);
  // VID playback recovery. A stale presigned URL (3600s) fails at segment
  // fetch time, surfacing as a media error or - on some engines (Mac WebKit)
  // - as waiting/stalled with NO error event. Recovery asks the editor to
  // re-read the SAME run/asset (fresh signed URL); the editor self-validates
  // and writes the fresh URL plus our request nonce into the node data.
  //
  // SOURCE IDENTITY is the shown run/asset (sourceId prop), NOT the signed
  // URL: a url change with the same sourceId is a re-sign of the SAME
  // output - our heal landing, an editor re-sign, or a heal landing after
  // its 4s request timeout (late landings are still recognized) - and keeps
  // the recovery budget. Only a sourceId change (history re-select, new
  // output, node switch) starts a new episode and clears source-specific
  // state, INCLUDING play intent, so a newly selected output never inherits
  // playback from the previous one. Position survives a re-sign via
  // lastPos, the LIVE tracked position: a seek during the refresh is what
  // gets restored, not the position at request time. Play intent is read
  // LIVE (wantPlaying) at metadata time, so a pause during the refresh
  // wins. Bounded: one automatic refresh per episode plus an absolute cap
  // of 3 per source; an episode ends after 2s of REAL playing advancement
  // (seeking does not count, wall clock does not count, play events do not
  // count), on a source change, or on manual retry (user-paced episode).
  // lastPos is captured only from a metadata-ready element: an unready
  // remount reports a default 0 that is DOM state, not a user position. An
  // explicit slider seek records its TARGET directly (its own signal), so
  // the intent survives even when the element cannot seek right now (e.g.
  // errored while a refresh is in flight).
  const refreshAttempts = useRef(0);
  const healTotal = useRef(0); // absolute per-source cap: 3 automatic heals, then manual retry only
  const playedMs = useRef(0); // ms of actual playing advancement since the last recovery
  const lastTickAt = useRef(0);
  const recovering = useRef(false);
  const healSeq = useRef(0);
  const healReq = useRef<{ nonce: number } | null>(null);
  const sidNow = () => sourceId ?? url;
  const sourceRef = useRef<string | null>(null); // source identity of the committed episode
  const failedHealEpisode = useRef<string | null>(null);
  const failedEpisode = () => failedHealEpisode.current === JSON.stringify([sidNow(), absUrl(url)]);
  const committedUrlRef = useRef<string | null>(null); // last url this source committed - key={url} remounts the element with the NEW src already set, so el.src cannot say whether the url changed
  const lastPos = useRef<{ sid: string; url: string; t: number } | null>(null); // live tracked position, source-scoped
  const absUrl = (u: string) => {
    try {
      return new URL(u, window.location.href).href;
    } catch {
      return u;
    }
  };
  // The user's play intent: set when playback is requested, cleared on pause/
  // ended. A failure mid-play (e.g. stale URL dies on the next segment)
  // recovers and resumes only when this is still set.
  const wantPlaying = useRef(false);
  useEffect(() => {
    const el = video.current;
    live.current = true;
    generation.current++;
    const committed = absUrl(url);
    // Classification compares the PREVIOUS COMMITTED url (the element was
    // remounted by key={url} with the new src already set, so el.src would
    // report "unchanged" for an on-time heal landing).
    const urlChanged = committedUrlRef.current !== committed;
    committedUrlRef.current = committed;
    // Skip the reload when the element already carries exactly this URL
    // (mount via key remount, or the heal landing); assigning an identical
    // src would re-run the load and drop the restored position.
    if (el) {
      try {
        if (absUrl(el.src || "") !== committed) el.src = url;
      } catch {
        el.src = url;
      }
    }

    const sid = sidNow();
    if (sourceRef.current !== sid || urlChanged) failedHealEpisode.current = null;
    let failedHeal = false;
    if (sourceRef.current !== sid) {
      // A different output took the node (history re-select, new output,
      // node switch): fresh episode. Source-specific state - including play
      // intent - does not carry over.
      sourceRef.current = sid;
      healReq.current = null;
      lastPos.current = null;
      wantPlaying.current = false;
      refreshAttempts.current = 0;
      healTotal.current = 0;
      playedMs.current = 0;
    } else if (healReq.current && refreshNonce === healReq.current.nonce) {
      // Our request came back. A changed URL is the heal landing (position
      // and live intent are restored by onLoadedMetadata); an UNCHANGED URL
      // means the refresh had nothing new to offer: bounded visible
      // failure, no loop.
      failedHeal = !urlChanged;
      if (failedHeal) failedHealEpisode.current = JSON.stringify([sid, committed]);
      healReq.current = null;
      if (!failedHeal) {
        lastAdvanceAt.current = Date.now();
        lastLoadAt.current = Date.now();
      } // resumed load gets a fresh stall/fetch grace window
    }

    setTime(0);
    setDuration(0);
    setPlaying(false);
    setError(failedHeal || failedEpisode());
    setFullscreenError(false);
    onPosition?.({ t: 0, d: 0 });
    return () => {
      live.current = false;
      generation.current++;
      if (el) {
        el.pause();
        el.removeAttribute("src");
        el.load();
      }
    };
  }, [url, refreshNonce, sourceId]);
  // Unmount-only cleanup for the heal request: the url effect's cleanup runs
  // on EVERY url change - including the heal landing itself - so it must not
  // touch healReq; only a real unmount abandons an in-flight request.
  useEffect(
    () => () => {
      healReq.current = null;
      lastPos.current = null;
      wantPlaying.current = false;
    },
    [],
  );
  const current = (el: HTMLVideoElement | null) => live.current && el !== null && el === video.current;
  const retry = () => {
    const el = video.current;
    if (!current(el) || !el) return;
    failedHealEpisode.current = null;
    wantPlaying.current = true;
    lastAdvanceAt.current = Date.now();
    lastPos.current = null;
    if (onRefreshUrl) {
      refreshAttempts.current = 0;
      healTotal.current = 0;
      playedMs.current = 0;
      void recover();
      return;
    }

    generation.current++;
    el.pause();
    setTime(0);
    setDuration(0);
    setPlaying(false);
    setError(false);
    onPosition?.({ t: 0, d: 0 });
    el.removeAttribute("src");
    el.load();
    el.src = url;
    el.load();
  };
  // Recover from a stale/again-playable source: ask the editor for a fresh
  // signed URL for the SAME run/asset. Nothing about position or play
  // intent is captured at request time - the landing restores the LIVE
  // tracked position and LIVE intent (onLoadedMetadata), so a seek or a
  // pause during the refresh is honored.
  // Request a heal. The editor re-reads the SAME run/asset and, only if all
  // of its live revalidation passes, writes the fresh URL together with our
  // nonce into the node data; that write drives the reload here (see the url
  // effect above). If the heal never lands within 4s (stale request,
  // superseded selection, network failure), fail visibly. A LATE landing
  // after that timeout is still recognized as the same source (position
  // restored, budget kept) and clears the error at metadata.
  const recover = async () => {
    const el = video.current;
    if (!current(el) || !el || recovering.current) return;
    if (!onRefreshUrl || refreshAttempts.current >= 1 || healTotal.current >= 3) {
      setError(true);
      return;
    }

    recovering.current = true;
    refreshAttempts.current++;
    healTotal.current++;
    playedMs.current = 0;
    const nonce = ++healSeq.current;
    healReq.current = { nonce };
    window.setTimeout(() => {
      if (!live.current) return;
      if (healReq.current?.nonce === nonce) {
        healReq.current = null;
        setError(true);
      }
    }, 4000);
    try {
      await onRefreshUrl(nonce);
    } catch {
      /* the 4s timeout surfaces the failure visibly */
    } finally {
      recovering.current = false;
    }
  };
  useEffect(() => {
    setQuiet(muted);
    setLevel(volume);
    if (video.current) {
      video.current.muted = muted;
      video.current.volume = volume;
    }
  }, [muted, volume, url]);
  // Stall watchdog: some engines (observed Mac WebKit 27.2) die mid-play
  // with waiting/stalled and NO error event - gray frame, duration kept,
  // no overlay. While the user wants playback, no currentTime advancement
  // for 3s with insufficient buffered data (and not at end) is the same
  // failure and routes into the same bounded recovery episode. Time
  // advancement, pauses, seeks (user pause clears wantPlaying) and errors
  // all suppress it; after the one bounded heal fails, the visible overlay
  // is shown instead of looping.
  const lastTime = useRef(-1);
  const lastAdvanceAt = useRef(0);
  const lastLoadAt = useRef(0);
  const lastLoadSig = useRef(""); // fetch progress (readyState/buffered) for the dead-loader deadline
  useEffect(() => {
    const id = window.setInterval(() => {
      const el = video.current;
      if (!current(el) || !el) return;
      const now = Date.now();
      const bufEnd = el.buffered.length ? el.buffered.end(el.buffered.length - 1) : -1;
      const loadSig = el.readyState + ":" + bufEnd;
      if (loadSig !== lastLoadSig.current) {
        lastLoadSig.current = loadSig;
        lastLoadAt.current = now;
      }

      const dpos = el.currentTime - lastTime.current;
      const dt = lastTickAt.current ? now - lastTickAt.current : 0;
      // Count only PLAUSIBLE CONTINUOUS media advancement: playing, not
      // seeking, data flowing, bounded tick gap (background/stall gaps
      // excluded), and the position delta matching real-time playback
      // (seek jumps excluded). Credit the media delta, never the wall tick.
      if (
        dpos > 0 &&
        !el.paused &&
        !el.seeking &&
        el.readyState >= 2 &&
        dt > 0 &&
        dt <= 1500 &&
        dpos <= dt / 1000 + 0.3
      ) {
        playedMs.current += Math.min(dpos * 1000, dt);
      }

      lastTickAt.current = now;
      // Only a metadata-ready element carries a real position: a freshly
      // remounted (pre-metadata) element reports a DEFAULT 0 that is DOM
      // state, not user intent - recording it would clobber the restore
      // target before onLoadedMetadata can consume it. An explicit user
      // seek (including to 0) is only possible on a ready element.
      if (el.readyState >= 1) lastPos.current = { sid: sidNow(), url: absUrl(el.src || ""), t: el.currentTime };
      if (dpos !== 0) {
        lastTime.current = el.currentTime;
        lastAdvanceAt.current = now;
      }

      if (refreshAttempts.current > 0 && playedMs.current >= 2000) refreshAttempts.current = 0;
      if (!wantPlaying.current || el.paused || el.error || recovering.current) return;
      const d = Number.isFinite(el.duration) ? el.duration : 0;
      if (d <= 0 || el.currentTime >= d - 0.05) return;
      if (el.readyState >= 3) return;
      // Still fetching (e.g. rebuffering after a heal landing) is not a
      // dead stall - but only while the fetch makes progress. A loader stuck
      // NETWORK_LOADING with no readyState/buffered progress past the
      // deadline is the same failure and recovers (bounded, not excluded).
      if (el.networkState === 2 && now - lastLoadAt.current < 5000) return;
      if (lastAdvanceAt.current && now - lastAdvanceAt.current > 3000) void recover();
    }, 1000);
    return () => window.clearInterval(id);
  }, [url, sourceId]);
  const update = () => {
    const v = video.current;
    if (!current(v) || !v) return;
    const d = Number.isFinite(v.duration) ? v.duration : 0;
    if (v.readyState >= 1) lastPos.current = { sid: sidNow(), url: absUrl(v.src || ""), t: v.currentTime };
    setTime(v.currentTime); // zero is a valid explicit seek target and must replace the old restore target
    const dd = d;
    setDuration(dd);
    onPosition?.({ t: v.currentTime, d });
  };
  // Track fullscreen state from the platform events so the icon/label stay
  // correct even when fullscreen ends another way (Esc, native Done button).
  // Covers the standard element fullscreen and iPhone Safari's video-only
  // webkit fullscreen.
  useEffect(() => {
    const el = video.current;
    const sync = () => {
      if (live.current)
        setFullscreen(
          document.fullscreenElement === box.current ||
            !!(el && (el as HTMLVideoElement & { webkitDisplayingFullscreen?: boolean }).webkitDisplayingFullscreen),
        );
    };
    document.addEventListener("fullscreenchange", sync);
    el?.addEventListener("webkitbeginfullscreen", sync);
    el?.addEventListener("webkitendfullscreen", sync);
    return () => {
      document.removeEventListener("fullscreenchange", sync);
      el?.removeEventListener("webkitbeginfullscreen", sync);
      el?.removeEventListener("webkitendfullscreen", sync);
    };
  }, [url]);
  const toggleFullscreen = () => {
    const el = video.current;
    const token = generation.current;
    const target = box.current;
    const native = el as
      | (HTMLVideoElement & {
          webkitDisplayingFullscreen?: boolean;
          webkitEnterFullscreen?: () => void;
          webkitExitFullscreen?: () => void;
        })
      | null;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
      return;
    }

    if (native?.webkitDisplayingFullscreen) {
      native.webkitExitFullscreen?.();
      return;
    }

    if (target?.requestFullscreen)
      void target.requestFullscreen().catch(() => {
        if (current(el) && generation.current === token) setFullscreenError(true);
      });
    else if (native?.webkitEnterFullscreen) native.webkitEnterFullscreen();
    else if (current(el)) setFullscreenError(true);
  };
  useEffect(() => {
    if (error) reportPresentation.current?.("failed");
    else if (loadingPresentation && presented !== presentationKey) reportPresentation.current?.("loading");
  }, [error, loadingPresentation, presented, presentationKey]);
  const frameReady = (el: HTMLVideoElement) => {
    const identity = presentationKey;
    // Metadata is not readiness. Wait until current element has frame data,
    // then allow a frame to paint. Never let old-source callbacks clear loading.
    if (!current(el) || el.readyState < 2 || failedEpisode()) return;
    let settled = false;
    let ticket: number | undefined;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (ticket !== undefined) el.cancelVideoFrameCallback?.(ticket);
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (
            current(el) &&
            presentationNow.current === identity &&
            el.readyState >= 2 &&
            !el.error &&
            !failedEpisode()
          ) {
            presentedElement.current = el;
            setPresented(identity);
            reportPresentation.current?.("ready");
          }
        }),
      );
    };
    if (typeof el.requestVideoFrameCallback === "function" && presentedElement.current !== el) {
      ticket = el.requestVideoFrameCallback(finish);
      // A paused first frame may already have presented before registration;
      // rVFC then waits for a future frame forever. Current loaded frame data
      // plus two render frames is the fallback, never metadata alone.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (
            current(el) &&
            presentationNow.current === identity &&
            el.paused &&
            el.readyState >= 2 &&
            el.videoWidth > 0
          )
            finish();
        }),
      );
    } else finish();
  };
  const toggle = () => {
    const v = video.current;
    if (!current(v) || !v) return;
    const token = ++generation.current;
    if (failedEpisode()) {
      setError(true);
      return;
    }

    if (v.paused) {
      setError(false);
      wantPlaying.current = true;
      lastAdvanceAt.current = Date.now();
      if (v.error) {
        void recover();
        return;
      }

      void v.play().catch(() => {
        if (current(v) && generation.current === token) setError(true);
      });
    } else {
      wantPlaying.current = false;
      v.pause();
    }
  };
  return (
    <div
      ref={box}
      className={`vid-player nodrag${overlay ? " vid-overlay" : ""}${mediaAction ? " vid-with-action" : ""}`}
    >
      <video
        key={url}
        ref={video}
        src={url}
        playsInline
        disableRemotePlayback
        preload="auto"
        muted={quiet}
        data-surface-click={onSurfaceClick ? "" : undefined}
        onPointerDown={(e) => {
          if (onSurfaceClick) surfaceDown.current = { x: e.clientX, y: e.clientY };
        }}
        onClick={(e) => {
          if (!onSurfaceClick) return;
          const p = surfaceDown.current;
          surfaceDown.current = null;
          if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 6) return;
          onSurfaceClick();
        }}
        onVolumeChange={(e) => {
          if (!current(e.currentTarget)) return;
          setQuiet(e.currentTarget.muted);
          setLevel(e.currentTarget.volume);
        }}
        onLoadedData={(e) => frameReady(e.currentTarget)}
        onCanPlay={(e) => frameReady(e.currentTarget)}
        onSeeked={(e) => frameReady(e.currentTarget)}
        onLoadedMetadata={(e) => {
          if (!current(e.currentTarget)) return;
          const el = e.currentTarget;
          el.volume = volume;
          // Safari can stop after metadata on a paused video. Ask for the first
          // decodable frame without autoplay or changing a restored playback position.
          if (
            el.paused &&
            el.currentTime === 0 &&
            Number.isFinite(el.duration) &&
            el.duration > 0.01 &&
            !lastPos.current &&
            !wantPlaying.current
          ) {
            try {
              el.currentTime = Math.min(0.001, el.duration / 2);
            } catch {}
          }

          setError(failedEpisode());
          const sid = sidNow();
          if (sourceRef.current === sid) {
            if (lastPos.current && lastPos.current.sid === sid && lastPos.current.url !== absUrl(el.src)) {
              const t0 = lastPos.current.t;
              if (Number.isFinite(el.duration) && el.duration > 0) el.currentTime = Math.min(t0, el.duration);
            }

            if (wantPlaying.current && !failedEpisode())
              void el.play().catch(() => {
                if (current(el)) setError(true);
              });
          }

          update();
        }}
        onTimeUpdate={(e) => {
          if (current(e.currentTarget)) update();
        }}
        onPlay={(e) => {
          if (current(e.currentTarget)) setPlaying(true);
        }}
        onPause={(e) => {
          if (current(e.currentTarget)) setPlaying(false);
        }}
        onEnded={(e) => {
          if (current(e.currentTarget)) {
            setPlaying(false);
            wantPlaying.current = false;
          }
        }}
        onError={(e) => {
          if (current(e.currentTarget)) {
            setPlaying(false);
            if (onRefreshUrl && refreshAttempts.current < 1 && healTotal.current < 3 && !recovering.current) {
              void recover();
            } else setError(true);
          }
        }}
      />
      {loadingPresentation && presented !== presentationKey && !error && <MediaLoadingSurface />}
      {mediaAction && <div className="vid-media-action">{mediaAction}</div>}
      {overlay && (
        <>
          <MediaDownload
            className="vid-overlay-download"
            url={url}
            downloadUrl={downloadUrl}
            aria-label={t("動画をダウンロード")}
          >
            <Download size={14} />
          </MediaDownload>
          <button
            className="vid-overlay-speaker"
            aria-label={quiet ? t("動画のミュート解除") : t("動画をミュート")}
            onClick={() => {
              if (video.current) video.current.muted = !quiet;
            }}
          >
            {quiet ? <VolumeX size={14} /> : <Volume2 size={14} />}
          </button>
        </>
      )}
      <div className="vid-controls">
        <button aria-label={playing ? t("動画を一時停止") : t("動画を再生")} onClick={toggle}>
          {playing ? <Pause size={13} /> : <Play size={13} />}
        </button>
        <span className="vid-time">
          {formatClock(time)} / {formatClock(duration)}
        </span>
        <input
          aria-label={t("動画の再生位置")}
          title={t("再生位置")}
          type="range"
          min={0}
          max={duration || 1}
          step={0.01}
          value={Math.min(time, duration || 1)}
          disabled={!duration}
          onChange={(e) => {
            if (video.current) {
              const tgt = Number(e.target.value);
              lastPos.current = { sid: sidNow(), url: absUrl(video.current.src || ""), t: tgt };
              video.current.currentTime = tgt;
              update();
            }
          }}
        />
        <button
          aria-label={quiet ? t("動画のミュート解除") : t("動画をミュート")}
          onClick={() => {
            if (video.current) video.current.muted = !quiet;
          }}
        >
          {quiet ? <VolumeX size={13} /> : <Volume2 size={13} />}
        </button>
        <input
          className="vid-volume"
          aria-label={t("動画の再生音量")}
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={level}
          onChange={(e) => {
            if (video.current) video.current.volume = Number(e.target.value);
          }}
        />
        <MediaDownload
          tabIndex={overlay ? -1 : undefined}
          aria-hidden={overlay ? true : undefined}
          url={url}
          downloadUrl={downloadUrl}
          aria-label={t("動画をダウンロード")}
        >
          <Download size={13} />
        </MediaDownload>
        <button
          aria-label={fullscreen ? t("動画の全画面表示を終了") : t("動画を全画面表示")}
          onClick={toggleFullscreen}
        >
          {fullscreen ? <Minimize size={13} /> : <Maximize size={13} />}
        </button>
      </div>
      {fullscreenError && (
        <div className="vid-error" role="status">
          {t("全画面表示を開始できませんでした。")}
        </div>
      )}
      {error && (
        <div className="vid-error" role="status">
          {t("動画を再生できません。再試行するか、ダウンロードして確認してください。")}
          <button onClick={retry}>{t("再試行")}</button>
        </div>
      )}
    </div>
  );
}

import React, { useRef, useState } from 'react';
import {
  Archive,
  Captions,
  Clock,
  Download,
  Flame,
  Monitor,
  Pause,
  Play,
  AlertCircle,
} from 'lucide-react';
import type { GeneratedShort } from '../types';

interface ShortsGridProps {
  shorts: GeneratedShort[];
  downloadAllUrl?: string;
  isStillProcessing: boolean;
}

function formatSize(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const ShortCard: React.FC<{ short: GeneratedShort }> = ({ short }) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  const togglePlay = () => {
    const vid = videoRef.current;
    if (!vid) return;
    if (vid.paused) {
      void vid.play();
    } else {
      vid.pause();
    }
  };

  const handleDownloadMp4 = async () => {
    setDownloadError(null);
    setDownloading(true);
    try {
      const checkRes = await fetch(short.downloadUrl, { method: 'HEAD' });
      if (!checkRes.ok) {
        if (checkRes.status === 410) {
          throw new Error('Download link has expired. Please regenerate.');
        }
        throw new Error('Video file is unavailable.');
      }

      const link = document.createElement('a');
      link.href = short.downloadUrl;
      link.download = `short-${String(short.index).padStart(2, '0')}.mp4`;
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : 'Download failed.');
    } finally {
      setDownloading(false);
    }
  };

  return (
    <article className="glow-card glow-card-hover flex flex-col overflow-hidden rounded-2xl">
      {/* Vertical 9:16 Video Preview */}
      <div className="relative aspect-[9/16] w-full overflow-hidden bg-black">
        <video
          ref={videoRef}
          src={short.previewUrl}
          playsInline
          controls
          preload="metadata"
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
          onEnded={() => setIsPlaying(false)}
          className="h-full w-full object-contain"
        />

        {/* Top Badges */}
        <div className="pointer-events-none absolute left-3 right-3 top-3 flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1 rounded-full bg-black/70 px-2.5 py-1 text-xs font-semibold text-white backdrop-blur-md ring-1 ring-white/15">
            #{short.index}
          </span>

          <span className="inline-flex items-center gap-1 rounded-full bg-violet-600/85 px-2.5 py-1 text-xs font-semibold text-white backdrop-blur-md">
            <Flame className="h-3 w-3" />
            {short.viralScore}% Viral
          </span>
        </div>

        {/* Center Play/Pause Quick Button (when paused) */}
        {!isPlaying && (
          <button
            type="button"
            onClick={togglePlay}
            aria-label={`Play ${short.title}`}
            className="absolute left-1/2 top-1/2 flex h-14 w-14 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/65 text-white ring-1 ring-white/25 backdrop-blur-md transition hover:scale-110 hover:bg-violet-600/80"
          >
            <Play className="ml-0.5 h-6 w-6 fill-current" />
          </button>
        )}
      </div>

      {/* Metadata & Actions */}
      <div className="flex flex-1 flex-col justify-between p-4 sm:p-5">
        <div>
          <h3 className="line-clamp-2 font-display text-base font-semibold text-white">
            {short.title}
          </h3>
          <p className="mt-1.5 line-clamp-2 text-xs text-slate-400">{short.hook}</p>

          <div className="mt-3.5 flex flex-wrap gap-2 text-xs">
            <span className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#08080D] px-2.5 py-1 text-slate-300">
              <Clock className="h-3 w-3 text-violet-400" />
              {short.duration}s
            </span>
            <span className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#08080D] px-2.5 py-1 text-slate-300">
              <Monitor className="h-3 w-3 text-blue-400" />
              {short.resolutionLabel}
            </span>
            <span
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 ${
                short.hasCaptions
                  ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300'
                  : 'border-white/10 bg-[#08080D] text-slate-400'
              }`}
            >
              <Captions className="h-3 w-3" />
              {short.hasCaptions
                ? `Captions: ${short.captionLanguage}`
                : short.captionStyle === 'none'
                  ? 'No Captions'
                  : 'No Speech'}
            </span>
          </div>
        </div>

        <div className="mt-4 space-y-2 border-t border-white/10 pt-4">
          {downloadError && (
            <div className="flex items-center gap-1.5 text-xs text-rose-300">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>{downloadError}</span>
            </div>
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={togglePlay}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-[#08080D] px-3.5 py-2.5 text-xs font-semibold text-slate-200 transition hover:border-white/30 hover:text-white"
            >
              {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              {isPlaying ? 'Pause' : 'Play'}
            </button>

            <button
              type="button"
              disabled={downloading}
              onClick={() => void handleDownloadMp4()}
              className="gradient-primary gradient-primary-hover inline-flex flex-1 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold text-white shadow-lg shadow-violet-600/20 transition hover:brightness-110 disabled:opacity-60"
            >
              <Download className="h-3.5 w-3.5" />
              {downloading ? 'Preparing...' : `Download MP4 (${formatSize(short.fileSizeBytes)})`}
            </button>
          </div>
        </div>
      </div>
    </article>
  );
};

export const ShortsGrid: React.FC<ShortsGridProps> = ({
  shorts,
  downloadAllUrl,
  isStillProcessing,
}) => {
  const [zipError, setZipError] = useState<string | null>(null);

  if (shorts.length === 0) return null;

  const handleDownloadAll = async () => {
    if (!downloadAllUrl) return;
    setZipError(null);
    try {
      const link = document.createElement('a');
      link.href = downloadAllUrl;
      link.download = 'viral-shorts.zip';
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch {
      setZipError('Failed to start ZIP download.');
    }
  };

  return (
    <section className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-2xl font-bold text-white">
            Generated AI Shorts ({shorts.length})
          </h2>
          <p className="text-sm text-slate-400">
            {isStillProcessing
              ? 'More Shorts are rendering now — preview and download completed clips below.'
              : 'Ready-to-post vertical 9:16 videos with synchronized captions and emojis.'}
          </p>
        </div>

        {downloadAllUrl && !isStillProcessing && (
          <button
            type="button"
            onClick={() => void handleDownloadAll()}
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-violet-400/40 bg-violet-500/15 px-5 py-3 text-sm font-semibold text-white shadow-lg shadow-violet-600/15 transition hover:bg-violet-500/25"
          >
            <Archive className="h-4 w-4 text-violet-300" />
            Download All (ZIP)
          </button>
        )}
      </div>

      {zipError && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
          {zipError}
        </div>
      )}

      <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
        {shorts.map((short) => (
          <ShortCard key={short.id} short={short} />
        ))}
      </div>
    </section>
  );
};

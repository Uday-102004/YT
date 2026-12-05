import React, { useRef, useState } from 'react';
import {
  CheckCircle2,
  FileVideo,
  Link2,
  Loader2,
  UploadCloud,
  AlertCircle,
  X,
} from 'lucide-react';
import type { InputMethod, YouTubeMetadata } from '../types';
import { uploadVideoWithProgress, validateYouTubeUrl } from '../api';

interface VideoInputSectionProps {
  inputMethod: InputMethod;
  onInputMethodChange: (method: InputMethod) => void;
  youtubeUrl: string;
  onYoutubeUrlChange: (url: string) => void;
  youtubeMeta: YouTubeMetadata | null;
  onYoutubeMetaChange: (meta: YouTubeMetadata | null) => void;
  uploadState: {
    uploadId: string;
    originalName: string;
    sizeBytes: number;
  } | null;
  onUploadStateChange: (
    state: { uploadId: string; originalName: string; sizeBytes: number } | null
  ) => void;
  maxUploadMb: number;
  disabled: boolean;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

const YOUTUBE_REGEX = /^(https?:\/\/)?(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\/.+/i;

export const VideoInputSection: React.FC<VideoInputSectionProps> = ({
  inputMethod,
  onInputMethodChange,
  youtubeUrl,
  onYoutubeUrlChange,
  youtubeMeta,
  onYoutubeMetaChange,
  uploadState,
  onUploadStateChange,
  maxUploadMb,
  disabled,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [validatingUrl, setValidatingUrl] = useState(false);
  const [urlError, setUrlError] = useState<string | null>(null);

  const [dragActive, setDragActive] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadBytes, setUploadBytes] = useState({ loaded: 0, total: 0 });
  const [uploadError, setUploadError] = useState<string | null>(null);

  const handleValidateUrl = async (urlToCheck: string) => {
    const trimmed = urlToCheck.trim();
    if (!trimmed) {
      setUrlError(null);
      onYoutubeMetaChange(null);
      return;
    }
    if (!YOUTUBE_REGEX.test(trimmed)) {
      setUrlError('Please enter a valid YouTube URL (e.g. youtube.com/watch?v=... or youtu.be/...).');
      onYoutubeMetaChange(null);
      return;
    }

    setValidatingUrl(true);
    setUrlError(null);
    try {
      const meta = await validateYouTubeUrl(trimmed);
      onYoutubeMetaChange(meta);
    } catch (err) {
      onYoutubeMetaChange(null);
      setUrlError(err instanceof Error ? err.message : 'Invalid YouTube URL.');
    } finally {
      setValidatingUrl(false);
    }
  };

  const handleFileSelected = async (file: File) => {
    setUploadError(null);
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    const allowed = ['mp4', 'mov', 'webm', 'mkv', 'm4v'];
    if (!allowed.includes(ext) && !file.type.startsWith('video/')) {
      setUploadError('Unsupported format. Please upload an MP4, MOV, or WEBM video.');
      return;
    }
    if (file.size > maxUploadMb * 1024 * 1024) {
      setUploadError(`File exceeds the ${maxUploadMb}MB upload limit.`);
      return;
    }

    setUploading(true);
    setUploadProgress(0);
    setUploadBytes({ loaded: 0, total: file.size });
    onUploadStateChange(null);

    try {
      const res = await uploadVideoWithProgress(file, (pct, loaded, total) => {
        setUploadProgress(pct);
        setUploadBytes({ loaded, total });
      });
      onUploadStateChange(res);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  };

  return (
    <section className="glow-card glow-card-hover rounded-2xl p-5 sm:p-7">
      {/* Input Method Tabs */}
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-lg font-semibold text-white">1. Video Source</h2>
          <p className="text-sm text-slate-400">
            Paste a YouTube link or upload a video directly from your device.
          </p>
        </div>

        <div className="inline-grid grid-cols-2 rounded-xl border border-white/10 bg-[#08080D] p-1">
          <button
            type="button"
            disabled={disabled || uploading}
            onClick={() => onInputMethodChange('youtube')}
            className={`flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-all ${
              inputMethod === 'youtube'
                ? 'gradient-primary text-white shadow-lg shadow-violet-600/25'
                : 'text-slate-400 hover:text-white'
            } disabled:opacity-60`}
          >
            <Link2 className="h-4 w-4" />
            YouTube URL
          </button>

          <button
            type="button"
            disabled={disabled || uploading}
            onClick={() => onInputMethodChange('upload')}
            className={`flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-all ${
              inputMethod === 'upload'
                ? 'gradient-primary text-white shadow-lg shadow-violet-600/25'
                : 'text-slate-400 hover:text-white'
            } disabled:opacity-60`}
          >
            <UploadCloud className="h-4 w-4" />
            Upload Video
          </button>
        </div>
      </div>

      {/* Option A: YouTube URL */}
      {inputMethod === 'youtube' && (
        <div className="space-y-4">
          <div className="relative flex flex-col gap-3 sm:flex-row">
            <div className="relative flex-1">
              <Link2 className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="url"
                value={youtubeUrl}
                disabled={disabled}
                onChange={(e) => {
                  onYoutubeUrlChange(e.target.value);
                  setUrlError(null);
                  if (youtubeMeta) onYoutubeMetaChange(null);
                }}
                onBlur={() => {
                  if (youtubeUrl.trim() && !youtubeMeta) {
                    void handleValidateUrl(youtubeUrl);
                  }
                }}
                placeholder="https://www.youtube.com/watch?v=..."
                className="w-full rounded-xl border border-white/10 bg-[#08080D] py-3.5 pl-11 pr-10 text-sm text-white placeholder-slate-500 outline-none transition focus:border-violet-500 focus:ring-2 focus:ring-violet-500/25 disabled:opacity-60"
              />
              {youtubeUrl && !disabled && (
                <button
                  type="button"
                  onClick={() => {
                    onYoutubeUrlChange('');
                    onYoutubeMetaChange(null);
                    setUrlError(null);
                  }}
                  aria-label="Clear URL"
                  className="absolute right-3 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400 hover:bg-white/5 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>

            <button
              type="button"
              disabled={disabled || validatingUrl || !youtubeUrl.trim()}
              onClick={() => void handleValidateUrl(youtubeUrl)}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-violet-500/35 bg-violet-500/10 px-5 py-3.5 text-sm font-medium text-violet-200 transition hover:bg-violet-500/20 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {validatingUrl ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Checking...
                </>
              ) : (
                'Verify URL'
              )}
            </button>
          </div>

          {urlError && (
            <div className="flex items-start gap-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span>{urlError}</span>
            </div>
          )}

          {youtubeMeta && (
            <div className="flex items-center gap-4 rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-3.5">
              {youtubeMeta.thumbnailUrl && (
                <img
                  src={youtubeMeta.thumbnailUrl}
                  alt={youtubeMeta.title}
                  className="h-14 w-24 shrink-0 rounded-lg object-cover ring-1 ring-white/10"
                />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-xs font-medium text-emerald-400">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Valid YouTube Video
                </div>
                <p className="truncate text-sm font-semibold text-white">{youtubeMeta.title}</p>
                {youtubeMeta.authorName && (
                  <p className="truncate text-xs text-slate-400">{youtubeMeta.authorName}</p>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Option B: Upload Video */}
      {inputMethod === 'upload' && (
        <div className="space-y-4">
          <input
            ref={fileInputRef}
            type="file"
            accept=".mp4,.mov,.webm,.mkv,.m4v,video/mp4,video/quicktime,video/webm"
            className="hidden"
            disabled={disabled || uploading}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleFileSelected(file);
              e.target.value = '';
            }}
          />

          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (!disabled && !uploading) setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragActive(false);
              if (disabled || uploading) return;
              const file = e.dataTransfer.files?.[0];
              if (file) void handleFileSelected(file);
            }}
            onClick={() => {
              if (!disabled && !uploading) fileInputRef.current?.click();
            }}
            className={`group flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-9 text-center transition-all ${
              dragActive
                ? 'border-violet-400 bg-violet-500/10'
                : 'border-white/15 bg-[#08080D]/80 hover:border-violet-500/50 hover:bg-[#0c0d16]'
            } ${disabled || uploading ? 'cursor-not-allowed opacity-70' : ''}`}
          >
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-violet-500/20 to-blue-500/20 ring-1 ring-violet-500/30 transition group-hover:scale-105">
              <UploadCloud className="h-6 w-6 text-violet-300" />
            </div>
            <p className="text-sm font-medium text-white">
              Drag and drop your video here, or{' '}
              <span className="text-violet-400 underline underline-offset-4">browse files</span>
            </p>
            <p className="mt-1 text-xs text-slate-400">
              Supports MP4, MOV, and WEBM up to {maxUploadMb} MB
            </p>
          </div>

          {uploading && (
            <div className="rounded-xl border border-violet-500/30 bg-[#08080D] p-4">
              <div className="mb-2 flex items-center justify-between text-xs font-medium">
                <span className="flex items-center gap-2 text-violet-300">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Uploading video...
                </span>
                <span className="text-slate-300">
                  {uploadProgress}% ({formatBytes(uploadBytes.loaded)} / {formatBytes(uploadBytes.total)})
                </span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-white/10">
                <div
                  className="gradient-primary h-full rounded-full transition-all duration-150"
                  style={{ width: `${uploadProgress}%` }}
                />
              </div>
            </div>
          )}

          {uploadState && !uploading && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3">
              <div className="flex min-w-0 items-center gap-3">
                <FileVideo className="h-5 w-5 shrink-0 text-emerald-400" />
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-white">{uploadState.originalName}</p>
                  <p className="text-xs text-emerald-300">
                    Uploaded · {formatBytes(uploadState.sizeBytes)}
                  </p>
                </div>
              </div>
              {!disabled && (
                <button
                  type="button"
                  onClick={() => onUploadStateChange(null)}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
                  aria-label="Remove uploaded video"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
          )}

          {uploadError && (
            <div className="flex items-start gap-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span>{uploadError}</span>
            </div>
          )}
        </div>
      )}
    </section>
  );
};

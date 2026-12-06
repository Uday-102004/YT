import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { config } from '../config.js';
import type { VideoQuality } from '../types.js';

const require = createRequire(import.meta.url);

export interface YouTubeMetadata {
  videoId: string;
  title: string;
  authorName?: string;
  thumbnailUrl?: string;
  canonicalUrl: string;
}

export function extractYouTubeVideoId(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }

  const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
  const validId = /^[a-zA-Z0-9_-]{11}$/;

  if (host === 'youtu.be') {
    const id = parsed.pathname.split('/').filter(Boolean)[0];
    return id && validId.test(id) ? id : null;
  }

  if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
    if (parsed.pathname === '/watch') {
      const id = parsed.searchParams.get('v');
      return id && validId.test(id) ? id : null;
    }

    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length >= 2 && ['shorts', 'live', 'embed', 'v'].includes(segments[0])) {
      const id = segments[1];
      return id && validId.test(id) ? id : null;
    }
  }

  return null;
}

export async function fetchYouTubeMetadata(rawUrl: string): Promise<YouTubeMetadata> {
  const videoId = extractYouTubeVideoId(rawUrl);
  if (!videoId) {
    throw new Error('Please enter a valid YouTube video URL (watch, shorts, live, or youtu.be link).');
  }

  const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;

  // Use YouTube Data API v3 if configured (metadata only — never downloads video streams)
  if (config.youtubeApiKey) {
    try {
      const apiUrl = `https://www.googleapis.com/youtube/v3/videos?part=snippet&id=${encodeURIComponent(videoId)}&key=${encodeURIComponent(config.youtubeApiKey)}`;
      const res = await fetch(apiUrl);
      if (res.ok) {
        const data = (await res.json()) as {
          items?: Array<{
            snippet?: {
              title?: string;
              channelTitle?: string;
              thumbnails?: { high?: { url?: string }; medium?: { url?: string } };
            };
          }>;
        };
        const item = data.items?.[0]?.snippet;
        if (item?.title) {
          return {
            videoId,
            title: item.title,
            authorName: item.channelTitle,
            thumbnailUrl: item.thumbnails?.high?.url || item.thumbnails?.medium?.url,
            canonicalUrl,
          };
        }
      }
    } catch {
      // Fall through to oEmbed
    }
  }

  // Fallback to official YouTube oEmbed endpoint for metadata validation
  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`;
    const res = await fetch(oembedUrl);
    if (res.ok) {
      const data = (await res.json()) as {
        title?: string;
        author_name?: string;
        thumbnail_url?: string;
      };
      return {
        videoId,
        title: data.title || `YouTube Video (${videoId})`,
        authorName: data.author_name,
        thumbnailUrl: data.thumbnail_url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        canonicalUrl,
      };
    }
  } catch {
    // Allow downstream yt-dlp check to determine accessibility
  }

  return {
    videoId,
    title: `YouTube Video (${videoId})`,
    thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    canonicalUrl,
  };
}

function resolveYtDlpBinary(): string {
  if (config.ytdlpPath && existsSync(config.ytdlpPath)) {
    return config.ytdlpPath;
  }

  if (process.platform !== 'win32') {
    for (const candidate of ['/usr/local/bin/yt-dlp', '/usr/bin/yt-dlp']) {
      if (existsSync(candidate)) return candidate;
    }
  }

  try {
    const pkgPath = require.resolve('yt-dlp-exec/package.json');
    const pkgDir = path.dirname(pkgPath);
    const binName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
    const candidate = path.join(pkgDir, 'bin', binName);
    if (existsSync(candidate)) {
      return candidate;
    }
  } catch {
    // Fall back to PATH
  }

  return 'yt-dlp';
}

function selectYtDlpFormat(quality: VideoQuality): string {
  if (quality === '720p') {
    return 'bestvideo[height<=720][vcodec^=avc1][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/best[height<=720]/best';
  }
  if (quality === '1080p') {
    return 'bestvideo[height<=1080][vcodec^=avc1][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/best[height<=1080]/best';
  }
  return 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best';
}

export async function downloadYouTubeVideo(
  rawUrl: string,
  outDir: string,
  quality: VideoQuality = 'max',
  onProgress?: (pct: number, detail: string) => void
): Promise<{ filePath: string; title: string }> {
  const metadata = await fetchYouTubeMetadata(rawUrl);
  await fs.mkdir(outDir, { recursive: true });

  const ytDlpBin = resolveYtDlpBinary();
  const outputTemplate = path.join(outDir, 'source.%(ext)s');
  const ffmpegDir = path.dirname(config.ffmpegPath);

  const args = [
    '--no-playlist',
    '--no-warnings',
    '--concurrent-fragments',
    '8',
    '--newline',
    '--ffmpeg-location',
    ffmpegDir,
    '-f',
    selectYtDlpFormat(quality),
    '--merge-output-format',
    'mp4',
    '-o',
    outputTemplate,
  ];

  if (config.ytdlpCookiesFile && existsSync(config.ytdlpCookiesFile)) {
    args.push('--cookies', config.ytdlpCookiesFile);
  } else if (config.ytdlpCookiesFromBrowser) {
    args.push('--cookies-from-browser', config.ytdlpCookiesFromBrowser);
  }

  args.push(metadata.canonicalUrl);

  await new Promise<void>((resolve, reject) => {
    const child = spawn(ytDlpBin, args, { windowsHide: true });
    let stderr = '';

    const handleLine = (line: string) => {
      const pctMatch = line.match(/\[download\]\s+(\d+(?:\.\d+)?)%/);
      if (pctMatch && onProgress) {
        const pct = Math.min(100, Math.max(0, Number(pctMatch[1])));
        onProgress(pct, line.replace(/^\[download\]\s*/, '').trim());
      }
    };

    let outBuf = '';
    child.stdout.on('data', (chunk: Buffer) => {
      outBuf += chunk.toString('utf8');
      const lines = outBuf.split(/[\r\n]+/);
      outBuf = lines.pop() ?? '';
      for (const l of lines) handleLine(l);
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      reject(
        new Error(
          `Could not run yt-dlp (${err.message}). Please upload your video file directly or configure YTDLP_PATH in .env.`
        )
      );
    });

    child.on('close', (code) => {
      if (code === 0) {
        resolve();
        return;
      }

      const lower = stderr.toLowerCase();
      if (lower.includes('sign in') || lower.includes('bot') || lower.includes('cookies')) {
        reject(
          new Error(
            'YouTube requires sign-in/verification for this URL. Set YTDLP_COOKIES_FROM_BROWSER=chrome (or edge/firefox) or YTDLP_COOKIES_FILE in .env for authorized access, or upload an MP4/MOV/WEBM file directly.'
          )
        );
        return;
      }
      if (lower.includes('private') || lower.includes('unavailable') || lower.includes('drm')) {
        reject(
          new Error(
            'This YouTube video is private, unavailable, or protected. Please use an accessible public video or upload your video directly.'
          )
        );
        return;
      }

      const tail = stderr.trim().split('\n').slice(-4).join(' ');
      reject(
        new Error(
          `Unable to acquire video from YouTube URL (${tail || `exit code ${code}`}). Try uploading the video file directly.`
        )
      );
    });
  });

  const files = await fs.readdir(outDir);
  const videoFile = files.find((f) => f.startsWith('source.') && !f.endsWith('.part'));
  if (!videoFile) {
    throw new Error('YouTube download finished but no output video file was produced.');
  }

  return {
    filePath: path.join(outDir, videoFile),
    title: metadata.title,
  };
}

import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import type { VideoProbeInfo, VideoQuality } from '../types.js';

function runProcess(
  bin: string,
  args: string[],
  onStderrLine?: (line: string) => void
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    let stderrBuf = '';

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });

    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stderr += text;
      if (onStderrLine) {
        stderrBuf += text;
        const lines = stderrBuf.split(/[\r\n]+/);
        stderrBuf = lines.pop() ?? '';
        for (const line of lines) {
          if (line.trim()) onStderrLine(line.trim());
        }
      }
    });

    child.on('error', (err) => {
      reject(new Error(`Failed to start ${path.basename(bin)}: ${err.message}`));
    });

    child.on('close', (code) => {
      if (onStderrLine && stderrBuf.trim()) {
        onStderrLine(stderrBuf.trim());
      }
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        const tail = stderr.trim().split('\n').slice(-8).join('\n');
        reject(new Error(`${path.basename(bin)} exited with code ${code}: ${tail}`));
      }
    });
  });
}

function parseFrameRate(raw?: string): number {
  if (!raw) return 30;
  if (raw.includes('/')) {
    const [num, den] = raw.split('/').map(Number);
    if (den > 0 && Number.isFinite(num / den)) return num / den;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 30;
}

export async function probeVideo(videoPath: string): Promise<VideoProbeInfo> {
  const { stdout } = await runProcess(config.ffprobePath, [
    '-v',
    'quiet',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    videoPath,
  ]);

  const parsed = JSON.parse(stdout) as {
    format?: { duration?: string; bit_rate?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      avg_frame_rate?: string;
      r_frame_rate?: string;
      sample_rate?: string;
      duration?: string;
    }>;
  };

  const streams = parsed.streams ?? [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');

  if (!videoStream || !videoStream.width || !videoStream.height) {
    throw new Error('No valid video stream found in the provided file.');
  }

  const duration = Number(parsed.format?.duration || videoStream.duration || 0);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error('Could not determine video duration.');
  }

  return {
    duration,
    width: videoStream.width,
    height: videoStream.height,
    fps: parseFrameRate(videoStream.avg_frame_rate || videoStream.r_frame_rate),
    hasAudio: Boolean(audioStream),
    audioCodec: audioStream?.codec_name,
    sampleRate: audioStream?.sample_rate ? Number(audioStream.sample_rate) : undefined,
    videoCodec: videoStream.codec_name,
    bitrate: parsed.format?.bit_rate ? Number(parsed.format.bit_rate) : undefined,
  };
}

function makeEven(n: number): number {
  const rounded = Math.floor(n);
  return Math.max(2, rounded - (rounded % 2));
}

export interface TargetResolution {
  width: number;
  height: number;
  label: string;
  use45Frame: boolean;
  cropW: number;
  cropH: number;
  fgW: number;
  fgH: number;
  bgCropW: number;
  bgCropH: number;
}

/**
 * Computes genuine 9:16 output dimensions without upscaling the foreground frame.
 * For landscape/square sources (> 4:5), crops the main video to a wider 4:5 frame
 * centered inside the 9:16 vertical canvas so the main subject stays clearly visible.
 */
export function computeTargetResolution(
  sourceW: number,
  sourceH: number,
  quality: VideoQuality
): TargetResolution {
  const outputRatio = 9 / 16;
  const frame45Ratio = 4 / 5;
  const sourceRatio = sourceW / sourceH;
  const use45Frame = sourceRatio > frame45Ratio + 0.02;

  const tierMaxWidth: Record<VideoQuality, number> = {
    '720p': 720,
    '1080p': 1080,
    '4k': 2160,
    max: 2160,
  };
  const capW = tierMaxWidth[quality] ?? 2160;

  if (use45Frame) {
    const cropH = makeEven(sourceH);
    const cropW = Math.min(makeEven(sourceW), makeEven(cropH * frame45Ratio));

    const bgCropH = makeEven(sourceH);
    const bgCropW = Math.min(makeEven(sourceW), makeEven(bgCropH * outputRatio));

    const fgW = makeEven(Math.min(cropW, capW));
    const fgH = makeEven(Math.min(cropH, Math.round(fgW / frame45Ratio)));

    const outW = fgW;
    const outH = makeEven(outW / outputRatio);

    let label: string;
    if (outW >= 2160) {
      label = `4K 9:16 (${outW}×${outH} · 4:5)`;
    } else if (fgH >= 2160) {
      label = `2160p 9:16 (${outW}×${outH} · 4:5)`;
    } else if (outW >= 1080) {
      label = `1080p 9:16 (${outW}×${outH} · 4:5)`;
    } else if (fgH >= 1080) {
      label = `1080p Native (${outW}×${outH} · 4:5)`;
    } else if (outW >= 720) {
      label = `720p 9:16 (${outW}×${outH} · 4:5)`;
    } else {
      label = `${fgH}p 9:16 (${outW}×${outH} · 4:5)`;
    }

    return {
      width: outW,
      height: outH,
      label,
      use45Frame: true,
      cropW,
      cropH,
      fgW,
      fgH,
      bgCropW,
      bgCropH,
    };
  }

  // Already vertical (<= 4:5): crop directly to full-bleed 9:16
  let cropW: number;
  let cropH: number;
  if (sourceRatio >= outputRatio) {
    cropH = makeEven(sourceH);
    cropW = makeEven(cropH * outputRatio);
  } else {
    cropW = makeEven(sourceW);
    cropH = makeEven(cropW / outputRatio);
  }
  cropW = Math.min(cropW, makeEven(sourceW));
  cropH = Math.min(cropH, makeEven(sourceH));

  const outW = makeEven(Math.min(cropW, capW));
  const outH = makeEven(Math.min(cropH, Math.round(outW / outputRatio)));

  let label: string;
  if (outW >= 2160 && outH >= 3840) {
    label = `4K (${outW}×${outH})`;
  } else if (outW >= 1080 && outH >= 1920) {
    label = `1080p (${outW}×${outH})`;
  } else if (outW >= 720 && outH >= 1280) {
    label = `720p (${outW}×${outH})`;
  } else {
    label = `${outH}p (${outW}×${outH})`;
  }

  return {
    width: outW,
    height: outH,
    label,
    use45Frame: false,
    cropW,
    cropH,
    fgW: outW,
    fgH: outH,
    bgCropW: cropW,
    bgCropH: cropH,
  };
}

/**
 * Extracts compact mono 16kHz MP3 audio, splitting into <= 45-minute chunks so
 * Groq Whisper's 25MB per-request limit is never exceeded even on multi-hour videos.
 */
export async function extractAudioChunks(
  videoPath: string,
  duration: number,
  outDir: string
): Promise<Array<{ path: string; offsetSeconds: number }>> {
  await fs.mkdir(outDir, { recursive: true });
  const chunkSeconds = 40 * 60; // 40 minutes (~14MB at 48kbps)
  const chunks: Array<{ path: string; offsetSeconds: number }> = [];

  const totalChunks = Math.max(1, Math.ceil(duration / chunkSeconds));
  for (let i = 0; i < totalChunks; i++) {
    const start = i * chunkSeconds;
    const len = Math.min(chunkSeconds, duration - start);
    const outPath = path.join(outDir, `audio_chunk_${i}.mp3`);

    await runProcess(config.ffmpegPath, [
      '-y',
      '-ss',
      String(start),
      '-t',
      String(len),
      '-i',
      videoPath,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '48k',
      outPath,
    ]);

    chunks.push({ path: outPath, offsetSeconds: start });
  }

  return chunks;
}

export async function extractSingleFrame(
  videoPath: string,
  timestampSeconds: number,
  outPath: string
): Promise<string> {
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await runProcess(config.ffmpegPath, [
    '-y',
    '-ss',
    Math.max(0, timestampSeconds).toFixed(2),
    '-i',
    videoPath,
    '-frames:v',
    '1',
    '-q:v',
    '6',
    '-vf',
    'scale=480:-2',
    outPath,
  ]);
  return outPath;
}

export async function extractKeyframes(
  videoPath: string,
  start: number,
  end: number,
  count: number,
  outDir: string
): Promise<string[]> {
  await fs.mkdir(outDir, { recursive: true });
  const duration = Math.max(1, end - start);
  const paths: string[] = [];

  for (let i = 0; i < count; i++) {
    const t = start + ((i + 0.5) / count) * duration;
    const framePath = path.join(outDir, `frame_${i}.jpg`);
    await runProcess(config.ffmpegPath, [
      '-y',
      '-ss',
      t.toFixed(2),
      '-i',
      videoPath,
      '-frames:v',
      '1',
      '-q:v',
      '4',
      '-vf',
      'scale=640:-2',
      framePath,
    ]);
    paths.push(framePath);
  }

  return paths;
}

function escapeFilterPath(filePath: string): string {
  return filePath
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'");
}

function parseTimestampToSeconds(ts: string): number {
  const parts = ts.split(':').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return 0;
  return parts[0] * 3600 + parts[1] * 60 + parts[2];
}

export async function renderShortClip(params: {
  sourcePath: string;
  outPath: string;
  assPath?: string;
  start: number;
  end: number;
  sourceW: number;
  sourceH: number;
  hasAudio: boolean;
  focalX: number;
  resolution: TargetResolution;
  onProgress?: (fraction: number) => void;
}): Promise<void> {
  const {
    sourcePath,
    outPath,
    assPath,
    start,
    end,
    sourceW,
    sourceH,
    hasAudio,
    focalX,
    resolution,
    onProgress,
  } = params;

  const duration = Math.max(1, end - start);
  const clampedFocal = Math.min(1, Math.max(0, focalX));
  const maxOffsetX = Math.max(0, sourceW - resolution.cropW);
  const cropX = Math.round(clampedFocal * sourceW - resolution.cropW / 2);
  const safeCropX = Math.min(maxOffsetX, Math.max(0, cropX));
  const safeCropY = Math.max(0, Math.round((sourceH - resolution.cropH) / 2));

  const args = [
    '-y',
    '-fflags',
    '+genpts',
    '-ss',
    Math.max(0, start).toFixed(3),
    '-i',
    sourcePath,
    '-t',
    duration.toFixed(3),
    '-avoid_negative_ts',
    'make_zero',
  ];

  const assFilter = assPath ? `ass='${escapeFilterPath(assPath)}'` : '';

  if (resolution.use45Frame) {
    const bgMaxX = Math.max(0, sourceW - resolution.bgCropW);
    const bgCropX = Math.min(bgMaxX, Math.max(0, Math.round(clampedFocal * sourceW - resolution.bgCropW / 2)));
    const bgCropY = Math.max(0, Math.round((sourceH - resolution.bgCropH) / 2));
    const tinyW = makeEven(Math.max(64, Math.round(resolution.width / 4)));
    const tinyH = makeEven(Math.max(112, Math.round(resolution.height / 4)));

    const composeChain = `[bg][fg]overlay=(W-w)/2:(H-h)/2${assFilter ? `,${assFilter}` : ''}[vout]`;
    const filterComplex = [
      `[0:v]setpts=PTS-STARTPTS,split=2[bgsrc][fgsrc]`,
      `[bgsrc]crop=${resolution.bgCropW}:${resolution.bgCropH}:${bgCropX}:${bgCropY},scale=${tinyW}:${tinyH}:flags=fast_bilinear,boxblur=10:2,eq=brightness=-0.20:saturation=0.85,scale=${resolution.width}:${resolution.height}:flags=bilinear[bg]`,
      `[fgsrc]crop=${resolution.cropW}:${resolution.cropH}:${safeCropX}:${safeCropY},scale=${resolution.fgW}:${resolution.fgH}:flags=lanczos[fg]`,
      composeChain,
    ].join(';');

    args.push('-filter_complex', filterComplex, '-map', '[vout]');
    if (hasAudio) {
      args.push('-map', '0:a', '-af', 'asetpts=PTS-STARTPTS', '-c:a', 'aac', '-b:a', '192k');
    } else {
      args.push('-an');
    }
  } else {
    const vfParts = [
      `crop=${resolution.cropW}:${resolution.cropH}:${safeCropX}:${safeCropY}`,
      `scale=${resolution.width}:${resolution.height}:flags=lanczos`,
      'setpts=PTS-STARTPTS',
    ];
    if (assFilter) vfParts.push(assFilter);

    args.push('-vf', vfParts.join(','));
    if (hasAudio) {
      args.push('-af', 'asetpts=PTS-STARTPTS', '-c:a', 'aac', '-b:a', '192k');
    } else {
      args.push('-an');
    }
  }

  args.push(
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '19',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    outPath
  );

  await runProcess(config.ffmpegPath, args, (line) => {
    if (!onProgress) return;
    const match = line.match(/time=(\d+:\d+:\d+(?:\.\d+)?)/);
    if (match) {
      const elapsed = parseTimestampToSeconds(match[1]);
      onProgress(Math.min(1, Math.max(0, elapsed / duration)));
    }
  });
}

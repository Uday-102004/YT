import fs from 'node:fs/promises';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { config } from '../config.js';
import {
  getJobDir,
  registerShortFile,
  updateJobState,
} from '../jobs/jobStore.js';
import type {
  CaptionCue,
  GenerateJobRequest,
  GeneratedShort,
  TranscriptWord,
} from '../types.js';
import {
  computeTargetResolution,
  extractAudioChunks,
  extractSingleFrame,
  probeVideo,
  renderShortClip,
} from './ffmpegService.js';
import {
  detectFocalPointsBatch,
  enrichCaptionsBatch,
  selectHighlightsWithGemini,
} from './geminiService.js';
import { splitTranscriptIntoCues, writeAssSubtitleFile } from './subtitleService.js';
import { transcribeAudioChunks } from './transcriptionService.js';
import { downloadYouTubeVideo } from './youtubeService.js';

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, idx: number) => Promise<void>
): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
}

export async function runShortsPipeline(
  jobId: string,
  req: GenerateJobRequest,
  uploadedFilePath?: string,
  uploadedOriginalName?: string
): Promise<void> {
  const jobDir = getJobDir(jobId);
  const workDir = path.join(jobDir, 'work');
  const outputsDir = path.join(jobDir, 'shorts');

  await fs.mkdir(workDir, { recursive: true });
  await fs.mkdir(outputsDir, { recursive: true });

  try {
    // Stage 1: Acquire video source
    let sourcePath: string;
    let sourceTitle: string | undefined;

    if (req.inputMethod === 'youtube') {
      if (!req.youtubeUrl) {
        throw new Error('YouTube URL is required.');
      }
      updateJobState(jobId, {
        stage: 'acquiring',
        stageLabel: 'Retrieving YouTube video',
        progress: 6,
        message: 'Fetching video stream in selected quality...',
      });

      const downloaded = await downloadYouTubeVideo(
        req.youtubeUrl,
        workDir,
        req.quality,
        (pct, detail) => {
          updateJobState(jobId, {
            stage: 'acquiring',
            stageLabel: 'Retrieving YouTube video',
            progress: Math.round(6 + pct * 0.14),
            message: `Downloading source video (${pct.toFixed(0)}%)...`,
            detail,
          });
        }
      );
      sourcePath = downloaded.filePath;
      sourceTitle = downloaded.title;
    } else {
      if (!uploadedFilePath) {
        throw new Error('Uploaded video file could not be located.');
      }
      sourcePath = uploadedFilePath;
      sourceTitle = uploadedOriginalName;
    }

    // Stage 2: Probe video stream metadata
    updateJobState(jobId, {
      stage: 'probing',
      stageLabel: 'Analyzing video stream',
      progress: 22,
      message: 'Inspecting resolution, audio tracks, and duration...',
    });

    const probe = await probeVideo(sourcePath);
    if (!probe.hasAudio) {
      throw new Error(
        'This video has no audio track. AI speech transcription requires spoken audio in the video.'
      );
    }

    updateJobState(jobId, {
      sourceInfo: {
        title: sourceTitle,
        duration: probe.duration,
        width: probe.width,
        height: probe.height,
      },
    });

    // Stage 3: Extract audio & transcribe speech
    updateJobState(jobId, {
      stage: 'transcribing',
      stageLabel: 'Transcribing speech',
      progress: 28,
      message: 'Extracting audio and running AI speech recognition...',
    });

    const audioDir = path.join(workDir, 'audio');
    const chunks = await extractAudioChunks(sourcePath, probe.duration, audioDir);

    const transcript = await transcribeAudioChunks({
      chunks,
      spokenLanguage: req.spokenLanguage,
      workDir: audioDir,
      onProgress: (frac) => {
        updateJobState(jobId, {
          stage: 'transcribing',
          stageLabel: 'Transcribing speech',
          progress: Math.round(30 + frac * 16),
          message: `Transcribing full video audio (${Math.round(frac * 100)}%)...`,
        });
      },
    });

    updateJobState(jobId, {
      detectedLanguage: transcript.detectedLanguageName,
      detail: `Language: ${transcript.detectedLanguageName} (${transcript.provider})`,
    });

    // Stage 4: Select distinct non-overlapping highlights with Gemini
    updateJobState(jobId, {
      stage: 'analyzing',
      stageLabel: 'Finding viral highlights',
      progress: 48,
      message: `Analyzing ${transcript.segments.length} segments to find top ${req.shortsCount} highlights...`,
    });

    const highlights = await selectHighlightsWithGemini({
      segments: transcript.segments,
      videoDuration: probe.duration,
      requestedCount: req.shortsCount,
      videoTitle: sourceTitle,
    });

    updateJobState(jobId, {
      totalShortsCount: highlights.length,
      progress: 53,
      message: `Selected ${highlights.length} distinct high-retention moments.`,
    });

    // Flatten words once for exact word-level sync
    const allWords: TranscriptWord[] = [];
    for (const seg of transcript.segments) {
      if (seg.words && seg.words.length > 0) {
        allWords.push(...seg.words);
      }
    }

    const targetRes = computeTargetResolution(probe.width, probe.height, req.quality);
    const sourceResLabel = `${probe.width}×${probe.height}`;
    const captionsEnabled = req.captionStyle !== 'none';

    // Stage 5: Batch-prepare captions & emojis in 1 fast step
    let cuesByClip = new Map<number, CaptionCue[]>();
    let effectiveLanguageCode = transcript.detectedLanguageCode;
    let effectiveLanguageName = 'None';

    if (captionsEnabled) {
      updateJobState(jobId, {
        stage:
          req.captionLanguage !== 'original' &&
          req.captionLanguage !== transcript.detectedLanguageCode
            ? 'translating'
            : 'reframing',
        stageLabel: 'Preparing synchronized captions',
        progress: 56,
        message: `Synchronizing captions across ${highlights.length} Shorts...`,
      });

      const baseClipCues = highlights.map((clip) => {
        const clipSegmentText = transcript.segments
          .filter((s) => s.end > clip.start && s.start < clip.end)
          .map((s) => s.text)
          .join(' ');
        return {
          clipIndex: clip.index,
          cues: splitTranscriptIntoCues(allWords, clipSegmentText, clip.start, clip.end),
        };
      });

      const enriched = await enrichCaptionsBatch({
        clipCues: baseClipCues,
        spokenLanguageCode: transcript.detectedLanguageCode,
        captionLanguageCode: req.captionLanguage,
        captionStyle: req.captionStyle,
      });

      cuesByClip = enriched.updatedByClip;
      effectiveLanguageCode = enriched.effectiveLanguageCode;
      effectiveLanguageName = enriched.effectiveLanguageName;
    }

    // Stage 6: Fast parallel midpoint frame extraction + batched Vision focal-point detection
    let focalByClip = new Map<number, number>();
    if (probe.width / probe.height > 0.65) {
      updateJobState(jobId, {
        stage: 'reframing',
        stageLabel: 'Smart 9:16 subject framing',
        progress: 60,
        message: `Analyzing speaker framing across ${highlights.length} clips...`,
      });

      const framesDir = path.join(workDir, 'frames');
      const frameEntries: Array<{ clipIndex: number; framePath: string }> = [];

      await runWithConcurrency(highlights, 4, async (clip) => {
        const midTime = clip.start + (clip.end - clip.start) * 0.45;
        const framePath = path.join(framesDir, `clip_${clip.index}.jpg`);
        try {
          await extractSingleFrame(sourcePath, midTime, framePath);
          frameEntries.push({ clipIndex: clip.index, framePath });
        } catch {
          // Graceful fallback to centered framing
        }
      });

      focalByClip = await detectFocalPointsBatch(frameEntries);
    }

    // Write all ASS files upfront
    const assPaths = new Map<number, string>();
    if (captionsEnabled) {
      for (const clip of highlights) {
        const cues = cuesByClip.get(clip.index) ?? [];
        if (cues.length > 0) {
          const assPath = path.join(workDir, `short_${clip.index}.ass`);
          await writeAssSubtitleFile({
            outPath: assPath,
            cues,
            style: req.captionStyle,
            languageCode: effectiveLanguageCode,
            playResX: targetRes.width,
            playResY: targetRes.height,
          });
          assPaths.set(clip.index, assPath);
        }
      }
    }

    // Stage 7: Parallel FFmpeg MP4 rendering (2 workers for >1080p, 3 workers for <=1080p)
    const renderConcurrency = targetRes.height > 1080 ? 2 : 3;
    const generatedShorts: GeneratedShort[] = [];
    const clipFractions = new Map<number, number>();

    const emitRenderProgress = () => {
      let totalFrac = 0;
      for (const clip of highlights) {
        totalFrac += clipFractions.get(clip.index) ?? 0;
      }
      const avgFrac = highlights.length > 0 ? totalFrac / highlights.length : 1;
      const overallPct = Math.min(99, Math.round(64 + avgFrac * 35));
      updateJobState(jobId, {
        stage: 'rendering',
        stageLabel: `Rendering Shorts (${generatedShorts.length}/${highlights.length} ready)`,
        progress: overallPct,
        message: `Rendering ${targetRes.label} MP4s in parallel (${generatedShorts.length}/${highlights.length} finished)...`,
      });
    };

    emitRenderProgress();

    await runWithConcurrency(highlights, renderConcurrency, async (clip) => {
      const shortId = uuidv4().slice(0, 12);
      const fileName = `short-${String(clip.index).padStart(2, '0')}.mp4`;
      const outPath = path.join(outputsDir, fileName);
      const assPath = assPaths.get(clip.index);
      const focalX = focalByClip.get(clip.index) ?? 0.5;
      const cues = cuesByClip.get(clip.index) ?? [];

      await renderShortClip({
        sourcePath,
        outPath,
        assPath,
        start: clip.start,
        end: clip.end,
        sourceW: probe.width,
        sourceH: probe.height,
        hasAudio: probe.hasAudio,
        focalX,
        resolution: targetRes,
        onProgress: (frac) => {
          clipFractions.set(clip.index, frac);
          emitRenderProgress();
        },
      });

      clipFractions.set(clip.index, 1);
      const renderedProbe = await probeVideo(outPath);
      const stat = await fs.stat(outPath);
      registerShortFile(jobId, shortId, outPath);

      const hasCaptions = captionsEnabled && cues.length > 0;
      const transcriptSnippet = hasCaptions
        ? cues
            .slice(0, 3)
            .map((c) => `${c.text}${c.emoji ? ` ${c.emoji}` : ''}`)
            .join(' ')
        : clip.hook;

      const shortObj: GeneratedShort = {
        id: shortId,
        index: clip.index,
        title: clip.title,
        hook: clip.hook,
        reason: clip.reason,
        viralScore: clip.viralScore,
        startTime: clip.start,
        endTime: clip.end,
        duration: Number(renderedProbe.duration.toFixed(1)),
        width: renderedProbe.width,
        height: renderedProbe.height,
        resolutionLabel: targetRes.label,
        sourceResolution: sourceResLabel,
        hasCaptions,
        spokenLanguage: transcript.detectedLanguageName,
        captionLanguage: hasCaptions ? effectiveLanguageName : 'None',
        captionStyle: req.captionStyle,
        fileSizeBytes: stat.size,
        previewUrl: `/api/jobs/${jobId}/shorts/${shortId}/preview`,
        downloadUrl: `/api/jobs/${jobId}/shorts/${shortId}/download`,
        transcriptSnippet,
      };

      generatedShorts.push(shortObj);
      const ordered = [...generatedShorts].sort((a, b) => a.index - b.index);
      updateJobState(jobId, {
        shorts: ordered,
        completedShortsCount: ordered.length,
      });
      emitRenderProgress();
    });

    // Clean up heavy intermediate work files while keeping final rendered Shorts
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
    if (req.inputMethod === 'upload' && uploadedFilePath) {
      await fs.rm(uploadedFilePath, { force: true }).catch(() => {});
    }

    updateJobState(jobId, {
      status: 'completed',
      stage: 'completed',
      stageLabel: 'All Shorts ready',
      progress: 100,
      message: `Successfully generated ${generatedShorts.length} vertical AI Short${generatedShorts.length === 1 ? '' : 's'}.`,
      downloadAllUrl: `/api/jobs/${jobId}/download-all`,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected processing failure.';
    updateJobState(jobId, {
      status: 'failed',
      stage: 'failed',
      stageLabel: 'Processing failed',
      message,
      error: message,
    });

    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

export function getPublicTempHint(): string {
  return config.tempDir;
}

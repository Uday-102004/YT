import fs from 'node:fs/promises';
import { GoogleGenAI, Type, type GenerateContentParameters } from '@google/genai';
import { config } from '../config.js';
import type {
  CaptionCue,
  CaptionStyle,
  HighlightCandidate,
  TranscriptSegment,
} from '../types.js';
import { normalizeLanguageCode } from './transcriptionService.js';

function getGeminiClient(): GoogleGenAI {
  if (!config.geminiApiKey || config.geminiApiKey.startsWith('your_')) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Add a valid GEMINI_API_KEY to your .env file to enable AI highlight selection and smart reframing.'
    );
  }
  return new GoogleGenAI({ apiKey: config.geminiApiKey });
}

const FALLBACK_GEMINI_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3-flash-preview',
  'gemini-3.5-flash',
  'gemini-flash-latest',
];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function classifyGeminiError(err: unknown): {
  transient: boolean;
  notFound: boolean;
  message: string;
} {
  const message = err instanceof Error ? err.message : String(err);
  const lower = message.toLowerCase();

  const notFound =
    lower.includes('404') ||
    lower.includes('not_found') ||
    lower.includes('is no longer available');

  const transient =
    !notFound &&
    (lower.includes('503') ||
      lower.includes('429') ||
      lower.includes('500') ||
      lower.includes('unavailable') ||
      lower.includes('high demand') ||
      lower.includes('overloaded') ||
      lower.includes('resource_exhausted') ||
      lower.includes('rate limit') ||
      lower.includes('timeout'));

  return { transient, notFound, message };
}

async function generateWithGeminiFallback(
  params: Omit<GenerateContentParameters, 'model'>
): Promise<string> {
  const ai = getGeminiClient();
  const candidates = Array.from(new Set([config.geminiModel, ...FALLBACK_GEMINI_MODELS]));
  let lastError: unknown;

  for (const model of candidates) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await ai.models.generateContent({
          ...params,
          model,
        });
        if (res.text) return res.text;
        throw new Error(`Empty response from Gemini model ${model}`);
      } catch (err) {
        lastError = err;
        const info = classifyGeminiError(err);
        if (info.notFound) {
          break;
        }
        if (info.transient && attempt === 0) {
          await sleep(1200 + Math.floor(Math.random() * 600));
          continue;
        }
        if (info.transient) {
          break;
        }
        throw err;
      }
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error('Gemini API is temporarily unavailable. Please try again shortly.');
}

async function callGroqJsonFallback(prompt: string): Promise<string> {
  if (!config.groqApiKey || config.groqApiKey.startsWith('your_')) {
    throw new Error('Groq fallback key unavailable.');
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.groqApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'llama-3.3-70b-versatile',
        temperature: 0.3,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content: 'You are a precise JSON API. Return only valid JSON matching the user instructions.',
          },
          { role: 'user', content: prompt },
        ],
      }),
    });

    if (res.ok) {
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = data.choices?.[0]?.message?.content;
      if (!content) {
        throw new Error('Groq LLM fallback returned empty content.');
      }
      return content;
    }

    if (res.status === 429 || res.status >= 500) {
      await sleep(1500 * (attempt + 1));
      continue;
    }

    const errText = await res.text().catch(() => res.statusText);
    throw new Error(`Groq LLM fallback error (${res.status}): ${errText}`);
  }

  throw new Error('Groq LLM fallback failed after retries.');
}

function formatSec(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(4, '0');
  return `${m}:${s}`;
}

function intervalsOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  const overlap = Math.min(aEnd, bEnd) - Math.max(aStart, bStart);
  return overlap > 3.5;
}

/**
 * Compresses very dense Whisper segment lists into ~10-second readable blocks so
 * 20+ minute videos analyze rapidly in a single Gemini call without losing timestamps.
 */
function buildCompactTranscript(segments: TranscriptSegment[]): string {
  if (segments.length <= 160) {
    return segments
      .map((s) => `[${s.start.toFixed(1)}-${s.end.toFixed(1)}] ${s.text}`)
      .join('\n');
  }

  const blocks: string[] = [];
  let curStart = segments[0].start;
  let curEnd = segments[0].end;
  let curText: string[] = [segments[0].text];

  for (let i = 1; i < segments.length; i++) {
    const seg = segments[i];
    if (seg.end - curStart <= 11 && curText.join(' ').length < 220) {
      curEnd = seg.end;
      curText.push(seg.text);
    } else {
      blocks.push(`[${curStart.toFixed(1)}-${curEnd.toFixed(1)}] ${curText.join(' ')}`);
      curStart = seg.start;
      curEnd = seg.end;
      curText = [seg.text];
    }
  }
  blocks.push(`[${curStart.toFixed(1)}-${curEnd.toFixed(1)}] ${curText.join(' ')}`);
  return blocks.join('\n');
}

function findUncoveredRanges(
  existing: HighlightCandidate[],
  videoDuration: number,
  minClip: number
): Array<{ start: number; end: number }> {
  const sorted = [...existing].sort((a, b) => a.start - b.start);
  const gaps: Array<{ start: number; end: number }> = [];
  let cursor = 0;

  for (const item of sorted) {
    if (item.start - cursor >= minClip) {
      gaps.push({ start: Number(cursor.toFixed(1)), end: Number(item.start.toFixed(1)) });
    }
    cursor = Math.max(cursor, item.end);
  }
  if (videoDuration - cursor >= minClip) {
    gaps.push({ start: Number(cursor.toFixed(1)), end: Number(videoDuration.toFixed(1)) });
  }
  return gaps;
}

export async function selectHighlightsWithGemini(params: {
  segments: TranscriptSegment[];
  videoDuration: number;
  requestedCount: number;
  videoTitle?: string;
}): Promise<HighlightCandidate[]> {
  const { segments, videoDuration, requestedCount, videoTitle } = params;

  if (segments.length === 0) {
    throw new Error('No spoken dialogue was detected in this video, so AI highlights could not be extracted.');
  }

  const compactTranscript = buildCompactTranscript(segments);

  const minClip =
    videoDuration < 30
      ? Math.max(5, Math.floor(videoDuration))
      : requestedCount >= 15 && videoDuration < requestedCount * 30
        ? 24
        : 30;
  const maxClip = videoDuration < 30 ? Math.floor(videoDuration) : 45;
  const maxPossibleNonOverlapping = Math.max(1, Math.floor(videoDuration / minClip));
  const targetCount = Math.min(requestedCount, maxPossibleNonOverlapping);

  const requestHighlightBatch = async (
    countNeeded: number,
    transcriptSlice: string,
    constraintNote: string
  ): Promise<
    Array<{
      title: string;
      hook: string;
      reason: string;
      viralScore: number;
      start: number;
      end: number;
    }>
  > => {
    const prompt = `You are an expert viral short-form video editor (YouTube Shorts, Instagram Reels, MrBeast & fast-paced creator content).
Analyze the video transcript${videoTitle ? ` titled "${videoTitle}"` : ''} (total duration: ${videoDuration.toFixed(1)}s / ${formatSec(videoDuration)}).

TASK:
Select ${countNeeded} high-retention, viral, exciting, funny, dramatic, or surprising moments for vertical Shorts.

STRICT RULES:
1. Return AT LEAST ${countNeeded} distinct clips (unless the transcript truly lacks enough duration).
2. Each clip MUST be between ${minClip} and ${maxClip} seconds long (ideal sweet spot: 30–42 seconds).
3. Clips MUST NOT overlap or repeat the same scene/topic. Spread selections across the entire video timeline.
4. Start on a strong hook / reaction / challenge setup and end on a clear payoff or punchline.
5. Use exact timestamps within [0, ${videoDuration.toFixed(1)}].
${constraintNote}
6. Return JSON matching: {"highlights":[{"title":"...","hook":"...","reason":"...","viralScore":90,"start":12.5,"end":46.0}]}.

TRANSCRIPT:
${transcriptSlice}`;

    let rawJson: string;
    try {
      rawJson = await generateWithGeminiFallback({
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              highlights: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    hook: { type: Type.STRING },
                    reason: { type: Type.STRING },
                    viralScore: { type: Type.NUMBER },
                    start: { type: Type.NUMBER },
                    end: { type: Type.NUMBER },
                  },
                  required: ['title', 'hook', 'reason', 'viralScore', 'start', 'end'],
                },
              },
            },
            required: ['highlights'],
          },
        },
      });
    } catch (geminiErr) {
      const info = classifyGeminiError(geminiErr);
      if (info.transient && config.groqApiKey && !config.groqApiKey.startsWith('your_')) {
        rawJson = await callGroqJsonFallback(prompt);
      } else {
        throw geminiErr;
      }
    }

    const parsed = JSON.parse(rawJson || '{}') as {
      highlights?: Array<{
        title: string;
        hook: string;
        reason: string;
        viralScore: number;
        start: number;
        end: number;
      }>;
    };
    return parsed.highlights ?? [];
  };

  const validated: HighlightCandidate[] = [];
  const ingestRaw = (
    items: Array<{
      title: string;
      hook: string;
      reason: string;
      viralScore: number;
      start: number;
      end: number;
    }>
  ) => {
    for (const item of items) {
      if (validated.length >= targetCount) break;

      let start = Math.max(0, Number(item.start));
      let end = Math.min(videoDuration, Number(item.end));
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;

      let dur = end - start;
      if (dur < minClip) {
        const needed = minClip - dur;
        end = Math.min(videoDuration, end + needed);
        dur = end - start;
        if (dur < minClip) {
          start = Math.max(0, end - minClip);
        }
      } else if (dur > maxClip) {
        end = start + 38;
      }

      const overlaps = validated.some((v) => intervalsOverlap(start, end, v.start, v.end));
      if (overlaps) continue;

      validated.push({
        index: validated.length + 1,
        title: (item.title || '').trim() || `Highlight #${validated.length + 1}`,
        hook: (item.hook || '').trim(),
        reason: (item.reason || '').trim(),
        viralScore: Math.min(99, Math.max(65, Math.round(item.viralScore || 86))),
        start: Number(start.toFixed(2)),
        end: Number(end.toFixed(2)),
      });
    }
  };

  const firstBatch = await requestHighlightBatch(
    targetCount,
    compactTranscript,
    'Cover the beginning, middle, and climax evenly so you reach the full requested clip count.'
  );
  ingestRaw(firstBatch);

  // If requesting many clips (e.g. 20 Shorts) and pass 1 returned fewer, run 1 quick gap-fill pass
  if (validated.length < targetCount) {
    const gaps = findUncoveredRanges(validated, videoDuration, minClip);
    if (gaps.length > 0) {
      const remaining = targetCount - validated.length;
      const gapSegments = segments.filter((s) =>
        gaps.some((g) => s.end > g.start && s.start < g.end)
      );
      if (gapSegments.length > 0) {
        const gapList = gaps.map((g) => `[${g.start}s-${g.end}s]`).join(', ');
        try {
          const extra = await requestHighlightBatch(
            remaining,
            buildCompactTranscript(gapSegments),
            `ONLY pick timestamps inside these uncovered ranges: ${gapList}.`
          );
          ingestRaw(extra);
        } catch {
          // Keep validated highlights from pass 1 if gap-fill fails
        }
      }
    }
  }

  if (validated.length === 0) {
    throw new Error('AI could not identify valid non-overlapping highlight segments from this video.');
  }

  return validated.map((v, idx) => ({ ...v, index: idx + 1 }));
}

/**
 * Detects horizontal focal centers (0.0 - 1.0) across many clips in batched Vision calls
 * so 20 Shorts take 1-2 fast calls instead of 20 sequential calls.
 */
export async function detectFocalPointsBatch(
  entries: Array<{ clipIndex: number; framePath: string }>
): Promise<Map<number, number>> {
  const result = new Map<number, number>();
  for (const e of entries) {
    result.set(e.clipIndex, 0.5);
  }
  if (entries.length === 0) return result;

  const batchSize = 10;
  for (let i = 0; i < entries.length; i += batchSize) {
    const batch = entries.slice(i, i + batchSize);
    try {
      const parts: Array<{ inlineData: { mimeType: string; data: string } } | { text: string }> = [];
      for (const item of batch) {
        const buf = await fs.readFile(item.framePath);
        parts.push({ text: `Frame for clipIndex ${item.clipIndex}:` });
        parts.push({
          inlineData: {
            mimeType: 'image/jpeg',
            data: buf.toString('base64'),
          },
        });
      }

      parts.push({
        text: `For each labeled video frame above, return the horizontal center position (focalX between 0.15 and 0.85) of the primary speaker or main subject so a vertical 9:16 crop keeps them centered (0.0=left edge, 0.5=center, 1.0=right edge).
Return JSON: {"items":[{"clipIndex":1,"focalX":0.5}]}.`,
      });

      const rawJson = await generateWithGeminiFallback({
        contents: parts,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              items: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    clipIndex: { type: Type.INTEGER },
                    focalX: { type: Type.NUMBER },
                  },
                  required: ['clipIndex', 'focalX'],
                },
              },
            },
            required: ['items'],
          },
        },
      });

      const parsed = JSON.parse(rawJson || '{}') as {
        items?: Array<{ clipIndex: number; focalX: number }>;
      };
      for (const item of parsed.items ?? []) {
        if (typeof item.focalX === 'number' && Number.isFinite(item.focalX)) {
          result.set(item.clipIndex, Math.min(0.85, Math.max(0.15, item.focalX)));
        }
      }
    } catch {
      // Keep 0.5 centered fallback if vision fails transiently
    }
  }

  return result;
}

const FALLBACK_EMOJI_RULES: Array<[RegExp, string]> = [
  [/\b(money|million|thousand|dollar|cash|rich|win|won|prize)\b/i, '💰'],
  [/\b(crazy|insane|unbelievable|no way|what|shocking|omg)\b/i, '🤯'],
  [/\b(fire|burn|hot|explode|explosion|boom)\b/i, '🔥'],
  [/\b(win|winner|champion|trophy|beat|first)\b/i, '🏆'],
  [/\b(scared|terrifying|oh no|danger|trap|help)\b/i, '😱'],
  [/\b(laugh|funny|hilarious|haha|joke)\b/i, '😂'],
  [/\b(fast|quick|speed|run|hurry|seconds)\b/i, '⚡'],
  [/\b(love|heart|best|amazing|awesome)\b/i, '❤️'],
];

function applyKeywordEmojiFallback(cues: CaptionCue[]): CaptionCue[] {
  let lastEmojiIdx = -3;
  return cues.map((cue, idx) => {
    if (idx - lastEmojiIdx < 3) return cue;
    for (const [regex, emoji] of FALLBACK_EMOJI_RULES) {
      if (regex.test(cue.text)) {
        lastEmojiIdx = idx;
        return { ...cue, emoji };
      }
    }
    return cue;
  });
}

/**
 * Enriches all clips' captions in 1-2 fast batched calls instead of 20 sequential calls.
 * When spoken & caption languages are both English, Whisper's exact timed words and text
 * are NEVER altered — only tasteful emojis are attached to key cues.
 */
export async function enrichCaptionsBatch(params: {
  clipCues: Array<{ clipIndex: number; cues: CaptionCue[] }>;
  spokenLanguageCode: string;
  captionLanguageCode: string;
  captionStyle: CaptionStyle;
}): Promise<{
  updatedByClip: Map<number, CaptionCue[]>;
  effectiveLanguageCode: string;
  effectiveLanguageName: string;
}> {
  const { clipCues, spokenLanguageCode, captionLanguageCode, captionStyle } = params;
  const updatedByClip = new Map<number, CaptionCue[]>();

  const needsTranslation =
    captionLanguageCode !== 'original' &&
    captionLanguageCode.toLowerCase() !== spokenLanguageCode.toLowerCase();

  const targetLang = normalizeLanguageCode(
    needsTranslation ? captionLanguageCode : spokenLanguageCode
  );

  for (const entry of clipCues) {
    updatedByClip.set(entry.clipIndex, entry.cues);
  }

  // English-to-English path: preserve exact Whisper words & timings; attach emojis in 1 fast batch
  if (!needsTranslation) {
    const compactPayload = clipCues.map((c) => ({
      clipIndex: c.clipIndex,
      cues: c.cues.map((cue, cueIdx) => ({ cueIdx, text: cue.text })),
    }));

    if (compactPayload.every((c) => c.cues.length === 0)) {
      return {
        updatedByClip,
        effectiveLanguageCode: targetLang.code,
        effectiveLanguageName: targetLang.name,
      };
    }

    const prompt = `Pick a single fitting emoji for ONLY the most impactful ~25% of cues across these short video clips (never overload emojis; skip routine cues).
Do NOT rewrite text. Return ONLY cues that should get an emoji.
Return JSON: {"tags":[{"clipIndex":1,"cueIdx":0,"emoji":"🔥"}]}.

Clips:
${JSON.stringify(compactPayload)}`;

    try {
      let rawJson: string;
      try {
        rawJson = await generateWithGeminiFallback({
          contents: prompt,
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                tags: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      clipIndex: { type: Type.INTEGER },
                      cueIdx: { type: Type.INTEGER },
                      emoji: { type: Type.STRING },
                    },
                    required: ['clipIndex', 'cueIdx', 'emoji'],
                  },
                },
              },
              required: ['tags'],
            },
          },
        });
      } catch (err) {
        const info = classifyGeminiError(err);
        if (info.transient && config.groqApiKey && !config.groqApiKey.startsWith('your_')) {
          rawJson = await callGroqJsonFallback(prompt);
        } else {
          throw err;
        }
      }

      const parsed = JSON.parse(rawJson || '{}') as {
        tags?: Array<{ clipIndex: number; cueIdx: number; emoji: string }>;
      };

      const emojiLookup = new Map<string, string>();
      for (const t of parsed.tags ?? []) {
        const clean = (t.emoji || '').trim();
        if (clean) emojiLookup.set(`${t.clipIndex}:${t.cueIdx}`, clean);
      }

      for (const entry of clipCues) {
        updatedByClip.set(
          entry.clipIndex,
          entry.cues.map((cue, cueIdx) => ({
            ...cue,
            emoji: emojiLookup.get(`${entry.clipIndex}:${cueIdx}`),
          }))
        );
      }
    } catch {
      // Never fail or stall on optional emoji tagging; apply fast keyword emoji fallback
      for (const entry of clipCues) {
        updatedByClip.set(entry.clipIndex, applyKeywordEmojiFallback(entry.cues));
      }
    }

    return {
      updatedByClip,
      effectiveLanguageCode: targetLang.code,
      effectiveLanguageName: targetLang.name,
    };
  }

  // Translation path (only when user explicitly selects a different caption language)
  const chunkSize = 6;
  for (let i = 0; i < clipCues.length; i += chunkSize) {
    const batch = clipCues.slice(i, i + chunkSize);
    const payload = batch.map((c) => ({
      clipIndex: c.clipIndex,
      cues: c.cues.map((cue, cueIdx) => ({ cueIdx, text: cue.text })),
    }));

    const prompt = `You are a short-form video caption translator.
Translate all cues from ${normalizeLanguageCode(spokenLanguageCode).name} into ${targetLang.name} (${captionStyle} style), preserving natural punchiness and meaning.
Add a single fitting emoji to ~25% of impactful cues ("" on others).
Return JSON: {"clips":[{"clipIndex":1,"items":[{"cueIdx":0,"text":"...","emoji":""}]}]}.

Input:
${JSON.stringify(payload)}`;

    let rawJson: string;
    try {
      rawJson = await generateWithGeminiFallback({
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              clips: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    clipIndex: { type: Type.INTEGER },
                    items: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          cueIdx: { type: Type.INTEGER },
                          text: { type: Type.STRING },
                          emoji: { type: Type.STRING },
                        },
                        required: ['cueIdx', 'text', 'emoji'],
                      },
                    },
                  },
                  required: ['clipIndex', 'items'],
                },
              },
            },
            required: ['clips'],
          },
        },
      });
    } catch (geminiErr) {
      const info = classifyGeminiError(geminiErr);
      if (info.transient && config.groqApiKey && !config.groqApiKey.startsWith('your_')) {
        rawJson = await callGroqJsonFallback(prompt);
      } else {
        throw geminiErr;
      }
    }

    const parsed = JSON.parse(rawJson || '{}') as {
      clips?: Array<{
        clipIndex: number;
        items: Array<{ cueIdx: number; text: string; emoji: string }>;
      }>;
    };

    for (const clipRes of parsed.clips ?? []) {
      const orig = batch.find((b) => b.clipIndex === clipRes.clipIndex);
      if (!orig) continue;
      const byIdx = new Map(clipRes.items.map((it) => [it.cueIdx, it]));
      updatedByClip.set(
        clipRes.clipIndex,
        orig.cues.map((cue, cueIdx) => {
          const tr = byIdx.get(cueIdx);
          if (!tr) return { ...cue, words: undefined };
          return {
            start: cue.start,
            end: cue.end,
            text: (tr.text || '').trim() || cue.text,
            emoji: tr.emoji?.trim() || undefined,
            words: undefined,
          };
        })
      );
    }
  }

  return {
    updatedByClip,
    effectiveLanguageCode: targetLang.code,
    effectiveLanguageName: targetLang.name,
  };
}

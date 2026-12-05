import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { GoogleGenAI, Type } from '@google/genai';
import { config } from '../config.js';
import { SPOKEN_LANGUAGES, type TranscriptSegment, type TranscriptWord, type TranscriptionResult } from '../types.js';

const LANGUAGE_NAME_MAP = new Map<string, string>(
  SPOKEN_LANGUAGES.map((l) => [l.code.toLowerCase(), l.name])
);

const REVERSE_LANGUAGE_MAP = new Map<string, string>(
  SPOKEN_LANGUAGES.map((l) => [l.name.toLowerCase(), l.code])
);

export function normalizeLanguageCode(raw?: string): { code: string; name: string } {
  if (!raw) return { code: 'en', name: 'English' };
  const cleaned = raw.trim().toLowerCase();

  if (LANGUAGE_NAME_MAP.has(cleaned)) {
    return { code: cleaned, name: LANGUAGE_NAME_MAP.get(cleaned)! };
  }
  if (REVERSE_LANGUAGE_MAP.has(cleaned)) {
    const code = REVERSE_LANGUAGE_MAP.get(cleaned)!;
    return { code, name: LANGUAGE_NAME_MAP.get(code)! };
  }

  const capitalized = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  return { code: cleaned.slice(0, 2) || 'en', name: capitalized };
}

interface GroqVerboseResponse {
  text?: string;
  language?: string;
  segments?: Array<{
    id?: number;
    start: number;
    end: number;
    text: string;
  }>;
  words?: Array<{
    word: string;
    start: number;
    end: number;
  }>;
}

async function transcribeChunkWithGroq(
  chunkPath: string,
  offsetSeconds: number,
  spokenLanguage: string
): Promise<{
  language?: string;
  text: string;
  segments: TranscriptSegment[];
  words: TranscriptWord[];
}> {
  const fileBuffer = await fs.readFile(chunkPath);
  let lastError: unknown;

  for (let attempt = 0; attempt < 3; attempt++) {
    const blob = new Blob([fileBuffer], { type: 'audio/mpeg' });
    const form = new FormData();
    form.append('file', blob, path.basename(chunkPath));
    form.append('model', config.groqWhisperModel);
    form.append('response_format', 'verbose_json');
    form.append('temperature', '0');
    form.append('timestamp_granularities[]', 'word');
    form.append('timestamp_granularities[]', 'segment');

    if (spokenLanguage && spokenLanguage !== 'auto') {
      form.append('language', spokenLanguage);
      if (spokenLanguage === 'en') {
        form.append('prompt', 'Clean verbatim English speech transcription.');
      }
    }

    const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.groqApiKey}`,
      },
      body: form,
    });

    if (res.ok) {
      const data = (await res.json()) as GroqVerboseResponse;
      const words: TranscriptWord[] = (data.words ?? [])
        .map((w) => {
          const start = w.start + offsetSeconds;
          const end = Math.max(start + 0.05, w.end + offsetSeconds);
          return {
            word: w.word.trim(),
            start,
            end,
          };
        })
        .filter((w) => w.word.length > 0);

      const segments: TranscriptSegment[] = (data.segments ?? [])
        .map((seg, idx) => {
          const segStart = seg.start + offsetSeconds;
          const segEnd = Math.max(segStart + 0.1, seg.end + offsetSeconds);
          const segWords = words.filter((w) => w.end >= segStart - 0.05 && w.start <= segEnd + 0.05);
          return {
            id: idx,
            start: segStart,
            end: segEnd,
            text: seg.text.trim(),
            words: segWords.length > 0 ? segWords : undefined,
          };
        })
        .filter((s) => s.text.length > 0);

      return {
        language: data.language,
        text: (data.text || '').trim(),
        segments,
        words,
      };
    }

    const errText = await res.text().catch(() => res.statusText);
    lastError = new Error(`Groq Whisper API error (${res.status}): ${errText}`);
    if (res.status === 429 || res.status >= 500) {
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      continue;
    }
    throw lastError;
  }

  throw lastError instanceof Error ? lastError : new Error('Groq Whisper transcription failed.');
}

async function transcribeChunkWithLocalWhisper(
  chunkPath: string,
  offsetSeconds: number,
  spokenLanguage: string,
  workDir: string
): Promise<{
  language?: string;
  text: string;
  segments: TranscriptSegment[];
  words: TranscriptWord[];
}> {
  const args = [chunkPath, '--output_format', 'json', '--output_dir', workDir, '--word_timestamps', 'True'];
  if (spokenLanguage && spokenLanguage !== 'auto') {
    args.push('--language', spokenLanguage);
  }

  await new Promise<void>((resolve, reject) => {
    const child = spawn(config.localWhisperCmd, args, { windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString('utf8');
    });
    child.on('error', (err) => reject(new Error(`Failed to launch local whisper: ${err.message}`)));
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Local whisper exited with code ${code}: ${stderr.slice(-400)}`));
    });
  });

  const baseName = path.basename(chunkPath, path.extname(chunkPath));
  const jsonPath = path.join(workDir, `${baseName}.json`);
  const raw = JSON.parse(await fs.readFile(jsonPath, 'utf-8')) as {
    text?: string;
    language?: string;
    segments?: Array<{
      start: number;
      end: number;
      text: string;
      words?: Array<{ word: string; start: number; end: number }>;
    }>;
  };

  const words: TranscriptWord[] = [];
  const segments: TranscriptSegment[] = (raw.segments ?? []).map((seg, idx) => {
    const segWords = (seg.words ?? []).map((w) => {
      const item = {
        word: w.word.trim(),
        start: w.start + offsetSeconds,
        end: w.end + offsetSeconds,
      };
      words.push(item);
      return item;
    });
    return {
      id: idx,
      start: seg.start + offsetSeconds,
      end: seg.end + offsetSeconds,
      text: seg.text.trim(),
      words: segWords.length > 0 ? segWords : undefined,
    };
  });

  return {
    language: raw.language,
    text: (raw.text || '').trim(),
    segments,
    words,
  };
}

async function transcribeChunkWithGemini(
  chunkPath: string,
  offsetSeconds: number,
  spokenLanguage: string
): Promise<{
  language?: string;
  text: string;
  segments: TranscriptSegment[];
}> {
  const ai = new GoogleGenAI({ apiKey: config.geminiApiKey });
  const audioBytes = await fs.readFile(chunkPath);
  const base64Audio = audioBytes.toString('base64');

  const langHint =
    spokenLanguage && spokenLanguage !== 'auto'
      ? `The spoken language is "${spokenLanguage}".`
      : 'Automatically detect the spoken language.';

  const response = await ai.models.generateContent({
    model: config.geminiModel,
    contents: [
      {
        inlineData: {
          mimeType: 'audio/mp3',
          data: base64Audio,
        },
      },
      {
        text: `Transcribe this entire audio accurately with timestamps in seconds. ${langHint}
Return JSON with:
- detectedLanguage: ISO 639-1 code (e.g. "en", "te", "hi", "ta", "kn", "ml")
- text: full transcript
- segments: ordered array of { start: number, end: number, text: string } covering all spoken dialogue.`,
      },
    ],
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          detectedLanguage: { type: Type.STRING },
          text: { type: Type.STRING },
          segments: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                start: { type: Type.NUMBER },
                end: { type: Type.NUMBER },
                text: { type: Type.STRING },
              },
              required: ['start', 'end', 'text'],
            },
          },
        },
        required: ['detectedLanguage', 'text', 'segments'],
      },
    },
  });

  const parsed = JSON.parse(response.text || '{}') as {
    detectedLanguage?: string;
    text?: string;
    segments?: Array<{ start: number; end: number; text: string }>;
  };

  return {
    language: parsed.detectedLanguage,
    text: parsed.text || '',
    segments: (parsed.segments ?? []).map((seg, idx) => ({
      id: idx,
      start: seg.start + offsetSeconds,
      end: seg.end + offsetSeconds,
      text: seg.text.trim(),
    })),
  };
}

export async function transcribeAudioChunks(params: {
  chunks: Array<{ path: string; offsetSeconds: number }>;
  spokenLanguage: string;
  workDir: string;
  onProgress?: (fraction: number) => void;
}): Promise<TranscriptionResult> {
  const { chunks, spokenLanguage, workDir, onProgress } = params;

  const hasGroq = Boolean(config.groqApiKey && !config.groqApiKey.startsWith('your_'));
  const hasLocalWhisper = Boolean(config.localWhisperCmd);
  const hasGemini = Boolean(config.geminiApiKey && !config.geminiApiKey.startsWith('your_'));

  if (!hasGroq && !hasLocalWhisper && !hasGemini) {
    throw new Error(
      'No speech-to-text provider configured. Set GROQ_API_KEY (recommended), LOCAL_WHISPER_CMD, or GEMINI_API_KEY in your .env file.'
    );
  }

  let detectedRaw: string | undefined;
  const allSegments: TranscriptSegment[] = [];
  const allTexts: string[] = [];
  let provider: TranscriptionResult['provider'] = 'groq-whisper';

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    if (hasGroq) {
      provider = 'groq-whisper';
      const result = await transcribeChunkWithGroq(chunk.path, chunk.offsetSeconds, spokenLanguage);
      if (!detectedRaw && result.language) detectedRaw = result.language;
      allTexts.push(result.text);
      allSegments.push(...result.segments);
    } else if (hasLocalWhisper) {
      provider = 'local-whisper';
      const result = await transcribeChunkWithLocalWhisper(
        chunk.path,
        chunk.offsetSeconds,
        spokenLanguage,
        workDir
      );
      if (!detectedRaw && result.language) detectedRaw = result.language;
      allTexts.push(result.text);
      allSegments.push(...result.segments);
    } else {
      provider = 'gemini-audio';
      const result = await transcribeChunkWithGemini(chunk.path, chunk.offsetSeconds, spokenLanguage);
      if (!detectedRaw && result.language) detectedRaw = result.language;
      allTexts.push(result.text);
      allSegments.push(...result.segments);
    }

    if (onProgress) {
      onProgress((i + 1) / chunks.length);
    }
  }

  const normalized =
    spokenLanguage !== 'auto'
      ? normalizeLanguageCode(spokenLanguage)
      : normalizeLanguageCode(detectedRaw);

  return {
    detectedLanguageCode: normalized.code,
    detectedLanguageName: normalized.name,
    text: allTexts.join(' ').trim(),
    segments: allSegments.map((seg, idx) => ({ ...seg, id: idx })),
    provider,
  };
}

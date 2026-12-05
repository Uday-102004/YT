import fs from 'node:fs/promises';
import type { CaptionCue, CaptionStyle, TranscriptWord } from '../types.js';

function formatAssTime(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const secs = Math.floor(clamped % 60);
  const centis = Math.floor((clamped - Math.floor(clamped)) * 100);
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(centis).padStart(2, '0')}`;
}

function escapeAssText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/\r?\n/g, '\\N');
}

function selectFontForLanguage(languageCode: string): string {
  // Nirmala UI on Windows supports Devanagari, Telugu, Tamil, Kannada, Malayalam, plus fallback
  const indicCodes = new Set(['hi', 'te', 'ta', 'kn', 'ml']);
  if (indicCodes.has(languageCode)) {
    return 'Nirmala UI';
  }
  if (languageCode === 'ja') return 'Yu Gothic UI';
  if (languageCode === 'ko') return 'Malgun Gothic';
  if (languageCode === 'zh') return 'Microsoft YaHei';
  if (languageCode === 'ar') return 'Segoe UI';
  return 'Segoe UI';
}

interface StyleSpec {
  fontSize: number;
  bold: number;
  primaryColor: string;
  secondaryColor: string;
  outlineColor: string;
  backColor: string;
  borderStyle: number;
  outline: number;
  shadow: number;
  alignment: number;
  marginV: number;
  uppercase: boolean;
}

function getStyleSpec(style: CaptionStyle, playResX: number, playResY: number): StyleSpec {
  const scale = playResY / 1920;
  const scaled = (px: number) => Math.max(18, Math.round(px * scale));

  switch (style) {
    case 'viral':
      return {
        fontSize: scaled(68),
        bold: -1,
        primaryColor: '&H00FFFFFF',
        secondaryColor: '&H0000EAFF', // Vibrant gold/yellow highlight in ASS (&HAABBGGRR)
        outlineColor: '&H00000000',
        backColor: '&H90000000',
        borderStyle: 1,
        outline: Math.max(3, Math.round(6 * scale)),
        shadow: Math.max(2, Math.round(4 * scale)),
        alignment: 2,
        marginV: Math.round(playResY * 0.2),
        uppercase: false,
      };
    case 'bold':
      return {
        fontSize: scaled(74),
        bold: -1,
        primaryColor: '&H0000F0FF',
        secondaryColor: '&H00FFFFFF',
        outlineColor: '&H000D0812',
        backColor: '&HAA000000',
        borderStyle: 1,
        outline: Math.max(4, Math.round(7 * scale)),
        shadow: Math.max(2, Math.round(5 * scale)),
        alignment: 5, // Center screen impact
        marginV: Math.round(playResY * 0.14),
        uppercase: true,
      };
    case 'clean':
      return {
        fontSize: scaled(52),
        bold: 0,
        primaryColor: '&H00FFFFFF',
        secondaryColor: '&H00F5B8FF',
        outlineColor: '&H0012111A',
        backColor: '&HB411121D', // Opaque dark box
        borderStyle: 3,
        outline: Math.max(2, Math.round(10 * scale)),
        shadow: 0,
        alignment: 2,
        marginV: Math.round(playResY * 0.16),
        uppercase: false,
      };
    case 'minimal':
    case 'none':
      return {
        fontSize: scaled(46),
        bold: 0,
        primaryColor: '&H00F4F4F8',
        secondaryColor: '&H00F4F4F8',
        outlineColor: '&H0008080D',
        backColor: '&H55000000',
        borderStyle: 1,
        outline: Math.max(2, Math.round(3 * scale)),
        shadow: Math.max(1, Math.round(2 * scale)),
        alignment: 2,
        marginV: Math.round(playResY * 0.11),
        uppercase: false,
      };
  }
}

function buildKaraokeOrWordHighlightLines(
  cue: CaptionCue,
  style: CaptionStyle,
  uppercase: boolean
): string[] {
  const emojiSuffix = cue.emoji ? ` ${cue.emoji}` : '';

  // For Viral style with word-level timestamps, generate per-word active highlight events
  if (style === 'viral' && cue.words && cue.words.length > 1) {
    const words = cue.words;
    const events: string[] = [];

    for (let activeIdx = 0; activeIdx < words.length; activeIdx++) {
      const activeWord = words[activeIdx];
      const wStart = Math.max(cue.start, activeWord.start);
      const wEnd =
        activeIdx < words.length - 1
          ? Math.max(wStart + 0.05, words[activeIdx + 1].start)
          : Math.max(wStart + 0.08, cue.end);

      const renderedTokens = words.map((w, idx) => {
        const token = escapeAssText(uppercase ? w.word.toUpperCase() : w.word);
        if (idx === activeIdx) {
          return `{\\c&H0038EEFF&\\fscx108\\fscy108}${token}{\\c&H00FFFFFF&\\fscx100\\fscy100}`;
        }
        return token;
      });

      const line = `${renderedTokens.join(' ')}${emojiSuffix ? escapeAssText(emojiSuffix) : ''}`;
      events.push(`Dialogue: 0,${formatAssTime(wStart)},${formatAssTime(wEnd)},Default,,0,0,0,,${line}`);
    }

    return events;
  }

  const rawText = uppercase ? cue.text.toUpperCase() : cue.text;
  const fullText = `${rawText}${emojiSuffix}`.trim();
  const popTag = style === 'viral' || style === 'bold' ? '{\\fscx94\\fscy94\\t(0,90,\\fscx100\\fscy100)}' : '';
  return [
    `Dialogue: 0,${formatAssTime(cue.start)},${formatAssTime(cue.end)},Default,,0,0,0,,${popTag}${escapeAssText(fullText)}`,
  ];
}

export async function writeAssSubtitleFile(params: {
  outPath: string;
  cues: CaptionCue[];
  style: CaptionStyle;
  languageCode: string;
  playResX: number;
  playResY: number;
}): Promise<void> {
  const { outPath, cues, style, languageCode, playResX, playResY } = params;
  const fontName = selectFontForLanguage(languageCode);
  const spec = getStyleSpec(style, playResX, playResY);
  const marginH = Math.max(36, Math.round(playResX * 0.08));

  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${playResX}`,
    `PlayResY: ${playResY}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${fontName},${spec.fontSize},${spec.primaryColor},${spec.secondaryColor},${spec.outlineColor},${spec.backColor},${spec.bold},0,0,0,100,100,0,0,${spec.borderStyle},${spec.outline},${spec.shadow},${spec.alignment},${marginH},${marginH},${spec.marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  const dialogueLines: string[] = [];
  for (const cue of cues) {
    if (!cue.text.trim()) continue;
    dialogueLines.push(...buildKaraokeOrWordHighlightLines(cue, style, spec.uppercase));
  }

  await fs.writeFile(outPath, [...header, ...dialogueLines, ''].join('\n'), 'utf-8');
}

export function splitTranscriptIntoCues(
  words: TranscriptWord[] | undefined,
  fallbackText: string,
  clipStart: number,
  clipEnd: number
): CaptionCue[] {
  const clipDuration = Math.max(0.5, clipEnd - clipStart);

  if (words && words.length > 0) {
    const clipWords = words
      .filter((w) => w.end > clipStart && w.start < clipEnd)
      .map((w) => {
        const start = Math.max(0, w.start - clipStart);
        const end = Math.min(clipDuration, Math.max(start + 0.06, w.end - clipStart));
        return {
          word: w.word.trim(),
          start,
          end,
        };
      })
      .filter((w) => w.word.length > 0 && w.start < clipDuration)
      .sort((a, b) => a.start - b.start);

    if (clipWords.length > 0) {
      const cues: CaptionCue[] = [];
      let bucket: TranscriptWord[] = [];

      const flushBucket = () => {
        if (bucket.length === 0) return;
        const start = bucket[0].start;
        const end = Math.min(clipDuration, Math.max(start + 0.2, bucket[bucket.length - 1].end));
        if (cues.length > 0 && cues[cues.length - 1].end > start) {
          cues[cues.length - 1].end = Math.max(cues[cues.length - 1].start + 0.08, start);
        }
        cues.push({
          start,
          end,
          text: bucket.map((item) => item.word).join(' '),
          words: bucket,
        });
        bucket = [];
      };

      for (let i = 0; i < clipWords.length; i++) {
        const w = clipWords[i];
        bucket.push(w);
        const charLen = bucket.reduce((sum, item) => sum + item.word.length + 1, 0);
        const endsSentence = /[.!?।]$/.test(w.word);
        const nextGap = i < clipWords.length - 1 ? clipWords[i + 1].start - w.end : 0;

        if (bucket.length >= 4 || charLen >= 24 || endsSentence || nextGap > 0.55) {
          flushBucket();
        }
      }

      flushBucket();
      return cues;
    }
  }

  // Fallback: chunk fallbackText evenly across clipDuration
  const rawTokens = fallbackText.trim().split(/\s+/).filter(Boolean);
  if (rawTokens.length === 0) return [];

  const chunks: string[] = [];
  for (let i = 0; i < rawTokens.length; i += 5) {
    chunks.push(rawTokens.slice(i, i + 5).join(' '));
  }

  const slot = clipDuration / chunks.length;
  return chunks.map((text, idx) => ({
    start: idx * slot,
    end: (idx + 1) * slot,
    text,
  }));
}

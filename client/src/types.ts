export type VideoQuality = 'max' | '4k' | '1080p' | '720p';
export type CaptionStyle = 'viral' | 'clean' | 'bold' | 'minimal' | 'none';
export type InputMethod = 'youtube' | 'upload';

export type JobStage =
  | 'queued'
  | 'acquiring'
  | 'probing'
  | 'transcribing'
  | 'analyzing'
  | 'translating'
  | 'reframing'
  | 'rendering'
  | 'completed'
  | 'failed'
  | 'expired';

export interface LanguageOption {
  code: string;
  name: string;
}

export const SPOKEN_LANGUAGES: LanguageOption[] = [
  { code: 'en', name: 'English' },
  { code: 'auto', name: 'Auto Detect' },
  { code: 'te', name: 'Telugu' },
  { code: 'hi', name: 'Hindi' },
  { code: 'ta', name: 'Tamil' },
  { code: 'kn', name: 'Kannada' },
  { code: 'ml', name: 'Malayalam' },
  { code: 'es', name: 'Spanish' },
  { code: 'fr', name: 'French' },
  { code: 'de', name: 'German' },
  { code: 'pt', name: 'Portuguese' },
  { code: 'ja', name: 'Japanese' },
  { code: 'ko', name: 'Korean' },
  { code: 'ar', name: 'Arabic' },
  { code: 'zh', name: 'Chinese' },
];

export const CAPTION_LANGUAGES: LanguageOption[] = [
  { code: 'en', name: 'English' },
  { code: 'original', name: 'Original Spoken Language' },
  ...SPOKEN_LANGUAGES.filter((l) => l.code !== 'auto' && l.code !== 'en'),
];

export const SHORTS_COUNTS = [1, 3, 5, 10, 15, 20] as const;

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  createdAt: number;
}

export interface SystemCapabilities {
  geminiConfigured: boolean;
  groqConfigured: boolean;
  localWhisperConfigured: boolean;
  ffmpegAvailable: boolean;
  emailConfigured?: boolean;
  maxUploadMb: number;
  jobTtlMinutes: number;
}

export interface YouTubeMetadata {
  videoId: string;
  title: string;
  authorName?: string;
  thumbnailUrl?: string;
  canonicalUrl: string;
}

export interface GeneratedShort {
  id: string;
  index: number;
  title: string;
  hook: string;
  reason: string;
  viralScore: number;
  startTime: number;
  endTime: number;
  duration: number;
  width: number;
  height: number;
  resolutionLabel: string;
  sourceResolution: string;
  hasCaptions: boolean;
  spokenLanguage: string;
  captionLanguage: string;
  captionStyle: CaptionStyle;
  fileSizeBytes: number;
  previewUrl: string;
  downloadUrl: string;
  transcriptSnippet: string;
}

export interface JobState {
  id: string;
  status: 'processing' | 'completed' | 'failed' | 'expired';
  stage: JobStage;
  stageLabel: string;
  progress: number;
  message: string;
  detail?: string;
  detectedLanguage?: string;
  sourceInfo?: {
    title?: string;
    duration: number;
    width: number;
    height: number;
  };
  shorts: GeneratedShort[];
  completedShortsCount: number;
  totalShortsCount: number;
  downloadAllUrl?: string;
  error?: string;
  createdAt: number;
  expiresAt: number;
}

export interface VideoSettings {
  quality: VideoQuality;
  spokenLanguage: string;
  captionLanguage: string;
  shortsCount: number;
  captionStyle: CaptionStyle;
}

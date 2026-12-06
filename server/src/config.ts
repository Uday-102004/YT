import dotenv from 'dotenv';
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const serverRoot = path.resolve(__dirname, '..');
const projectRoot = path.resolve(serverRoot, '..');

// Load .env from project root first, then server/.env as override if present
dotenv.config({ path: path.join(projectRoot, '.env') });
dotenv.config({ path: path.join(serverRoot, '.env'), override: true });

function loadBundledBinary(pkgName: string): string | undefined {
  try {
    const mod = require(pkgName) as { path?: string };
    return mod?.path;
  } catch {
    return undefined;
  }
}

function findWinGetFfmpegBinary(exeName: 'ffmpeg.exe' | 'ffprobe.exe'): string | undefined {
  if (process.platform !== 'win32') return undefined;
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData) return undefined;

  const linkPath = path.join(localAppData, 'Microsoft', 'WinGet', 'Links', exeName);
  if (fs.existsSync(linkPath)) return linkPath;

  const packagesDir = path.join(localAppData, 'Microsoft', 'WinGet', 'Packages');
  if (!fs.existsSync(packagesDir)) return undefined;

  try {
    const entries = fs.readdirSync(packagesDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith('Gyan.FFmpeg')) continue;
      const pkgDir = path.join(packagesDir, entry.name);
      const subDirs = fs.readdirSync(pkgDir, { withFileTypes: true });
      for (const sub of subDirs) {
        if (!sub.isDirectory()) continue;
        const candidate = path.join(pkgDir, sub.name, 'bin', exeName);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function resolveBinary(
  envValue: string | undefined,
  exeName: 'ffmpeg.exe' | 'ffprobe.exe',
  fallbackPkg: string,
  name: string
): string {
  if (envValue && envValue.trim().length > 0) {
    return envValue.trim();
  }
  const wingetBin = findWinGetFfmpegBinary(exeName);
  if (wingetBin) {
    return wingetBin;
  }
  if (process.platform !== 'win32') {
    for (const dir of ['/usr/local/bin', '/usr/bin']) {
      const candidate = path.join(dir, name);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }
  const bundled = loadBundledBinary(fallbackPkg);
  if (bundled && fs.existsSync(bundled)) {
    return bundled;
  }
  return name;
}

const rawTempDir = process.env.TEMP_DIR?.trim() || path.join(serverRoot, 'storage');
const resolvedTempDir = path.isAbsolute(rawTempDir)
  ? rawTempDir
  : path.resolve(projectRoot, rawTempDir);

fs.mkdirSync(resolvedTempDir, { recursive: true });
fs.mkdirSync(path.join(resolvedTempDir, 'uploads'), { recursive: true });
fs.mkdirSync(path.join(resolvedTempDir, 'jobs'), { recursive: true });

export const config = {
  port: Number(process.env.PORT || 3001),
  clientOrigin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
  geminiApiKey: process.env.GEMINI_API_KEY?.trim() || '',
  geminiModel: process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite',
  groqApiKey: process.env.GROQ_API_KEY?.trim() || '',
  groqWhisperModel: process.env.GROQ_WHISPER_MODEL?.trim() || 'whisper-large-v3-turbo',
  localWhisperCmd: process.env.LOCAL_WHISPER_CMD?.trim() || '',
  youtubeApiKey: process.env.YOUTUBE_API_KEY?.trim() || '',
  ytdlpPath: process.env.YTDLP_PATH?.trim() || '',
  ytdlpCookiesFile: process.env.YTDLP_COOKIES_FILE?.trim() || '',
  ytdlpCookiesFromBrowser: process.env.YTDLP_COOKIES_FROM_BROWSER?.trim() || '',
  ffmpegPath: resolveBinary(process.env.FFMPEG_PATH, 'ffmpeg.exe', '@ffmpeg-installer/ffmpeg', 'ffmpeg'),
  ffprobePath: resolveBinary(process.env.FFPROBE_PATH, 'ffprobe.exe', '@ffprobe-installer/ffprobe', 'ffprobe'),
  tempDir: resolvedTempDir,
  uploadsDir: path.join(resolvedTempDir, 'uploads'),
  jobsDir: path.join(resolvedTempDir, 'jobs'),
  jobTtlMinutes: Math.max(10, Number(process.env.JOB_TTL_MINUTES || 120)),
  maxUploadMb: Math.max(50, Number(process.env.MAX_UPLOAD_MB || 2048)),
  authSecret: process.env.AUTH_SECRET?.trim() || '',
  smtpHost: process.env.SMTP_HOST?.trim() || '',
  smtpPort: Number(process.env.SMTP_PORT || 465),
  smtpUser: process.env.SMTP_USER?.trim() || '',
  smtpPass: process.env.SMTP_PASS?.trim() || '',
  smtpFrom: process.env.SMTP_FROM?.trim() || process.env.SMTP_USER?.trim() || '',
  dataDir: path.join(serverRoot, 'data'),
  projectRoot,
  serverRoot,
};

export interface SystemCapabilities {
  geminiConfigured: boolean;
  groqConfigured: boolean;
  localWhisperConfigured: boolean;
  ffmpegAvailable: boolean;
  emailConfigured: boolean;
  maxUploadMb: number;
  jobTtlMinutes: number;
}

export function getCapabilities(): SystemCapabilities {
  return {
    geminiConfigured: Boolean(config.geminiApiKey && !config.geminiApiKey.startsWith('your_')),
    groqConfigured: Boolean(config.groqApiKey && !config.groqApiKey.startsWith('your_')),
    localWhisperConfigured: Boolean(config.localWhisperCmd),
    ffmpegAvailable: Boolean(config.ffmpegPath && fs.existsSync(config.ffmpegPath)),
    emailConfigured: Boolean(config.smtpHost && config.smtpUser && config.smtpPass),
    maxUploadMb: config.maxUploadMb,
    jobTtlMinutes: config.jobTtlMinutes,
  };
}

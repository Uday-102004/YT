import express, { type Request, type Response, type NextFunction } from 'express';
import cors from 'cors';
import multer from 'multer';
import archiver from 'archiver';
import path from 'node:path';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { v4 as uuidv4 } from 'uuid';
import { config, getCapabilities } from './config.js';
import {
  createJobRecord,
  getJobState,
  getShortFilePath,
  startJobCleanupScheduler,
  subscribeToJob,
} from './jobs/jobStore.js';
import { runShortsPipeline } from './services/pipelineService.js';
import { fetchYouTubeMetadata } from './services/youtubeService.js';
import {
  AUTH_COOKIE_NAME,
  getUserFromCookie,
  loginUser,
  registerUser,
  requestPasswordReset,
  resetPasswordWithPasscode,
} from './services/authService.js';
import { isSmtpConfigured } from './services/emailService.js';
import {
  SHORTS_COUNTS,
  type CaptionStyle,
  type GenerateJobRequest,
  type VideoQuality,
} from './types.js';

const app = express();
app.set('trust proxy', 1);

const allowedOrigins = config.clientOrigin
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
      } else {
        callback(null, false);
      }
    },
    credentials: true,
    methods: ['GET', 'POST', 'OPTIONS'],
  })
);
app.use(express.json({ limit: '2mb' }));

function isHttpsRequest(req: Request): boolean {
  return req.secure || req.headers['x-forwarded-proto'] === 'https';
}

function setAuthCookie(req: Request, res: Response, token: string): void {
  res.cookie(AUTH_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttpsRequest(req),
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
}

function clearAuthCookie(req: Request, res: Response): void {
  res.clearCookie(AUTH_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttpsRequest(req),
    path: '/',
  });
}

async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const user = await getUserFromCookie(req.headers.cookie);
  if (!user) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  next();
}

// Track uploaded files in memory mapped by uploadId
const uploadRegistry = new Map<string, { filePath: string; originalName: string; sizeBytes: number }>();

const ALLOWED_EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.m4v']);

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, config.uploadsDir);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || '.mp4';
    cb(null, `${uuidv4()}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: config.maxUploadMb * 1024 * 1024,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const isVideoMime = file.mimetype.startsWith('video/');
    if (ALLOWED_EXTENSIONS.has(ext) || isVideoMime) {
      cb(null, true);
    } else {
      cb(new Error('Unsupported video format. Please upload MP4, MOV, or WEBM.'));
    }
  },
});

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    capabilities: getCapabilities(),
  });
});

app.get('/api/auth/me', async (req: Request, res: Response) => {
  const user = await getUserFromCookie(req.headers.cookie);
  res.json({
    authenticated: Boolean(user),
    user: user ?? undefined,
    emailConfigured: isSmtpConfigured(),
  });
});

app.post('/api/auth/register', async (req: Request, res: Response) => {
  try {
    const name = typeof req.body?.name === 'string' ? req.body.name : '';
    const email = typeof req.body?.email === 'string' ? req.body.email : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const result = await registerUser({ name, email, password });
    setAuthCookie(req, res, result.token);
    res.status(201).json({ user: result.user });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Registration failed.' });
  }
});

app.post('/api/auth/login', async (req: Request, res: Response) => {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const result = await loginUser({ email, password });
    setAuthCookie(req, res, result.token);
    res.json({ user: result.user });
  } catch (err) {
    res.status(401).json({ error: err instanceof Error ? err.message : 'Invalid credentials.' });
  }
});

app.post('/api/auth/logout', (req: Request, res: Response) => {
  clearAuthCookie(req, res);
  res.json({ ok: true });
});

app.post('/api/auth/forgot-password', async (req: Request, res: Response) => {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email : '';
    const result = await requestPasswordReset(email);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Could not send reset passcode.',
    });
  }
});

app.post('/api/auth/reset-password', async (req: Request, res: Response) => {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email : '';
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
    const result = await resetPasswordWithPasscode({ email, passcode, newPassword });
    setAuthCookie(req, res, result.token);
    res.json({ ok: true, user: result.user });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Could not reset password.',
    });
  }
});

app.post('/api/youtube/validate', requireAuth, async (req: Request, res: Response) => {
  const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
  if (!url) {
    res.status(400).json({ error: 'Please paste a YouTube video URL.' });
    return;
  }

  try {
    const metadata = await fetchYouTubeMetadata(url);
    res.json({ valid: true, metadata });
  } catch (err) {
    res.status(400).json({
      valid: false,
      error: err instanceof Error ? err.message : 'Invalid YouTube URL.',
    });
  }
});

app.post('/api/upload', requireAuth, upload.single('video'), (req: Request, res: Response) => {
  if (!req.file) {
    res.status(400).json({ error: 'No video file was uploaded.' });
    return;
  }

  const uploadId = uuidv4();
  uploadRegistry.set(uploadId, {
    filePath: req.file.path,
    originalName: req.file.originalname,
    sizeBytes: req.file.size,
  });

  res.json({
    uploadId,
    originalName: req.file.originalname,
    sizeBytes: req.file.size,
  });
});

const VALID_QUALITIES = new Set<VideoQuality>(['max', '4k', '1080p', '720p']);
const VALID_STYLES = new Set<CaptionStyle>(['viral', 'clean', 'bold', 'minimal', 'none']);
const VALID_COUNTS = new Set<number>(SHORTS_COUNTS);

app.post('/api/jobs', requireAuth, (req: Request, res: Response) => {
  const body = req.body as Partial<GenerateJobRequest>;
  const inputMethod = body.inputMethod;

  if (inputMethod !== 'youtube' && inputMethod !== 'upload') {
    res.status(400).json({ error: 'Input method must be either "youtube" or "upload".' });
    return;
  }

  let uploadedEntry: { filePath: string; originalName: string; sizeBytes: number } | undefined;
  if (inputMethod === 'youtube') {
    if (!body.youtubeUrl || typeof body.youtubeUrl !== 'string' || !body.youtubeUrl.trim()) {
      res.status(400).json({ error: 'Please provide a valid YouTube URL.' });
      return;
    }
  } else {
    if (!body.uploadId || !uploadRegistry.has(body.uploadId)) {
      res.status(400).json({ error: 'Uploaded video not found or expired. Please upload the video again.' });
      return;
    }
    uploadedEntry = uploadRegistry.get(body.uploadId);
    if (!uploadedEntry || !existsSync(uploadedEntry.filePath)) {
      res.status(400).json({ error: 'Uploaded video file is missing on disk. Please upload again.' });
      return;
    }
    uploadRegistry.delete(body.uploadId);
  }

  const quality: VideoQuality = body.quality && VALID_QUALITIES.has(body.quality) ? body.quality : 'max';
  const captionStyle: CaptionStyle =
    body.captionStyle && VALID_STYLES.has(body.captionStyle) ? body.captionStyle : 'viral';
  const shortsCount =
    typeof body.shortsCount === 'number' && VALID_COUNTS.has(body.shortsCount)
      ? body.shortsCount
      : 5;
  const spokenLanguage =
    typeof body.spokenLanguage === 'string' && body.spokenLanguage.trim()
      ? body.spokenLanguage.trim()
      : 'en';
  const captionLanguage =
    typeof body.captionLanguage === 'string' && body.captionLanguage.trim()
      ? body.captionLanguage.trim()
      : 'en';

  const jobId = uuidv4();
  const job = createJobRecord(jobId, shortsCount);

  const normalizedReq: GenerateJobRequest = {
    inputMethod,
    youtubeUrl: body.youtubeUrl?.trim(),
    uploadId: body.uploadId,
    quality,
    spokenLanguage,
    captionLanguage,
    shortsCount,
    captionStyle,
  };

  void runShortsPipeline(
    jobId,
    normalizedReq,
    uploadedEntry?.filePath,
    uploadedEntry?.originalName
  );

  res.status(202).json({ jobId, job });
});

app.get('/api/jobs/:id', requireAuth, (req: Request, res: Response) => {
  const jobId = String(req.params.id);
  const job = getJobState(jobId);
  if (!job) {
    res.status(404).json({ error: 'Processing job not found.' });
    return;
  }
  if (job.status === 'expired') {
    res.status(410).json({ error: 'This processing session has expired.', job });
    return;
  }
  res.json({ job });
});

app.get('/api/jobs/:id/events', requireAuth, (req: Request, res: Response) => {
  const jobId = String(req.params.id);
  const job = getJobState(jobId);
  if (!job) {
    res.status(404).json({ error: 'Processing job not found.' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const sendState = (state: unknown) => {
    res.write(`data: ${JSON.stringify(state)}\n\n`);
  };

  sendState(job);

  if (job.status === 'completed' || job.status === 'failed' || job.status === 'expired') {
    res.end();
    return;
  }

  const unsubscribe = subscribeToJob(jobId, (nextState) => {
    sendState(nextState);
    if (
      nextState.status === 'completed' ||
      nextState.status === 'failed' ||
      nextState.status === 'expired'
    ) {
      unsubscribe();
      clearInterval(heartbeat);
      res.end();
    }
  });

  const heartbeat = setInterval(() => {
    res.write(': heartbeat\n\n');
  }, 15000);

  req.on('close', () => {
    unsubscribe();
    clearInterval(heartbeat);
  });
});

function sanitizeFileName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

app.get('/api/jobs/:id/shorts/:shortId/preview', requireAuth, async (req: Request, res: Response) => {
  const jobId = String(req.params.id);
  const shortId = String(req.params.shortId);
  const job = getJobState(jobId);

  if (!job) {
    res.status(404).json({ error: 'Job not found.' });
    return;
  }
  if (job.status === 'expired') {
    res.status(410).json({ error: 'Video preview link has expired.' });
    return;
  }

  const filePath = getShortFilePath(jobId, shortId);
  if (!filePath || !existsSync(filePath)) {
    res.status(404).json({ error: 'Generated Short file was not found.' });
    return;
  }

  res.sendFile(filePath, { headers: { 'Content-Type': 'video/mp4' } });
});

app.get('/api/jobs/:id/shorts/:shortId/download', requireAuth, async (req: Request, res: Response) => {
  const jobId = String(req.params.id);
  const shortId = String(req.params.shortId);
  const job = getJobState(jobId);

  if (!job) {
    res.status(404).json({ error: 'Job not found.' });
    return;
  }
  if (job.status === 'expired') {
    res.status(410).json({ error: 'Download link has expired. Please generate the Shorts again.' });
    return;
  }

  const filePath = getShortFilePath(jobId, shortId);
  if (!filePath || !existsSync(filePath)) {
    res.status(404).json({ error: 'Generated Short file is no longer available.' });
    return;
  }

  const shortMeta = job.shorts.find((s) => s.id === shortId);
  const slug = shortMeta ? sanitizeFileName(shortMeta.title) : shortId;
  const idxLabel = shortMeta ? String(shortMeta.index).padStart(2, '0') : '01';
  const downloadName = `viral-short-${idxLabel}-${slug || 'clip'}.mp4`;

  res.download(filePath, downloadName);
});

app.get('/api/jobs/:id/download-all', requireAuth, async (req: Request, res: Response) => {
  const jobId = String(req.params.id);
  const job = getJobState(jobId);

  if (!job) {
    res.status(404).json({ error: 'Job not found.' });
    return;
  }
  if (job.status === 'expired') {
    res.status(410).json({ error: 'Download archive has expired. Please regenerate the Shorts.' });
    return;
  }
  if (job.shorts.length === 0) {
    res.status(404).json({ error: 'No generated Shorts available to archive.' });
    return;
  }

  const availableFiles: Array<{ filePath: string; entryName: string }> = [];
  for (const short of job.shorts) {
    const filePath = getShortFilePath(jobId, short.id);
    if (filePath && existsSync(filePath)) {
      const slug = sanitizeFileName(short.title) || 'clip';
      const idx = String(short.index).padStart(2, '0');
      availableFiles.push({
        filePath,
        entryName: `short-${idx}-${slug}.mp4`,
      });
    }
  }

  if (availableFiles.length === 0) {
    res.status(404).json({ error: 'Generated files are no longer available on disk.' });
    return;
  }

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="viral-shorts-${jobId.slice(0, 8)}.zip"`);

  const archive = archiver('zip', { zlib: { level: 1 } });
  archive.on('error', (err) => {
    if (!res.headersSent) {
      res.status(500).json({ error: `Failed to create ZIP archive: ${err.message}` });
    } else {
      res.end();
    }
  });

  archive.pipe(res);
  for (const item of availableFiles) {
    archive.file(item.filePath, { name: item.entryName });
  }
  await archive.finalize();
});

// Serve built frontend in production if present
const clientDist = path.resolve(config.projectRoot, 'client', 'dist');
if (existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('/{*splat}', (req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/api/')) {
      next();
      return;
    }
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

// Express error handler (including multer upload size/type errors)
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({
        error: `Uploaded file exceeds the ${config.maxUploadMb}MB limit.`,
      });
      return;
    }
    res.status(400).json({ error: err.message });
    return;
  }

  const message = err instanceof Error ? err.message : 'Internal server error.';
  res.status(500).json({ error: message });
});

async function bootstrap() {
  await fs.mkdir(config.uploadsDir, { recursive: true });
  await fs.mkdir(config.jobsDir, { recursive: true });
  startJobCleanupScheduler();

  app.listen(config.port, () => {
    const caps = getCapabilities();
    console.log(`[API] AI Viral Shorts server listening on http://localhost:${config.port}`);
    console.log(
      `[API] Capabilities: FFmpeg=${caps.ffmpegAvailable}, Gemini=${caps.geminiConfigured}, Groq=${caps.groqConfigured}, LocalWhisper=${caps.localWhisperConfigured}`
    );
    console.log(`[API] FFmpeg binary: ${config.ffmpegPath}`);
  });
}

void bootstrap();

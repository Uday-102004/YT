import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import type { JobState } from '../types.js';

interface InternalJobRecord {
  state: JobState;
  emitter: EventEmitter;
  dirPath: string;
  fileMap: Map<string, string>;
}

const jobs = new Map<string, InternalJobRecord>();

export function createJobRecord(id: string, totalShortsCount: number): JobState {
  const now = Date.now();
  const expiresAt = now + config.jobTtlMinutes * 60 * 1000;
  const dirPath = path.join(config.jobsDir, id);

  const state: JobState = {
    id,
    status: 'processing',
    stage: 'queued',
    stageLabel: 'Initializing pipeline',
    progress: 2,
    message: 'Preparing AI video processing pipeline...',
    shorts: [],
    completedShortsCount: 0,
    totalShortsCount,
    createdAt: now,
    expiresAt,
  };

  jobs.set(id, {
    state,
    emitter: new EventEmitter(),
    dirPath,
    fileMap: new Map(),
  });

  return state;
}

export function getJobDir(id: string): string {
  return path.join(config.jobsDir, id);
}

export function registerShortFile(jobId: string, shortId: string, filePath: string): void {
  const record = jobs.get(jobId);
  if (record) {
    record.fileMap.set(shortId, filePath);
  }
}

export function getShortFilePath(jobId: string, shortId: string): string | undefined {
  const record = jobs.get(jobId);
  if (!record) return undefined;
  return record.fileMap.get(shortId);
}

export function updateJobState(id: string, patch: Partial<JobState>): JobState | undefined {
  const record = jobs.get(id);
  if (!record) return undefined;

  record.state = {
    ...record.state,
    ...patch,
  };

  record.emitter.emit('update', record.state);
  return record.state;
}

export function getJobState(id: string): JobState | undefined {
  const record = jobs.get(id);
  if (!record) return undefined;

  if (Date.now() > record.state.expiresAt && record.state.status !== 'expired') {
    void expireJob(id);
  }

  return record.state;
}

export function subscribeToJob(id: string, listener: (state: JobState) => void): () => void {
  const record = jobs.get(id);
  if (!record) {
    return () => {};
  }

  record.emitter.on('update', listener);
  return () => {
    record.emitter.off('update', listener);
  };
}

export async function expireJob(id: string): Promise<void> {
  const record = jobs.get(id);
  if (!record) return;

  record.state = {
    ...record.state,
    status: 'expired',
    stage: 'expired',
    stageLabel: 'Download links expired',
    message: 'Temporary generated videos have expired and been cleaned up.',
    shorts: [],
    downloadAllUrl: undefined,
  };
  record.fileMap.clear();
  record.emitter.emit('update', record.state);

  try {
    await fs.rm(record.dirPath, { recursive: true, force: true });
  } catch {
    // Ignore cleanup errors
  }
}

export function startJobCleanupScheduler(): NodeJS.Timeout {
  const interval = setInterval(async () => {
    const now = Date.now();
    for (const [id, record] of jobs.entries()) {
      if (now > record.state.expiresAt && record.state.status !== 'expired') {
        await expireJob(id);
      }
    }

    // Also prune stale uploaded files older than TTL
    try {
      const entries = await fs.readdir(config.uploadsDir, { withFileTypes: true });
      const ttlMs = config.jobTtlMinutes * 60 * 1000;
      for (const entry of entries) {
        const fullPath = path.join(config.uploadsDir, entry.name);
        const stat = await fs.stat(fullPath).catch(() => null);
        if (stat && now - stat.mtimeMs > ttlMs) {
          await fs.rm(fullPath, { recursive: true, force: true }).catch(() => {});
        }
      }
    } catch {
      // Ignore upload cleanup errors
    }
  }, 60 * 1000);

  interval.unref();
  return interval;
}

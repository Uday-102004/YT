import type {
  AuthUser,
  InputMethod,
  JobState,
  SystemCapabilities,
  VideoSettings,
  YouTubeMetadata,
} from './types';

export async function fetchCurrentUser(): Promise<{
  authenticated: boolean;
  user?: AuthUser;
  emailConfigured: boolean;
}> {
  const res = await fetch('/api/auth/me', { credentials: 'include' });
  if (!res.ok) {
    return { authenticated: false, emailConfigured: false };
  }
  return (await res.json()) as {
    authenticated: boolean;
    user?: AuthUser;
    emailConfigured: boolean;
  };
}

export async function loginWithPassword(email: string, password: string): Promise<AuthUser> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ email, password }),
  });
  const data = (await res.json()) as { user?: AuthUser; error?: string };
  if (!res.ok || !data.user) {
    throw new Error(data.error || 'Sign in failed.');
  }
  return data.user;
}

export async function registerAccount(
  name: string,
  email: string,
  password: string
): Promise<AuthUser> {
  const res = await fetch('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ name, email, password }),
  });
  const data = (await res.json()) as { user?: AuthUser; error?: string };
  if (!res.ok || !data.user) {
    throw new Error(data.error || 'Could not create account.');
  }
  return data.user;
}

export async function logoutSession(): Promise<void> {
  await fetch('/api/auth/logout', {
    method: 'POST',
    credentials: 'include',
  });
}

export async function requestForgotPasscode(email: string): Promise<{
  deliveredBy: 'email' | 'console' | 'none';
  message: string;
}> {
  const res = await fetch('/api/auth/forgot-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    deliveredBy?: 'email' | 'console' | 'none';
    message?: string;
    error?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Could not send reset passcode.');
  }
  return {
    deliveredBy: data.deliveredBy ?? 'console',
    message: data.message || 'Passcode generated.',
  };
}

export async function resetPasswordWithCode(params: {
  email: string;
  passcode: string;
  newPassword: string;
}): Promise<AuthUser> {
  const res = await fetch('/api/auth/reset-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(params),
  });
  const data = (await res.json()) as { ok?: boolean; user?: AuthUser; error?: string };
  if (!res.ok || !data.user) {
    throw new Error(data.error || 'Failed to reset password.');
  }
  return data.user;
}

export async function fetchHealth(): Promise<SystemCapabilities> {
  const res = await fetch('/api/health');
  if (!res.ok) {
    throw new Error('Backend API is not reachable.');
  }
  const data = (await res.json()) as { capabilities: SystemCapabilities };
  return data.capabilities;
}

export async function validateYouTubeUrl(url: string): Promise<YouTubeMetadata> {
  const res = await fetch('/api/youtube/validate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ url }),
  });

  const data = (await res.json()) as { valid?: boolean; metadata?: YouTubeMetadata; error?: string };
  if (!res.ok || !data.valid || !data.metadata) {
    throw new Error(data.error || 'Could not validate YouTube URL.');
  }
  return data.metadata;
}

export function uploadVideoWithProgress(
  file: File,
  onProgress: (pct: number, loadedBytes: number, totalBytes: number) => void
): Promise<{ uploadId: string; originalName: string; sizeBytes: number }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload');
    xhr.withCredentials = true;

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && evt.total > 0) {
        const pct = Math.round((evt.loaded / evt.total) * 100);
        onProgress(pct, evt.loaded, evt.total);
      }
    };

    xhr.onload = () => {
      try {
        const body = JSON.parse(xhr.responseText || '{}') as {
          uploadId?: string;
          originalName?: string;
          sizeBytes?: number;
          error?: string;
        };
        if (xhr.status >= 200 && xhr.status < 300 && body.uploadId) {
          resolve({
            uploadId: body.uploadId,
            originalName: body.originalName || file.name,
            sizeBytes: body.sizeBytes || file.size,
          });
        } else {
          reject(new Error(body.error || `Upload failed with status ${xhr.status}.`));
        }
      } catch {
        reject(new Error('Unexpected response from upload server.'));
      }
    };

    xhr.onerror = () => {
      reject(new Error('Network error while uploading video.'));
    };

    const form = new FormData();
    form.append('video', file);
    xhr.send(form);
  });
}

export async function createGenerationJob(params: {
  inputMethod: InputMethod;
  youtubeUrl?: string;
  uploadId?: string;
  settings: VideoSettings;
}): Promise<{ jobId: string; job: JobState }> {
  const res = await fetch('/api/jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({
      inputMethod: params.inputMethod,
      youtubeUrl: params.youtubeUrl,
      uploadId: params.uploadId,
      quality: params.settings.quality,
      spokenLanguage: params.settings.spokenLanguage,
      captionLanguage: params.settings.captionLanguage,
      shortsCount: params.settings.shortsCount,
      captionStyle: params.settings.captionStyle,
    }),
  });

  const data = (await res.json()) as { jobId?: string; job?: JobState; error?: string };
  if (!res.ok || !data.jobId || !data.job) {
    throw new Error(data.error || 'Failed to start AI Shorts generation.');
  }

  return { jobId: data.jobId, job: data.job };
}

export function subscribeToJobEvents(
  jobId: string,
  onUpdate: (state: JobState) => void,
  onError: (errMsg: string) => void
): () => void {
  const source = new EventSource(`/api/jobs/${jobId}/events`);
  let closed = false;

  source.onmessage = (evt) => {
    try {
      const parsed = JSON.parse(evt.data) as JobState;
      onUpdate(parsed);
      if (parsed.status === 'completed' || parsed.status === 'failed' || parsed.status === 'expired') {
        closed = true;
        source.close();
      }
    } catch {
      // Ignore malformed chunk
    }
  };

  source.onerror = async () => {
    if (closed) return;
    source.close();
    // Fallback single status check
    try {
      const res = await fetch(`/api/jobs/${jobId}`);
      if (res.status === 410) {
        const data = (await res.json()) as { job?: JobState; error?: string };
        if (data.job) onUpdate(data.job);
        else onError(data.error || 'Job expired.');
        return;
      }
      if (res.ok) {
        const data = (await res.json()) as { job: JobState };
        onUpdate(data.job);
      } else {
        onError('Lost connection to processing stream.');
      }
    } catch {
      onError('Lost connection to backend server.');
    }
  };

  return () => {
    closed = true;
    source.close();
  };
}

import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Loader2, LogOut, Sparkles, User } from 'lucide-react';
import {
  createGenerationJob,
  fetchCurrentUser,
  fetchHealth,
  logoutSession,
  subscribeToJobEvents,
} from './api';
import { AuthPage } from './components/AuthPage';
import { ProcessingStatus } from './components/ProcessingStatus';
import { SettingsSection } from './components/SettingsSection';
import { ShortsGrid } from './components/ShortsGrid';
import { VideoInputSection } from './components/VideoInputSection';
import type {
  AuthUser,
  InputMethod,
  JobState,
  SystemCapabilities,
  VideoSettings,
  YouTubeMetadata,
} from './types';

export function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [capabilities, setCapabilities] = useState<SystemCapabilities | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);

  const [inputMethod, setInputMethod] = useState<InputMethod>('youtube');
  const [youtubeUrl, setYoutubeUrl] = useState('');
  const [youtubeMeta, setYoutubeMeta] = useState<YouTubeMetadata | null>(null);
  const [uploadState, setUploadState] = useState<{
    uploadId: string;
    originalName: string;
    sizeBytes: number;
  } | null>(null);

  const [settings, setSettings] = useState<VideoSettings>({
    quality: 'max',
    spokenLanguage: 'en',
    captionLanguage: 'en',
    shortsCount: 5,
    captionStyle: 'viral',
  });

  const [activeJob, setActiveJob] = useState<JobState | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    Promise.all([
      fetchCurrentUser()
        .then((res) => setUser(res.authenticated && res.user ? res.user : null))
        .catch(() => setUser(null))
        .finally(() => setAuthChecking(false)),
      fetchHealth()
        .then((caps) => {
          setCapabilities(caps);
          setHealthError(null);
        })
        .catch(() => {
          setHealthError('Could not connect to the backend processing server.');
        }),
    ]);

    return () => {
      unsubscribeRef.current?.();
    };
  }, []);

  const handleLogout = async () => {
    unsubscribeRef.current?.();
    unsubscribeRef.current = null;
    await logoutSession();
    setUser(null);
    setActiveJob(null);
    setSubmitError(null);
  };

  const isProcessing = activeJob?.status === 'processing';

  const canGenerate =
    inputMethod === 'youtube'
      ? youtubeUrl.trim().length > 0
      : Boolean(uploadState?.uploadId);

  const handleGenerate = async () => {
    setSubmitError(null);
    unsubscribeRef.current?.();
    unsubscribeRef.current = null;

    try {
      const { jobId, job } = await createGenerationJob({
        inputMethod,
        youtubeUrl: inputMethod === 'youtube' ? youtubeUrl.trim() : undefined,
        uploadId: inputMethod === 'upload' ? uploadState?.uploadId : undefined,
        settings,
      });

      setActiveJob(job);

      unsubscribeRef.current = subscribeToJobEvents(
        jobId,
        (nextState) => {
          setActiveJob(nextState);
        },
        (errMsg) => {
          setSubmitError(errMsg);
        }
      );
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Failed to start generation.');
    }
  };

  const missingGemini = capabilities && !capabilities.geminiConfigured;
  const missingStt =
    capabilities &&
    !capabilities.groqConfigured &&
    !capabilities.localWhisperConfigured &&
    !capabilities.geminiConfigured;

  if (authChecking) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#08080D] text-white">
        <div className="flex items-center gap-3 text-sm text-slate-300">
          <Loader2 className="h-5 w-5 animate-spin text-violet-400" />
          Loading studio...
        </div>
      </div>
    );
  }

  if (!user) {
    return <AuthPage onAuthenticated={setUser} />;
  }

  return (
    <div className="relative min-h-screen overflow-x-hidden bg-[#08080D] text-white">
      {/* Subtle Ambient Glow */}
      <div className="pointer-events-none fixed inset-x-0 top-0 -z-0 h-[520px] overflow-hidden">
        <div className="mx-auto h-full max-w-5xl bg-[radial-gradient(ellipse_at_top,rgba(139,92,246,0.22),rgba(59,130,246,0.10)_45%,transparent_75%)] blur-2xl" />
      </div>

      <main className="relative z-10 mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8 lg:py-12">
        {/* Account Bar */}
        <div className="mb-6 flex items-center justify-end gap-3">
          <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-[#11121D] px-3.5 py-1.5 text-xs text-slate-300">
            <User className="h-3.5 w-3.5 text-violet-400" />
            <span className="font-medium text-white">{user.name}</span>
          </div>
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-[#11121D] px-3.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-violet-400/40 hover:text-white"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </button>
        </div>

        {/* Hero Section */}
        <header className="mx-auto mb-10 max-w-3xl text-center">
          <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-violet-500/30 bg-violet-500/10 px-4 py-1.5 text-xs font-semibold uppercase tracking-wider text-violet-200">
            <Sparkles className="h-3.5 w-3.5 text-violet-400" />
            Automated AI Vertical Video Studio
          </div>

          <h1 className="font-display text-3xl font-extrabold tracking-tight text-white sm:text-5xl lg:text-[3.25rem] lg:leading-[1.12]">
            Turn Long Videos Into{' '}
            <span className="bg-gradient-to-r from-violet-400 via-indigo-400 to-blue-400 bg-clip-text text-transparent">
              Viral Shorts
            </span>{' '}
            With AI
          </h1>

          <div className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-[#11121D]/90 px-4 py-1 text-xs font-medium tracking-wide text-slate-300 shadow-sm">
            created by <span className="font-semibold text-white">udayyyyy.10 𓆩🖤𓆪</span>
          </div>

          <p className="mx-auto mt-4 max-w-2xl text-base text-slate-300 sm:text-lg">
            Transform your long videos into engaging short videos with automatic AI captions,
            emojis, and smart highlights.
          </p>
        </header>

        {/* Backend Configuration Notices (if keys missing) */}
        {(healthError || missingGemini || missingStt) && (
          <div className="mb-6 flex items-start gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3.5 text-sm text-amber-100">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
            <div>
              {healthError ? (
                <p>{healthError}</p>
              ) : (
                <p>
                  Backend setup required: add{' '}
                  {missingGemini && <code className="rounded bg-black/40 px-1.5 py-0.5">GEMINI_API_KEY</code>}
                  {missingGemini && !capabilities?.groqConfigured && ' and '}
                  {!capabilities?.groqConfigured && (
                    <code className="rounded bg-black/40 px-1.5 py-0.5">GROQ_API_KEY</code>
                  )}{' '}
                  to your <code className="rounded bg-black/40 px-1.5 py-0.5">.env</code> file (see{' '}
                  <code className="rounded bg-black/40 px-1.5 py-0.5">.env.example</code>) and restart the server.
                </p>
              )}
            </div>
          </div>
        )}

        {/* Main Single-Page Studio */}
        <div className="space-y-6">
          <VideoInputSection
            inputMethod={inputMethod}
            onInputMethodChange={setInputMethod}
            youtubeUrl={youtubeUrl}
            onYoutubeUrlChange={setYoutubeUrl}
            youtubeMeta={youtubeMeta}
            onYoutubeMetaChange={setYoutubeMeta}
            uploadState={uploadState}
            onUploadStateChange={setUploadState}
            maxUploadMb={capabilities?.maxUploadMb ?? 2048}
            disabled={Boolean(isProcessing)}
          />

          <SettingsSection
            settings={settings}
            onChange={setSettings}
            onGenerate={() => void handleGenerate()}
            canGenerate={canGenerate}
            isGenerating={Boolean(isProcessing)}
          />

          {submitError && (
            <div className="flex items-start gap-2.5 rounded-2xl border border-rose-500/30 bg-rose-500/10 px-4 py-3.5 text-sm text-rose-200">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span>{submitError}</span>
            </div>
          )}

          {activeJob && (
            <ProcessingStatus
              job={activeJob}
              onReset={() => {
                setActiveJob(null);
                setSubmitError(null);
              }}
            />
          )}

          {activeJob && activeJob.shorts.length > 0 && (
            <ShortsGrid
              shorts={activeJob.shorts}
              downloadAllUrl={activeJob.downloadAllUrl}
              isStillProcessing={activeJob.status === 'processing'}
            />
          )}
        </div>
      </main>
    </div>
  );
}

export default App;

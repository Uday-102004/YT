import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Loader2,
  Sparkles,
} from 'lucide-react';
import type { JobStage, JobState } from '../types';

interface ProcessingStatusProps {
  job: JobState;
  onReset?: () => void;
}

const PIPELINE_STEPS: Array<{ key: JobStage[]; label: string }> = [
  { key: ['queued', 'acquiring', 'probing'], label: 'Preparing video' },
  { key: ['transcribing'], label: 'Detecting language & transcribing' },
  { key: ['analyzing'], label: 'Finding important highlights' },
  { key: ['translating', 'reframing'], label: 'Generating captions & framing' },
  { key: ['rendering'], label: 'Rendering final MP4 videos' },
];

const STAGE_ORDER: JobStage[] = [
  'queued',
  'acquiring',
  'probing',
  'transcribing',
  'analyzing',
  'translating',
  'reframing',
  'rendering',
  'completed',
];

function getStepStatus(
  stepStages: JobStage[],
  currentStage: JobStage,
  jobStatus: JobState['status']
): 'done' | 'active' | 'pending' {
  if (jobStatus === 'completed') return 'done';
  if (stepStages.includes(currentStage)) return 'active';

  const currentIdx = STAGE_ORDER.indexOf(currentStage);
  const maxStepIdx = Math.max(...stepStages.map((s) => STAGE_ORDER.indexOf(s)));

  if (currentIdx > maxStepIdx) return 'done';
  return 'pending';
}

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}m ${s}s`;
}

export const ProcessingStatus: React.FC<ProcessingStatusProps> = ({ job, onReset }) => {
  const isError = job.status === 'failed' || job.status === 'expired';

  return (
    <section className="glow-card rounded-2xl p-5 sm:p-7">
      <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          {isError ? (
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-rose-500/15 text-rose-400">
              <AlertTriangle className="h-5 w-5" />
            </div>
          ) : job.status === 'completed' ? (
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
              <CheckCircle2 className="h-5 w-5" />
            </div>
          ) : (
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-500/15 text-violet-300">
              <Loader2 className="h-5 w-5 animate-spin" />
            </div>
          )}

          <div>
            <h3 className="font-display text-lg font-semibold text-white">{job.stageLabel}</h3>
            <p className="text-sm text-slate-300">
              {isError ? 'Review the error details below and try again.' : job.message}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {job.detectedLanguage && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-blue-500/30 bg-blue-500/10 px-3 py-1 text-xs font-medium text-blue-200">
              <Sparkles className="h-3 w-3" />
              Spoken: {job.detectedLanguage}
            </span>
          )}
          {job.sourceInfo && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs font-medium text-slate-300">
              <Cpu className="h-3 w-3" />
              {job.sourceInfo.width}×{job.sourceInfo.height} · {formatDuration(job.sourceInfo.duration)}
            </span>
          )}
        </div>
      </div>

      {/* Real Progress Bar */}
      {!isError && (
        <div className="mb-6">
          <div className="mb-2 flex items-center justify-between text-xs font-medium text-slate-400">
            <span>
              {job.status === 'completed'
                ? `Completed ${job.completedShortsCount} Short${job.completedShortsCount === 1 ? '' : 's'}`
                : job.completedShortsCount > 0
                  ? `Rendered ${job.completedShortsCount} of ${job.totalShortsCount} Shorts`
                  : 'Pipeline active'}
            </span>
            <span className="text-white">{job.progress}%</span>
          </div>
          <div className="h-2.5 overflow-hidden rounded-full bg-white/10">
            <div
              className="gradient-primary h-full rounded-full transition-all duration-300"
              style={{ width: `${Math.max(2, job.progress)}%` }}
            />
          </div>
          {job.detail && <p className="mt-2 truncate text-xs text-slate-400">{job.detail}</p>}
        </div>
      )}

      {/* Stage Checklist */}
      {!isError && (
        <div className="grid gap-2.5 sm:grid-cols-5">
          {PIPELINE_STEPS.map((step, idx) => {
            const state = getStepStatus(step.key, job.stage, job.status);
            return (
              <div
                key={idx}
                className={`flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-xs font-medium transition-all ${
                  state === 'done'
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                    : state === 'active'
                      ? 'border-violet-400/50 bg-violet-500/15 text-white shadow-sm shadow-violet-500/20'
                      : 'border-white/5 bg-[#08080D]/60 text-slate-500'
                }`}
              >
                {state === 'done' ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                ) : state === 'active' ? (
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-violet-300" />
                ) : (
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-white/15 text-[10px]">
                    {idx + 1}
                  </span>
                )}
                <span className="leading-tight">{step.label}</span>
              </div>
            );
          })}
        </div>
      )}

      {/* Error Banner */}
      {isError && (
        <div className="mt-2 flex flex-col items-start justify-between gap-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 sm:flex-row sm:items-center">
          <p className="text-sm text-rose-200">{job.error || job.message}</p>
          {onReset && (
            <button
              type="button"
              onClick={onReset}
              className="shrink-0 rounded-lg border border-rose-400/40 bg-rose-500/20 px-4 py-2 text-xs font-semibold text-white transition hover:bg-rose-500/30"
            >
              Try Again
            </button>
          )}
        </div>
      )}
    </section>
  );
};

import { useNow } from '@core/clock/useNow.ts';
import type { HelmraiserPreflightCheck } from '@shared/transport/protocol.ts';

export function PreflightCheck({ check, projectName }: {
  check?: HelmraiserPreflightCheck | null;
  projectName: string;
}) {
  const now = useNow(60_000, check != null);
  if (check == null) return null;

  const minutes = Math.floor((now - check.started_at * 1_000) / 60_000);
  return (
    <p className="rounded border border-border p-3 font-mono text-sm wrap-anywhere">
      <strong className="text-text" title={check.repo}>{projectName}</strong>{': '}
      <span className="text-info">checking a task before queueing</span>{' · '}
      <span className="whitespace-nowrap text-muted">{minutes < 1 ? '<1 min' : `${minutes} min`}</span>
    </p>
  );
}

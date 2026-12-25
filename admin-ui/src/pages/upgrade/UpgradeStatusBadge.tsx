import {
  isSuccessfulStatus,
  isFailedStatus,
  useUpgradeStatusLabel,
} from './statusLabels';

export default function UpgradeStatusBadge({ status }: { status: string }) {
  const statusLabel = useUpgradeStatusLabel();
  const isSuccess = isSuccessfulStatus(status);
  const isPending = status === 'IN_PROGRESS' || status === 'PENDING';
  const isFailed = isFailedStatus(status);

  const colorClass = isSuccess
    ? 'bg-success-soft text-success-fg'
    : isPending
      ? 'bg-info-soft text-info-fg'
      : isFailed
        ? 'bg-danger-soft text-danger-fg'
        : 'bg-sunken text-muted';

  const dotClass = isSuccess
    ? 'bg-success'
    : isPending
      ? 'bg-info'
      : isFailed
        ? 'bg-danger'
        : 'bg-gray-500';

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${colorClass}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${dotClass}`} />
      {statusLabel(status)}
    </span>
  );
}

/**
 * The one "something is under way" mark: a pulsing accent dot (decision 3:
 * accent is identity, not a warning), and an optional label in the
 * surrounding text colour. Without a label the dot is decoration only; the
 * caller says busy in its own accessible name.
 */
export function BusyMarker({ label }: { label?: string }) {
  const dot = <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-accent" />;
  if (!label) return dot;
  return (
    <span role="status" className="inline-flex items-center gap-1.5">
      {dot}
      {label}
    </span>
  );
}

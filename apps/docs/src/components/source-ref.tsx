export function SourceRef({
  path,
  label,
  linkLabel,
}: {
  path: string;
  label: string;
  linkLabel: string;
}) {
  const ref = process.env.DOCS_SOURCE_REF || "develop";
  return (
    <p className="not-prose mt-4 flex flex-wrap items-center gap-2 text-xs text-fd-muted-foreground">
      <span>
        {label}: <code className="rounded bg-fd-muted px-1.5 py-0.5">{path}</code>
      </span>
      <a
        className="text-fd-primary underline-offset-4 hover:underline"
        href={`https://github.com/Itshossein128/multi-agent/blob/${encodeURIComponent(ref)}/${path}`}
        rel="noreferrer"
        target="_blank"
      >
        {linkLabel}
      </a>
    </p>
  );
}

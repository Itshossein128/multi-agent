export function Overview({ items }: { items: { label: string; value: string }[] }) {
  return (
    <div className="not-prose my-4 grid gap-2 sm:grid-cols-2">
      {items.map((item) => (
        <div key={`${item.label}:${item.value}`} className="rounded-xl border bg-fd-card px-4 py-3">
          <div className="text-xs font-medium uppercase tracking-wide text-fd-muted-foreground">
            {item.label}
          </div>
          <div className="mt-1 break-words text-sm font-medium text-fd-foreground">{item.value}</div>
        </div>
      ))}
    </div>
  );
}

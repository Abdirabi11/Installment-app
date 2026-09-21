// Interaction has a Prisma model (packages/api/prisma/schema.prisma) but
// zero API surface — no create, no list, nothing. Per the decision to add
// only the small, already-modeled Promise/Document list endpoints this
// sprint, this tab stays an honest placeholder rather than a full new
// feature (schema + service + handler + route + RBAC) built ad hoc here.
export function InteractionsTab() {
  return (
    <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-8 text-center">
      <p className="text-sm font-medium text-slate-700">Görüşme kaydı henüz mevcut değil.</p>
      <p className="mt-1 text-sm text-slate-500">
        Bu özellik için API tarafında henüz bir uç nokta bulunmuyor (yalnızca veritabanı modeli mevcut).
      </p>
    </div>
  );
}

// §41.14 "Hukuka aktarılan dosyanın finansal hareketleri devam
// edebilmelidir": a file in legal follow-up is never blocked — the user is
// only warned, and the flag is kept in the audit rows.
export function LegalFollowUpBanner() {
  return (
    <p role="note" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900">
      Bu dosya hukuki takiptedir. İşlem yapılabilir; hukuk birimini bilgilendirmeyi unutmayın.
    </p>
  );
}

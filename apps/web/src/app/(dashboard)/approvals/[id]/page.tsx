import { redirect } from 'next/navigation';

// Onay Bekleyenler moved under §3's "Yapılandırmalar"; old links (e.g. in
// notifications already sent) keep working.
export default async function ApprovalRedirect({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/restructurings/${id}`);
}

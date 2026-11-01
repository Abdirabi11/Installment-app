import { redirect } from 'next/navigation';

// Onay Bekleyenler moved under §3's "Yapılandırmalar"; old links keep working.
export default function ApprovalsRedirect() {
  redirect('/restructurings');
}

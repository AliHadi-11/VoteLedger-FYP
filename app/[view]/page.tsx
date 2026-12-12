import App from '@/components/App';
import {notFound, redirect} from 'next/navigation';
import {ADMIN_VIEWS, VIEW_ALIASES, VOTER_VIEWS} from '@/lib/routes';
import {currentRole} from '@/lib/server-session';

export default async function Page({params}:{params:Promise<{view:string}>}) {
  const {view} = await params;
  const resolved = VIEW_ALIASES[view];
  if (!resolved) notFound();
  const role = await currentRole();
  if (ADMIN_VIEWS.includes(resolved) && role !== 'admin') redirect(role === 'voter' ? '/vote' : '/login');
  if (role === 'voter' && !VOTER_VIEWS.includes(resolved)) redirect('/vote');
  if (!role && ['account', 'notifications'].includes(resolved)) redirect('/login');
  return <App initialView={resolved}/>;
}

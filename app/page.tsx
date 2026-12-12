import App from '@/components/App';
import {redirect} from 'next/navigation';
import {currentRole} from '@/lib/server-session';
export default async function Page(){if(await currentRole()==='voter')redirect('/vote');return <App initialView="home"/>;}

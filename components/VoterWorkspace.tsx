'use client';
import {useEffect,useRef,useState,type ReactNode} from 'react';
import {Vote, BarChart3, LogOut,MessageSquare,Menu,X} from 'lucide-react';
import {useUI} from '@/lib/ui';

export default function VoterWorkspace({view, logout, children}:{view:string;logout:()=>Promise<void>;children:ReactNode}) {
  const {t,go,user}=useUI();
  const [menu,setMenu]=useState(false),dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{if(menu)dialog.current?.showModal();else dialog.current?.close();},[menu]);
  const items=[{id:'elections',path:'vote',label:t('Vote','ووٹ دیں'),Icon:Vote},{id:'results',path:'results',label:t('Results','نتائج'),Icon:BarChart3},{id:'support',path:'support',label:t('Support','مدد'),Icon:MessageSquare}];
  const links=()=>items.map(({id,path,label,Icon})=><button key={id} aria-current={view===id?'page':undefined} onClick={()=>{setMenu(false);go(path);}}><Icon size={22}/>{label}</button>);
  return <div className="voter-workspace">
    <header className="voter-header">
      <div className="row"><button className="secondary voter-menu-toggle" aria-label={t('Open menu','مینو کھولیں')} onClick={()=>setMenu(true)}><Menu size={22}/></button><div className="voter-brand"><span className="brand-symbol"><Vote size={24}/></span><strong>VoteLedger</strong></div></div>
      {user?<button className="secondary voter-signout" onClick={logout}><LogOut size={18}/>{t('Sign out','سائن آؤٹ')}</button>:<button className="secondary voter-signout" onClick={()=>go('login')}>{t('Sign in','سائن ان')}</button>}
    </header>
    <nav className="voter-navigation" aria-label={t('Main navigation','مرکزی مینو')}>
      {links()}
    </nav>
    <dialog ref={dialog} className="voter-drawer" aria-label={t('Side menu','سائیڈ مینو')} onCancel={()=>setMenu(false)}>
      <div className="row between"><strong>VoteLedger</strong><button className="secondary" aria-label={t('Close menu','مینو بند کریں')} onClick={()=>setMenu(false)}><X size={20}/></button></div>
      <nav aria-label={t('Side navigation','سائیڈ نیویگیشن')}>{links()}</nav>
    </dialog>
    <main id="main-content" className="voter-content">{children}</main>
  </div>;
}

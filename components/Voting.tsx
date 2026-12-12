'use client';
import {useCallback,useEffect,useState} from 'react';
import type {Identity} from '@semaphore-protocol/core';
import {CheckCircle2,LockKeyhole,ShieldCheck,ArrowLeft,Download,RefreshCw} from 'lucide-react';
import {api,useUI,Election,Panel,Field,Empty,Spinner,dateTime,download} from '@/lib/ui';
import {unlockWallet,createBallot,electionNullifier} from '@/lib/client-crypto';

import {PublicQR,ReceiptCheck} from './ElectionOptions';

export default function Voting({elections,refresh,identity,setIdentity,resultsOnly=false}:{elections:Election[];refresh:()=>Promise<void>;identity:Identity|null;setIdentity:(i:Identity|null)=>void;resultsOnly?:boolean}){
 const {t,user,go,error,notice,lang}=useUI();
 const simple=user?.role==='voter';
 const [filter,setFilter]=useState('all'),[candidateSearch,setCandidateSearch]=useState('');
 const [selected,setSelected]=useState<string|null>(()=>typeof window==='undefined'?null:new URLSearchParams(window.location.search).get('election')),[choice,setChoice]=useState(''),[review,setReview]=useState(false),[keyPassword,setKeyPassword]=useState(''),[busy,setBusy]=useState(false),[progress,setProgress]=useState(''),[issue,setIssue]=useState(''),[loadedAt]=useState(()=>Date.now());
 const [receipts,setReceipts]=useState<Record<string,{index:number;hash:string;nullifier:string;electionId:string}>>({});
 type BallotPacket=Awaited<ReturnType<typeof createBallot>>;
 const [pending,setPending]=useState<Record<string,BallotPacket>>({});
 const [checked,setChecked]=useState(''),[checkIssue,setCheckIssue]=useState(''),[retry,setRetry]=useState(0);
 const storageKey='vl-receipts-v1:'+user?.id;
 const pendingKey=storageKey+':pending';
 const checkKey=storageKey+':'+(identity?.commitment.toString()||'locked')+':'+elections.map(e=>e.id+':'+e.scope+':'+e.status+':'+e.turnout).join('|')+':'+retry;
 function saveReceipt(receipt:{index:number;hash:string;nullifier:string;electionId:string}){const next={...receipts,[receipt.electionId]:receipt};setReceipts(next);try{localStorage.setItem(storageKey,JSON.stringify(next));}catch{notice(t('Your vote has been recorded. Unlock your voting key next time to check its status.','آپ کا ووٹ درج ہے۔ اگلی بار جانچ کے لیے اپنی ووٹنگ کلید کھولیں۔'),'error');}}
 useEffect(()=>{let cancelled=false;
  async function readReceipts(){
   if(user?.role!=='voter')return {};
   let cached:typeof receipts={};let saved:Record<string,BallotPacket>={};
   try{saved=JSON.parse(localStorage.getItem(pendingKey)||'{}');if(!cancelled)setPending(saved);}catch{throw new Error('Pending ballot storage could not be read. Keep this browser profile and contact the administrator.');}
   try{cached=JSON.parse(localStorage.getItem(storageKey)||'{}')||{};}catch{notice(t('Unlock your voting key to check your recorded vote.','درج شدہ ووٹ چیک کرنے کے لیے اپنی ووٹنگ کلید کھولیں۔'),'error');}
   if(!identity&&!Object.keys(cached).length&&!Object.keys(saved).length)return {};
   const ledger=await api<{valid:boolean;blocks:{kind:string;electionId:string;nullifier:string;hash:string;index:number}[]}>('/ledger');
   if(!ledger.valid)throw new Error('Ledger verification failed. Please retry.');
   const found:typeof receipts={};
   for(const e of elections){const n=identity&&e.scope?electionNullifier(identity,e.scope):(cached[e.id]?.nullifier||saved[e.id]?.proof.nullifier); const b=n&&ledger.blocks.find(b=>b.kind==='ballot'&&b.electionId===e.id&&b.nullifier===n);if(b)found[e.id]={electionId:e.id,index:b.index,hash:b.hash,nullifier:b.nullifier};}
   return found;
  }
  readReceipts().then(found=>{if(cancelled)return;setReceipts(found);try{localStorage.setItem(storageKey,JSON.stringify(found));}catch{/* Status is still verified for this session. */}setCheckIssue('');setChecked(checkKey);}).catch(e=>{if(!cancelled){setChecked('');setCheckIssue(error(e));}});
  return()=>{cancelled=true;};
 },[checkKey,elections,error,identity,storageKey,pendingKey,user?.role,notice,t]);
 const visible=resultsOnly?elections.filter(e=>e.status==='ended'&&!!e.results&&(!simple||e.canViewResults)):simple?elections.filter(e=>e.status==='active'&&(e.canParticipate||receipts[e.id]||pending[e.id])):elections;
 const election=visible.find(e=>e.id===selected);
 const list=visible.filter(e=>simple||filter==='all'||e.policy?.scope===filter||e.policy?.contestType===filter);
 const status=(s:string)=>s==='active'?t('Voting open','ووٹنگ جاری'):s==='ended'?t('Results published','نتائج شائع'):t('Upcoming','آنے والا');
 async function unlock(){setBusy(true);setIssue('');try{if(!user?.walletBox)throw new Error('invalid_voting_key');setIdentity(await unlockWallet(user.walletBox,keyPassword));setKeyPassword('');}catch(e){setIssue(error(e));}finally{setBusy(false);}}
 async function submitPacket(packet:BallotPacket){
   try{const response=await api<{receipt:{index:number;hash:string;nullifier:string;electionId:string}}>('/ballot',packet,true);saveReceipt(response.receipt);notice(t('Your vote has been recorded.','آپ کا ووٹ درج ہو گیا۔'));}
   catch(e){if(e instanceof Error&&e.message==='already_voted'){const l=await api<{blocks:{kind:string;electionId:string;nullifier:string;hash:string;index:number}[]}>('/ledger');const prior=l.blocks.find(b=>b.electionId===packet.electionId&&b.nullifier===packet.proof.nullifier);if(prior){saveReceipt({electionId:packet.electionId,hash:prior.hash,index:prior.index,nullifier:prior.nullifier});}else throw e;}else throw e;}
   const next={...pending};delete next[packet.electionId];localStorage.setItem(pendingKey,JSON.stringify(next));setPending(next);setReview(false);setChoice('');await refresh();
 }
 async function retryPending(){if(!election||!pending[election.id]||busy)return;setBusy(true);setIssue('');try{await submitPacket(pending[election.id]);}catch(e){setIssue(error(e));}finally{setBusy(false);}}
 async function vote(elapsed:number){if(checked!==checkKey||receipts[election?.id||'']||pending[election?.id||'']||!identity||!election?.members||!election.publicKey||!election.scope)return;setBusy(true);setIssue('');try{
   const packet=await createBallot(identity,{id:election.id,publicKey:election.publicKey,members:election.members,scope:election.scope},choice,Math.min(86400,Math.max(0,elapsed)),setProgress);
   const next={...pending,[election.id]:packet};localStorage.setItem(pendingKey,JSON.stringify(next));setPending(next);
   await submitPacket(packet);
 }catch(e){setIssue(error(e));}finally{setBusy(false);setProgress('');}}

 const recorded=<div className="recorded-status" role="status"><CheckCircle2 size={36}/><h2>{t('Your vote has been recorded.','آپ کا ووٹ درج ہو گیا ہے۔')}</h2><p>{t('You have finished voting in this election.','اس انتخاب میں آپ کی ووٹنگ مکمل ہو گئی ہے۔')}</p></div>;
 const checking=<Panel>{checkIssue?<><p role="alert">{checkIssue}</p><button className="secondary" onClick={()=>setRetry(n=>n+1)}>{t('Check again','دوبارہ چیک کریں')}</button></>:<Spinner label={t('Checking your vote status…','آپ کے ووٹ کی جانچ جاری ہے…')}/>}</Panel>;
 if(simple&&!resultsOnly&&checked!==checkKey)return <><h1>{t('Vote','ووٹ دیں')}</h1>{checking}</>;
 if(!election)return <>
  <div className="page-heading"><div><h1>{resultsOnly?t('Results','نتائج'):simple?t('Vote','ووٹ دیں'):t('Make your voice count','اپنی رائے کا اظہار کریں')}</h1><p>{resultsOnly?t('Final results are available after each election closes.','ہر انتخاب بند ہونے کے بعد حتمی نتائج دستیاب ہوں گے۔'):t('Select an open election to vote.','ووٹ دینے کے لیے کھلا انتخاب منتخب کریں۔')}</p></div><button className="secondary" onClick={()=>void refresh().catch(e=>notice(error(e),'error'))}><RefreshCw size={16}/>{t('Refresh','تازہ کریں')}</button></div>
  {!simple&&<Field label={t('Filter contests','انتخابات منتخب کریں')}><select value={filter} onChange={e=>setFilter(e.target.value)}>{['all','local','global','mna','mpa'].map(v=><option key={v} value={v}>{v.toUpperCase()}</option>)}</select></Field>}
  {list.length?<div className="election-grid">{list.map(e=><Panel key={e.id}>
   <span className={'badge '+e.status}>{status(e.status)}</span><h2>{e.title}</h2>{e.description&&<p className="muted">{e.description}</p>}
   {e.status==='active'&&<p className="muted">{t('Closes','اختتام')}: {dateTime(e.endsAt,lang)}</p>}
   {!simple&&e.status!=='upcoming'&&<div className="turnout-line"><span>{t('Turnout','ووٹوں کی تعداد')}</span><strong>{e.turnout} / {e.eligible}</strong></div>}
   {simple&&receipts[e.id]&&e.status==='active'?recorded:<button className="primary full" onClick={()=>{setSelected(e.id);setChoice('');setReview(false);setIssue('');setCandidateSearch('');}}>{e.status==='ended'?t('View results','نتائج دیکھیں'):pending[e.id]?t('View pending ballot','زیر التوا ووٹ دیکھیں'):t('Open election','انتخاب کھولیں')}</button>}
  </Panel>)}</div>:<Panel className="waiting-state"><h2>{resultsOnly?t('No results yet','ابھی نتائج نہیں آئے'):t('Please wait for an election','براہ کرم انتخاب کا انتظار کریں')}</h2><p>{resultsOnly?t('Results will appear here when an eligible election has closed.','اہل انتخاب بند ہونے پر نتائج یہاں نظر آئیں گے۔'):t('There is no open election available for you right now.','اس وقت آپ کے لیے کوئی کھلا انتخاب دستیاب نہیں ہے۔')}</p></Panel>}
 </>;
 const eligible=user?.role==='voter'&&election.members?.includes(user.commitment||'');
 const receipt=receipts[election.id];
 return <>
  <button className="text-button" disabled={busy} onClick={()=>{setSelected(null);setIssue('');}}><ArrowLeft size={16}/>{resultsOnly?t('All results','تمام نتائج'):t('All elections','تمام انتخابات')}</button>
  <div className="page-heading"><div><span className={'badge '+election.status}>{status(election.status)}</span><h1>{election.title}</h1>{election.description&&<p>{election.description}</p>}</div></div>
  {!simple&&<><p>{election.policy?.scope} · {election.policy?.contestType.toUpperCase()} · {election.policy?.constituency||election.policy?.region}</p><PublicQR electionId={election.id}/></>}
  {issue&&<div className="alert error" role="alert">{issue}</div>}
  {election.status==='ended'&&election.results?<Panel>
   <div className="result-header"><ShieldCheck/><div><h2>{election.results.total===0?t('No votes were cast','کوئی ووٹ نہیں ڈالا گیا'):election.results.tied?t('Joint winners','مشترکہ فاتح'):t('Election result','انتخابی نتیجہ')}</h2><p>{election.results.total} {t('votes counted','ووٹ شمار ہوئے')}</p></div></div>
   {election.results.total>0&&!election.results.winners.length&&<p>{t('No named candidate received a vote.','کسی نامزد امیدوار کو ووٹ نہیں ملا۔')}</p>}
   {election.candidates.map(c=>{const votes=election.results!.counts[c.id]||0,winner=election.results!.winners.includes(c.id);return <div className="result-row" key={c.id}><div className="row between"><strong>{c.name} {winner&&<span className="badge active">{election.results!.tied?t('Tied','برابر'):t('Winner','فاتح')}</span>}</strong><strong>{votes} <small>{votes===1?t('vote','ووٹ'):t('votes','ووٹ')}</small></strong></div><div className="progress-track"><span style={{width:`${election.results!.total?votes/election.results!.total*100:0}%`}}/></div></div>;})}
   {!simple&&<button className="secondary" onClick={()=>download('VoteLedger-results-'+election.id+'.json',{election:election.title,results:election.results,candidates:election.candidates})}><Download size={16}/>{t('Export results','نتائج محفوظ کریں')}</button>}
  </Panel>:
  election.status==='upcoming'?<Panel><h2>{t('Voting has not opened','ووٹنگ ابھی شروع نہیں ہوئی')}</h2><p>{t('Starts','آغاز')}: {dateTime(election.startsAt,lang)}</p></Panel>:
  receipt?<Panel>{recorded}</Panel>:
  pending[election.id]?<Panel><h2>{t('Your ballot is pending','آپ کا ووٹ زیر التوا ہے')}</h2><p>{t('Your vote is saved on this device and has not yet been confirmed. Retry to send the same vote. Keep this browser open.','آپ کا ووٹ اس آلے پر محفوظ ہے، ابھی تصدیق نہیں ہوئی۔ وہی ووٹ بھیجنے کے لیے دوبارہ کوشش کریں۔')}</p><button className="primary" disabled={busy} onClick={retryPending}>{busy?t('Checking ballot','ووٹ کی جانچ'):t('Retry saved ballot','محفوظ ووٹ دوبارہ بھیجیں')}</button></Panel>:
  !user?<Panel><h2>{t('Sign in to vote','ووٹ دینے کے لیے سائن ان کریں')}</h2><button className="primary" onClick={()=>go('login')}>{t('Sign in','سائن ان')}</button></Panel>:
  !eligible?<Panel><LockKeyhole/><h2>{t('Check your eligibility','اپنی اہلیت چیک کریں')}</h2>{election.policy?.membershipMode==='open'&&user.role==='voter'?<><p>{t('Join this election to continue to your ballot.','ووٹ دینے کے لیے اس انتخاب میں شامل ہوں۔')}</p><button className="primary" disabled={busy} onClick={async()=>{setBusy(true);setIssue('');try{await api('/elections/enroll',{id:election.id});await refresh();}catch(e){setIssue(error(e));}finally{setBusy(false);}}}>{busy?<Spinner label={t('Checking eligibility','اہلیت کی جانچ')}/>:t('Check eligibility and join','اہلیت چیک کریں اور شامل ہوں')}</button></>:<p>{t('This election uses a fixed voter group. Administrators cannot vote.','اس انتخاب کی ووٹر فہرست مقرر ہے۔ منتظم ووٹ نہیں دے سکتا۔')}</p>}</Panel>:
  checked!==checkKey?checking:
  !identity?<Panel className="narrow"><LockKeyhole/><h2>{t('Unlock your voting key','اپنی ووٹنگ کلید کھولیں')}</h2><p>{t('Enter your password to continue. Your key stays on this device.','جاری رکھنے کے لیے پاس ورڈ درج کریں۔ آپ کی کلید اسی آلے پر رہتی ہے۔')}</p><form onSubmit={e=>{e.preventDefault();void unlock();}}><Field label={t('Voting-key password','ووٹنگ کلید کا پاس ورڈ')}><input type="password" value={keyPassword} onChange={e=>setKeyPassword(e.target.value)} required autoComplete="current-password"/></Field><button className="primary" disabled={busy}>{t('Unlock','کھولیں')}</button></form></Panel>:
  <Panel><h2>{review?t('Review your choice','اپنا انتخاب دوبارہ دیکھیں'):t('Choose one candidate','ایک امیدوار منتخب کریں')}</h2><p className="muted">{review?t('Check your choice before confirming. A recorded vote cannot be changed.','تصدیق سے پہلے انتخاب چیک کریں۔ درج شدہ ووٹ تبدیل نہیں ہو سکتا۔'):t('Select one candidate, then review your choice.','ایک امیدوار منتخب کریں، پھر اپنا انتخاب دیکھیں۔')}</p>
   {!review&&election.candidates.length>6&&<Field label={t('Search candidates','امیدوار تلاش کریں')}><input value={candidateSearch} onChange={e=>setCandidateSearch(e.target.value)}/></Field>}
   <div className="candidate-list">{election.candidates.filter(c=>review?c.id===choice:c.id==='voteledger-nota'||c.name.toLowerCase().includes(candidateSearch.toLowerCase())).map((c,i)=><label className={'candidate '+(choice===c.id?'selected':'')} key={c.id}><input type="radio" name="candidate" value={c.id} checked={choice===c.id} disabled={busy||review} onChange={()=>setChoice(c.id)}/><span className="candidate-avatar">{c.name.slice(0,1)}</span><span><strong>{c.name}</strong><small>{c.description||t('Candidate','امیدوار')+' '+(i+1)}</small></span>{choice===c.id&&<CheckCircle2 className="candidate-check"/>}</label>)}</div>
   {busy?<div className="proof-progress"><Spinner label={simple?t('Recording your vote…','آپ کا ووٹ درج ہو رہا ہے…'):progress==='proving'?t('Generating the anonymous proof on this device…','اس آلے پر گمنام ثبوت بن رہا ہے…'):t('Waiting for ledger agreement…','لیجر کی منظوری کا انتظار ہے…')}/><p>{t('Keep this page open. This may take a moment.','یہ صفحہ کھلا رکھیں۔ کچھ وقت لگ سکتا ہے۔')}</p></div>:<div className="row vote-actions">{review&&<button className="secondary" onClick={()=>setReview(false)}>{t('Change selection','انتخاب تبدیل کریں')}</button>}<button className="primary" disabled={!choice} onClick={()=>{if(review)void vote((Date.now()-loadedAt)/1000);else setReview(true);}}>{review?t('Confirm and cast vote','تصدیق کریں اور ووٹ دیں'):t('Review selection','انتخاب دیکھیں')}</button></div>}
  </Panel>}
 </>;
}


export function Ledger(){
 const {t,error,lang}=useUI();const [data,setData]=useState<{valid:boolean;nodes:{id:number;online:boolean;valid:boolean;blocks:number}[];blocks:{index:number;kind:string;hash:string;previousHash:string;createdAt:number;electionId:string;ciphertext?:string;nullifier?:string;certificate:unknown[]}[]}|null>(null),[issue,setIssue]=useState(''),[busy,setBusy]=useState(false);
 const load=useCallback(()=>api<NonNullable<typeof data>>('/ledger').then(result=>{setData(result);setIssue('');}).catch(e=>setIssue(error(e))).finally(()=>setBusy(false)),[error]);
 useEffect(()=>{load();},[load]);
 return <><div className="page-heading"><div><span className="eyebrow">{t('PUBLIC VERIFICATION','عوامی جانچ')}</span><h1>{t('Inspect the ledger','لیجر کی جانچ کریں')}</h1><p>{t('Three local processes. Two signatures to commit. One laptop hosts this installation.','تین مقامی پراسیس۔ اندراج کے لیے دو دستخط۔ اس مظاہرے کے لیے ایک لیپ ٹاپ۔')}</p></div><button className="primary" disabled={busy} onClick={()=>{setBusy(true);load();}}>{busy?<Spinner label={t('Verifying','جانچ جاری')}/>:t('Verify integrity','درستی کی جانچ کریں')}</button></div><ReceiptCheck/>{issue&&<div className="alert error">{issue}</div>}{data&&<><div className={'alert '+(data.valid?'success':'error')}>{data.valid?t('Hash links, quorum certificates and checkpoints agree.','ہیش، منظوری کے ثبوت اور چیک پوائنٹس درست ہیں۔'):t('Integrity checks failed. Contact the administrator.','درستی کی جانچ ناکام ہوئی۔ منتظم سے رابطہ کریں۔')}</div><div className="stats-grid">{data.nodes.map(n=><Panel key={n.id}><span className="eyebrow">{t('LEDGER NODE','لیجر نوڈ')} {n.id}</span><h2>{n.online&&n.valid?t('Healthy','درست'):t('Needs attention','توجہ درکار')}</h2><p>{n.blocks} {t('blocks','بلاکس')}</p></Panel>)}</div><Panel><div className="row between"><h2>{t('Committed blocks','درج شدہ بلاکس')}</h2><button className="secondary" onClick={()=>download('VoteLedger-ledger.json',data)}>{t('Export audit view','جانچ کا ریکارڈ محفوظ کریں')}</button></div>{data.blocks.length?<div className="ledger-list">{data.blocks.slice().reverse().map(b=><details key={b.index}><summary><span className="block-number">#{b.index}</span><strong>{b.kind==='ballot'?t('Encrypted ballot','خفیہ ووٹ'):b.kind==='open'?t('Election opened','انتخاب شروع'):b.kind==='enroll'?t('Voter enrolled','ووٹر شامل ہوا'):t('Election closed','انتخاب بند')}</strong><span className="muted">{dateTime(b.createdAt,lang)}</span></summary><dl><dt>{t('Hash','ہیش')}</dt><dd><code>{b.hash}</code></dd><dt>{t('Previous hash','پچھلا ہیش')}</dt><dd><code>{b.previousHash}</code></dd><dt>{t('Approvals','منظوریاں')}</dt><dd>{b.certificate.length} / 3</dd>{b.ciphertext&&<><dt>{t('Encrypted ballot','خفیہ ووٹ')}</dt><dd><code>{b.ciphertext}</code></dd></>}</dl></details>)}</div>:<Empty>{t('The ledger is empty. Opening an election creates its first record.','لیجر خالی ہے۔ انتخاب کھولنے سے پہلا اندراج بنتا ہے۔')}</Empty>}</Panel></>}</>;
}

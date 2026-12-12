import crypto from 'node:crypto';
import {voterProfile,eligibilityReason} from './eligibility.mjs';
import path from 'node:path';
import { uid, now, text, normalCnic, hmac, requireThat, AppError, localFetch, settings, atomicFile, DATA, encrypt, decrypt, checkPassword } from './common.mjs';

export function parseCsv(source){
  requireThat(typeof source==='string'&&source.length<=2_000_000,'invalid_csv');
  const rows=[];let row=[],value='',quoted=false;
  for(let i=0;i<source.length;i++){const c=source[i];if(c==='"'){if(quoted&&source[i+1]==='"'){value+='"';i++;}else{requireThat(quoted||value.length===0,'invalid_csv');quoted=!quoted;}}else if(c===','&&!quoted){row.push(value.trim());value='';}else if((c==='\n'||c==='\r')&&!quoted){if(c==='\r'&&source[i+1]==='\n')i++;row.push(value.trim());if(row.some(Boolean))rows.push(row);row=[];value='';}else value+=c;}
  requireThat(!quoted,'invalid_csv');row.push(value.trim());if(row.some(Boolean))rows.push(row);
  const header=rows.shift()?.map(x=>x.replace(/^\uFEFF/,'').toLowerCase());requireThat(header&&header.includes('name')&&header.includes('cnic'),'csv_columns_required');
  requireThat(rows.length>0&&rows.length<=10000,'invalid_csv_count');
  return rows.map(r=>({name:text(r[header.indexOf('name')],2,100),cnic:normalCnic(r[header.indexOf('cnic')])}));
}

export class Extras {
  constructor(db,auth,elections,cluster,security){Object.assign(this,{db,auth,elections,cluster,security});this.started=now();}
  async monitor(){
    const snapshot=await this.elections.state();
    const ballots=snapshot.blocks.filter(b=>b.entry.kind==='ballot').slice(-20000);
    if(ballots.length<10||this.lastAnalyzed===ballots.at(-1).hash)return;
    const analysis=await localFetch(Number(process.env.AI_PORT||5001),'/analyze',{events:ballots.map(b=>({receipt:b.hash,timestamp:b.createdAt,sessionDurationSec:b.entry.packet.metadata.sessionDurationSec})),securityEvents:this.db.all('security_events').slice(-20000)});
    this.db.transaction(()=>{for(const flag of analysis.flags||[])if(!this.db.get('anomaly_flags',flag.receipt)){this.db.put('anomaly_flags',flag.receipt,{...flag,createdAt:now()});for(const user of this.db.all('users').filter(u=>u.role==='admin'))this.auth.notify(user.id,'Anomaly review required',flag.receipt);}});
    this.lastAnalyzed=ballots.at(-1).hash;
  }
  async handle(route,body,req){
    if(route==='/chat'){this.auth.limit('chat',120,60000);return {body:await localFetch(Number(process.env.AI_PORT||5001),'/chat',{message:text(body.message,1,1500),language:body.language==='ur'?'ur':'en'})};}
    if(route==='/receipt/check'){requireThat(typeof body.hash==='string'&&/^[0-9a-f]{64}$/.test(body.hash),'invalid_receipt');const result=await this.cluster.audit();const b=result.blocks.find(b=>b.hash===body.hash&&b.entry.kind==='ballot');return {body:{valid:result.valid,found:!!b,...(b?{electionId:b.entry.electionId,index:b.index,hash:b.hash}:{} )}};}
    const {user}=route.startsWith('/admin/')?this.auth.admin(req):this.auth.session(req);
    if(route==='/admin/security')return {body:this.security.list()};
    if(route==='/admin/security/acknowledge'){this.security.acknowledge(body.id,user.id);return {body:{ok:true}};}
    if(route==='/notifications')return {body:{notifications:this.db.all('notifications').filter(n=>n.userId===user.id).reverse().slice(0,100)}};
    if(route==='/notifications/read'){this.db.transaction(()=>{for(const n of this.db.all('notifications').filter(n=>n.userId===user.id)){n.read=true;this.db.put('notifications',n.id,n);}});return {body:{ok:true}};}
    if(route==='/profile'){user.name=text(body.name,2,100);this.db.put('users',user.id,user);return {body:{user:this.auth.publicUser(user)}};}
    if(route==='/tickets'||route==='/admin/tickets')return {body:{tickets:this.db.all('tickets').filter(t=>user.role==='admin'||t.userId===user.id).reverse()}};
    if(route==='/tickets/create'){
      this.auth.limit('ticket:'+user.id,10,3600000);const ticket={id:uid(),userId:user.id,name:user.name,subject:text(body.subject,3,150),status:'open',createdAt:now(),messages:[{role:'voter',text:text(body.message,5,2000),createdAt:now()}]};this.db.put('tickets',ticket.id,ticket);for(const u of this.db.all('users').filter(u=>u.role==='admin'))this.auth.notify(u.id,'New support ticket',ticket.subject);return {body:{ticket},status:201};
    }
    if(route==='/tickets/reply'||route==='/admin/tickets/reply'){
      const ticket=this.db.get('tickets',text(body.id));requireThat(ticket&&(ticket.userId===user.id||user.role==='admin'),'not_found',404);requireThat(ticket.messages.length<100,'ticket_limit');
      ticket.messages.push({role:user.role,text:text(body.message,1,2000),createdAt:now()});ticket.status=user.role==='admin'?(body.close?'closed':'answered'):'open';this.db.put('tickets',ticket.id,ticket);
      if(user.role==='admin')this.auth.notify(ticket.userId,'Support reply',ticket.subject);else for(const u of this.db.all('users').filter(u=>u.role==='admin'))this.auth.notify(u.id,'Ticket updated',ticket.subject);return {body:{ticket}};
    }
    if(route==='/admin/users/profile'){const u=this.db.get('users',text(body.id));requireThat(u&&u.role==='voter','not_found',404);u.profile=voterProfile(body.profile);requireThat(typeof body.eligibilityVerified==='boolean','invalid_input');u.eligibilityVerified=body.eligibilityVerified;this.db.put('users',u.id,u);this.auth.audit(user.id,'eligibility_verified',u.id);return {body:{ok:true}};}
    if(route==='/admin/eligibility'){const d=this.db.get('elections',text(body.id));requireThat(d,'not_found',404);const reasons={};let eligible=0;for(const u of this.db.all('users').filter(u=>u.role==='voter')){const reason=eligibilityReason(u,d.policy);if(reason)reasons[reason]=(reasons[reason]||0)+1;else eligible++;}return {body:{eligible,capacity:d.policy?.maxVoters||300,reasons}};}
    if(route==='/admin/users')return {body:{users:this.db.all('users').map(u=>({id:u.id,name:u.name,cnicMasked:u.cnicMasked,role:u.role,approved:u.approved,blocked:u.blocked,mfaEnabled:u.mfaEnabled,createdAt:u.createdAt,profile:u.profile||null,eligibilityVerified:!!u.eligibilityVerified})),rosterCount:this.db.all('roster').length}};
    if(route==='/admin/users/export'){
      requireThat(['csv_roster','self_registered'].includes(body.group)&&['accounts','logs'].includes(body.kind),'invalid_export');
      const users=this.db.all('users').filter(u=>u.role==='voter');
      const rows=body.kind==='accounts'?[['User ID','Name','Masked CNIC','Registration source','Source basis','Approved','Blocked','OTP ready','Created UTC'],...users.filter(u=>this.auth.accountSource(u)===body.group).map(u=>[u.id,u.name,u.cnicMasked,this.auth.accountSource(u),u.registrationSource?'recorded at registration':'inferred from current roster',u.approved,u.blocked,u.mfaEnabled,new Date(u.createdAt).toISOString()])]:[['Time UTC','User ID','Name','Masked CNIC','Group at event','Action'],...this.db.all('account_events').filter(e=>e.source===body.group).map(e=>{const u=users.find(u=>u.id===e.userId);return [new Date(e.createdAt).toISOString(),e.userId,u?.name||'',u?.cnicMasked||'',e.source,e.action];})];
      const cell=v=>{let s=String(v??'');if(/^[=+@\-\t\r]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};
      this.auth.audit(user.id,'account_export',body.group+':'+body.kind);
      return {body:{filename:`VoteLedger-${body.group}-${body.kind}.csv`,csv:'\uFEFF'+rows.map(r=>r.map(cell).join(',')).join('\r\n')+'\r\n'}};
    }
    if(route==='/admin/users/update'){
      const u=this.db.get('users',text(body.id));requireThat(u&&u.role==='voter','not_found',404);requireThat(typeof body.approved==='boolean'&&typeof body.blocked==='boolean','invalid_input');u.approved=body.approved;u.blocked=body.blocked;if(body.profile){u.profile=voterProfile(body.profile);u.eligibilityVerified=false;}if(body.eligibilityVerified!==undefined){requireThat(typeof body.eligibilityVerified==='boolean'&&(!body.eligibilityVerified||u.profile?.consent),'eligibility_profile_required');u.eligibilityVerified=body.eligibilityVerified;}
      this.db.transaction(()=>{this.db.put('users',u.id,u);if(u.blocked)for(const s of this.db.all('sessions').filter(s=>s.userId===u.id))this.db.delete('sessions',s.id);this.auth.audit(user.id,'voter_status_update',u.id);this.auth.notify(u.id,'Voter status updated',u.blocked?'Your account is blocked.':u.approved?'Approved for future elections.':'Awaiting approval for future elections.');});return {body:{ok:true}};
    }
    if(route==='/admin/roster/import'){
      const entries=parseCsv(body.csv),seen=new Set();requireThat(new Set([...this.db.all('roster').map(r=>r.cnicHash),...entries.map(e=>hmac(e.cnic))]).size<=300,'voter_capacity_reached');for(const e of entries){requireThat(!seen.has(e.cnic),'duplicate_cnic_in_csv');seen.add(e.cnic);}
      this.db.transaction(()=>{for(const e of entries){const key=hmac(e.cnic);this.db.put('roster',key,{cnicHash:key,name:e.name,importedAt:now()});const u=this.db.all('users').find(u=>u.cnicHash===key&&u.role==='voter');if(u&&!u.approved){u.approved=true;this.db.put('users',u.id,u);this.auth.notify(u.id,'Voter approved','Your roster entry is approved for future elections.');}}this.auth.audit(user.id,'roster_import',String(entries.length));});return {body:{imported:entries.length}};
    }
    if(route==='/admin/audit')return {body:{events:this.db.all('audit').reverse().slice(0,500)}};
    if(route==='/admin/analytics/review'){requireThat(/^[0-9a-f]{64}$/.test(body.receipt)&&['normal','unusual','uncertain'].includes(body.label),'invalid_review');const snapshot=await this.elections.state();requireThat(snapshot.blocks.some(b=>b.entry.kind==='ballot'&&b.hash===body.receipt),'not_found',404);this.db.put('anomaly_reviews',body.receipt,{receipt:body.receipt,label:body.label,reviewedAt:now()});this.auth.audit(user.id,'anomaly_review',body.receipt);return {body:{ok:true}};}
    if(route==='/admin/analytics'){
      const snapshot=await this.elections.state();const ballots=snapshot.blocks.filter(b=>b.entry.kind==='ballot'&&(!body.electionId||b.entry.electionId===body.electionId));
      const events=ballots.slice(-20000).map(b=>({receipt:b.hash,timestamp:b.createdAt,sessionDurationSec:b.entry.packet.metadata.sessionDurationSec}));
      const analysis=await localFetch(Number(process.env.AI_PORT||5001),'/analyze',{events,securityEvents:this.db.all('security_events').slice(-20000)});
      const forecasts=[];for(const [id,s] of snapshot.states)if(s.status==='active')forecasts.push({id,title:s.title,...await localFetch(Number(process.env.AI_PORT||5001),'/forecast',{votes:s.ballots.length,eligible:s.members.length,startsAt:s.startsAt,endsAt:s.endsAt,now:now()})});
      return {body:{analysis,reviews:this.db.all('anomaly_reviews'),forecasts,hourly:Array.from({length:24},(_,hour)=>({hour,count:ballots.filter(b=>new Date(b.createdAt).getUTCHours()===hour).length})),source:'Recorded anonymous ballots; UTC hours',sampled:Math.min(20000,ballots.length),total:ballots.length}};
    }
    if(route==='/admin/backup'){
      requireThat(typeof body.password==='string'&&body.password.length>=12&&body.password.length<=128,'weak_backup_password');
      return this.cluster.serial(async()=>{
        requireThat(!(await this.elections.state()).states.values().some(s=>s.status==='active'),'close_elections_before_backup',409);
        const replicas=await this.cluster.peers('/backup');requireThat(replicas.every(r=>r.ok),'all_nodes_required',503);
        const salt=crypto.randomBytes(16),key=crypto.scryptSync(body.password,salt,32,{N:32768,r:8,p:1,maxmem:128*1024*1024});
        const payload={version:1,createdAt:now(),database:this.db.export(),replicas:replicas.map(r=>r.data.database),settings:settings()};
        this.auth.audit(user.id,'backup_export','encrypted');return {body:{backup:{format:'VoteLedger encrypted backup',version:1,salt:salt.toString('base64'),...encrypt(JSON.stringify(payload),key)}}};
      });
    }
    if(route==='/admin/restore'){
      requireThat(checkPassword(body.adminPassword,user.password),'invalid_credentials',401);requireThat(typeof body.password==='string'&&body.password.length>=12&&body.backup?.version===1,'invalid_backup');
      let payload;try{const key=crypto.scryptSync(body.password,Buffer.from(body.backup.salt,'base64'),32,{N:32768,r:8,p:1,maxmem:128*1024*1024});payload=JSON.parse(decrypt(body.backup,key));}catch{throw new AppError(400,'invalid_backup_password_or_file');}
      requireThat(payload.version===1&&Array.isArray(payload.replicas)&&payload.replicas.length===3&&payload.settings?.nodes?.length===3,'invalid_backup');
      return this.cluster.serial(async()=>{
        requireThat(!(await this.elections.state()).states.values().some(s=>s.status==='active'),'close_elections_before_restore',409);
        const before=this.db.export(),beforeSettings=settings(),beforeNodes=await this.cluster.peers('/backup');requireThat(beforeNodes.every(r=>r.ok),'all_nodes_required',503);
        const restored={...beforeSettings,master:payload.settings.master,nodes:beforeSettings.nodes.map((n,i)=>({...n,publicKey:payload.settings.nodes[i].publicKey,privateKey:payload.settings.nodes[i].privateKey}))};
        try{
          atomicFile(path.join(DATA,'settings.json'),JSON.stringify(restored));
          for(let i=0;i<3;i++)await localFetch(restored.nodes[i].port,'/restore',{database:payload.replicas[i]});
          this.db.restore(payload.database);requireThat((await this.cluster.audit()).valid,'invalid_backup_chain');
          this.db.transaction(()=>{for(const s of this.db.all('sessions'))this.db.delete('sessions',s.id);for(const c of this.db.all('challenges'))this.db.delete('challenges',c.id);this.auth.audit('restore','backup_restore',String(payload.createdAt));});
        }catch(e){atomicFile(path.join(DATA,'settings.json'),JSON.stringify(beforeSettings));this.db.restore(before);for(let i=0;i<3;i++)await localFetch(beforeSettings.nodes[i].port,'/restore',{database:beforeNodes[i].data.database});throw e;}
        return {body:{restored:true},headers:{'Set-Cookie':this.auth.cookie('',0)}};
      });
    }
    throw new AppError(404,'not_found');
  }
}

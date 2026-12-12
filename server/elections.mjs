import crypto from 'node:crypto';
import {electionPolicy,eligibilityReason,MAX_CANDIDATES,NOTA_ID} from './eligibility.mjs';
import { Group, verifyProof } from '@semaphore-protocol/core';
import { uid, now, requireThat, text, fieldHash, encrypt, decrypt, DEPTH, ballotMessage, verifyBallotSignature, AppError } from './common.mjs';

export class Elections {
  constructor(db,cluster,auth){this.db=db;this.cluster=cluster;this.auth=auth;this.busy=new Set();this.enrollQueue=Promise.resolve();}
  async state(){
    const snapshot=await this.cluster.snapshot(),states=new Map();
    for(const b of snapshot.blocks){const e=b.entry;if(e.kind==='open')states.set(e.electionId,{...e.election,roots:[e.election.root],status:'active',ballots:[]});else if(e.kind==='enroll'&&states.has(e.electionId)){const s=states.get(e.electionId);s.members=[...s.members,e.commitment].sort();s.root=e.root;s.roots.push(e.root);}else if(e.kind==='close'&&states.has(e.electionId)){states.get(e.electionId).status='ended';states.get(e.electionId).closedAt=b.createdAt;}else if(e.kind==='ballot')states.get(e.electionId)?.ballots.push(b);}
    return {...snapshot,states};
  }
  async list(user=null){
    const {states}=await this.state();return this.db.all('elections').map(d=>{
      const s=states.get(d.id),policy=s?.policy||d.policy;
      const member=!!user&&!!s?.members.includes(user.commitment),qualifies=!!user&&eligibilityReason(user,policy)===null;
      const voterAccess=user?.role==='voter'?{
        canParticipate:s?.status==='active'&&(member||qualifies&&policy?.membershipMode==='open'&&s.members.length<policy.maxVoters),
        canViewResults:s?.status==='ended'&&(member||qualifies),
      }:{};
      return {id:d.id,title:d.title,description:d.description,startsAt:d.startsAt,endsAt:d.endsAt,autoStart:d.autoStart,policy,status:s?.status||'upcoming',scheduleError:d.scheduleError||null,candidates:s?.candidates||d.candidates,eligible:s?.members.length||0,turnout:s?.ballots.length||0,...voterAccess,...(s?{members:s.members,root:s.root,scope:s.scope,publicKey:s.publicKey}:{}),...(s?.status==='ended'?{results:this.tally(d,s)}:{})};
    });
  }
  tally(d,s){
    requireThat(s.status==='ended','results_not_published',403);
    const privateKey=decrypt(d.privateKey),counts=Object.fromEntries(s.candidates.map(c=>[c.id,0]));
    requireThat(crypto.createPublicKey(privateKey).export({type:'spki',format:'pem'})===s.publicKey,'election_key_mismatch',503);
    for(const b of s.ballots){let decoded;try{decoded=JSON.parse(crypto.privateDecrypt({key:privateKey,oaepHash:'sha256'},Buffer.from(b.entry.packet.ciphertext,'base64')).toString());}catch{throw new AppError(503,'invalid_stored_ballot');}requireThat(Object.hasOwn(counts,decoded.candidateId),'invalid_stored_ballot',503);counts[decoded.candidateId]++;}
    const named=s.candidates.filter(c=>c.id!==NOTA_ID),max=Math.max(0,...named.map(c=>counts[c.id])),winners=max>0?named.filter(c=>counts[c.id]===max).map(c=>c.id):[];
    return {counts,total:s.ballots.length,winners,tied:winners.length>1,closedAt:s.closedAt};
  }
  validateDraft(body,existing=null){
    const startsAt=Number(body.startsAt),endsAt=Number(body.endsAt);
    requireThat(typeof body.startsAt==='number'&&typeof body.endsAt==='number'&&Number.isFinite(startsAt)&&Number.isFinite(endsAt)&&startsAt>=0&&endsAt<=8640000000000000&&endsAt>startsAt&&endsAt>now(),'invalid_election_dates');
    requireThat(Array.isArray(body.candidates)&&body.candidates.length>=2&&body.candidates.length<=MAX_CANDIDATES,'invalid_candidates');
    const names=new Set();const candidates=body.candidates.map(c=>{requireThat(c&&typeof c==='object'&&!Array.isArray(c),'invalid_candidates');const name=text(c.name,2,100);requireThat(!names.has(name.toLocaleLowerCase()),'duplicate_candidate');names.add(name.toLocaleLowerCase());const old=existing?.candidates.find(x=>x.id===c.id);return {id:old?.id||uid(),name,description:text(c.description||' ',0,400)};});
    const policy=electionPolicy(body.policy);
    if(policy.allowNota)candidates.push({id:NOTA_ID,name:'Other / None of the above',description:'Choose this option to reject every named candidate.'});
    return {policy,title:text(body.title,3,150),description:text(body.description||'',0,1200),startsAt,endsAt,autoStart:!!body.autoStart,candidates};
  }
  async open(id,actor='scheduler'){
    requireThat(!this.busy.has(id),'election_busy',409);this.busy.add(id);
    try{
      const d=this.db.get('elections',id);requireThat(d,'not_found',404);const state=await this.state();requireThat(!state.states.has(id),'election_already_open',409);
      requireThat(now()>=d.startsAt&&now()<d.endsAt,'election_outside_dates');
      const members=this.db.all('users').filter(u=>eligibilityReason(u,d.policy)===null).map(u=>u.commitment).sort();
      requireThat(d.policy?.membershipMode==='open'||members.length>=3,'need_three_approved_voters');
      requireThat(members.length<=(d.policy?.maxVoters||300),'electorate_exceeds_limit');
      const election={...(d.policy?{policy:d.policy}:{}),id:d.id,title:d.title,description:d.description,candidates:d.candidates,startsAt:d.startsAt,endsAt:d.endsAt,members,root:new Group(members).root.toString(),scope:fieldHash('VoteLedger election '+id),publicKey:d.publicKey};
      const block=await this.cluster.append({kind:'open',electionId:id,election});
      d.scheduleError=null;this.db.put('elections',id,d);this.auth.audit(actor,'election_open',id);
      for(const u of this.db.all('users').filter(u=>members.includes(u.commitment)))this.auth.notify(u.id,'Election opened',d.title);
      return {hash:block.hash};
    }finally{this.busy.delete(id);}
  }
  async close(id,actor='scheduler'){
    requireThat(!this.busy.has(id),'election_busy',409);this.busy.add(id);
    try{const state=(await this.state()).states.get(id);requireThat(state?.status==='active','election_not_active',409);const b=await this.cluster.append({kind:'close',electionId:id});this.auth.audit(actor,'election_close',id);for(const u of this.db.all('users'))this.auth.notify(u.id,'Results published',state.title);return {hash:b.hash};}finally{this.busy.delete(id);}
  }
  async castVote(packet){
    requireThat(packet&&typeof packet.electionId==='string'&&packet.proof,'invalid_ballot');
    const state=(await this.state()).states.get(packet.electionId);requireThat(state?.status==='active','election_not_active',409);
    requireThat(now()>=state.startsAt&&now()<state.endsAt,'election_outside_dates',409);
    const proof=packet.proof;
    requireThat(!state.ballots.some(b=>b.entry.packet.proof.nullifier===proof.nullifier),'already_voted',409);
    requireThat(proof.merkleTreeDepth===DEPTH&&state.roots.includes(proof.merkleTreeRoot)&&proof.scope===state.scope,'invalid_proof_scope');
    requireThat(proof.message===ballotMessage(packet),'ballot_message_mismatch');
    requireThat(Number.isFinite(packet.timestamp)&&packet.timestamp>=state.startsAt&&packet.timestamp<state.endsAt&&packet.timestamp<=now()+300000,'expired_ballot');
    requireThat(packet.metadata&&Number.isFinite(packet.metadata.sessionDurationSec)&&packet.metadata.sessionDurationSec>=0&&packet.metadata.sessionDurationSec<=86400,'invalid_metadata');
    requireThat(verifyBallotSignature(packet),'invalid_signature');
    let valid;try{valid=await verifyProof(proof);}catch{throw new AppError(400,'invalid_membership_proof');}requireThat(valid,'invalid_membership_proof');
    // The anonymous endpoint receives no account cookie or identity. Decryption
    // validates the choice before accepting a ballot; plaintext is never stored.
    let choice;try{const d=this.db.get('elections',packet.electionId);choice=JSON.parse(crypto.privateDecrypt({key:decrypt(d.privateKey),oaepHash:'sha256'},Buffer.from(packet.ciphertext,'base64')).toString());}catch{throw new AppError(400,'invalid_ciphertext');}
    requireThat(choice&&typeof choice==='object'&&!Array.isArray(choice)&&state.candidates.some(c=>c.id===choice.candidateId),'invalid_candidate');
    const accepted={electionId:packet.electionId,ciphertext:packet.ciphertext,signingKey:packet.signingKey,signature:packet.signature,timestamp:packet.timestamp,metadata:{sessionDurationSec:packet.metadata.sessionDurationSec},proof};
    requireThat(ballotMessage(accepted)===proof.message,'invalid_metadata');
    const block=await this.cluster.append({kind:'ballot',electionId:packet.electionId,packet:accepted});
    return {receipt:{electionId:packet.electionId,index:block.index,hash:block.hash,nullifier:proof.nullifier},message:'vote_recorded'};
  }
  async handle(route,body,req){
    if(route==='/elections')return {body:{elections:await this.list(this.auth.session(req,true)?.user)}};
    if(route==='/elections/enroll'){
      const {user}=this.auth.session(req),id=text(body.id);
      const enroll=async()=>{
        const s=(await this.state()).states.get(id);requireThat(s?.status==='active','election_not_active',409);
        requireThat(now()>=s.startsAt&&now()<s.endsAt,'election_outside_dates',409);
        const reason=eligibilityReason(this.db.get('users',user.id),s.policy);requireThat(!reason,reason||'ineligible',403);
        if(s.members.includes(user.commitment))return {ok:true};
        requireThat(s.policy?.membershipMode==='open','electorate_is_fixed',403);
        requireThat(s.members.length<s.policy.maxVoters,'electorate_exceeds_limit',409);
        const members=[...s.members,user.commitment].sort(),root=new Group(members).root.toString();
        await this.cluster.append({kind:'enroll',electionId:id,commitment:user.commitment,previousRoot:s.root,root});return {ok:true};
      };
      const result=this.enrollQueue.then(enroll,enroll);this.enrollQueue=result.catch(()=>{});return {body:await result};
    }
    if(route==='/ballot')return {body:await this.castVote(body),status:201};
    if(route==='/ledger'){
      const a=await this.cluster.audit();return {body:{valid:a.valid,nodes:a.nodes,checkpointErrors:a.checkpointErrors,blocks:a.blocks.map(b=>({index:b.index,previousHash:b.previousHash,hash:b.hash,createdAt:b.createdAt,kind:b.entry.kind,electionId:b.entry.electionId,certificate:b.certificate,...(b.entry.kind==='ballot'?{ciphertext:b.entry.packet.ciphertext,nullifier:b.entry.packet.proof.nullifier,proof:b.entry.packet.proof}:{})}))}};
    }
    const {user}=this.auth.admin(req);
    if(route==='/admin/elections/create'){
      const draft=this.validateDraft(body),keys=crypto.generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
      const d={id:uid(),...draft,publicKey:keys.publicKey,privateKey:encrypt(keys.privateKey),createdAt:now()};this.db.put('elections',d.id,d);this.auth.audit(user.id,'election_create',d.id);return {body:{id:d.id},status:201};
    }
    if(route==='/admin/elections/update'){
      const id=text(body.id),d=this.db.get('elections',id);requireThat(d,'not_found',404);requireThat(!(await this.state()).states.has(id),'election_is_frozen',409);
      const draft=this.validateDraft(body,d);this.db.put('elections',id,{...d,...draft,scheduleError:null});this.auth.audit(user.id,'election_update',id);return {body:{ok:true}};
    }
    if(route==='/admin/elections/delete'){
      const id=text(body.id);requireThat(this.db.get('elections',id),'not_found',404);requireThat(!(await this.state()).states.has(id),'election_is_frozen',409);this.db.delete('elections',id);this.auth.audit(user.id,'election_delete',id);return {body:{ok:true}};
    }
    if(route==='/admin/elections/open')return {body:await this.open(text(body.id),user.id)};
    if(route==='/admin/elections/close')return {body:await this.close(text(body.id),user.id)};
    throw new AppError(404,'not_found');
  }
  async tick(){
    const state=await this.state();
    for(const d of this.db.all('elections')){
      const s=state.states.get(d.id);
      try{if(s?.status==='active'&&now()>=s.endsAt)await this.close(d.id);else if(!s&&d.autoStart&&now()>=d.startsAt&&now()<d.endsAt)await this.open(d.id);}
      catch(e){if(d.scheduleError!==e.code){d.scheduleError=e.code||'scheduler_unavailable';this.db.put('elections',d.id,d);for(const u of this.db.all('users').filter(u=>u.role==='admin'))this.auth.notify(u.id,'Election needs attention',`${d.title}: ${d.scheduleError}`);}}
    }
  }
}

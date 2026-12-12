import http from 'node:http';
import crypto from 'node:crypto';
import { Group, verifyProof } from '@semaphore-protocol/core';
import { Store } from './store.mjs';
import { settings, sha, canonical, equal, requireThat, AppError, jsonBody, reply, DEPTH, ballotMessage, verifyBallotSignature, now } from './common.mjs';

const id=Number(process.argv[2]||0), configuration=settings(), node=configuration.nodes[id];
const db=new Store(`ledger-${id+1}`);
let queue=Promise.resolve();
const serial=fn=>{const p=queue.then(fn,fn);queue=p.catch(()=>{});return p;};
const blocks=()=>db.all('blocks').sort((a,b)=>a.index-b.index);
function head() { const a=blocks();return a.length?{index:a.at(-1).index,hash:a.at(-1).hash}:{index:0,hash:'0'.repeat(64)}; }
function electionState(electionId) {
  let state=null;
  for(const b of blocks())if(b.entry.electionId===electionId){const e=b.entry;if(e.kind==='open')state={...e.election,roots:[e.election.root],status:'active'};if(e.kind==='enroll'&&state){state.members=[...state.members,e.commitment].sort();state.root=e.root;state.roots.push(e.root);}if(e.kind==='close'&&state)state.status='ended';}
  return state;
}
const entryHash=b=>sha(canonical({index:b.index,previousHash:b.previousHash,createdAt:b.createdAt,entry:b.entry}));
function validCertificate(block) {
  const seen=new Set();
  for(const s of block.certificate||[]){const peer=settings().nodes.find(n=>n.id===s.nodeId);if(peer&&!seen.has(s.nodeId)&&crypto.verify(null,Buffer.from(block.hash),peer.publicKey,Buffer.from(s.signature,'base64')))seen.add(s.nodeId);}
  return seen.size>=2;
}
async function validate(block,historical=false) {
  requireThat(block.entry&&typeof block.entry==='object'&&!Array.isArray(block.entry),'invalid_block');
  const h=head();
  requireThat(block.index===h.index+1&&block.previousHash===h.hash,'chain_head_conflict',409);
  requireThat(block.hash===entryHash(block),'invalid_block_hash');
  requireThat(Number.isFinite(block.createdAt)&&(historical||Math.abs(now()-block.createdAt)<300000),'invalid_timestamp');
  const e=block.entry,state=electionState(e.electionId);
  requireThat(typeof e.electionId==='string'&&e.electionId.length<=80,'invalid_election');
  if(e.kind==='open'){
    requireThat(!state,'election_already_open',409);
    const x=e.election;
    requireThat(x&&x.id===e.electionId&&Array.isArray(x.members)&&(x.policy?.membershipMode==='open'||x.members.length>=3)&&x.members.length<=65536,'invalid_electorate');
    if(x.policy)requireThat(Number.isInteger(x.policy.maxVoters)&&x.policy.maxVoters>=3&&x.policy.maxVoters<=300&&x.members.length<=x.policy.maxVoters,'invalid_electorate');
    requireThat(new Set(x.members).size===x.members.length&&new Group(x.members).root.toString()===x.root,'invalid_electorate');
    requireThat(Array.isArray(x.candidates)&&x.candidates.length>=2&&x.candidates.length<=101&&x.candidates.every(c=>c&&typeof c.id==='string')&&new Set(x.candidates.map(c=>c.id)).size===x.candidates.length,'invalid_candidates');
    requireThat(x.startsAt<=block.createdAt&&x.endsAt>block.createdAt,'invalid_election_dates');
  }else if(e.kind==='enroll'){
    requireThat(state?.status==='active','election_not_active',409);
    requireThat(block.createdAt>=state.startsAt&&block.createdAt<state.endsAt,'election_outside_dates',409);
    requireThat(state.policy?.membershipMode==='open','electorate_is_fixed');
    requireThat(typeof e.commitment==='string'&&/^[1-9]\d{0,77}$/.test(e.commitment)&&!state.members.includes(e.commitment)&&state.members.length<state.policy.maxVoters,'invalid_enrollment');
    requireThat(e.previousRoot===state.root&&new Group([...state.members,e.commitment].sort()).root.toString()===e.root,'invalid_enrollment');
  }else if(e.kind==='close'){
    requireThat(state&&state.status==='active','election_not_active',409);
  }else if(e.kind==='ballot'){
    requireThat(state&&state.status==='active','election_not_active',409);
    requireThat(block.createdAt>=state.startsAt&&block.createdAt<state.endsAt,'election_outside_dates',409);
    const p=e.packet;
    requireThat(p&&p.electionId===e.electionId&&p.proof,'invalid_ballot');
    requireThat(!db.get('nullifiers',`${e.electionId}:${p.proof.nullifier}`),'already_voted',409);
    requireThat(p.proof.merkleTreeDepth===DEPTH&&state.roots.includes(p.proof.merkleTreeRoot)&&p.proof.scope===state.scope,'invalid_proof_scope');
    requireThat(p.proof.message===ballotMessage(p),'ballot_message_mismatch');
    requireThat(typeof p.ciphertext==='string'&&Buffer.from(p.ciphertext,'base64').length===256,'invalid_ciphertext');
    requireThat(Number.isFinite(p.timestamp)&&p.timestamp>=state.startsAt&&p.timestamp<state.endsAt&&p.timestamp<=block.createdAt+300000,'expired_ballot');
    requireThat(verifyBallotSignature(p),'invalid_signature');
    let ok;try{ok=await verifyProof(p.proof);}catch{throw new AppError(400,'invalid_membership_proof');}requireThat(ok,'invalid_membership_proof');
  }else throw new AppError(400,'unknown_ledger_operation');
}
function commit(block) {
  db.transaction(()=>{db.put('blocks',block.index,block);if(block.entry.kind==='ballot')db.put('nullifiers',`${block.entry.electionId}:${block.entry.packet.proof.nullifier}`,{hash:block.hash,index:block.index});db.delete('pending',block.index);db.put('metadata','head',{...head()});});
}
function integrity() {
  let previous='0'.repeat(64),index=0;const seen=new Set(),errors=[];
  if(!db.diskMatches())errors.push({error:'persisted_file_changed'});
  for(const b of blocks()){
    if(b.index!==++index||b.previousHash!==previous||b.hash!==entryHash(b)||!validCertificate(b))errors.push({index:b.index,error:'invalid_block_or_certificate'});
    previous=b.hash;
    if(b.entry.kind==='ballot'){const k=b.entry.electionId+':'+b.entry.packet.proof.nullifier;if(seen.has(k))errors.push({index:b.index,error:'duplicate_nullifier'});seen.add(k);const receipt=db.get('nullifiers',k);if(!receipt||receipt.hash!==b.hash)errors.push({index:b.index,error:'receipt_mismatch'});}
  }
  const saved=db.get('metadata','head');if((index>0&&!saved)||(saved&&(saved.index!==index||saved.hash!==previous)))errors.push({error:'head_mismatch'});
  if(db.all('nullifiers').length!==seen.size)errors.push({error:'orphan_receipts'});
  return {valid:errors.length===0,errors,blocks:index,headHash:previous};
}

http.createServer(async(req,res)=>{
  try{
    requireThat(equal(req.headers['x-voteledger-internal']||'',settings().internal),'unauthorized',401);
    const route=new URL(req.url,'http://localhost').pathname;
    if(req.method==='GET'&&route==='/health')return reply(res,200,{id,head:head(),integrity:integrity()});
    if(req.method==='GET'&&route==='/chain')return reply(res,200,{blocks:blocks(),integrity:integrity()});
    if(req.method==='GET'&&route==='/backup')return reply(res,200,{database:db.export()});
    requireThat(req.method==='POST','method_not_allowed',405);
    const body=await jsonBody(req,route==='/restore'?64*1024*1024:5*1024*1024);
    const result=await serial(async()=>{
      if(route==='/prepare'){
        requireThat(integrity().valid,'local_ledger_corrupt',503);
        requireThat(body.block&&typeof body.block==='object'&&Number.isInteger(body.block.index)&&typeof body.block.hash==='string','invalid_block');
        requireThat(body.witness===undefined||Array.isArray(body.witness),'invalid_witness');
        const block=body.block,existing=db.get('blocks',block.index);
        if(existing){requireThat(existing.hash===block.hash,'chain_head_conflict',409);return {nodeId:id,signature:crypto.sign(null,Buffer.from(block.hash),settings().nodes[id].privateKey).toString('base64')};}
        const pending=db.get('pending',block.index);requireThat(!pending||pending.hash===block.hash,'proposal_locked',409);
        // A durably prepared proposal remains valid after a long outage.
        const witnessed=(body.witness||[]).some(s=>{try{const peer=settings().nodes.find(n=>n.id===s.nodeId);return peer&&crypto.verify(null,Buffer.from(block.hash),peer.publicKey,Buffer.from(s.signature,'base64'));}catch{return false;}});
        await validate(block,!!pending||witnessed);db.put('pending',block.index,block);
        return {nodeId:id,signature:crypto.sign(null,Buffer.from(block.hash),settings().nodes[id].privateKey).toString('base64')};
      }
      if(route==='/commit'){
        requireThat(integrity().valid,'local_ledger_corrupt',503);
        requireThat(body.block&&typeof body.block==='object'&&Number.isInteger(body.block.index)&&typeof body.block.hash==='string','invalid_block');
        requireThat(Array.isArray(body.block.certificate)&&body.block.certificate.length<=3&&body.block.certificate.every(s=>s&&Number.isInteger(s.nodeId)&&typeof s.signature==='string'),'invalid_quorum_certificate');
        const block=body.block,existing=db.get('blocks',block.index);
        if(existing){requireThat(existing.hash===block.hash,'chain_head_conflict',409);return {committed:true,hash:block.hash};}
        requireThat(validCertificate(block),'invalid_quorum_certificate');await validate(block,true);commit(block);return {committed:true,hash:block.hash};
      }
      if(route==='/restore'){
        requireThat(typeof body.database==='string'&&body.database.length>0&&Buffer.from(body.database,'base64').toString('base64')===body.database,'invalid_backup');
        const before=db.export();try{db.restore(body.database);requireThat(integrity().valid,'invalid_backup_chain');}catch(e){db.restore(before);throw e;}return {restored:true};
      }
      throw new AppError(404,'not_found');
    });reply(res,200,result);
  }catch(e){if(!e.status)console.error('Ledger internal error:',e.message);reply(res,e.status||500,{error:e.code||'ledger_error'});}
}).listen(node.port,'127.0.0.1',()=>console.log(`Ledger ${id+1} ready on ${node.port}`));

import { settings, localFetch, canonical, sha, now, AppError, requireThat } from './common.mjs';

/** Fixed-coordinator replicated log with durable proposals and two-of-three certificates.
 * This is a crash-fault model on one machine, not independent authorities or a BFT network.
 */
export class Cluster {
  constructor(db){this.db=db;this.queue=Promise.resolve();}
  serial(fn){const p=this.queue.then(fn,fn);this.queue=p.catch(()=>{});return p;}
  async peers(route,body){return Promise.all(settings().nodes.map(async n=>{try{return {id:n.id,ok:true,data:await localFetch(n.port,route,body)};}catch(e){return {id:n.id,ok:false,error:e.code||'node_unavailable'};}}));}
  async snapshot(){
    const replies=await this.peers('/chain');
    const valid=replies.filter(r=>r.ok&&r.data.integrity.valid);
    requireThat(valid.length>=2,'ledger_quorum_unavailable',503);
    // A committed certificate can repair a replica that missed a prior commit.
    const longest=valid.sort((a,b)=>b.data.blocks.length-a.data.blocks.length)[0];
    for(const r of valid){const a=r.data.blocks,b=longest.data.blocks;requireThat(a.every((block,i)=>b[i]?.hash===block.hash),'ledger_divergence',503);}
    for(const r of valid)for(const block of longest.data.blocks.slice(r.data.blocks.length))await localFetch(settings().nodes[r.id].port,'/commit',{block});
    return {blocks:longest.data.blocks,nodes:replies.map(r=>({id:r.id+1,online:r.ok,valid:r.ok?r.data.integrity.valid:false,blocks:r.ok?r.data.blocks.length:0}))};
  }
  async pending(){const p=this.db.get('outbox','proposal');if(p)await this.finish(p);}
  async finish(block){
    if(!block.certificate){
      let prepared=await this.peers('/prepare',{block});let signatures=prepared.filter(r=>r.ok).map(r=>r.data);
      // A replica's durable prepare signature lets peers recover an old proposal
      // without treating a previously accepted timestamp as a new submission.
      if(signatures.length>0&&signatures.length<2){prepared=await this.peers('/prepare',{block,witness:signatures});signatures=prepared.filter(r=>r.ok).map(r=>r.data);}
      if(signatures.length<2){const error=prepared.find(r=>!r.ok&&r.error!=='node_unavailable');throw new AppError(error?.error==='already_voted'?409:503,error?.error||'ledger_quorum_unavailable');}
      block={...block,certificate:signatures};this.db.put('outbox','proposal',block);
    }
    const committed=await this.peers('/commit',{block});requireThat(committed.filter(r=>r.ok).length>=2,'ledger_commit_pending',503);
    this.db.transaction(()=>{this.db.put('checkpoints',block.index,{index:block.index,hash:block.hash});this.db.delete('outbox','proposal');});return block;
  }
  async append(entry){return this.serial(async()=>{
    await this.pending();const {blocks}=await this.snapshot();
    if(entry.kind==='ballot')requireThat(!blocks.some(b=>b.entry.kind==='ballot'&&b.entry.electionId===entry.electionId&&b.entry.packet.proof.nullifier===entry.packet.proof.nullifier),'already_voted',409);
    const last=blocks.at(-1),base={index:(last?.index||0)+1,previousHash:last?.hash||'0'.repeat(64),createdAt:now(),entry};
    const block={...base,hash:sha(canonical(base))};this.db.put('outbox','proposal',block);
    try{return await this.finish(block);}catch(e){
      // Keep uncertain proposals for crash recovery. A rejected proposal with no
      // prepared replicas is removed only after all three healthy nodes reject it.
      const checks=await this.peers('/health');
      if(checks.every(r=>r.ok)&&['already_voted','invalid_membership_proof','invalid_proof_scope','invalid_signature','invalid_ciphertext','election_not_active','election_outside_dates','invalid_timestamp','expired_ballot','invalid_electorate','invalid_candidates','invalid_election_dates','invalid_enrollment','electorate_is_fixed'].includes(e.code))this.db.delete('outbox','proposal');
      throw e;
    }
  });}
  async audit(){const snapshot=await this.snapshot();const checkpoints=this.db.all('checkpoints');const missing=checkpoints.filter(c=>snapshot.blocks[c.index-1]?.hash!==c.hash);return {...snapshot,valid:missing.length===0&&snapshot.nodes.every(n=>!n.online||n.valid)&&snapshot.nodes.filter(n=>n.online&&n.valid).length>=2,checkpointErrors:missing};}
}

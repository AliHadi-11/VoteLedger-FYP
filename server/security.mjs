import {now,uid,requireThat} from './common.mjs';

// These are deterministic security events, separate from ML anomaly scores.
const TYPES={
  already_voted:['warning','Duplicate ballot rejected','A repeated election nullifier was rejected. No additional vote was recorded.'],
  invalid_ballot:['warning','Invalid ballot rejected','The submitted ballot did not pass validation.'],
  invalid_proof_scope:['warning','Invalid election proof rejected','The proof did not match the election membership or scope.'],
  ballot_message_mismatch:['critical','Modified ballot rejected','The ballot contents did not match the cryptographic proof.'],
  invalid_signature:['critical','Invalid ballot signature rejected','The ballot signature could not be verified.'],
  invalid_membership_proof:['critical','Invalid membership proof rejected','The anonymous membership proof could not be verified.'],
  invalid_ciphertext:['critical','Invalid encrypted ballot rejected','The encrypted ballot could not be validated.'],
  invalid_candidate:['warning','Invalid candidate selection rejected','The decrypted selection was not a candidate in this election.'],
  invalid_metadata:['warning','Invalid ballot metadata rejected','The submitted activity metadata did not pass validation.'],
  ledger_integrity:['critical','Ledger integrity failure','A ledger copy failed its hash, certificate or persisted-file integrity checks. Investigate before restoring trusted data.'],
  ledger_divergence:['critical','Ledger copies disagree','Valid-looking ledger copies disagree. New writes are blocked until the disagreement is resolved.'],
  ledger_checkpoint:['critical','Ledger checkpoint mismatch','The ledger no longer matches a coordinator checkpoint. Investigate possible corruption or rollback.'],
  ledger_quorum_unavailable:['critical','Ledger quorum unavailable','Fewer than two valid ledger copies are available. New votes cannot be committed.'],
  ledger_unavailable:['warning','Ledger node unavailable','A node is not responding. This can be a service failure and is not proof of tampering.']
};
const BALLOT_CODES=new Set(Object.keys(TYPES).filter(code=>!code.startsWith('ledger_')));

export class Security {
  constructor(db,auth,cluster){Object.assign(this,{db,auth,cluster});}
  record(code,context={}){
    if(!TYPES[code])return;
    // Never persist request bodies, cookies, names, nullifiers, keys or vote choices.
    const electionId=typeof context.electionId==='string'&&this.db.get('elections',context.electionId)?context.electionId:null;
    const nodeId=[1,2,3].includes(context.nodeId)?context.nodeId:null;
    const timestamp=now(),key=[code,electionId||'',nodeId||''].join(':');
    let event=this.db.all('security_alerts').findLast(e=>e.key===key&&!e.acknowledgedAt&&timestamp-e.createdAt<60000);
    this.db.transaction(()=>{
      if(event){event={...event,count:event.count+1,lastSeenAt:timestamp};this.db.put('security_alerts',event.id,event);return;}
      const [severity,title,description]=TYPES[code];
      event={id:uid(),key,code,severity,title,description,electionId,nodeId,createdAt:timestamp,lastSeenAt:timestamp,count:1,acknowledgedAt:null};
      this.db.put('security_alerts',event.id,event);
      for(const admin of this.db.all('users').filter(u=>u.role==='admin'))this.auth.notify(admin.id,'Security alert',title+(nodeId?` — Ledger Node ${nodeId}`:''));
      this.auth.audit('security','security_alert',event.id);
      const retained=this.db.all('security_alerts');for(const old of retained.slice(0,Math.max(0,retained.length-1000)))this.db.delete('security_alerts',old.id);
    });
    return event;
  }
  rejectedBallot(code,packet){if(BALLOT_CODES.has(code))this.record(code,{electionId:packet?.electionId});}
  observe(key,code,context={}){
    const previous=this.db.get('security_health',key);
    if(previous?.code===code)return;
    if(code)this.record(code,context);
    this.db.put('security_health',key,{id:key,code,checkedAt:now(),nodeId:context.nodeId||null});
  }
  async monitor(){
    const nodes=await this.cluster.peers('/health');
    for(const node of nodes)this.observe('node:'+node.id,node.ok?(node.data.integrity.valid?null:'ledger_integrity'):'ledger_unavailable',{nodeId:node.id+1});
    const enough=nodes.filter(n=>n.ok&&n.data.integrity.valid).length>=2;
    this.observe('quorum',enough?null:'ledger_quorum_unavailable');
    if(!enough)return;
    try{
      const audit=await this.cluster.audit();
      this.observe('audit',audit.checkpointErrors.length?'ledger_checkpoint':null);
    }catch(e){
      if(['ledger_divergence','ledger_quorum_unavailable'].includes(e.code))this.observe('audit',e.code);
      else throw e;
    }
  }
  list(){
    const events=this.db.all('security_alerts').sort((a,b)=>b.lastSeenAt-a.lastSeenAt);
    return {alerts:events.map(event=>Object.fromEntries(['id','code','severity','title','description','electionId','nodeId','createdAt','lastSeenAt','count','acknowledgedAt'].map(key=>[key,event[key]]))),unreviewed:events.filter(e=>!e.acknowledgedAt).length,conditions:this.db.all('security_health').filter(s=>s.code).map(s=>({id:s.id,code:s.code,nodeId:s.nodeId})),monitorIntervalSeconds:5,retention:1000};
  }
  acknowledge(id,actor){
    requireThat(typeof id==='string'&&id.length<=100,'invalid_input');
    const event=this.db.get('security_alerts',id);requireThat(event,'not_found',404);
    if(!event.acknowledgedAt)this.db.transaction(()=>{this.db.put('security_alerts',id,{...event,acknowledgedAt:now()});this.auth.audit(actor,'security_alert_reviewed',id);});
  }
}

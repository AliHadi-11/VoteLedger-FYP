import {Firestore} from '@google-cloud/firestore';
import {canonical,sha,settings,requireThat,now} from './common.mjs';
// Certified local history is mirrored; Firestore never accepts unsigned votes.
export class FirestoreLedger {
 constructor(client,ledgerId){this.client=client;this.root=client.collection('voteledger').doc(ledgerId);}
 async head(){const d=await this.root.get();return d.exists?{index:d.get('index'),hash:d.get('hash')}:{index:0,hash:'0'.repeat(64)};}
 async append(block){
  const chunks=Buffer.from(canonical(block)).toString('base64').match(/.{1,500000}/g)||[];
  const ref=this.root.collection('blocks').doc(String(block.index).padStart(12,'0')),parts=chunks.map((_,i)=>ref.collection('parts').doc(String(i)));
  await this.client.runTransaction(async tx=>{
   const [head,existing]=await tx.getAll(this.root,ref);
   if(existing.exists){requireThat(existing.get('hash')===block.hash&&existing.get('parts')===chunks.length,'cloud_ledger_conflict',409);const stored=await tx.getAll(...parts);requireThat(stored.every((p,i)=>p.exists&&p.get('payload')===chunks[i]),'cloud_ledger_conflict',409);return;}
   requireThat((head.exists?head.get('index'):0)===block.index-1&&(head.exists?head.get('hash'):'0'.repeat(64))===block.previousHash,'cloud_ledger_conflict',409);
   tx.set(this.root,{version:1,index:block.index,hash:block.hash});tx.create(ref,{index:block.index,hash:block.hash,previousHash:block.previousHash,parts:chunks.length,encoding:'base64-json'});
   for(let i=0;i<chunks.length;i++)tx.create(parts[i],{payload:chunks[i]});
  },{maxAttempts:2});
 }
}
export class CloudSync {
 constructor(db,cluster,{env=process.env,transport}={}){
  this.db=db;this.cluster=cluster;this.enabled=env.VOTELEDGER_SYNC_ENABLED==='true';this.state={enabled:this.enabled,state:this.enabled?'pending':'disabled',pending:0,lastSuccessAt:null,error:null};if(!this.enabled)return;
  this.ledgerId=sha(canonical(settings().nodes.map(n=>n.publicKey)));this.target=[env.FIREBASE_PROJECT_ID,env.FIRESTORE_DATABASE_ID||'(default)',this.ledgerId].join(':');
  if(!transport&&!env.FIREBASE_PROJECT_ID){this.state.state='configuration_required';this.state.error='missing_FIREBASE_PROJECT_ID';return;}
  if(env.FIRESTORE_EMULATOR_HOST&&!/^(127\.0\.0\.1|localhost):\d+$/.test(env.FIRESTORE_EMULATOR_HOST)){this.state.state='configuration_required';this.state.error='emulator_must_be_loopback';return;}
  this.transport=transport||new FirestoreLedger(new Firestore({projectId:env.FIREBASE_PROJECT_ID,databaseId:env.FIRESTORE_DATABASE_ID||'(default)',preferRest:!env.FIRESTORE_EMULATOR_HOST}),this.ledgerId);
 }
 status(){return {...this.state};}
 async sync(){
  if(!this.transport||this.running)return this.status();this.running=true;
  try{
   requireThat(this.ledgerId===sha(canonical(settings().nodes.map(n=>n.publicKey))),'ledger_identity_changed_restart_required',409);
   const snapshot=await this.cluster.audit();requireThat(snapshot.valid,'local_ledger_corrupt',503);
   const checkpoint=this.db.get('cloud_sync',this.target)||{index:0,hash:'0'.repeat(64)};requireThat(checkpoint.index===0||snapshot.blocks[checkpoint.index-1]?.hash===checkpoint.hash,'cloud_checkpoint_conflict',409);
   const pending=snapshot.blocks.slice(checkpoint.index);this.state.pending=pending.length;this.state.state='syncing';
   const remote=await this.transport.head();requireThat(Number.isInteger(remote.index)&&remote.index>=checkpoint.index&&(remote.index===0?remote.hash==='0'.repeat(64):snapshot.blocks[remote.index-1]?.hash===remote.hash),'cloud_ledger_conflict',409);
   for(const block of pending){await this.transport.append(block);this.db.put('cloud_sync',this.target,{index:block.index,hash:block.hash});this.state.pending--;}
   this.state={...this.state,state:'synced',lastSuccessAt:now(),error:null};this.lastReported=null;
  }catch(e){const error=e.code||'cloud_unavailable';this.state={...this.state,state:e.status===409?'conflict':'offline',error:String(error)};if(this.lastReported!==error){console.error('Cloud sync:',error);this.lastReported=error;}}finally{this.running=false;}
  return this.status();
 }
}

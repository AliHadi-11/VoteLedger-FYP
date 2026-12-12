import './env.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const DATA = path.resolve(process.env.VOTELEDGER_DATA || path.join(ROOT, 'data'));
export const DEPTH = 16;
export const FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
export const canonical = v => v === null || typeof v !== 'object' ? JSON.stringify(v) : Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
export const sha = s => crypto.createHash('sha256').update(s).digest('hex');
export const fieldHash = s => (BigInt(`0x${sha(s)}`) % FIELD).toString();
export const random = (n=32) => crypto.randomBytes(n).toString('base64url');
export const uid = () => crypto.randomUUID();
export const now = () => Date.now();
export class AppError extends Error { constructor(status, code, message=code) { super(message); this.status=status; this.code=code; } }
export function requireThat(condition, code, status=400) { if (!condition) throw new AppError(status, code); }
export function text(value, min=1, max=200) { requireThat(typeof value==='string' && value.trim().length>=min && value.trim().length<=max, 'invalid_input'); return value.trim(); }
export function normalCnic(value) { const v=String(value||'').replace(/[ -]/g,''); requireThat(/^\d{13}$/.test(v),'invalid_cnic'); return v; }
export function password(value) { requireThat(typeof value==='string' && value.length>=12 && value.length<=128 && /[a-zA-Z]/.test(value) && /\d/.test(value),'weak_password'); return value; }
export function atomicFile(filename, bytes) {
  fs.mkdirSync(path.dirname(filename),{recursive:true,mode:0o700});
  const temp=filename+'.'+random(6)+'.tmp';
  const fd=fs.openSync(temp,'w',0o600);
  try { fs.writeFileSync(fd,bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  // Windows can briefly deny replacement while another local process reads
  // settings or a virus scanner holds the destination. Never delete it first.
  try {
    for(let attempt=0;;attempt++){
      try{fs.renameSync(temp,filename);break;}
      catch(e){if(process.platform!=='win32'||!['EPERM','EACCES','EBUSY'].includes(e.code)||attempt>=7)throw e;Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,25*(attempt+1));}
    }
  }finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
}
export function settings() {
  const p=path.join(DATA,'settings.json');
  if (!fs.existsSync(p)) {
    const nodes=Array.from({length:3},(_,i)=>{
      const kp=crypto.generateKeyPairSync('ed25519');
      return {id:i,port:Number(process.env.LEDGER_BASE_PORT||4111)+i,publicKey:kp.publicKey.export({type:'spki',format:'pem'}),privateKey:kp.privateKey.export({type:'pkcs8',format:'pem'})};
    });
    atomicFile(p,JSON.stringify({version:1,master:random(),internal:random(),nodes}));
  }
  return JSON.parse(fs.readFileSync(p,'utf8'));
}
export const hmac = (s,key=settings().master) => crypto.createHmac('sha256',key).update(s).digest('hex');
export function equal(a,b) { const x=Buffer.from(String(a)), y=Buffer.from(String(b)); return x.length===y.length && crypto.timingSafeEqual(x,y); }
export function hashPassword(p,salt=random(16)) { return {salt,hash:crypto.scryptSync(p,salt,32,{N:16384,r:8,p:1}).toString('hex')}; }
export function checkPassword(p,record) { return typeof p==='string' && p.length<=128 && equal(hashPassword(p,record.salt).hash,record.hash); }
export function encrypt(value,key=Buffer.from(settings().master,'base64url')) {
  const iv=crypto.randomBytes(12), cipher=crypto.createCipheriv('aes-256-gcm',key,iv);
  const ct=Buffer.concat([cipher.update(Buffer.from(typeof value==='string'?value:JSON.stringify(value))),cipher.final()]);
  return {iv:iv.toString('base64'),data:ct.toString('base64'),tag:cipher.getAuthTag().toString('base64')};
}
export function decrypt(box,key=Buffer.from(settings().master,'base64url')) {
  const d=crypto.createDecipheriv('aes-256-gcm',key,Buffer.from(box.iv,'base64'));d.setAuthTag(Buffer.from(box.tag,'base64'));
  return Buffer.concat([d.update(Buffer.from(box.data,'base64')),d.final()]).toString('utf8');
}
const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function newTotpSecret() { let bits='',out='';for(const b of crypto.randomBytes(20))bits+=b.toString(2).padStart(8,'0');for(let i=0;i<bits.length;i+=5)out+=alphabet[parseInt(bits.slice(i,i+5),2)];return out; }
export function totp(secret,counter=Math.floor(now()/30000)) {
  let bits='';for(const c of secret)bits+=alphabet.indexOf(c).toString(2).padStart(5,'0');
  const key=Buffer.from(Array.from({length:Math.floor(bits.length/8)},(_,i)=>parseInt(bits.slice(i*8,i*8+8),2)));
  const msg=Buffer.alloc(8);msg.writeBigUInt64BE(BigInt(counter));const h=crypto.createHmac('sha1',key).update(msg).digest(),o=h[19]&15;
  return ((h.readUInt32BE(o)&0x7fffffff)%1000000).toString().padStart(6,'0');
}
export function verifyTotp(secret,code,last=-1) { const counter=Math.floor(now()/30000);for(const t of [counter,counter-1,counter+1])if(t>last&&equal(totp(secret,t),code))return t;return null; }
export function ballotMessage(packet) {
  const {electionId,ciphertext,signingKey,signature,timestamp,metadata}=packet;
  return fieldHash(canonical({electionId,ciphertext,signingKey,signature,timestamp,metadata}));
}
export function verifyBallotSignature(packet) {
  try {
    const key=crypto.createPublicKey({key:packet.signingKey,format:'jwk'});
    if(key.asymmetricKeyType!=='rsa'||key.asymmetricKeyDetails.modulusLength!==2048)return false;
    return crypto.verify('sha256',Buffer.from(canonical({electionId:packet.electionId,ciphertext:packet.ciphertext,timestamp:packet.timestamp,metadata:packet.metadata})),key,Buffer.from(packet.signature,'base64'));
  } catch { return false; }
}
export async function jsonBody(req,limit=5*1024*1024) {
  const parts=[];let n=0;for await(const b of req){n+=b.length;requireThat(n<=limit,'request_too_large',413);parts.push(b);}
  try { const value=JSON.parse(Buffer.concat(parts).toString()||'{}');requireThat(value&&typeof value==='object'&&!Array.isArray(value),'invalid_json');return value; } catch(e){if(e instanceof AppError)throw e;throw new AppError(400,'invalid_json');}
}
export function reply(res,status,data,headers={}) { res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers});res.end(JSON.stringify(data)); }
export async function localFetch(port,route,body,timeout=20000) {
  const response=await fetch(`http://127.0.0.1:${port}${route}`,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json','X-VoteLedger-Internal':settings().internal},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(timeout)});
  const data=await response.json();if(!response.ok)throw new AppError(response.status,data.error||'service_error');return data;
}

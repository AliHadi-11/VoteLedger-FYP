import {poseidon2} from 'poseidon-lite';
import {keccak256,toBeHex} from 'ethers';
import { Identity, Group, generateProof } from '@semaphore-protocol/core';
import {randomBytes,sealFallback,unlockFallback,hashBytes,encryptAndSign} from './lan-crypto';

export type WalletBox={version:1;salt:string;iv:string;data:string};
const bytesTo64=(b:Uint8Array)=>btoa(Array.from(b,c=>String.fromCharCode(c)).join(''));
const from64=(s:string)=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
const encode=(s:string)=>new TextEncoder().encode(s);
export const canonical=(v:unknown):string=>v===null||typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?`[${v.map(canonical).join(',')}]`:`{${Object.keys(v).sort().map(k=>`${JSON.stringify(k)}:${canonical((v as Record<string,unknown>)[k])}`).join(',')}}`;
async function walletKey(password:string,salt:Uint8Array){const source=await crypto.subtle.importKey('raw',encode(password),'PBKDF2',false,['deriveKey']);return crypto.subtle.deriveKey({name:'PBKDF2',salt:salt as BufferSource,iterations:250000,hash:'SHA-256'},source,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);}
export async function sealWallet(secret:string,password:string):Promise<WalletBox>{
  const salt=randomBytes(16),iv=randomBytes(12);
  const encrypted=crypto.subtle?await crypto.subtle.encrypt({name:'AES-GCM',iv:iv as BufferSource},await walletKey(password,salt),encode(secret)):await sealFallback(secret,password,salt,iv);
  return {version:1,salt:bytesTo64(salt),iv:bytesTo64(iv),data:bytesTo64(new Uint8Array(encrypted))};
}
export async function unlockSecret(box:WalletBox,password:string){try{if(!crypto.subtle)return await unlockFallback(from64(box.data),password,from64(box.salt),from64(box.iv));const decrypted=await crypto.subtle.decrypt({name:'AES-GCM',iv:from64(box.iv) as BufferSource},await walletKey(password,from64(box.salt)),from64(box.data) as BufferSource);return new TextDecoder().decode(decrypted);}catch{throw new Error('wrong_voting_key_password');}}
export async function unlockWallet(box:WalletBox,password:string){return Identity.import(await unlockSecret(box,password));}
export async function createWallet(password:string){const identity=new Identity(crypto.getRandomValues(new Uint8Array(32)));return {identity,commitment:identity.commitment.toString(),walletBox:await sealWallet(identity.export(),password),recoveryKey:identity.export()};}
export function importIdentity(secret:string){return Identity.import(secret.trim());}
export async function createBallot(identity:Identity,election:{id:string;publicKey:string;members:string[];scope:string},candidateId:string,sessionDurationSec:number,onProgress:(step:string)=>void,artifacts={wasm:'/circuits/semaphore-16.wasm',zkey:'/circuits/semaphore-16.zkey'}){
  onProgress('encrypting');
  const timestamp=Date.now(),metadata={sessionDurationSec:Math.max(0,Math.min(86400,Math.round(sessionDurationSec)))};
  let ciphertext:string,signingKey:JsonWebKey,signature:string;
  if(!crypto.subtle){
   const encrypted=await encryptAndSign(election.publicKey,JSON.stringify({candidateId}),value=>JSON.parse(canonical({electionId:election.id,ciphertext:value,timestamp,metadata})));
   ({ciphertext,signingKey,signature}=encrypted);
  }else{
  const pem=election.publicKey.replace(/-----[^-]+-----|\s/g,'');
  const publicKey=await crypto.subtle.importKey('spki',from64(pem) as BufferSource,{name:'RSA-OAEP',hash:'SHA-256'},false,['encrypt']);
  ciphertext=bytesTo64(new Uint8Array(await crypto.subtle.encrypt({name:'RSA-OAEP'},publicKey,encode(JSON.stringify({candidateId})))));
  const pair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
  signingKey=await crypto.subtle.exportKey('jwk',pair.publicKey);
  const signed={electionId:election.id,ciphertext,timestamp,metadata};
  signature=bytesTo64(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',pair.privateKey,encode(canonical(signed)))));
  }
  const signed={electionId:election.id,ciphertext,timestamp,metadata};
  const messageData={...signed,signingKey,signature};
  const hash=await hashBytes(encode(canonical(messageData)));
  const message=(BigInt('0x'+Array.from(hash,b=>b.toString(16).padStart(2,'0')).join(''))%21888242871839275222246405745257275088548364400416034343698204186575808495617n).toString();
  onProgress('proving');
  const proof=await generateProof(identity,new Group(election.members),message,election.scope,16,artifacts);
  onProgress('submitting');return {...messageData,proof};
}

export function electionNullifier(identity:Identity,scope:string){return poseidon2([BigInt(keccak256(toBeHex(BigInt(scope),32)))>>8n,identity.secretScalar]).toString();}

export async function createLoginProof(identity:Identity,options:{members:string[];message:string;scope:string},artifacts={wasm:'/circuits/semaphore-16.wasm',zkey:'/circuits/semaphore-16.zkey'}){
 if(!options.members.includes(identity.commitment.toString()))throw new Error('wrong_voting_key');
 return generateProof(identity,new Group(options.members),options.message,options.scope,16,artifacts);
}

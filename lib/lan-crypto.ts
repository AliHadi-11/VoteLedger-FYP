// Local crypto for trusted hotspot HTTP evaluations, where WebCrypto is unavailable.
// Randomness always comes from the browser CSPRNG; no network or weak RNG fallback.
import type forgeType from 'node-forge';
let loaded:Promise<typeof forgeType>|undefined;
export const randomBytes=(n:number)=>{if(!globalThis.crypto?.getRandomValues)throw new Error('secure_random_unavailable');return crypto.getRandomValues(new Uint8Array(n));};
export const binary=(b:Uint8Array)=>Array.from(b,c=>String.fromCharCode(c)).join('');
export const fromBinary=(s:string)=>Uint8Array.from(s,c=>c.charCodeAt(0));
export async function forgeCrypto(){
 if(!loaded)loaded=import('node-forge').then(m=>{const f=m.default;f.random.getBytesSync=(n:number)=>binary(randomBytes(n));f.random.getBytes=((n:number,cb?:(err:Error|null,value:string)=>void)=>{const value=binary(randomBytes(n));if(cb){setTimeout(()=>cb(null,value),0);return;}return value;}) as typeof f.random.getBytes;return f;});
 return loaded;
}
export async function deriveBytes(password:string,salt:Uint8Array){const f=await forgeCrypto();return new Promise<string>((resolve,reject)=>f.pkcs5.pbkdf2(f.util.encodeUtf8(password),binary(salt),250000,32,f.md.sha256.create(),(err,key)=>err?reject(err):resolve(key)));}
export async function sealFallback(secret:string,password:string,salt:Uint8Array,iv:Uint8Array){const f=await forgeCrypto(),cipher=f.cipher.createCipher('AES-GCM',await deriveBytes(password,salt));cipher.start({iv:binary(iv),tagLength:128});cipher.update(f.util.createBuffer(f.util.encodeUtf8(secret)));if(!cipher.finish())throw new Error('encryption_failed');return fromBinary(cipher.output.getBytes()+cipher.mode.tag.getBytes());}
export async function unlockFallback(data:Uint8Array,password:string,salt:Uint8Array,iv:Uint8Array){if(data.length<17)throw new Error('invalid_encrypted_key');const f=await forgeCrypto(),cipher=f.cipher.createDecipher('AES-GCM',await deriveBytes(password,salt));cipher.start({iv:binary(iv),tagLength:128,tag:f.util.createBuffer(binary(data.slice(-16)))});cipher.update(f.util.createBuffer(binary(data.slice(0,-16))));if(!cipher.finish())throw new Error('wrong_voting_key_password');return f.util.decodeUtf8(cipher.output.getBytes());}
export async function hashBytes(data:Uint8Array){if(crypto.subtle)return new Uint8Array(await crypto.subtle.digest('SHA-256',data as BufferSource));const f=await forgeCrypto();return fromBinary(f.md.sha256.create().update(binary(data)).digest().getBytes());}
export async function encryptAndSign(publicPem:string,plaintext:string,signed:(ciphertext:string)=>unknown){
 const f=await forgeCrypto(),key=f.pki.publicKeyFromPem(publicPem);
 const ciphertext=btoa(key.encrypt(f.util.encodeUtf8(plaintext),'RSA-OAEP',{md:f.md.sha256.create(),mgf1:{md:f.md.sha256.create()}}));
 // Yield between RSA generation steps so phone UI stays responsive.
 type GenerationState={keys?:forgeType.pki.rsa.KeyPair};
 const rsa=f.pki.rsa as typeof f.pki.rsa & {createKeyPairGenerationState:(bits:number,e:number)=>GenerationState;stepKeyPairGenerationState:(state:GenerationState,ms:number)=>boolean};
 const state=rsa.createKeyPairGenerationState(2048,65537);
 while(!rsa.stepKeyPairGenerationState(state,40))await new Promise(r=>setTimeout(r,0));
 const pair=state.keys!;
 const base64url=(hex:string)=>{if(hex.length%2)hex='0'+hex;return f.util.encode64(f.util.hexToBytes(hex)).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');};
 const signingKey={kty:'RSA',n:base64url(pair.publicKey.n.toString(16)),e:base64url(pair.publicKey.e.toString(16)),alg:'RS256',ext:true,key_ops:['verify']};
 const digest=f.md.sha256.create().update(JSON.stringify(signed(ciphertext)),'utf8');
 return {ciphertext,signingKey,signature:btoa(pair.privateKey.sign(digest))};
}
export function portableUUID(){const b=randomBytes(16);b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;const h=Array.from(b,v=>v.toString(16).padStart(2,'0')).join('');return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;}

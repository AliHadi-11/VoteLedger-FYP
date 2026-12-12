import {sealWallet,unlockSecret,type WalletBox} from './client-crypto';
import {randomBytes,hashBytes,forgeCrypto} from './lan-crypto';

type SavedDevice={id:string;publicKey:string;box:WalletBox;accountId?:string};
export type DeviceChallenge={deviceMethod:true;challenge:string;message:string;deviceRecoveryRequired?:boolean};
const prefix='voteledger-device-v1:';
const b64=(b:Uint8Array)=>btoa(Array.from(b,c=>String.fromCharCode(c)).join(''));
const un64=(s:string)=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
async function slot(cnic:string){return prefix+Array.from(await hashBytes(new TextEncoder().encode(cnic.replace(/\D/g,''))),x=>x.toString(16).padStart(2,'0')).join('');}
export async function savedDevice(cnic:string):Promise<SavedDevice|null>{const value=localStorage.getItem(await slot(cnic));return value?JSON.parse(value):null;}
export async function prepareDevice(cnic:string,password:string,replace=false){
 if(!replace){const existing=await savedDevice(cnic);if(existing)return existing;}
 const f=await forgeCrypto(),seed=randomBytes(32),pair=f.pki.ed25519.generateKeyPair({seed});
 const device:SavedDevice={id:Array.from(randomBytes(16),x=>x.toString(16).padStart(2,'0')).join(''),publicKey:b64(pair.publicKey),box:await sealWallet(b64(seed),password)};
 const key=await slot(cnic);localStorage.setItem(key,JSON.stringify(device));if(!localStorage.getItem(key))throw new Error('device_storage_unavailable');return device;
}
export async function signDevice(cnic:string,password:string,start:DeviceChallenge){
 const device=await savedDevice(cnic);if(!device)throw new Error('device_recovery_required');
 const payload=JSON.parse(start.message);if(payload.origin!==window.location.origin||payload.deviceId!==device.id||payload.challenge!==start.challenge||payload.protocol!=='VoteLedger device v1')throw new Error('invalid_device_challenge');
 const f=await forgeCrypto(),seed=un64(await unlockSecret(device.box,password));
 const signature=f.pki.ed25519.sign({message:start.message,encoding:'utf8',privateKey:f.pki.ed25519.generateKeyPair({seed}).privateKey});
 return {challenge:start.challenge,signature:b64(signature)};
}
export async function rememberAccount(cnic:string,accountId:string){const device=await savedDevice(cnic);if(device){device.accountId=accountId;localStorage.setItem(await slot(cnic),JSON.stringify(device));}}
export async function rewrapDevice(accountId:string,oldPassword:string,newPassword:string){
 const changes:{key:string;value:string}[]=[];
 for(let i=0;i<localStorage.length;i++){const key=localStorage.key(i)!;if(!key.startsWith(prefix))continue;const device:SavedDevice=JSON.parse(localStorage.getItem(key)!);if(device.accountId!==accountId)continue;device.box=await sealWallet(await unlockSecret(device.box,oldPassword),newPassword);changes.push({key,value:JSON.stringify(device)});}
 // Prepare first; write only after the server accepts the password change.
 return ()=>{for(const item of changes)localStorage.setItem(item.key,item.value);};
}

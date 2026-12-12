import QRCode from 'qrcode';
import {voterProfile,ageOn,MAX_PARTICIPANTS} from './eligibility.mjs';
import crypto from 'node:crypto';
import {requestOrigin} from './network.mjs';
import {Group,verifyProof} from '@semaphore-protocol/core';
import { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server';
import { uid, now, random, hmac, equal, requireThat, text, normalCnic, password, hashPassword, checkPassword, encrypt, decrypt, newTotpSecret, verifyTotp, AppError, atomicFile, DATA, ROOT, FIELD, DEPTH, fieldHash } from './common.mjs';
import path from 'node:path';

export class Auth {
  constructor(db){this.db=db;this.origin=process.env.VOTELEDGER_ORIGIN||'http://localhost:3000';this.rpID=new URL(this.origin).hostname;try{this.writeAuditExports();}catch(e){console.error('Activity export initialization failed:',e.code||e.message);}}
  accountSource(u){return u.registrationSource||(this.db.get('roster',u.cnicHash)?'csv_roster':'self_registered');}
  accountEvent(u,action){if(u?.role==='voter'){const id=uid();this.db.put('account_events',id,{id,userId:u.id,source:this.accountSource(u),action,createdAt:now()});}}
  publicUser(u){return {id:u.id,name:u.name,username:u.username||null,cnicMasked:u.cnicMasked,role:u.role,approved:u.approved,blocked:u.blocked,commitment:u.commitment,walletBox:u.walletBox,mfaEnabled:u.mfaEnabled,authMethod:u.authMethod||'totp',createdAt:u.createdAt,profile:u.profile||null,eligibilityScreened:!!u.eligibilityScreened,eligibilityVerified:!!u.eligibilityVerified,passkeys:this.db.all('passkeys').filter(p=>p.userId===u.id).map(p=>({id:p.id,label:p.label,createdAt:p.createdAt}))};}
  session(req,optional=false){
    const cookie=String(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('vl_session='));
    const token=cookie?.slice(11),s=token?this.db.get('sessions',hmac(token)):null;
    const u=s&&s.expires>now()?this.db.get('users',s.userId):null;
    if(!u||!u.mfaEnabled||u.blocked){if(optional)return null;throw new AppError(401,'login_required');}
    return {user:u,session:s,token};
  }
  admin(req){const s=this.session(req);requireThat(s.user.role==='admin','admin_required',403);return s;}
  notify(userId,title,body){
    const titles={'Account created':'اکاؤنٹ بن گیا','New support ticket':'نیا سپورٹ ٹکٹ','Support reply':'سپورٹ کا جواب','Ticket updated':'ٹکٹ میں تبدیلی','Voter status updated':'ووٹر کی حیثیت تبدیل ہوئی','Voter approved':'ووٹر منظور ہو گیا','Election opened':'انتخاب شروع ہو گیا','Results published':'نتائج شائع ہو گئے','Election needs attention':'انتخاب پر توجہ درکار ہے','Anomaly review required':'غیر معمولی سرگرمی کا جائزہ درکار ہے'};
    const bodies={'Complete offline OTP setup.':'آف لائن او ٹی پی سیٹ اپ مکمل کریں۔','Your roster entry is approved. Complete OTP setup.':'آپ منظور شدہ فہرست میں ہیں۔ او ٹی پی سیٹ اپ مکمل کریں۔','Complete OTP setup, then wait for administrator approval.':'او ٹی پی سیٹ اپ مکمل کریں، پھر منتظم کی منظوری کا انتظار کریں۔','Your account is blocked.':'آپ کا اکاؤنٹ بند ہے۔','Approved for future elections.':'آئندہ انتخابات کے لیے منظور شدہ۔','Awaiting approval for future elections.':'آئندہ انتخابات کے لیے منظوری زیر انتظار ہے۔','Your roster entry is approved for future elections.':'آئندہ انتخابات کے لیے آپ کی فہرست میں شمولیت منظور ہو گئی ہے۔'};
    const id=uid();this.db.put('notifications',id,{id,userId,title,body,titleUr:titles[title]||title,bodyUr:bodies[body]||body,read:false,createdAt:now()});
  }
  audit(actor,action,target){const id=uid();this.db.put('audit',id,{id,actor,action,target,createdAt:now()});this.db.afterCommit(()=>{try{this.writeAuditExports();}catch(e){console.error('Activity export failed:',e.code||e.message);}});}
  writeAuditExports(){
    const events=this.db.all('audit').map(e=>({id:e.id,actor:String(e.actor||'system'),action:String(e.action||'').slice(0,120),target:String(e.target??'').slice(0,240),timestamp:new Date(e.createdAt).toISOString()}));
    const dir=path.join(DATA,'audit'),generatedAt=new Date().toISOString();
    atomicFile(path.join(dir,'admin-activity.json'),Buffer.from(JSON.stringify({format:'VoteLedger activity log',version:1,generatedAt,scope:'Recorded API and security audit events. No passwords, OTP secrets, recovery codes, or ballot choices.',events},null,2)+'\n','utf8'));
    const lines=['VoteLedger Admin Activity Log',`Generated UTC: ${generatedAt}`,`Event count: ${events.length}`,'Scope: Recorded API actions and security audit events. This file excludes passwords, OTP secrets, recovery codes, and ballot choices.','','Timestamp UTC | Actor ID | Action | Target'];
    for(const e of events)lines.push(`${e.timestamp} | ${e.actor} | ${e.action} | ${e.target}`);
    atomicFile(path.join(dir,'admin-activity.txt'),Buffer.from(lines.join('\n')+'\n','utf8'));
  }
  limit(key,max=8,ms=300000){const r=this.db.get('limits',key)||{count:0,reset:now()+ms};if(r.reset<=now()){r.count=0;r.reset=now()+ms;}requireThat(r.count<max,'too_many_attempts',429);r.count++;this.db.put('limits',key,r);}
  clearLimit(key){this.db.delete('limits',key);}
  cookie(token,age=28800){return `vl_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${this.origin.startsWith('https:')?'; Secure':''}`;}
  issue(u){
    if(u.role==='admin'){
      const active=this.db.all('sessions').find(s=>s.userId===u.id&&s.expires>now());
      if(active){
        this.notify(u.id,'Administrator login blocked','A second administrator sign-in was rejected while another session is active.');
        this.audit('system','admin_login_blocked_active_session',u.id);
        throw new AppError(409,'admin_session_active');
      }
    }
    this.accountEvent(u,'login_success');if(u.role==='admin')this.audit(u.id,'admin_login_success','session_created');const token=random(),id=hmac(token);this.db.put('sessions',id,{id,userId:u.id,createdAt:now(),expires:now()+8*3600000});return {body:{user:this.publicUser(u)},headers:{'Set-Cookie':this.cookie(token)}};
  }
  challenge(userId,kind,extra={}){const token=random(),id=hmac(token);this.db.put('challenges',id,{id,userId,kind,attempts:0,expires:now()+300000,...extra});return token;}
  readChallenge(token,kind){const c=this.db.get('challenges',hmac(String(token||'')));requireThat(c&&c.kind===kind&&c.expires>now()&&c.attempts<5,'challenge_expired',401);return c;}
  async enrollment(u,challenge){const secret=decrypt(u.totpSecret),uri=`otpauth://totp/VoteLedger:${encodeURIComponent(u.name)}?secret=${secret}&issuer=VoteLedger&algorithm=SHA1&digits=6&period=30`;return {challenge,enrollment:true,secret,qr:await QRCode.toDataURL(uri,{width:224,margin:1})};}
  recoveryCodes(){return Array.from({length:10},()=>random(9).toUpperCase());}
  deviceInput(value){requireThat(value&&typeof value.id==='string'&&/^[a-f0-9]{32}$/.test(value.id)&&typeof value.publicKey==='string'&&Buffer.from(value.publicKey,'base64').length===32&&Buffer.from(value.publicKey,'base64').toString('base64')===value.publicKey,'invalid_device_key');return {id:value.id,publicKey:value.publicKey,createdAt:now()};}
  deviceChallenge(u,device,req,extra={}){const origin=requestOrigin(req);requireThat(origin,'invalid_origin',403);const challenge=this.challenge(u.id,'device',{device,origin,...extra});const c=this.readChallenge(challenge,'device');c.message=JSON.stringify({protocol:'VoteLedger device v1',operation:extra.recoveryHash?'recover-device':u.mfaEnabled?'login':'enroll-device',accountId:u.id,deviceId:device.id,challenge,origin,expires:c.expires});this.db.put('challenges',c.id,c);return {deviceMethod:true,challenge,message:c.message};}
  validateWallet(box,commitment){
    const decodedLength=value=>typeof value==='string'&&value.length<=2000&&Buffer.from(value,'base64').toString('base64')===value?Buffer.from(value,'base64').length:-1;
    requireThat(box&&box.version===1&&decodedLength(box.salt)===16&&decodedLength(box.iv)===12&&decodedLength(box.data)>16,'invalid_voting_key');
    requireThat(typeof commitment==='string'&&/^[1-9]\d{0,77}$/.test(commitment)&&BigInt(commitment)<FIELD,'invalid_commitment');
  }
  async registerVoter(body,admin=false,req={headers:{}}){
    const cnic=normalCnic(body.cnic),cnicHash=hmac(cnic),name=text(body.name,2,100),pw=password(body.password),username=admin?text(body.username||name,3,80).toLowerCase():null;
    this.limit('register',500,3600000);
    if(!admin)requireThat(this.db.all('users').filter(u=>u.role==='voter').length<MAX_PARTICIPANTS,'voter_capacity_reached');
    requireThat(!this.db.all('users').some(u=>u.cnicHash===cnicHash),'cnic_already_registered',409);
    if(admin){requireThat(this.db.all('users').length===0,'already_configured',409);requireThat(equal(body.setupCode||'',this.db.get('settings','bootstrap')?.code||'!'),'invalid_setup_code',403);}
    else {requireThat(this.db.all('users').some(u=>u.role==='admin'&&u.mfaEnabled),'setup_required',409);this.validateWallet(body.walletBox,body.commitment);requireThat(!this.db.all('users').some(u=>u.commitment===body.commitment),'commitment_already_registered',409);}
    const profile=!admin&&body.profile?voterProfile(body.profile):null,device=!admin&&body.authMethod==='device'?this.deviceInput(body.device):null;
    if(device){requireThat(profile&&profile.fatherName.length>=2,'eligibility_profile_required');requireThat(ageOn(profile.dateOfBirth)>=18,'minimum_age',403);}
    const screened=!!profile&&ageOn(profile.dateOfBirth)>=18;
    const roster=this.db.get('roster',cnicHash),u={profile,username,eligibilityScreened:screened,screeningMethod:screened?'self_declared_rules':null,eligibilityVerified:false,authMethod:device?'device':'totp',devices:device?[device]:[],id:uid(),name,cnicHash,cnicMasked:`*****-*******-${cnic.slice(-1)}`,password:hashPassword(pw),role:admin?'admin':'voter',registrationSource:admin?'administrator':roster?'csv_roster':'self_registered',approved:admin||screened||!!roster,blocked:false,mfaEnabled:false,totpSecret:encrypt(newTotpSecret()),lastTotp:-1,recovery:[],commitment:admin?null:body.commitment,walletBox:admin?null:body.walletBox,createdAt:now()};
    this.db.transaction(()=>{this.db.put('users',u.id,u);this.accountEvent(u,'account_created');this.notify(u.id,'Account created',admin?'Complete offline OTP setup.':device?'Finish device verification and save your recovery codes.':u.approved?'Complete offline OTP setup.':'Complete OTP setup, then wait for administrator approval.');});
    return {body:device?this.deviceChallenge(u,device,req):await this.enrollment(u,this.challenge(u.id,'otp'))};
  }
  async handle(route,body,req){
    if(route==='/setup')return this.registerVoter(body,true,req);
    if(route==='/auth/register')return this.registerVoter(body,false,req);
    if(route==='/auth/device/verify'){
      const c=this.readChallenge(body.challenge,'device'),u=this.db.get('users',c.userId);requireThat(u&&!u.blocked&&requestOrigin(req)===c.origin,'invalid_device_challenge',401);
      c.attempts++;this.db.put('challenges',c.id,c);
      const signature=Buffer.from(String(body.signature||''),'base64'),key=crypto.createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),Buffer.from(c.device.publicKey,'base64')]),format:'der',type:'spki'});
      requireThat(signature.length===64&&crypto.verify(null,Buffer.from(c.message),key,signature),'invalid_device_signature',401);
      const codes=!u.mfaEnabled?this.recoveryCodes():null;
      this.db.transaction(()=>{if(c.recoveryHash){const i=u.recovery.findIndex(x=>equal(x,c.recoveryHash));requireThat(i>=0,'invalid_recovery',401);u.recovery.splice(i,1);u.devices=[...(u.devices||[]).filter(d=>d.id!==c.device.id),c.device];}else requireThat(u.devices?.some(d=>d.id===c.device.id&&d.publicKey===c.device.publicKey),'invalid_device_key',401);if(codes)u.recovery=codes.map(x=>hmac(x));u.mfaEnabled=true;this.db.put('users',u.id,u);this.db.delete('challenges',c.id);});
      const result=this.issue(u);result.body.recoveryCodes=codes;return result;
    }
    if(route==='/auth/device/recover'){
      const key=hmac(normalCnic(body.cnic));this.limit('device-recover:'+key,5,900000);const u=this.db.all('users').find(x=>x.cnicHash===key),recoveryHash=hmac(String(body.recoveryCode||'').trim().toUpperCase());
      requireThat(u?.authMethod==='device'&&u.mfaEnabled&&!u.blocked&&checkPassword(body.password,u.password)&&u.recovery.some(x=>equal(x,recoveryHash)),'invalid_recovery',401);
      return {body:this.deviceChallenge(u,this.deviceInput(body.device),req,{recoveryHash})};
    }
    if(route==='/auth/zkp-options'){
      const key=hmac(normalCnic(body.cnic));this.limit('zkp:'+key);
      const u=this.db.all('users').find(u=>u.cnicHash===key);
      requireThat(u&&u.role==='voter'&&u.authMethod!=='device'&&u.mfaEnabled&&!u.blocked,'invalid_credentials',401);
      const scope=fieldHash('VoteLedger login '+random()),message=fieldHash('VoteLedger login origin '+this.origin),root=new Group([u.commitment]).root.toString();
      return {body:{challenge:this.challenge(u.id,'zkp-login',{scope,message,root}),members:[u.commitment],scope,message}};
    }
    if(route==='/auth/zkp-login'){
      const c=this.readChallenge(body.challenge,'zkp-login'),u=this.db.get('users',c.userId);
      this.db.delete('challenges',c.id);
      requireThat(u&&u.mfaEnabled&&!u.blocked,'invalid_credentials',401);
      const p=body.proof;requireThat(p&&p.merkleTreeDepth===DEPTH&&p.merkleTreeRoot===c.root&&p.scope===c.scope&&p.message===c.message,'invalid_login_proof',401);
      let valid;try{valid=await verifyProof(p);}catch{throw new AppError(401,'invalid_login_proof');}
      requireThat(valid,'invalid_login_proof',401);
      return {body:{challenge:this.challenge(u.id,'otp'),enrollment:false}};
    }
    if(route==='/auth/login'){
      const identifier=String(body.username??body.cnic??'').trim(),numeric=identifier.replace(/[ -]/g,'');
      const key=/^\d{13}$/.test(numeric)?hmac(numeric):hmac('admin-username:'+identifier.toLowerCase());this.limit('login:'+key);
      const u=/^\d{13}$/.test(numeric)?this.db.all('users').find(x=>x.cnicHash===key):this.db.all('users').find(x=>x.role==='admin'&&x.username===identifier.toLowerCase());
      const valid=u?checkPassword(body.password,u.password):checkPassword(body.password||'',hashPassword('Unmatchable-0000','fixed-dummy-salt'));
      if(u&&(!valid||u.blocked))this.accountEvent(u,'login_failed');requireThat(u&&valid&&!u.blocked,'invalid_credentials',401);this.clearLimit('login:'+key);
      if(u.authMethod==='device'){const device=u.devices?.find(d=>d.id===body.deviceId);return {body:device?this.deviceChallenge(u,device,req):{deviceMethod:true,deviceRecoveryRequired:true}};}
      const challenge=this.challenge(u.id,'otp');return {body:u.mfaEnabled?{challenge,enrollment:false}:await this.enrollment(u,challenge)};
    }
    if(route==='/auth/otp'){
      const c=this.readChallenge(body.challenge,'otp'),u=this.db.get('users',c.userId);requireThat(u&&!u.blocked,'invalid_credentials',401);
      requireThat(u.authMethod!=='device','invalid_credentials',401);
      this.limit('otp:'+u.id,10,300000);c.attempts++;this.db.put('challenges',c.id,c);
      let matched=verifyTotp(decrypt(u.totpSecret),String(body.code||''),u.lastTotp),recoveryIndex=-1;
      if(matched===null&&u.mfaEnabled)recoveryIndex=u.recovery.findIndex(x=>equal(x,hmac(String(body.code||'').trim().toUpperCase())));
      if(matched===null&&recoveryIndex<0)this.accountEvent(u,'otp_failed');requireThat(matched!==null||recoveryIndex>=0,'invalid_otp',401);
      this.clearLimit('otp:'+u.id);const codes=!u.mfaEnabled?this.recoveryCodes():null;
      this.db.transaction(()=>{if(matched!==null)u.lastTotp=matched;if(recoveryIndex>=0)u.recovery.splice(recoveryIndex,1);if(codes)u.recovery=codes.map(x=>hmac(x));u.mfaEnabled=true;this.db.put('users',u.id,u);this.db.delete('challenges',c.id);if(u.role==='admin')this.db.delete('settings','bootstrap');});
      const result=this.issue(u);result.body.recoveryCodes=codes;return result;
    }
    if(route==='/auth/logout'){const s=this.session(req,true);if(s){this.accountEvent(s.user,'logout');if(s.user.role==='admin')this.audit(s.user.id,'admin_logout','session_ended');this.db.delete('sessions',hmac(s.token));}return {body:{ok:true},headers:{'Set-Cookie':this.cookie('',0)}};}
    if(route==='/auth/me'){const s=this.session(req,true);return {body:{user:s?this.publicUser(s.user):null}};}
    if(route==='/auth/password'){
      const {user:u}=this.session(req);requireThat(checkPassword(body.oldPassword,u.password),'invalid_credentials',401);const pw=password(body.newPassword);
      if(u.role==='voter')this.validateWallet(body.walletBox,u.commitment);
      u.password=hashPassword(pw);if(u.role==='voter')u.walletBox=body.walletBox;
      this.db.transaction(()=>{this.db.put('users',u.id,u);for(const s of this.db.all('sessions').filter(s=>s.userId===u.id))this.db.delete('sessions',s.id);for(const c of this.db.all('challenges').filter(c=>c.userId===u.id))this.db.delete('challenges',c.id);});return this.issue(u);
    }
    if(route==='/auth/recover'){
      const key=hmac(normalCnic(body.cnic));this.limit('recover:'+key,5,900000);const u=this.db.all('users').find(x=>x.cnicHash===key);const code=hmac(String(body.recoveryCode||'').trim().toUpperCase());
      const i=u?.recovery.findIndex(x=>equal(x,code))??-1;requireThat(u&&i>=0&&!u.blocked,'invalid_recovery',401);password(body.newPassword);
      if(u.role==='voter'){this.validateWallet(body.walletBox,body.commitment);requireThat(body.commitment===u.commitment,'wrong_voting_key');u.walletBox=body.walletBox;}
      // A one-use recovery code can reset the password and authorize a new
      // device together. Login still requires a signature from that new key.
      if(u.authMethod==='device'){const device=this.deviceInput(body.device);u.devices=[...(u.devices||[]).filter(d=>d.id!==device.id),device];}
      u.recovery.splice(i,1);u.password=hashPassword(body.newPassword);
      this.db.transaction(()=>{this.db.put('users',u.id,u);for(const s of this.db.all('sessions').filter(s=>s.userId===u.id))this.db.delete('sessions',s.id);for(const c of this.db.all('challenges').filter(c=>c.userId===u.id))this.db.delete('challenges',c.id);});return {body:{ok:true}};
    }
    if(route==='/auth/recovery-codes'){
      const {user:u}=this.session(req);requireThat(checkPassword(body.password,u.password),'invalid_credentials',401);const codes=this.recoveryCodes();u.recovery=codes.map(x=>hmac(x));this.db.put('users',u.id,u);return {body:{recoveryCodes:codes}};
    }
    if(route==='/auth/passkeys/register-options'){
      const {user:u}=this.session(req);requireThat(checkPassword(body.password,u.password),'invalid_credentials',401);
      const existing=this.db.all('passkeys').filter(x=>x.userId===u.id);
      const options=await generateRegistrationOptions({rpName:'VoteLedger Offline',rpID:this.rpID,userName:u.name,userID:new TextEncoder().encode(u.id),attestationType:'none',excludeCredentials:existing.map(x=>({id:x.id,transports:x.transports})),authenticatorSelection:{residentKey:'required',userVerification:'required'},preferredAuthenticatorType:'localDevice'});
      const challenge=this.challenge(u.id,'passkey-registration',{expected:options.challenge,label:text(body.label||'My device',1,50)});return {body:{options,challenge}};
    }
    if(route==='/auth/passkeys/register'){
      const {user:u}=this.session(req),c=this.readChallenge(body.challenge,'passkey-registration');requireThat(c.userId===u.id,'invalid_challenge',403);this.db.delete('challenges',c.id);
      let v;try{v=await verifyRegistrationResponse({response:body.response,expectedChallenge:c.expected,expectedOrigin:this.origin,expectedRPID:this.rpID,requireUserVerification:true});}catch{throw new AppError(400,'invalid_passkey');}
      requireThat(v.verified&&v.registrationInfo,'invalid_passkey');const key=v.registrationInfo.credential;
      requireThat(!this.db.get('passkeys',key.id),'passkey_already_registered',409);
      this.db.put('passkeys',key.id,{id:key.id,userId:u.id,publicKey:Buffer.from(key.publicKey).toString('base64'),counter:key.counter,transports:key.transports||[],label:c.label,createdAt:now()});return {body:{ok:true}};
    }
    if(route==='/auth/passkeys/login-options'){
      const key=hmac(normalCnic(body.cnic));this.limit('passkey:'+key);const u=this.db.all('users').find(x=>x.cnicHash===key);requireThat(u&&u.mfaEnabled&&!u.blocked,'invalid_credentials',401);
      const keys=this.db.all('passkeys').filter(x=>x.userId===u.id);requireThat(keys.length,'no_passkeys');
      const options=await generateAuthenticationOptions({rpID:this.rpID,userVerification:'required',allowCredentials:keys.map(x=>({id:x.id,transports:x.transports}))});return {body:{options,challenge:this.challenge(u.id,'passkey-login',{expected:options.challenge})}};
    }
    if(route==='/auth/passkeys/login'){
      const c=this.readChallenge(body.challenge,'passkey-login'),u=this.db.get('users',c.userId),key=this.db.get('passkeys',String(body.response?.id));this.db.delete('challenges',c.id);
      requireThat(u&&!u.blocked&&key?.userId===u.id,'invalid_passkey',401);
      let v;try{v=await verifyAuthenticationResponse({response:body.response,expectedChallenge:c.expected,expectedOrigin:this.origin,expectedRPID:this.rpID,credential:{id:key.id,publicKey:new Uint8Array(Buffer.from(key.publicKey,'base64')),counter:key.counter,transports:key.transports},requireUserVerification:true});}catch{throw new AppError(401,'invalid_passkey');}
      requireThat(v.verified,'invalid_passkey',401);key.counter=v.authenticationInfo.newCounter;this.db.put('passkeys',key.id,key);return this.issue(u);
    }
    if(route==='/auth/passkeys/delete'){const {user:u}=this.session(req),key=this.db.get('passkeys',text(body.id,1,1500));requireThat(key?.userId===u.id,'not_found',404);requireThat(checkPassword(body.password,u.password),'invalid_credentials',401);this.db.delete('passkeys',key.id);return {body:{ok:true}};}
    throw new AppError(404,'not_found');
  }
  qrSvg(uri){const qr=QRCode.create(uri,{errorCorrectionLevel:'M'}),size=qr.modules.size,margin=4,view=size+margin*2;let pathData='';for(let row=0;row<size;row++)for(let col=0;col<size;col++)if(qr.modules.get(col,row))pathData+=`M${col+margin} ${row+margin}h1v1h-1z`;return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${view} ${view}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${pathData}" fill="#000"/></svg>\n`;}
  createDefaultAdmin(){
    const username='administrator',name='VoteLedger Administrator',cnic='9999990000001';let adminPassword='';do{adminPassword=random(24);}while(!/[A-Za-z]/.test(adminPassword)||!/\d/.test(adminPassword));
    const secret=newTotpSecret(),uri=`otpauth://totp/VoteLedger:${encodeURIComponent(username)}?secret=${secret}&issuer=VoteLedger&algorithm=SHA1&digits=6&period=30`;
    const u={profile:null,username,eligibilityScreened:false,screeningMethod:null,eligibilityVerified:false,authMethod:'totp',devices:[],id:uid(),name,cnicHash:hmac(cnic),cnicMasked:'ADMIN',password:hashPassword(adminPassword),role:'admin',registrationSource:'launcher_default',approved:true,blocked:false,mfaEnabled:true,totpSecret:encrypt(secret),lastTotp:-1,recovery:[],commitment:null,walletBox:null,createdAt:now()};
    this.db.transaction(()=>{this.db.put('users',u.id,u);this.audit('system','default_admin_created',u.id);});
    atomicFile(path.join(ROOT,'ADMIN_TOTP_QR.svg'),Buffer.from(this.qrSvg(uri),'utf8'));
    atomicFile(path.join(ROOT,'ADMIN_CREDENTIALS_PRIVATE.txt'),Buffer.from(`# VoteLedger private administrator credentials\n# Keep this file offline and never commit it.\nUsername: ${username}\nPassword: ${adminPassword}\nTOTP secret: ${secret}\notpauth URI: ${uri}\nQR image: ADMIN_TOTP_QR.svg\nCreated: ${new Date().toISOString()}\n`,'utf8'));
    return u;
  }
  initialize(){if(this.db.all('users').length===0&&!this.db.get('settings','bootstrap')){if(process.env.VOTELEDGER_AUTO_ADMIN==='true'){this.createDefaultAdmin();return null;}const code=random(12);this.db.put('settings','bootstrap',{code});atomicFile(path.join(DATA,'first-run-code.txt'),code+'\n');}return this.db.get('settings','bootstrap')?.code;}
}

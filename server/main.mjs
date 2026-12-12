import http from 'node:http';
import { Store } from './store.mjs';
import { Auth } from './auth.mjs';
import { Cluster } from './cluster.mjs';
import { Elections } from './elections.mjs';
import { Extras } from './extras.mjs';
import {CloudSync} from './cloud-sync.mjs';
import {Security} from './security.mjs';
import { equal, settings, jsonBody, reply, requireThat, now, uid, localFetch } from './common.mjs';

const db=new Store('accounts'),auth=new Auth(db),cluster=new Cluster(db),elections=new Elections(db,cluster,auth),security=new Security(db,auth,cluster),extras=new Extras(db,auth,elections,cluster,security);
const cloud=new CloudSync(db,cluster);
const syncTimer=setInterval(()=>void cloud.sync(),15000);syncTimer.unref();void cloud.sync();
const started=now(),setupCode=auth.initialize();
if(setupCode)console.log(`First-run setup code: ${setupCode}`);
let scheduled=false;
const scheduler=setInterval(async()=>{if(scheduled)return;scheduled=true;try{await cluster.serial(()=>cluster.pending());await elections.tick();}catch(e){console.error('Ledger scheduler:',e.code||e.message);}finally{scheduled=false;}},5000);scheduler.unref();
let monitoring=false;
const monitor=setInterval(async()=>{if(monitoring)return;monitoring=true;try{await extras.monitor();}catch(e){console.error('Analytics monitor:',e.code||e.message);}finally{monitoring=false;}},30000);monitor.unref();
let checkingSecurity=false;
async function checkSecurity(){if(checkingSecurity)return;checkingSecurity=true;try{await cluster.serial(()=>security.monitor());}catch(e){console.error('Security monitor:',e.code||e.message);}finally{checkingSecurity=false;}}
const securityTimer=setInterval(()=>void checkSecurity(),5000);securityTimer.unref();void checkSecurity();

http.createServer(async(req,res)=>{
  let route,body,trusted=false,adminActor=null,adminActivityLogged=false;
  try{
    requireThat(equal(req.headers['x-voteledger-internal']||'',settings().internal),'unauthorized',401);
    trusted=true;route=new URL(req.url,'http://localhost').pathname;
    const currentSession=auth.session(req,true);
    if(currentSession?.user.role==='admin'&&!['/health','/status','/auth/me'].includes(route))adminActor=currentSession.user.id;
    if(route==='/health'){requireThat(req.method==='GET','method_not_allowed',405);
      const nodes=await cluster.peers('/health');let ai=false;try{ai=(await localFetch(Number(process.env.AI_PORT||5001),'/health')).status==='ok';}catch(e){console.error('Analytics health:',e.code||e.message);}
      return reply(res,200,{status:nodes.every(n=>n.ok&&n.data.integrity.valid)&&ai?'ok':'degraded',uptimeSeconds:Math.floor((now()-started)/1000),nodes:nodes.map(n=>({id:n.id+1,online:n.ok,valid:n.ok?n.data.integrity.valid:false})),ai,mode:process.env.VOTELEDGER_ONLINE==='true'?'online':cloud.enabled?'hybrid':'offline',cloud:cloud.status()});
    }
    if(route==='/status'){requireThat(req.method==='GET','method_not_allowed',405);return reply(res,200,{setupRequired:db.all('users').length===0,mode:process.env.VOTELEDGER_ONLINE==='true'?'online':cloud.enabled?'hybrid':'offline',origin:auth.origin,capacity:300,maxCandidates:100,lan:process.env.VOTELEDGER_LAN==='true',links:(process.env.VOTELEDGER_ALLOWED_ORIGINS||auth.origin).split(','),proofCapacity:65536,proofDepth:16});}
    // Fail closed for every management endpoint, including future additions.
    if(route.startsWith('/admin/'))adminActor=auth.admin(req).user.id;
    if(route==='/admin/sync'){auth.admin(req);requireThat(req.method==='GET','method_not_allowed',405);auth.audit(adminActor,'admin_request_success',`${req.method} ${route}`);adminActivityLogged=true;return reply(res,200,cloud.status());}
    if(route==='/admin/sync/retry'){auth.admin(req);requireThat(req.method==='POST','method_not_allowed',405);void cloud.sync();auth.audit(adminActor,'admin_request_success',`${req.method} ${route}`);adminActivityLogged=true;return reply(res,202,cloud.status());}
    const reads=['/auth/me','/elections','/ledger','/notifications','/tickets','/admin/tickets','/admin/users','/admin/audit'];
    requireThat(req.method===(reads.includes(route)?'GET':'POST'),'method_not_allowed',405);
    body=req.method==='POST'?await jsonBody(req,route==='/admin/restore'?64*1024*1024:5*1024*1024):{};
    // Identity is intentionally absent at the anonymous submission endpoint.
    if(route==='/ballot'){requireThat(!req.headers.cookie&&!req.headers.authorization,'anonymous_submission_required');auth.limit('ballots',600,60000);}
    let result;
    if(route.startsWith('/auth/')||route==='/setup')result=await auth.handle(route,body,req);
    else if(['/elections','/elections/enroll','/ballot','/ledger'].includes(route)||route.startsWith('/admin/elections/'))result=await elections.handle(route,body,req);
    else result=await extras.handle(route,body,req);
    if(adminActor){auth.audit(adminActor,'admin_request_success',`${req.method} ${route}`);adminActivityLogged=true;}
    reply(res,result.status||200,result.body,result.headers);
  }catch(e){
    if(adminActor&&!adminActivityLogged)try{auth.audit(adminActor,'admin_request_failed',`${req.method} ${route||'/'} (${e.code||'internal_error'})`);adminActivityLogged=true;}catch(loggingError){console.error('Admin activity persistence failed:',loggingError.code||'storage_error');}
    if(trusted&&route==='/ballot')try{security.rejectedBallot(e.code,body);}catch(loggingError){console.error('Security event persistence failed:',loggingError.code||'storage_error');}
    if(['invalid_credentials','invalid_otp','invalid_recovery','invalid_passkey'].includes(e.code)){const id=uid();db.put('security_events',id,{id,timestamp:now(),type:e.code});}
    if(!e.status)console.error('API internal error:',e.stack);
    reply(res,e.status||500,{error:e.code||'internal_error'});
  }
}).listen(Number(process.env.API_PORT||4100),'127.0.0.1',()=>console.log('Local API ready'));

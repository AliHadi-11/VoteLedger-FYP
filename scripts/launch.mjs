import fs from 'node:fs';
import path from 'node:path';
import {isIP} from 'node:net';
import {spawn} from 'node:child_process';
import {ROOT,DATA,settings,localFetch} from '../server/common.mjs';
import {lanAddresses} from '../server/network.mjs';

const dev=process.argv.includes('--dev'),servicesOnly=process.argv.includes('--services-only'),noBrowser=process.argv.includes('--no-browser');
const online=process.argv.includes('--online');
const lan=process.argv.includes('--lan');
const autoAdmin=process.argv.includes('--auto-admin');
if(lan&&online)throw new Error('Choose LAN or online mode.');
const addresses=lan?lanAddresses():[];
if(lan&&!addresses.length)throw new Error('Connect the laptop to the hotspot first, then restart LAN mode.');
let phoneLinks=[];
if(lan){
 const configured=process.env.VOTELEDGER_ORIGIN?new URL(process.env.VOTELEDGER_ORIGIN):null;
 if(configured&&configured.protocol!=='http:')throw new Error('LAN mode uses HTTP. Use --online for configured HTTPS.');
 const port=Number(process.env.WEB_PORT||configured?.port||3000);
 if(!Number.isInteger(port)||port<1||port>65535)throw new Error('WEB_PORT must be an integer from 1 to 65535.');
 const url=host=>new URL(`http://${host}:${port}`).origin;
 const host=configured?.hostname;
 // Keep an explicit DNS alias, but discard a numeric origin from an old
 // network when that address no longer belongs to the active interfaces.
 const dnsAlias=host&&host!=='localhost'&&!host.startsWith('[')&&!isIP(host);
 const preferred=addresses.includes(host)||dnsAlias?host:addresses[0];
 phoneLinks=addresses.map(url);
 process.env.VOTELEDGER_LAN='true';
 process.env.WEB_HOST='0.0.0.0';
 process.env.WEB_PORT=String(port);
 process.env.VOTELEDGER_ORIGIN=url(preferred);
 process.env.VOTELEDGER_ALLOWED_ORIGINS=[...new Set([process.env.VOTELEDGER_ORIGIN,url('localhost'),url('127.0.0.1'),...phoneLinks])].join(',');
}
if(online){if(!process.env.VOTELEDGER_ORIGIN?.startsWith('https://'))throw new Error('Online mode needs a real HTTPS VOTELEDGER_ORIGIN. Read ONLINE-SETUP.md.');process.env.VOTELEDGER_ONLINE='true';}
if(autoAdmin)process.env.VOTELEDGER_AUTO_ADMIN='true';
const webHost=process.env.WEB_HOST||'127.0.0.1',webPort=process.env.WEB_PORT||(!online&&new URL(process.env.VOTELEDGER_ORIGIN||'http://localhost:3000').port)||'3000';
const cfg=settings(),children=[],logFolder=path.join(DATA,'logs');fs.mkdirSync(logFolder,{recursive:true});
const env={...process.env,VOTELEDGER_DATA:DATA,VOTELEDGER_ORIGIN:process.env.VOTELEDGER_ORIGIN||'http://localhost:3000',NEXT_TELEMETRY_DISABLED:'1',NODE_ENV:dev?'development':'production',OMP_NUM_THREADS:'1',OPENBLAS_NUM_THREADS:'1',MKL_NUM_THREADS:'1',PYTHONUNBUFFERED:'1'};
let stopped=false;
function stop(code=0){if(stopped)return;stopped=true;for(const child of children)try{child.kill();}catch(e){console.error('Could not stop child process:',e.message);}setTimeout(()=>process.exit(code),500).unref();}
process.on('SIGINT',()=>stop());process.on('SIGTERM',()=>stop());
function start(name,command,args,cwd=ROOT){const log=fs.createWriteStream(path.join(logFolder,name+'.log'),{flags:'a'});const child=spawn(command,args,{cwd,env:name==='website'?{...env,HOSTNAME:webHost,PORT:webPort,VOTELEDGER_INTERNAL_TOKEN:cfg.internal}:env,stdio:['ignore','pipe','pipe'],windowsHide:true});children.push(child);child.stdout.on('data',b=>{log.write(b);process.stdout.write(`[${name}] ${b}`);});child.stderr.on('data',b=>{log.write(b);process.stderr.write(`[${name}] ${b}`);});child.on('error',e=>{console.error(`${name} failed: ${e.message}`);stop(1);});child.on('exit',code=>{log.end();if(!stopped){console.error(`${name} stopped (${code}). See ${logFolder}`);if(!name.startsWith('ledger-'))stop(1);}});return child;}
async function waitFor(check,label){let lastError='not ready';for(let i=0;i<90;i++){if(stopped)throw new Error('startup_cancelled');try{if(await check())return;}catch(e){lastError=e.code||e.message;}await new Promise(r=>setTimeout(r,500));}throw new Error(label+' did not start: '+lastError+'. See '+logFolder);}
try{
 for(const name of ['semaphore-16.wasm','semaphore-16.zkey'])if(!fs.existsSync(path.join(ROOT,'public','circuits',name)))throw new Error('Bundled proof file missing: '+name);
 const candidates=process.platform==='win32'?[path.join(ROOT,'.venv','Scripts','python.exe'),path.join(ROOT,'runtime','python','python.exe')]:[path.join(ROOT,'.venv','bin','python'),path.join(ROOT,'runtime','python','bin','python3')];
 const python=process.env.VOTELEDGER_PYTHON||candidates.find(p=>fs.existsSync(p));if(!python)throw new Error('Bundled Python runtime is missing. Use the complete portable package.');
 const ledgerChildren=Array.from({length:3},(_,i)=>start('ledger-'+(i+1),process.execPath,['server/ledger-node.mjs',String(i)]));
 start('analytics',python,['ai-module/app.py']);
 await waitFor(async()=>{const checks=await Promise.allSettled(cfg.nodes.map(n=>localFetch(n.port,'/health',undefined,1000)));return checks.every((r,i)=>r.status==='fulfilled'||ledgerChildren[i].exitCode!==null);},'Ledger');
 await waitFor(async()=>(await localFetch(Number(env.AI_PORT||5001),'/health')).status==='ok','Analytics');
 start('api',process.execPath,['server/main.mjs']);
 // Keep the administrator recovery interface reachable even with damaged replicas.
 await waitFor(async()=>['ok','degraded'].includes((await localFetch(Number(env.API_PORT||4100),'/health')).status),'API');
 if(!servicesOnly){
   if(dev)start('website',process.execPath,['node_modules/next/dist/bin/next','dev','--webpack','--hostname',webHost,'--port',webPort]);
   else {const server=path.join(ROOT,'.next','standalone','server.js');if(!fs.existsSync(server))throw new Error('Prebuilt website is missing. Use the complete portable package.');start('website',process.execPath,[server],path.dirname(server));}
   // The browser uses the configured public Host. This loopback readiness probe
   // checks a page, leaving the API's strict Host/Origin boundary intact.
   await waitFor(async()=>{const r=await fetch('http://127.0.0.1:'+webPort+'/',{signal:AbortSignal.timeout(3000)});return r.ok;},'Website');
 }
 console.log(`\nVoteLedger is ready: ${env.VOTELEDGER_ORIGIN}\nKeep this window open. Press Ctrl+C to stop.\nData: ${DATA}\n`);
 if(lan){fs.writeFileSync(path.join(DATA,'mobile-access-links.txt'),phoneLinks.join('\r\n')+'\r\n');console.log('Phones: connect to this hotspot and open one of these laptop links:\n'+phoneLinks.join('\n')+'\nInternet is optional. Hotspot client isolation must be disabled.');}
 if(!servicesOnly&&!noBrowser&&process.platform==='win32')spawn('cmd.exe',['/c','start','',env.VOTELEDGER_ORIGIN],{windowsHide:true,stdio:'ignore'});
}catch(e){console.error(e.message);stop(1);}

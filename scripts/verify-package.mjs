import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const root=path.resolve(import.meta.dirname,'..');
const required=['LAN-SETUP.md','START-VOTELEDGER-LAN.cmd','ALLOW-HOTSPOT-FIREWALL.cmd','docs/voter-data/VoteLedger-Voters-100.xlsx','docs/voter-data/VoteLedger-Voters-200.xlsx','docs/voter-data/VoteLedger-Voters-300.xlsx','Academic/VoteLedger-Documentation-Updated.pdf','FIRST-RUN-SETUP.md','ONLINE-SETUP.md','START-VOTELEDGER-ONLINE.cmd','Academic/VoteLedger-FYP-Complete-8-Chapters.docx','Academic/VoteLedger-FYP-Progress.pptx','START-VOTELEDGER.cmd','runtime/node/node.exe','runtime/python/python.exe','runtime/python/Lib/site-packages/sklearn/__init__.py','.next/standalone/server.js','.next/standalone/.next/BUILD_ID','node_modules/sql.js/dist/sql-wasm.wasm','public/circuits/semaphore-16.wasm','public/circuits/semaphore-16.zkey','server/main.mjs','ai-module/app.py'];
let failures=0;
required.push('node_modules/braces/package.json','node_modules/braces/index.js');
for(const name of required){const file=path.join(root,name),ok=fs.existsSync(file)&&fs.statSync(file).size>0;console.log(ok?'OK':'MISSING',name);if(!ok)failures++;}
const manifest=path.join(root,'docs/package-integrity.json');
if(fs.existsSync(manifest)){
 const entries=JSON.parse(fs.readFileSync(manifest,'utf8'));
 for(const item of entries){const file=path.join(root,item.path);if(!fs.existsSync(file)||crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==item.sha256){console.error('INTEGRITY FAILURE',item.path);failures++;}}
 console.log('Checked',entries.length,'file hashes');
}else console.log('Source workspace: package hash inventory is generated during release packaging.');
process.exitCode=failures?1:0;

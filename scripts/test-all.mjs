import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {ROOT} from '../server/common.mjs';
import {testEvidence} from '../tests/evidence-path.mjs';
const candidates=process.platform==='win32'?['.venv/Scripts/python.exe','runtime/python/python.exe']:['.venv/bin/python','runtime/python/bin/python3'];
const python=process.env.VOTELEDGER_PYTHON||candidates.map(p=>path.join(ROOT,p)).find(p=>fs.existsSync(p));
if(!python)throw new Error('Create .venv and install ai-module/requirements.txt.');
const files=fs.readdirSync(path.join(ROOT,'tests')).filter(p=>p.endsWith('.test.mjs')).sort().map(p=>'tests/'+p);
const output=testEvidence(),data=fs.mkdtempSync(path.join(os.tmpdir(),'voteledger-test-run-'));
const env={...process.env,VOTELEDGER_DATA:data,VOTELEDGER_TEST_EVIDENCE_DIR:output,VOTELEDGER_PYTHON:python,VOTELEDGER_SYNC_ENABLED:'false',PYTHONDONTWRITEBYTECODE:'1'};
console.log('Test evidence:',output);
try {
 for(const [command,args] of [[process.execPath,['--test','--test-concurrency=1',...files]],[python,['-m','unittest','discover','-s','tests','-p','*_test.py']],[python,['ai-module/evaluate.py']]]){
  const result=spawnSync(command,args,{cwd:ROOT,stdio:'inherit',env});
  if(result.error)throw result.error;
  if(result.status!==0){process.exitCode=result.status||1;break;}
 }
} finally {
 fs.rmSync(data,{recursive:true,force:true});
}

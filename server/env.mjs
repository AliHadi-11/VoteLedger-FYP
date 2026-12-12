import fs from 'node:fs';
import path from 'node:path';
import {parseEnv} from 'node:util';
const root=path.resolve(import.meta.dirname,'..');
// Shell variables win over .env.local, which wins over .env.
for(const name of ['.env.local','.env']){const file=path.join(root,name);if(fs.existsSync(file))for(const [key,value] of Object.entries(parseEnv(fs.readFileSync(file,'utf8'))))if(process.env[key]===undefined&&value!=='')process.env[key]=value;}

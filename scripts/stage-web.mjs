import fs from 'node:fs';
import path from 'node:path';
import {ROOT} from '../server/common.mjs';
if(fs.existsSync(path.join(ROOT,'.next','standalone','data')))throw new Error('Refusing to stage a website containing private runtime data. Rebuild with runtime data excluded.');
fs.cpSync(path.join(ROOT,'public'),path.join(ROOT,'.next','standalone','public'),{recursive:true});
fs.cpSync(path.join(ROOT,'.next','static'),path.join(ROOT,'.next','standalone','.next','static'),{recursive:true});
console.log('Standalone website assets staged.');

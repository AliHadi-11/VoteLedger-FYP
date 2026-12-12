import initSqlJs from 'sql.js';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { DATA, atomicFile, sha } from './common.mjs';
const require=createRequire(import.meta.url);
const SQL=await initSqlJs({locateFile:()=>require.resolve('sql.js/dist/sql-wasm.wasm')});

/** Small local SQLite store. Each process owns one database and serializes writes. */
export class Store {
  constructor(name) {
    this.file=path.join(DATA,name+'.sqlite');
    this.db=fs.existsSync(this.file)?new SQL.Database(fs.readFileSync(this.file)):new SQL.Database();
    this.afterCommitCallbacks=[];
    this.db.run('CREATE TABLE IF NOT EXISTS records (collection TEXT NOT NULL,id TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(collection,id));');
    this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS user_cnic ON records(json_extract(data,'$.cnicHash')) WHERE collection='users';");
    this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS user_commitment ON records(json_extract(data,'$.commitment')) WHERE collection='users';");
    this.flush();
  }
  query(sql,params=[]) { const statement=this.db.prepare(sql);try{statement.bind(params);const rows=[];while(statement.step())rows.push(statement.getAsObject());return rows;}finally{statement.free();} }
  get(c,id) { const row=this.query('SELECT data FROM records WHERE collection=? AND id=?',[c,String(id)])[0];return row?JSON.parse(row.data):null; }
  all(c) { return this.query('SELECT data FROM records WHERE collection=? ORDER BY rowid',[c]).map(r=>JSON.parse(r.data)); }
  put(c,id,data) { this.db.run('INSERT INTO records(collection,id,data) VALUES(?,?,?) ON CONFLICT(collection,id) DO UPDATE SET data=excluded.data',[c,String(id),JSON.stringify(data)]);if(!this.inTransaction)this.flush();return data; }
  delete(c,id) { this.db.run('DELETE FROM records WHERE collection=? AND id=?',[c,String(id)]);if(!this.inTransaction)this.flush(); }
  afterCommit(fn) { if(this.inTransaction)this.afterCommitCallbacks.push(fn);else fn(); }
  transaction(fn) {
    if(this.inTransaction)return fn();
    this.db.run('BEGIN IMMEDIATE');this.inTransaction=true;this.afterCommitCallbacks=[];
    let result,callbacks=[];
    try{result=fn();this.db.run('COMMIT');this.inTransaction=false;this.flush();callbacks=this.afterCommitCallbacks;}
    catch(e){if(this.inTransaction)this.db.run('ROLLBACK');this.inTransaction=false;this.afterCommitCallbacks=[];throw e;}
    this.afterCommitCallbacks=[];
    for(const callback of callbacks)try{callback();}catch(e){console.error('Post-commit activity export failed:',e.code||e.message);}
    return result;
  }
  flush() { const bytes=Buffer.from(this.db.export());atomicFile(this.file,bytes);this.persistedHash=sha(bytes); }
  diskMatches() { try{return sha(fs.readFileSync(this.file))===this.persistedHash;}catch{return false;} }
  export() { return Buffer.from(this.db.export()).toString('base64'); }
  restore(encoded) { const candidate=new SQL.Database(Buffer.from(encoded,'base64'));const check=candidate.exec('PRAGMA integrity_check');if(check[0]?.values[0]?.[0]!=='ok')throw new Error('invalid_backup');candidate.exec('SELECT collection,id,data FROM records');this.db.close();this.db=candidate;this.flush(); }
}

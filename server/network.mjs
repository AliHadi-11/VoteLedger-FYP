import os from 'node:os';
import {isIP} from 'node:net';

export function lanAddresses(){
 const privateIP=value=>isIP(value)===4&&/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(value);
 if(process.env.VOTELEDGER_LAN_ADDRESS){const values=process.env.VOTELEDGER_LAN_ADDRESS.split(',').map(v=>v.trim());if(!values.every(privateIP))throw new Error('VOTELEDGER_LAN_ADDRESS must contain private IPv4 addresses.');return [...new Set(values)];}
 try{return [...new Set(Object.entries(os.networkInterfaces()).sort(([a],[b])=>Number(/wi-?fi|wlan|wireless/i.test(b))-Number(/wi-?fi|wlan|wireless/i.test(a))).flatMap(([,values])=>values||[]).filter(x=>x&&x.family==='IPv4'&&!x.internal&&privateIP(x.address)).map(x=>x.address))];}
 catch{throw new Error('Network discovery is unavailable. Set VOTELEDGER_LAN_ADDRESS to the laptop hotspot IPv4 address from ipconfig.');}
}
export function allowedOrigins(){
 const origin=process.env.VOTELEDGER_ORIGIN||'http://localhost:3000';
 const list=[origin,...(process.env.VOTELEDGER_ALLOWED_ORIGINS||'').split(',').filter(Boolean)];
 return new Set(list.map(s=>new URL(s).origin));
}
export function requestOrigin(req){
 const origin=req.headers['x-voteledger-origin']||process.env.VOTELEDGER_ORIGIN||'http://localhost:3000';
 return allowedOrigins().has(origin)?origin:null;
}

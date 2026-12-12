import { NextRequest, NextResponse } from 'next/server';

export const runtime='nodejs';
export const dynamic='force-dynamic';
async function forward(req:NextRequest,{params}:{params:Promise<{path:string[]}>}){
  const {path:segments}=await params;
  if(segments.some(s=>!s||s==='.'||s==='..'||!/^[a-z0-9-]+$/.test(s)))return NextResponse.json({error:'not_found'},{status:404});
  const route='/'+segments.join('/');
  const origin=process.env.VOTELEDGER_ORIGIN||'http://localhost:3000';
  const allowed=new Set([origin,...(process.env.VOTELEDGER_ALLOWED_ORIGINS||'').split(',').filter(Boolean)].map(s=>new URL(s).origin));
  const host=req.headers.get('host')||'',matched=[...allowed].find(s=>new URL(s).host===host);
  // Only configured hosts can reach the local API. Never trust forwarded Host.
  if(!matched||req.method==='POST'&&(req.headers.get('origin')!==matched||req.headers.get('content-type')?.split(';')[0]!=='application/json'))return NextResponse.json({error:'invalid_origin'},{status:403});
  try{
    const secret=process.env.VOTELEDGER_INTERNAL_TOKEN;
    if(!secret)throw new Error('Launch the website with the VoteLedger launcher.');
    const headers:Record<string,string>={'Content-Type':'application/json','X-VoteLedger-Internal':secret,'X-VoteLedger-Origin':matched};
    if(route!=='/ballot'&&req.headers.has('cookie'))headers.Cookie=req.headers.get('cookie')!;
    let body:string|undefined;
    if(req.method==='POST'){
      const limit=route==='/admin/restore'?64*1024*1024:5*1024*1024;
      const reader=req.body?.getReader(),chunks:Uint8Array[]=[];let length=0;
      if(reader)while(true){const part=await reader.read();if(part.done)break;length+=part.value.byteLength;if(length>limit){await reader.cancel();return NextResponse.json({error:'request_too_large'},{status:413});}chunks.push(part.value);}
      body=Buffer.concat(chunks).toString('utf8');
    }
    const response=await fetch(`http://127.0.0.1:${process.env.API_PORT||4100}${route}`,{method:req.method,headers,body,cache:'no-store',signal:AbortSignal.timeout(120000)});
    const out=new NextResponse(await response.text(),{status:response.status,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
    if(response.headers.has('set-cookie'))out.headers.set('set-cookie',response.headers.get('set-cookie')!);return out;
  }catch(error){console.error('Local API proxy failed:',error instanceof Error?error.message:'unknown error');return NextResponse.json({error:'local_service_unavailable'},{status:503});}
}
export const GET=forward;
export const POST=forward;

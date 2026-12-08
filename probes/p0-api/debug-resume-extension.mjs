import { appendFile, writeFile } from 'node:fs/promises';
const P='jackice:subagents:v2:';
export default function (pi) {
  const stages=[];
  const log=async(name,value)=>{stages.push({name,value,at:Date.now()}); await appendFile(process.env.P0_STAGES, JSON.stringify({name,value,at:Date.now()})+'\n');};
  pi.on('session_start', async()=>{
    let id=0; const call=async(method,params)=>{const rid=`dbg-${id++}`; const reply=new Promise(r=>pi.events.on(`${P}reply:${rid}`,r)); pi.events.emit(`${P}request`,{v:1,id:rid,method,params,epoch:hello.epoch}); return reply;};
    const helloP=new Promise(r=>pi.events.on(`${P}reply:dbg-hello`,r)); pi.events.emit(`${P}request`,{v:1,id:'dbg-hello',method:'hello',params:{}}); const hello=await helloP; await log('hello',hello);
    const spawned=await call('spawn',{agent:'probe',task:'slow resume debug',mode:'background'}); await log('spawn',spawned);
    let state=spawned?.result?.state;
    for(let i=0;i<100 && state!=='running';i++){await new Promise(r=>setTimeout(r,50)); const s=await call('inspect',{runId:spawned.result.runId}); state=s?.result?.state; if(i%5===0) await log('inspect',{i,state});}
    await log('running',state);
    const cancelled=await call('cancel',{runId:spawned.result.runId}); await log('cancel',cancelled);
    const waited=await Promise.race([call('wait',{runId:spawned.result.runId}),new Promise(r=>setTimeout(()=>r({timeout:true}),10000))]); await log('wait',waited);
    const resumed=await call('resume',{runId:spawned.result.runId,task:'resume debug'}); await log('resume',resumed);
    const resumedWait=resumed?.ok===true?await Promise.race([call('wait',{runId:resumed.result.runId}),new Promise(r=>setTimeout(()=>r({timeout:true}),10000))]):null; await log('resumedWait',resumedWait);
    await writeFile(process.env.P0_RESULT,JSON.stringify({hello,spawned,cancelled,waited,resumed,resumedWait},null,2));
  });
}

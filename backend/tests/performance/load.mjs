import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { writeFile } from 'node:fs/promises';

// The same workload is used on loopback and by the generator on the second computer.
export async function exercise({profile,users,counts,period,password,origin}, beginWindow, endWindow, output, reference) {
  const samples = new Map();
  const sessions = Array.from({length:users},(_,i)=>({username:i?'cp18.caja'+i:'cp18.admin',web:null,mobile:null}));
  const login = async (user,channel) => {
    const response=await fetch(origin+'/api/auth/'+channel+'/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
      body:JSON.stringify({username:user.username,password})});
    const bytes=await response.arrayBuffer();
    if(response.ok) user[channel]=channel==='web'?{Cookie:response.headers.getSetCookie()[0].split(';')[0]}:{Authorization:'Bearer '+JSON.parse(Buffer.from(bytes)).sessionToken};
    return {response,size:bytes.byteLength};
  };
  const read = async (user,channel,op,after) => {
    const args = new URLSearchParams(op==='products'?'':period);
    if(op!=='summary') args.set('limit','100');
    if(after) args.set('after',after);
    const response=await fetch(origin+'/api/'+op+'?'+args,{headers:user[channel]});
    const bytes=await response.arrayBuffer();
    const body=JSON.parse(Buffer.from(bytes));
    if(response.ok) {
      if(op==='summary') {
        assert.equal(body.summary.salesCount,String(counts.sales/100));
        assert.equal(body.summary.expensesTotal,(counts.expenses*1.25).toFixed(2));
      } else {
        assert.ok(Array.isArray(body[op]) && body[op].length<=100);
        assert.equal(Number(body.total),counts[op]);
      }
    }
    return {response,size:bytes.byteLength,body};
  };
  for (const user of sessions) for(const ch of ['web','mobile']) assert.equal((await login(user,ch)).response.status,200);
  // Check every page against corpus cardinality; duplicated or missing identities fail the campaign.
  for(const op of ['products','sales','expenses']) {
    const ids=new Set(); let after=null;
    do {
      const {body,response}=await read(sessions[0],'web',op,after);
      assert.equal(response.status,200);
      for(const row of body[op]) {assert.ok(!ids.has(row.id));ids.add(row.id);}
      after=body.next;
    } while(after);
    assert.equal(ids.size,counts[op]);
  }
  const adminOps=['login','products','sales','expenses','summary','products','sales','expenses','products','sales'];
  const cashierOps=['login','products','sales','products','sales','products','sales','products','sales','sales'];
  const phase=async (duration,measure) => {
    const begin=performance.now();
    await Promise.all(sessions.map(async (user,i)=>{
      let n=0;
      while(performance.now()<begin+duration) {
        const ops=i?cashierOps:adminOps;
        const op=ops[(n+i)%ops.length];
        const ch=Math.floor(n/ops.length)%2?'mobile':'web';
        const key=ch+'/'+op;
        const start=performance.now();
        try {
          const result=op==='login'?await login(user,ch):await read(user,ch,op);
          if(measure) samples.get(key).push({ms:performance.now()-start,bytes:result.size,id:result.response.headers.get('x-request-id'),error:!result.response.ok});
          else assert.equal(result.response.status,200);
        } catch(error) {
          if(!measure) throw error;
          samples.get(key).push({ms:performance.now()-start,bytes:0,error:true});
        }
        n++;
        await pause(Math.min(Math.max(0,1000-(performance.now()-start)),Math.max(0,begin+duration-performance.now())));
      }
    }));
  };
  for(const ch of ['web','mobile']) for(const op of new Set(adminOps)) samples.set(ch+'/'+op,[]);
  await phase(60000,false);
  await beginWindow();
  const at=new Date().toISOString();
  const begin=performance.now();
  await phase(600000,true);
  const durationMs=Math.round(performance.now()-begin);
  const {metrics,postgres} = await endWindow();
  const serverMetrics = new Map(metrics);
  const rows=[];
  const percentile=(sorted,p)=>sorted[Math.ceil(sorted.length*p)-1];
  for(const [key,values] of samples) {
    const ms=values.map(x=>x.ms).sort((a,b)=>a-b);
    const resources=values.map(x=>serverMetrics.get(x.id)).filter(Boolean);
    rows.push({key,n:ms.length,errors:values.filter(x=>x.error).length,p50:+percentile(ms,.50).toFixed(2),
      p95:+percentile(ms,.95).toFixed(2),p99:+percentile(ms,.99).toFixed(2),meanBytes:Math.round(values.reduce((n,x)=>n+x.bytes,0)/ms.length),
      apiCpuWindowMs:+(resources.reduce((n,x)=>n+x.cpuUs,0)/resources.length/1000).toFixed(2),
      peakApiMiB:Math.round(Math.max(...resources.map(x=>x.rss))/1048576),resourceSamples:resources.length});
  }
  const report={profile,users,counts,at,durationMs,rows,postgres,...(reference ? {reference} : {})};
  await writeFile(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  console.log('CP-18',profile,'finalizado');
  if(rows.some(r=>!r.n||r.errors||r.resourceSamples!==r.n||r.p95>(r.key.endsWith('/summary')?3000:2000))) process.exitCode=1;
}

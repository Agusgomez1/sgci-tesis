import {useEffect,useState,type ReactNode} from 'react';
import {readFiscalPage} from '../../backend/src/shared/fiscal-history.ts';


export function FiscalPage<T extends {next:string|null}>({url,valid,children}:{
  url:string;valid:(p:T)=>boolean;children:(p:T)=>ReactNode;
}) {
  const [after,setAfter]=useState('');
  const [attempt,retry]=useState(0);
  const [state,setState]=useState<{page:T}| 'loading' | 'error'>('loading');
  useEffect(()=>{
    const abort=new AbortController();
    const timeout=setTimeout(()=>abort.abort(),8000);
    let active=true;
    setState('loading');
    const endpoint=url+(after?'?after='+encodeURIComponent(after):'');
    readFiscalPage(endpoint,valid,abort.signal).then(result=>{
      if(active) setState(result.kind==='page'?{page:result.page}:'error');
    }).catch(()=>{if(active)setState('error');}).finally(()=>clearTimeout(timeout));
    return ()=>{active=false;clearTimeout(timeout);abort.abort();};
  },[url,valid,after,attempt]);
  return <div>
    {state==='loading' && <p>Consultando historial fiscal…</p>}
    {state==='error' && <><p role="alert">No se pudo leer la página fiscal.</p><button type="button" onClick={()=>retry(n=>n+1)}>Reintentar página fiscal</button></>}
    {typeof state==='object' && <>{children(state.page)}{state.page.next && <button type="button" onClick={()=>setAfter(state.page.next!)}>Página siguiente</button>}</>}
    {!!after && <button type="button" onClick={()=>setAfter('')}>Primera página</button>}
  </div>;
}

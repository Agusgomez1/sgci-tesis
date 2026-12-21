import {useEffect,useState,type ReactNode} from 'react';
import {readFiscalPage} from '../../backend/src/shared/fiscal-history.ts';
import {colors} from './theme';
import {Button,Text,View} from 'react-native';
import type {SessionStore} from './session';

export function FiscalPage<T extends {next:string|null}>({url,valid,children,session}:{
  url:string;valid:(p:T)=>boolean;children:(p:T)=>ReactNode;session:SessionStore;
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
    session.read(token=>readFiscalPage(endpoint,valid,abort.signal,token)).then(result=>{
      if(active) setState(result.kind==='page'?{page:result.page}:'error');
    }).catch(()=>{if(active)setState('error');}).finally(()=>clearTimeout(timeout));
    return ()=>{active=false;clearTimeout(timeout);abort.abort();};
  },[url,valid,after,attempt,session]);
  return <View>
    {state==='loading' && <Text style={{color:colors.muted}}>Consultando historial fiscal…</Text>}
    {state==='error' && <><Text style={{color:colors.error}}>No se pudo leer la página fiscal.</Text><Button color={colors.primary} title="Reintentar página fiscal" onPress={()=>retry(n=>n+1)}/></>}
    {typeof state==='object' && <>{children(state.page)}{state.page.next && <Button color={colors.primary} title="Página siguiente" onPress={()=>setAfter(state.page.next!)}/>}</>}
    {!!after && <Button color={colors.primary} title="Primera página" onPress={()=>setAfter('')}/>}
  </View>;
}

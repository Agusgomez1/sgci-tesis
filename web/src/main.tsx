import { isAcademicProfile } from '../../backend/src/shared/payments.ts';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import './styles.css';

const root=createRoot(document.getElementById('root')!);
if(import.meta.env.VITE_DEMO_UNIFICADA==='1'){
  fetch('/api/demo/environment',{redirect:'error'}).then(async response=>{
    if(!response.ok || (await response.json()).environment!=='DEMOSTRACION_SINTETICA') throw Error();
    root.render(<StrictMode><App environment="DEMOSTRACIÓN" /></StrictMode>);
  }).catch(()=>root.render(<p role="alert">La API de demostración no está disponible. Volvé a cargar esta página.</p>));
}else if (import.meta.env.VITE_FISCAL_ASISTIDA === '1') {
  fetch('/api/fiscal/environment', { redirect: 'error', cache: 'no-store' }).then(async response => {
    if (!response.ok) throw Error();
    const profile = await response.json();
    const { training, simulatedQr, academicRemote } = profile;
    const remote = import.meta.env.VITE_ACADEMICO_REMOTO === '1';
    if (remote !== (academicRemote === true) || (remote && !isAcademicProfile(profile))) throw Error();
    if (typeof training !== 'boolean' || typeof simulatedQr !== 'boolean' || (simulatedQr && !training)) throw Error();
    root.render(<StrictMode>
      <App qrEnabled={!remote && simulatedQr} environment={training ? (!remote && simulatedQr ? 'Ensayo académico · QR simulado' : 'Ensayo académico') : undefined} />
    </StrictMode>);
  }).catch(() => root.render(<p role="alert">No se pudo comprobar el entorno fiscal. Volvé a cargar la página.</p>));
}else root.render(<StrictMode><App /></StrictMode>);

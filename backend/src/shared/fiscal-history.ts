export const fiscalLabel = 'Simulación sin validez fiscal';
interface Party {name: string; identity: string; condition: string}
export interface SimulatedDocument {
  id: string; number: string; class: 'A'|'B'; kind: 'FACTURA'|'NC'; state: 'PENDIENTE'|'AUTORIZADO'|'RECHAZADO';
  originalId: string|null; previousId: string|null; createdAt: string; resultAt: string|null; actor: string;
  provenance: typeof fiscalLabel;
  snapshot: {point:string; issuer:Party; recipient:Party; amounts:{
    policy:string; currency:string; base:string; vat:string; gross:string;
  }};
}
export interface FiscalHistory {
  demo?:{environment:'DEMOSTRACION_SINTETICA';qrData:string|null;retry:'dispatch'|'replay'|null};
  label: typeof fiscalLabel; issuer: {name:string; identity:string}; latest: Pick<SimulatedDocument,'id'|'kind'|'state'>[];
  closure: {invoiceId:string; creditId:string; refundId:string; actor:string;recordedAt:string;provenance:typeof fiscalLabel}|null;
}
export async function readFiscalPage<T>(url:string, valid:(page:T)=>boolean, signal:AbortSignal, token?:string) {
  const response=await fetch(url,{method:'GET',signal,redirect:'error',credentials:token?'omit':'same-origin',
    headers:token?{Accept:'application/json',Authorization:'Bearer '+token}:{Accept:'application/json'}});
  if (!response.ok) return {kind:'http' as const,status:response.status};
  const page:T=await response.json();
  if (!valid(page)) throw new Error('Página fiscal inválida');
  return {kind:'page' as const,page};
}
const decimal=(s:unknown)=>typeof s==='string' && /^\d+\.\d{2}$/.test(s);
export function validFiscalHistory(h: FiscalHistory): boolean {
  return !!h && (h.demo===undefined || (h.demo?.environment==='DEMOSTRACION_SINTETICA' && (h.demo.qrData===null || typeof h.demo.qrData==='string'))) && h.label===fiscalLabel && typeof h.issuer?.name==='string' && typeof h.issuer.identity==='string' &&
    (h.closure===null || (h.closure?.provenance===fiscalLabel && typeof h.closure.recordedAt==='string')) &&
    Array.isArray(h.latest) && h.latest.length<=2 && h.latest.every(d=>d && typeof d.id==='string' &&
      ['FACTURA','NC'].includes(d.kind) && ['PENDIENTE','RECHAZADO','AUTORIZADO'].includes(d.state));
}
export interface FiscalLine {product:string;code:string;name:string;quantity:number;base:string;vat:string;gross:string}
export interface DocumentPage {documents:SimulatedDocument[]; next:string|null}
export interface LinePage {lines:FiscalLine[];next:string|null}
const cursor=(s:unknown)=>s===null || (typeof s==='string' && /^[1-9]\d{0,18}$/.test(s));
export function validDocuments(h:DocumentPage):boolean {
  const party=(p:Party)=>p && typeof p.name==='string' && typeof p.identity==='string' && typeof p.condition==='string';
  return !!h && cursor(h.next) && Array.isArray(h.documents) && h.documents.length<=100 && h.documents.every(d=>d && d.provenance===fiscalLabel && typeof d.id==='string' &&
      typeof d.number==='string' && ['FACTURA','NC'].includes(d.kind) && ['A','B'].includes(d.class) &&
      ['PENDIENTE','RECHAZADO','AUTORIZADO'].includes(d.state) && party(d.snapshot?.issuer) && party(d.snapshot.recipient) &&
      decimal(d.snapshot.amounts?.base) && decimal(d.snapshot.amounts.vat) && decimal(d.snapshot.amounts.gross));
}
export function validLines(p:LinePage):boolean {
  return !!p && cursor(p.next) && Array.isArray(p.lines) && p.lines.length<=100 &&
    p.lines.every(l=>l && typeof l.product==='string' && typeof l.code==='string' && typeof l.name==='string' &&
      Number.isInteger(l.quantity) && l.quantity>0 && decimal(l.base) && decimal(l.vat) && decimal(l.gross));
}

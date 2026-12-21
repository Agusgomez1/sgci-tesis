import {Router} from 'express';
import type {Pool} from 'pg';
import type {AuthService} from '../auth/service.ts';
import {requireSession} from '../auth/http.ts';
import {authorize} from '../auth/identity.ts';
import {HttpError} from '../http/errors.ts';
import {saleFields} from '../sales/service.ts';
import {ExternalPaymentService} from '../sales/external.ts';
import type {ExternalResource} from '../sales/external.ts';
import type {ExternalOperation} from '../sales/provider.ts';
import type {FiscalLocal} from '../fiscal/local.ts';
import type {SaleReader} from '../sales/http.ts';
import {openLocalPaymentScope,assertLocalPaymentScope,type LocalPaymentScope} from './local-scope.ts';
import {OrdersProvider} from './orders-provider.ts';
import type {OrdersTransport} from './orders-provider.ts';
import {PaymentCommands} from './commands.ts';
import {PaymentPolling} from './polling.ts';
import {simulatedOrder} from './simulated-order.ts';

function simulator(pool:Pool,resource:ExternalResource,academic:boolean):OrdersTransport {
  return {async send(q){
    const create=q.method==='POST' && q.path==='/v1/orders';
    const id=create?'ORD'+q.key:q.path.split('/')[3];
    if(!id || (!create && q.method!=='GET')) return {authenticated:true,status:400};
    if(create && q.body && !academic){
      const request=JSON.parse(q.body);
      await pool.query('INSERT INTO rehearsal.orders(id,body,reference) VALUES($1,$2,$3) ON CONFLICT(id) DO NOTHING',
        [id,q.body,request.external_reference]);
    }
    const row=(await pool.query(`SELECT r.*,clock_timestamp()>=r.created_at+interval '15 minutes' expired FROM rehearsal.orders r JOIN sgci.external_orders o ON o.external_reference=r.reference
      WHERE r.id=$1 AND o.channel=$2 AND o.resource_id=$3`,[id,resource.channel,resource.resourceId])).rows[0];
    if(!row || create && row.body!==q.body) return {authenticated:true,status:409};
    return {authenticated:true,status:create?201:200,body:simulatedOrder(row.body,id,row.created_at,
      create?'created':row.approved?'processed':row.expired?'expired':'created',resource)};
  }};
}

// Only this private class can release simulated debit after correlated settlement or expiry.
// The normal Point adapter retains its official evidence requirements.
class DemoOrders extends OrdersProvider {
  private readonly academic: boolean;
  constructor(pool:Pool,scope:LocalPaymentScope,resource:ExternalResource) {
    const academic=scope.kind==='academic-simulator';
    super(pool,scope,resource,simulator(pool,resource,academic),Date.now);
    this.academic=academic;
  }
  override async queryChecked(o:Readonly<ExternalOperation>,deadline:number,paymentId?:string,incident=false){
    const result=await super.queryChecked(o,deadline,paymentId,incident);
    if(result && 'observation' in result && o.channel==='POINT' && o.instrument==='DEBITO' &&
       paymentId && result.paymentId===paymentId &&
       (result.observation.outcome==='APPROVED' || this.academic && result.observation.outcome==='EXPIRED')) result.observation.resourceAvailable=true;
    return result;
  }
}

export async function unifiedDemo(auth:AuthService,fiscal:FiscalLocal){
  const pool=auth.pool;
  const identity=(await pool.query("SELECT current_database() db,current_user AS role,host(inet_server_addr()) host")).rows[0];
  if(identity.db!=='sgci_demo_unificada_test' || identity.role!=='sgci_demo_runtime' || identity.host!=='127.0.0.1') throw new HttpError('FORBIDDEN');
  await pool.query('SELECT sgci.fiscal_guard()');
  const scope=await openLocalPaymentScope(pool);
  return composeDemo(auth,fiscal,scope,'local');
}

export function composeAcademicDemo(auth:AuthService,fiscal:SaleReader,scope:LocalPaymentScope,mode:'simulated'|'recovery'){
  if(scope?.kind!=='academic-simulator') throw new HttpError('FORBIDDEN');
  return composeDemo(auth,fiscal,scope,mode);
}

function composeDemo(auth:AuthService,fiscal:SaleReader,scope:LocalPaymentScope,mode:'local'|'simulated'|'recovery'){
  const pool=auth.pool;
  const academic=mode!=='local';
  assertLocalPaymentScope(scope,pool);
  if(academic!==(scope.kind==='academic-simulator')) throw new HttpError('FORBIDDEN');
  function provider(channel:'QR'|'POINT'){
    const resource:ExternalResource={channel,environment:'test',accountId:'1001',applicationId:'1002',
      resourceId:channel==='QR'?'DEMO_CAJA':'DEMO_TERMINAL'};
    return new DemoOrders(pool,scope,resource);
  }
  const providers={QR:provider('QR'),POINT:provider('POINT')};
  const core=new ExternalPaymentService(pool,scope), commands=new PaymentCommands(pool,scope), polling=new PaymentPolling(pool,scope);
  const router=Router();
  if(!academic) router.get('/demo/environment',(_req,res)=>res.json({environment:'DEMOSTRACION_SINTETICA'}));
  router.post('/sales/:id/demo/:action',requireSession(auth),async(req,res)=>{
    const actor=res.locals.principal;
    if(actor.channel!=='WEB') throw new HttpError('FORBIDDEN');
    if(!req.is('application/json') || Object.keys(req.query).length) throw new HttpError('INVALID_INPUT');
    const id=String(req.params.id),action=String(req.params.action);
    const sale=await fiscal.readSale(actor,id);
    authorize(actor,action==='recover'||action==='resume'?'sales.recover':'sales.collect',sale.responsible.id);
    if(action==='start'){
      if(academic && !sale.payment){
        const amount=BigInt(sale.total.replace('.',''));
        if(mode!=='simulated' || amount<=0n || amount>50000000n) throw new HttpError('PAYMENT_CONFLICT');
        const full=await pool.query(`SELECT FROM rehearsal.daily WHERE
          business_day=(clock_timestamp() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date AND used>=100`);
        if(full.rowCount) throw new HttpError('PAYMENT_CONFLICT');
      }
      const {revisionId,accepted,channel,instrument}=saleFields(req.body,['revisionId','accepted','channel','instrument']);
      if(channel!=='QR' && channel!=='POINT') throw new HttpError('INVALID_INPUT');
      const target=providers[channel];
      const order=await core.prepare(actor,id,{revisionId,accepted,instrument},target.resource);
      await commands.execute(order,'CREATE',target,actor);
    }else {
      saleFields(req.body,[]);
      const channel=sale.payment?.channel;
      if(channel!=='QR' && channel!=='POINT') throw new HttpError('PAYMENT_CONFLICT');
      const target=providers[channel];
      const row=(await pool.query(`SELECT o.id,o.external_id FROM sgci.external_orders o WHERE o.payment_id=$1
        AND o.channel=$2 AND o.resource_id=$3`,[sale.payment!.id,channel,target.resource.resourceId])).rows[0];
      if(!row) throw new HttpError('PAYMENT_CONFLICT');
      if(action==='approve'){
        const accepted=await pool.query(`UPDATE rehearsal.orders r SET approved=true FROM sgci.external_orders o
          JOIN sgci.external_occupancy x ON x.order_id=o.id JOIN sgci.payments p ON p.id=o.payment_id
          WHERE o.id=$1 AND NOT r.approved AND o.external_id=r.id AND r.reference=o.external_reference AND p.state='PENDIENTE'
            AND clock_timestamp()<r.created_at+interval '15 minutes'`,[row.id]);
        if(!accepted.rowCount) throw new HttpError('PAYMENT_CONFLICT');
      }else if(action==='dispatch' || action==='replay'){
        await commands.execute(row.id,action==='dispatch'?'CREATE':'REPLAY',target,actor);
      }else if(action==='recover') await polling.recover(actor,row.id,target);
      else if(action==='resume') await polling.recover(actor,row.id,target,true);
      else throw new HttpError('NOT_FOUND');
    }
    res.json({sale:await fiscal.readSale(actor,id)});
  });
  return {router,tick:async()=>{
    // The cashier's approval survives a missed final poll or a restart. Only a spent
    // cycle may resume. The usual QUERY still verifies the order and consumes budget.
    if(academic) await pool.query(`UPDATE sgci.external_poll_schedule s
      SET state='READY',reason=NULL,attempts=0,cycle_started_at=$1,next_at=$1,
          deadline=$1::timestamptz+interval '30 seconds'
      FROM sgci.external_occupancy x
      JOIN sgci.external_orders o ON o.id=x.order_id
      JOIN rehearsal.orders r ON r.id=o.external_id AND r.reference=o.external_reference
      JOIN sgci.payments p ON p.id=o.payment_id
      JOIN sgci.external_adapter_state a ON a.order_id=o.id
      JOIN sgci.external_poll_accounts b ON b.account_id=o.account_id AND b.environment=o.environment
      WHERE s.order_id=o.id AND r.approved AND p.state='PENDIENTE' AND NOT b.blocked
        AND s.state='SUSPENDED' AND s.reason='BUDGET' AND s.total_attempts<18
        AND s.cycle_started_at<=$1::timestamptz-interval '60 seconds'
        AND (a.lease_until IS NULL OR a.lease_until<=$1)
        AND NOT EXISTS(SELECT FROM sgci.external_reconciliation WHERE order_id=o.id)`,[new Date()]);
    const results=[];
    for(const target of Object.values(providers)) results.push(...await polling.tick(async()=>target,1,target.resource));
    return results;
  }};
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectOrder,inspectRefund,inspectIncidentOrder,OrderContractError } from '../src/payments/orders-contract.ts';
import { operation,response } from './fixtures/orders.ts';

for (const channel of ['POINT','QR'] as const) {
  const o={...operation(channel),instrument:channel==='POINT'?'CREDITO' as const:null,externalId:'ORDlocal'};
  const body=()=>{
    const b=response(o),p=b.transactions.payments[0];
    b.status=b.status_detail=p.status=p.status_detail='refunded';
    b.total_paid_amount=p.paid_amount=p.refunded_amount='100.00';
    p.payment_method=channel==='QR'?{type:'account_money',id:'account_money'}:{type:'credit_card',id:'visa',installments:1};
    b.transactions.refunds=[{id:'REFUNDlocal',transaction_id:'PAYlocal',status:'processed',amount:'100.00'}];
    return b;
  };
  test(`${channel}: total refund proof shares all identity checks without changing the original observation`,()=>{
    const b=body(),before=structuredClone(b);
    assert.deepEqual(inspectRefund(o,b,'PAYlocal'),{refundState:'PROCESSED',createdAt:Date.parse(b.created_date),paymentId:'PAYlocal',refundId:'REFUNDlocal',amount:'100.00',currency:'ARS'});
    assert.equal((inspectIncidentOrder(o,b,'PAYlocal') as {refundState:string}).refundState,'PROCESSED');
    assert.deepEqual(b,before); assert.throws(()=>inspectOrder(o,b),OrderContractError);
  });
  const mutations:Record<string,(b:ReturnType<typeof body>)=>void>={
    'wrong order':b=>{b.id='ORDother';},'wrong account':b=>{b.user_id=789;},'wrong application':b=>{b.integration_data.application_id=789;},
    'live':b=>{b.live_mode=true;},'wrong reference':b=>{b.external_reference='other';},'wrong currency':b=>{b.currency='USD';},
    'wrong resource':b=>{if(channel==='QR')b.config.qr.external_pos_id='other';else b.config.point.terminal_id='other';},
    'wrong payment':b=>{b.transactions.payments[0].id='PAYother';},'wrong refund transaction':b=>{b.transactions.refunds[0].transaction_id='PAYother';},
    'partial refund':b=>{b.transactions.refunds[0].amount='99.00';},'ambiguous amount':b=>{b.transactions.payments[0].refunded_amount=null;},
    'processing only':b=>{b.transactions.refunds[0].status='processing';},'no receipt':b=>{b.transactions.refunds=[];},
    'duplicate receipts':b=>{b.transactions.refunds.push({...b.transactions.refunds[0]});},'approval only':b=>{b.status='processed';},
    'invalid detail':b=>{b.transactions.payments[0].status_detail=null;},'discount':b=>{b.discount_amount='1.00';},
    'promotion':b=>{b.transactions.payments[0].promotions=[{}];},'wrong paid amount':b=>{b.total_paid_amount='101.00';},
  };
  for(const [name,mutate] of Object.entries(mutations)) test(`${channel}: refund rejects ${name}`,()=>{
    const b=body();mutate(b);assert.throws(()=>inspectRefund(o,b,'PAYlocal'),OrderContractError);
  });
}
test('Point credit refund preserves Visa and the effective single installment restriction',()=>{
  const o={...operation('POINT'),instrument:'CREDITO' as const,externalId:'ORDlocal'},b=response(o),p=b.transactions.payments[0];
  b.status=b.status_detail=p.status=p.status_detail='refunded';b.total_paid_amount=p.paid_amount=p.refunded_amount='100.00';
  p.payment_method={type:'credit_card',id:'visa',installments:1};
  b.transactions.refunds=[{id:'REFUNDlocal',transaction_id:'PAYlocal',status:'processed',amount:'100.00'}];
  assert.equal(inspectRefund(o,b,'PAYlocal').amount,'100.00');
  assert.throws(()=>inspectRefund({...o,instrument:'DEBITO'},b,'PAYlocal'),OrderContractError);
  for(const value of [undefined,null,2,'01','1.0']){p.payment_method.installments=value;assert.throws(()=>inspectRefund(o,b,'PAYlocal'),OrderContractError);}
});

const pendingQr=()=>{
  const o={...operation('QR'),externalId:'ORDlocal'},b=response(o),p=b.transactions.payments[0];
  b.status=b.status_detail=p.status=p.status_detail='processed';b.status_detail=p.status_detail='accredited';
  b.total_paid_amount=p.paid_amount='100.00';p.payment_method={type:'account_money',id:'account_money'};
  b.transactions.refunds=[{id:'REFUNDlocal',transaction_id:'PAYlocal',status:'processing',amount:'100.00'}];
  return {o,b,p};
};
test('QR observed processing is correlated pending, including STATUS review, not resolutive evidence',()=>{
  const {o,b}=pendingQr(),before=structuredClone(b);
  assert.equal(inspectRefund(o,b,'PAYlocal').refundState,'PENDING');
  assert.equal((inspectIncidentOrder(o,b,'PAYlocal') as {refundState:string}).refundState,'PENDING');
  assert.deepEqual(b,before);assert.throws(()=>inspectOrder(o,b,'PAYlocal'),OrderContractError);
});
const invalidPending:Record<string,(f:ReturnType<typeof pendingQr>)=>void>={
  'wrong account':({b})=>{b.user_id=789;},'wrong app':({b})=>{b.integration_data.application_id=789;},
  'wrong resource':({b})=>{b.config.qr.external_pos_id='other';},'wrong reference':({b})=>{b.external_reference='other';},
  'live mode':({b})=>{b.live_mode=true;},'wrong currency':({b})=>{b.currency='USD';},
  'wrong transaction':({b})=>{b.transactions.refunds[0].transaction_id='other';},'partial amount':({b})=>{b.transactions.refunds[0].amount='99.00';},
  'ambiguous paid':({p})=>{p.paid_amount=null;},'ambiguous refund':({p})=>{p.refunded_amount=null;},
  'premature refunded amount':({p})=>{p.refunded_amount='100.00';},'premature total':({b})=>{b.total_refunded_amount='100.00';},
  'unknown state':({b})=>{b.transactions.refunds[0].status='unknown';},'unknown detail':({p})=>{p.status_detail='other';},
  'incoherent processed receipt':({b})=>{b.transactions.refunds[0].status='processed';},'incoherent order':({b})=>{b.status='refunded';},
  'duplicate refunds':({b})=>{b.transactions.refunds.push({...b.transactions.refunds[0]});},'no refund id':({b})=>{delete b.transactions.refunds[0].id;},
};
for(const [name,mutate] of Object.entries(invalidPending))test(`QR pending rejects ${name} in REFUND and STATUS`,()=>{
  const f=pendingQr();mutate(f);assert.throws(()=>inspectRefund(f.o,f.b,'PAYlocal'),OrderContractError);
  assert.throws(()=>inspectIncidentOrder(f.o,f.b,'PAYlocal'),OrderContractError);
});
test('QR processing transition is not extrapolated to Point credit',()=>{
  const o={...operation('POINT'),instrument:'CREDITO' as const,externalId:'ORDlocal'},b=response(o),p=b.transactions.payments[0];
  b.status=p.status='processed';b.status_detail=p.status_detail='accredited';b.total_paid_amount=p.paid_amount='100.00';
  p.payment_method={type:'credit_card',id:'visa',installments:1};b.transactions.refunds=[{id:'REFUNDlocal',transaction_id:'PAYlocal',status:'processing',amount:'100.00'}];
  assert.throws(()=>inspectRefund(o,b,'PAYlocal'),OrderContractError);assert.throws(()=>inspectIncidentOrder(o,b,'PAYlocal'),OrderContractError);
});

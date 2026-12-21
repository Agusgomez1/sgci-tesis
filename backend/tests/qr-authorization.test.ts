import assert from 'node:assert/strict';
import test from 'node:test';
import { checkQrAuthorization, assertBoundQrRequest } from '../src/payments/qr-sandbox.ts';

const now = Date.UTC(2026,10,28,15);
const grant = { accountId:'123', applicationId:'456', resourceId:'BOX_1', maxTotalAmount:'300.00', maxOrders:3,
  campaignId:'133fa209-1896-412c-a3b0-d181e83176f1', authorizedFrom:new Date(now).toISOString(),
  authorizedUntil:new Date(now + 3600000).toISOString() };
test('QR authority is bounded by campaign, count, amount, resource and an absolute window', () => {
  checkQrAuthorization(grant,now);
  for (const patch of [{campaignId:'*'},{maxTotalAmount:'0.00'},{maxOrders:0},{maxOrders:1.5},{amount:'100.00'},{resourceId:''},{accountId:'abc'},
    {authorizedUntil:new Date(now+3600001).toISOString()},{authorizedFrom:'invalid'}]) {
    assert.throws(() => checkQrAuthorization({...grant,...patch},now));
  }
  assert.throws(() => checkQrAuthorization(grant,now - 1));
  assert.throws(() => checkQrAuthorization(grant,now + 3600000));
});

test('QR HTTPS accepts only the bytes, key and verb of the durable grant-bound command', () => {
  const signal = AbortSignal.timeout(5000);
  const body = JSON.stringify({type:'qr',external_reference:'sale-one',total_amount:'91.25',config:{qr:{mode:'hybrid',external_pos_id:'BOX_1'}}});
  const intent = {reference:'sale-one',amount:'91.25',kind:'CREATE',external_id:null,creation_body:body,create_key:'same-key',cancel_key:'cancel-key',query_budget:null};
  const create = {method:'POST' as const,path:'/v1/orders',body,key:'same-key',signal};
  assertBoundQrRequest(grant,create,intent);
  assert.throws(()=>assertBoundQrRequest(grant,create,{...intent,reference:'other-sale'}));
  assert.throws(()=>assertBoundQrRequest(grant,create,{...intent,amount:'90.25'}));
  assert.throws(()=>assertBoundQrRequest(grant,create,undefined));
  assert.throws(()=>assertBoundQrRequest(grant,{...create,key:'new-key'},intent));
  assert.throws(()=>assertBoundQrRequest(grant,{...create,body:body+' '},intent));
  assert.throws(()=>assertBoundQrRequest({...grant,resourceId:'OTHER'},create,intent));
  assert.throws(()=>assertBoundQrRequest(grant,create,{...intent,kind:'REPLAY'}));
  assertBoundQrRequest({...grant,allowReplay:true},create,{...intent,kind:'REPLAY'});
  const query={method:'GET' as const,path:'/v1/orders/ORD123',signal};
  const read={...intent,external_id:'ORD123',kind:'QUERY',query_budget:'ACTIVE'};
  assertBoundQrRequest(grant,query,read);
  assert.throws(()=>assertBoundQrRequest(grant,{...query,path:'/v1/orders/ORDother'},read));
  assert.throws(()=>assertBoundQrRequest(grant,query,{...read,query_budget:'EXTRAORDINARY'}));
  const cancel={method:'POST' as const,path:query.path+'/cancel',key:'cancel-key',signal};
  assert.throws(()=>assertBoundQrRequest(grant,cancel,{...read,kind:'CANCEL'}));
  assertBoundQrRequest({...grant,allowCancellation:true},cancel,{...read,kind:'CANCEL'});
  assert.throws(()=>assertBoundQrRequest({...grant,allowCancellation:true},{...cancel,path:query.path+'/refund'},{...read,kind:'CANCEL'}));
});

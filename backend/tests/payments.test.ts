import assert from 'node:assert/strict';
import test from 'node:test';
import { externalStatusLabel, paymentLabel, validPaymentMetadata, validRefundEvidence } from '../src/shared/payments.ts';

test('metadatos compatibles con efectivo histórico; QR y Point requieren origen, instrumento y evidencia coherentes', () => {
  assert.equal(validPaymentMetadata({method:'EFECTIVO'}),true);
  assert.equal(validPaymentMetadata({method:'EFECTIVO',provider:null,channel:null,instrument:null,external:null}),true);
  const at='2026-11-24T12:00:00.000Z';
  for (const [method,channel,instrument,label] of [['MERCADO_PAGO','QR',null,'Mercado Pago · QR'],['POS','POINT','DEBITO','Mercado Pago · Point · Débito'],['POS','POINT','CREDITO','Mercado Pago · Point · Crédito']] as const) {
    const payment={method,provider:'MERCADO_PAGO',channel,instrument,state:'APROBADO',external:{status:'APPROVED',lastCheckedAt:at,resourceOccupied:false,requiresAdministrator:false,incident:null}};
    assert.equal(validPaymentMetadata(payment),true); assert.equal(paymentLabel({method,instrument}),label);
    for (const change of [{provider:'POSNET'},{channel:'CARD'},{external:null},{instrument:channel === 'QR' ? 'DEBITO' : null},
      {state:'PENDIENTE'},{external:{...payment.external,lastCheckedAt:null}},{external:{...payment.external,incident:'LATE_APPROVAL'}}]) {
      assert.equal(validPaymentMetadata({...payment,...change}),false);
    }
  }
  const pending={method:'POS',provider:'MERCADO_PAGO',channel:'POINT',instrument:'DEBITO',state:'PENDIENTE',
    external:{status:'UNCERTAIN',lastCheckedAt:null,resourceOccupied:true,requiresAdministrator:false,incident:null}};
  assert.equal(validPaymentMetadata(pending),true); assert.match(externalStatusLabel('UNCERTAIN'),/incierto/);
  const review = {...pending, external:{...pending.external,status:'REVIEW',lastCheckedAt:at,requiresAdministrator:true}};
  assert.equal(validPaymentMetadata(review),true);
  assert.equal(validPaymentMetadata({...review,method:'MERCADO_PAGO',channel:'QR',instrument:null}),false);
  for(const monitoring of ['READY','SUSPENDED','FINISHED',null,undefined]) assert.equal(validPaymentMetadata({...pending,external:{...pending.external,monitoring}}),true);
  for(const monitoring of ['arbitrary',{},[],false,1]) assert.equal(validPaymentMetadata({...pending,external:{...pending.external,monitoring}}),false);
  assert.equal(validPaymentMetadata({...pending,external:{...pending.external,status:'PREPARED',lastCheckedAt:at}}),false);
  assert.equal(validPaymentMetadata({...pending,state:'CANCELADO',external:{...pending.external,status:'CANCELLED',lastCheckedAt:at,requiresAdministrator:true,incident:'LATE_APPROVAL'}}),true);
});
test('devolución externa exige constancia o justificación exclusiva; efectivo conserva declaración histórica', () => {
  assert.equal(validRefundEvidence('EFECTIVO',null,null),true);
  for (const method of ['MERCADO_PAGO','POS'] as const) {
    assert.equal(validRefundEvidence(method,'constancia',null),true);
    assert.equal(validRefundEvidence(method,null,'Ausencia justificada'),true);
    for (const [reference,missing] of [[null,null],['',''],['constancia','justificación']]) assert.equal(validRefundEvidence(method,reference,missing),false);
  }
});

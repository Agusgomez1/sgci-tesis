// Response of the in-process substitute. It has no provider client or credentials.
import type {ExternalResource} from '../sales/external.ts';
export function simulatedOrder(body:string,id:string,created:Date,status:'created'|'processed'|'canceled'|'expired',resource:ExternalResource) {
  const request=JSON.parse(body);
  const qr=resource.channel==='QR';
  const amount=request.transactions.payments[0].amount;
  const debit=request.config.payment_method?.default_type==='debit_card';
  const method=qr?{type:'account_money',id:'account_money'}:debit?{type:'debit_card',id:'debvisa'}:{type:'credit_card',id:'visa',installments:1};
  const payment={id:'PAY'+request.external_reference,amount,status,
    status_detail:status==='created'?(qr?'ready_to_process':'created'):status==='processed'?'accredited':status==='expired'?'expired':'canceled_by_api',
    ...(status==='processed'&&{paid_amount:amount,payment_method:method})};
  return {...request,id,user_id:resource.accountId,integration_data:{application_id:resource.applicationId},
    country_code:'ARG',currency:'ARS',live_mode:false,created_date:created.toISOString(),status,status_detail:status,
    transactions:{payments:[payment]},...(qr&&{type_response:{qr_data:'000201SGCI-SIMULACION-LOCAL-'+request.external_reference}})};
}

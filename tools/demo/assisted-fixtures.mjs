import {randomUUID} from 'node:crypto';
export async function seedAssisted(pool) {
 const {rows:users}=await pool.query('SELECT id,role FROM sgci.users');
 const admin=users.find(u=>u.role==='ADMINISTRADOR').id, cashier=users.find(u=>u.role==='CAJERO').id;
 const product=(await pool.query("SELECT id FROM sgci.products WHERE code='F-121'")).rows[0].id;
 await pool.query("SELECT sgci.assisted_set_issuer($1,'Emisor de ensayo','00000000000')",[admin]);
 const sales=[];
 for (const [i,actor] of [cashier,admin,cashier].entries()) {
   const sale=await confirmTestSale(pool,actor,product,i+1);
   sales.push({...sale,amount:((i+1)*121).toFixed(2)});
 }
 return {sales,admin,cashier,product};
}

export async function confirmTestSale(pool,actor,product,quantity) {
   const id=randomUUID();
   const revision=(await pool.query('SELECT sgci.prepare_sale($1,$2,NULL,$3) AS id',[actor,id,JSON.stringify([{productId:product,quantity}])])).rows[0].id;
   await pool.query('SELECT sgci.start_cash_payment($1,$2,$3)',[actor,id,revision]);
   const payment=(await pool.query('SELECT id FROM sgci.payments WHERE sale_id=$1',[id])).rows[0].id;
   await pool.query('SELECT sgci.receive_cash_payment($1,$2,$3,true)',[actor,id,payment]);
   await pool.query('SELECT sgci.consolidate_cash_sale($1,$2)',[actor,id]);
   return {id,revision,payment,actor};
}

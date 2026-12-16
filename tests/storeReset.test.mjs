import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
const sql=name=>readFile(new URL(`../supabase/migrations/${name}`,import.meta.url),'utf8');
const claims=id=>({sub:id,email:id+'@test.invalid',email_verified:true,iss:'https://securetoken.google.com/comercio-em-crescimento',aud:'comercio-em-crescimento'});
let db;
async function user(id){await db.exec('reset role');await db.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify(claims(id))]);await db.exec('set role authenticated');}
async function rpc(name,args){const placeholders=args.map((_,i)=>'$'+(i+1)).join(',');return (await db.query(`select public.${name}(${placeholders}) as value`,args)).rows[0].value;}
const paths={store_settings:'settings',cash_closures:'cashClosures',team_invitations:'teamInvitations',user_stores:'userStores'};
const op=(table,id,data,path)=>({table:'eu_'+table,path:path||paths[table]||table,id,data,action:'set'});
const apply=ops=>rpc('eu_apply_changes',[JSON.stringify(ops),'[]',crypto.randomUUID()]);
const count=async(table,owner)=>{await db.exec('reset role');const rows=(await db.query(`select count(*)::int n from public.${table} where owner_id=$1`,[owner])).rows[0].n;return rows;};
const row=async(table,id)=>{await db.exec('reset role');return (await db.query(`select data from public.${table} where id=$1`,[id])).rows[0]?.data;};
const approve=async(owner,targets)=>{await user(owner);const result=await rpc('eu_approve_deletion',[owner,'5739',JSON.stringify(targets)]);assert.equal(result.ok,true);return result.token;};

async function seedStore(owner){
 await user(owner);
 const lot={id:'lot-'+owner,kind:'purchase',quantity:4,unitCost:3,createdAt:1};
 await apply([
  op('store_settings',owner,{ownerId:owner,storeName:'Loja '+owner,dailyGoal:100,currency:'BRL',languageMode:'basic'}),
  op('products','p-'+owner,{ownerId:owner,name:'Refrigerante',type:'comum',stock:4,unitCost:3,basePrice:5,unitsPerPackage:6,fifoLots:[lot],dailyAverageSales:2,safetyStock:2,pendingPriceReview:{id:'r',oldCost:2,newCost:3,changePercent:50,prices:[],createdAt:1}}),
  op('products','c-'+owner,{ownerId:owner,name:'Cigarro',type:'cigarro',stockUnit:'carteira',stock:2.5,unitCost:10,priceCart:20,priceHalfCart:11,unitsPerPackage:10}),
  op('customers','cust-'+owner,{ownerId:owner,name:'Cliente',totalDebt:42,previousDebt:12,lastMovementAt:5,debtImports:[{id:'i',createdAt:1,description:'caderno',amount:12,lines:[],readTotal:12,summedTotal:12}]}),
  op('sales','s-'+owner,{ownerId:owner,total:10,type:'cash',createdAt:1}),
  op('sale_items','si-'+owner,{ownerId:owner,productId:'p-'+owner,quantity:2,price:5,createdAt:1},'sales/s-'+owner+'/saleItems'),
  op('payments','pay-'+owner,{ownerId:owner,customerId:'cust-'+owner,amount:3,createdAt:1}),
  op('purchases','pur-'+owner,{ownerId:owner,productId:'p-'+owner,quantity:4,totalCost:12,createdAt:1}),
  op('cash_closures','cc-'+owner,{ownerId:owner,closedAt:1}),
  op('movements','m-'+owner,{ownerId:owner,type:'sale',description:'Venda',timestamp:1,createdAt:1,employeeId:'e',employeeName:'E'}),
  op('employees','emp-'+owner,{ownerId:owner,name:'Ajudante',email:'helper-'+owner+'@test.invalid',role:'Operador de Caixa',isActive:true}),
 ]);
 await db.exec('reset role');
 await db.query("insert into public.eu_shifts values($1,$2,$3,'Ajudante',1,2,'ended')",['closed-'+owner,owner,'emp-'+owner]);
 await db.query("insert into public.eu_shifts values($1,$2,$3,'Ajudante',3,null,'open')",['open-'+owner,owner,'emp-'+owner]);
 await db.query("insert into public.eu_movements(collection_path,id,data) values('movements',$1,$2)",['shift_start_open-'+owner,JSON.stringify({ownerId:owner,type:'shift_start',description:'Entrada no turno',timestamp:3,createdAt:3,employeeId:'emp-'+owner,employeeName:'Ajudante'})]);
 await user(owner);await rpc('eu_set_owner_pin',[owner,'5739','']);
}

before(async()=>{
 db=new PGlite();
 await db.exec(`create role authenticated;create role anon;create schema auth;create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;grant usage on schema public,auth to authenticated,anon;grant execute on function auth.jwt() to authenticated,anon;`);
 for(const name of ['20261014_cloud_source_of_truth.sql','20261017_team_permissions_shifts.sql','20261021_owner_product_merges.sql','20261023_fifo_costs.sql','20261216_store_reset.sql','20261216_store_reset.sql'])await db.exec(await sql(name));
 for(const owner of ['owner','zero','other'])await seedStore(owner);
});
after(async()=>await db?.close());

test('reset needs the owner PIN for this exact action, and the approval works once',async()=>{
 await user('owner');
 await assert.rejects(rpc('eu_reset_store_data',[null,'zero','zero']),/Owner PIN required/);
 const productToken=await approve('owner',[{table:'eu_products',id:'p-owner'}]);
 await assert.rejects(rpc('eu_reset_store_data',[productToken,'zero','zero']),/Owner PIN required/);
 const clearAllToken=await approve('owner',[{table:'*',id:'*'}]);
 await assert.rejects(rpc('eu_reset_store_data',[clearAllToken,'zero','zero']),/Owner PIN required/);
 const resetToken=await approve('owner',[{table:'*',id:'reset'}]);
 await assert.rejects(rpc('eu_reset_store_data',[resetToken,'tudo','zero']),/Invalid reset options/);
 await assert.rejects(rpc('eu_clear_account_data',[resetToken]),/Owner PIN required/);
 await assert.rejects(db.query("delete from eu_products where id='p-owner'"),/Owner PIN required/);
 assert.equal(await count('eu_sales','owner'),1);
});

test('staff and managers cannot reset the store, even with an approval of their own',async()=>{
 await user('owner');await apply([op('team_invitations','invite-manager',{ownerId:'owner',email:'manager@test.invalid',name:'Gerente',role:'Gerente de Loja',status:'pending'}),
  op('employees','manager-record',{ownerId:'owner',name:'Gerente',email:'manager@test.invalid',role:'Gerente de Loja',isActive:true})]);
 await user('manager');await rpc('eu_accept_invitation',['invite-manager']);
 const token=(await rpc('eu_approve_deletion',['owner','5739',JSON.stringify([{table:'*',id:'reset'}])])).token;
 await assert.rejects(rpc('eu_reset_store_data',[token,'zero','zero']),/Owner required/);
 await db.exec('reset role');await assert.rejects(db.query("select public.eu_reset_store_data('x')"),/Owner required/);
 assert.equal(await count('eu_sales','owner'),1);
});

test('default reset clears history, zeroes stock and debts, keeps the store, team and open shifts',async()=>{
 const token=await approve('zero',[{table:'*',id:'reset'}]);
 const result=await rpc('eu_reset_store_data',[token,'zero','zero']);
 assert.equal(result.sales,1);assert.equal(result.saleItems,1);assert.equal(result.purchases,1);assert.equal(result.products,2);assert.equal(result.customers,1);
 for(const table of ['eu_sales','eu_sale_items','eu_payments','eu_purchases','eu_cash_closures'])assert.equal(await count(table,'zero'),0,table);
 const product=await row('eu_products','p-zero'),cigarette=await row('eu_products','c-zero');
 assert.equal(product.stock,0);assert.deepEqual(product.fifoLots,[]);assert.equal(product.initialStock,0);assert.equal(product.pendingPriceReview,null);
 assert.match(product.initialStockDate,/^\d{4}-\d{2}-\d{2}$/);assert.equal(product.basePrice,5);assert.equal(product.dailyAverageSales,2);assert.equal(product.safetyStock,2);
 assert.equal(cigarette.stock,0);assert.equal(cigarette.priceCart,20);
 const customer=await row('eu_customers','cust-zero');
 assert.equal(customer.name,'Cliente');assert.equal(customer.totalDebt,0);assert.equal(customer.previousDebt,0);assert.equal(customer.debtImports,undefined);assert.equal(customer.lastMovementAt,undefined);
 const settings=await row('eu_store_settings','zero');assert.equal(settings.storeName,'Loja zero');assert.equal(settings.languageMode,'basic');
 assert.ok(await row('eu_employees','emp-zero'));
 await db.exec('reset role');
 assert.deepEqual((await db.query("select id from eu_shifts where owner_id='zero' order by id")).rows.map(r=>r.id),['open-zero']);
 const movements=(await db.query("select id,data from eu_movements where owner_id='zero' order by id")).rows;
 assert.deepEqual(movements.map(m=>m.id.replace(/\d+$/,'#')),['shift_start_open-zero','store_reset_#']);
 assert.equal(movements[1].data.description,'Dados do comércio reiniciados');
 assert.equal((await db.query("select count(*)::int n from eu_delete_approvals where owner_id='zero'")).rows[0].n,0);
 await user('zero');await assert.rejects(rpc('eu_reset_store_data',[token,'zero','zero']),/Owner PIN required/);
 assert.equal(await count('eu_sales','other'),1);assert.equal((await row('eu_products','p-other')).stock,4);assert.equal((await row('eu_customers','cust-other')).totalDebt,42);
});

test('owner can keep the current stock as the new starting stock',async()=>{
 await user('other');await apply([op('products','p-other',{ownerId:'other',name:'Refrigerante',type:'comum',stock:4,unitCost:3,basePrice:5,unitsPerPackage:6,fifoLots:[{id:'lot-other',kind:'purchase',quantity:4,unitCost:3,createdAt:1}],initialStock:9,initialStockDate:'2026-01-01'})]);
 const token=await approve('other',[{table:'*',id:'reset'}]);
 await rpc('eu_reset_store_data',[token,'keep','zero']);
 const product=await row('eu_products','p-other');
 assert.equal(product.stock,4);assert.equal(product.initialStock,4);assert.notEqual(product.initialStockDate,'2026-01-01');assert.equal(product.fifoLots.length,1);
 assert.equal(await count('eu_sales','other'),0);assert.equal((await row('eu_customers','cust-other')).totalDebt,0);
});

test('owner can also erase all products and customers, keeping only the store and team',async()=>{
 const token=await approve('owner',[{table:'*',id:'reset'}]);
 const result=await rpc('eu_reset_store_data',[token,'delete','delete']);
 assert.equal(result.products,2);assert.equal(result.customers,1);
 assert.equal(await count('eu_products','owner'),0);assert.equal(await count('eu_customers','owner'),0);assert.equal(await count('eu_sales','owner'),0);
 assert.equal((await row('eu_store_settings','owner')).storeName,'Loja owner');assert.ok(await row('eu_employees','manager-record'));
 await db.exec('reset role');assert.equal((await db.query("select count(*)::int n from eu_user_stores where owner_id='owner'")).rows[0].n,1);
});

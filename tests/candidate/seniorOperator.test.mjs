import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
const read=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
const source=read('supabase/functions/erp-api/index.ts').replace(/^import .*\n/gm,'')
  .replace(/const supabaseUrl =[^\n]*\nconst db = createClient\([\s\S]*?\n\}\)/,'').replace('export default {','const exported = {');
const js=stripTypeScriptTypes(source);
const actor='11111111-1111-4111-8111-111111111111',customer='22222222-2222-4222-8222-222222222222',request='33333333-3333-4333-8333-333333333333',product='44444444-4444-4444-8444-444444444444';
const proposal={requestId:request,customerId:customer,amount:15000,discountAmount:'۵۰۰',paymentMethod:'CARD',note:'رسید'};
function setup(role,{tables={},results={},inactive=false}={}){
  const calls=[];
  function from(table){
    const auth=table==='users';
    if(!auth)calls.push({table});
    let rows=auth?[{id:actor,username:'test',full_name:'Test',role,is_active:!inactive}]:[...(tables[table]||[])];
    const q={
      select(fields){calls.at(-1)&&!auth&&(calls.at(-1).fields=fields);return this},
      eq(k,v){rows=rows.filter(x=>x[k]===v);return this},
      gt(k,v){rows=rows.filter(x=>x[k]>v);return this},
      is(k,v){rows=rows.filter(x=>x[k]===v);return this},
      neq(k,v){rows=rows.filter(x=>x[k]!==v);return this},
      order(){return this},limit(n){rows=rows.slice(0,n);return this},
      maybeSingle(){return Promise.resolve({data:rows[0]||null,error:null})},
      range(a,b){return Promise.resolve({data:rows.slice(a,b+1),error:null})},
      then(ok,bad){return Promise.resolve({data:rows,error:null}).then(ok,bad)}
    };return q
  }
  const db={from,rpc:async(name,args)=>{calls.push({name,args});return {data:results[name]??{id:request,status:'PENDING'},error:null}}};
  const scope=vm.createContext({db,Response,Request,URL,console:{error(){}},Intl,Date,Map,Set,Math,Number,
    jwt:{verify:()=>({id:actor,role:'MANAGER'})},Deno:{env:{get:()=> '012345678901234567890123456789'}}});
  vm.runInContext(js+'\nthis.api=exported;',scope);
  return {calls,send:(method,path,body)=>scope.api.fetch(new Request('https://example.test/functions/v1/erp-api'+path,{method,headers:{authorization:'Bearer mocked','content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})}))}
}
test('only senior operator submits a pending collection; auth uses live DB role, not manager token claim',async()=>{
  for(const role of ['OPERATOR','MANAGER']){
    const e=setup(role);assert.equal((await e.send('POST','/collections/submit',proposal)).status,403);assert.deepEqual(e.calls,[]);
  }
  const e=setup('SENIOR_OPERATOR',{results:{boostan_submit_collection:{id:request,status:'PENDING',balance:9876}}});
  const r=await e.send('POST','/collections/submit',proposal);
  assert.equal(r.status,201);assert.deepEqual(await r.json(),{id:request,status:'PENDING'});
  assert.equal(e.calls.length,1);assert.equal(e.calls[0].name,'boostan_submit_collection');
  assert.equal(e.calls[0].args.p_actor,actor);assert.equal(e.calls[0].args.p_discount,500);assert.equal(e.calls[0].args.p_amount,15000);
});
test('invalid amount, method, ID or note rejected without DB writes',async()=>{
  const e=setup('SENIOR_OPERATOR');
  for(const patch of [{amount:-1},{amount:'1.1'},{amount:'1e4'},{amount:'x'},{amount:null},{amount:0,discountAmount:0},{discountAmount:-1},{amount:Number.MAX_SAFE_INTEGER,discountAmount:1},{paymentMethod:'CREDIT'},{requestId:'not-uuid'},{customerId:'bad'},{note:'x'.repeat(2001)}]){
    assert.equal((await e.send('POST','/collections/submit',{...proposal,...patch})).status,400,JSON.stringify(patch));
  }
  assert.deepEqual(e.calls,[]);
});
test('debtor options and own request history never expose debt or foreign fields',async()=>{
  const e=setup('SENIOR_OPERATOR',{results:{boostan_collection_debtors:[{id:customer,name:'A',phone:'123',balance:10000,discounts_total:22}],boostan_my_collections:[{id:request,customerName:'A',amount:100,discountAmount:0,paymentMethod:'CARD',status:'PENDING',submittedAt:'date',balance:1000,submittedBy:'other'}]}});
  assert.deepEqual(await (await e.send('GET','/collections/debtors')).json(),[{id:customer,name:'A',phone:'123'}]);
  const history=await (await e.send('GET','/collections/mine')).json();assert.equal(history[0].amount,100);assert.equal('balance' in history[0],false);assert.equal('submittedBy' in history[0],false);
});
test('existing customer list exposes only hasDebt and alphabetic order, not debt ranking',async()=>{
  const tables={customers:[{id:'b',name:'B',is_active:true},{id:'a',name:'A',is_active:true}],v_customer_balances:[{customer_id:'b',balance:100000},{customer_id:'a',balance:100}]};
  const e=setup('SENIOR_OPERATOR',{tables});
  const r=await e.send('GET','/customers');assert.equal(r.status,200);
  const data=await r.json();assert.deepEqual(data.map(x=>x.name),['A','B']);assert.ok(data.every(x=>x.hasDebt&&!('balance'in x)));
  const m=setup('MANAGER',{tables});assert.deepEqual((await (await m.send('GET','/customers')).json()).map(x=>x.balance),[100000,100]);
});
test('senior and operator cannot access manager financial routes, inbox or stock writes',async()=>{
  const denied=[
    ['GET','/customers/'+customer+'/statement'],['PATCH','/customers/'+customer+'/sales/'+request+'/manual-mark',{marked:true}],
    ['GET','/payments'],['POST','/payments',proposal],['GET','/messages'],['GET','/messages/unread-count'],['POST','/messages/read',{ids:[request]}],['POST','/messages/acknowledge',{id:request}],
    ['POST','/messages/collections/'+request+'/decision',{decision:'APPROVED'}],['GET','/users'],['PATCH','/users/'+customer+'/role',{role:'MANAGER'}],
    ['POST','/inventory/set-actual',{}],['POST','/inventory/adjustments',{}],['GET','/inventory/stocktake-context?productId='+product],
    ['GET','/inventory/low-stock'],['POST','/materials/set-actual',{}],
    ['GET','/dashboard'],['GET','/current-status'],['GET','/products/analytics'],['GET','/finance/summary'],['GET','/operations-ledger'],['GET','/reports/sales'],['GET','/reconciliation'],['GET','/purchases']
  ];
  for(const role of ['OPERATOR','SENIOR_OPERATOR']){
    const e=setup(role);
    for(const [method,path,body] of denied)assert.equal((await e.send(method,path,body)).status,403,role+' '+method+' '+path);
    assert.deepEqual(e.calls,[]);
  }
});
test('limited stock endpoints are read-only and return no inventory valuation to senior',async()=>{
  const tables={v_inventory_stock:[{product_id:product,code:'P',name:'Basket',unit:'unit',stock:100,price:25,minimum_stock:10}],v_material_stock:[{material_id:product,name:'Material',stock_kg:48,unit_cost:77}],v_shift_runs:[{id:request,product_id:product,product_name:'Basket',operator_name:'Op',start_counter:100,end_counter:null,status:'ACTIVE'}]};
  const ordinary=setup('OPERATOR',{tables});
  for(const [m,p,b] of [['GET','/inventory'],['GET','/materials'],['GET','/inventory/movement/'+product],['GET','/materials/'+product+'/movement'],['POST','/inventory/estimate',{counter:'0000120',defects:1}]])assert.equal((await ordinary.send(m,p,b)).status,403);
  const senior=setup('SENIOR_OPERATOR',{tables});
  let r=await senior.send('GET','/inventory');assert.equal(r.status,200);
  let rows=await r.json();assert.equal(rows[0].stock,100);assert.equal('price'in rows[0],false);assert.equal('stockValue'in rows[0],false);
  r=await senior.send('GET','/materials');assert.equal(r.status,200);rows=await r.json();assert.equal(rows[0].stockKg,48);assert.equal('unitCost'in rows[0],false);
  r=await senior.send('POST','/inventory/estimate',{counter:'0000120',defects:1});assert.equal(r.status,200);assert.equal((await r.json()).estimatedStock,119);
  assert.ok(senior.calls.every(x=>x.table));
  const manager=setup('MANAGER',{tables});assert.equal((await (await manager.send('GET','/inventory')).json())[0].stockValue,2500);
});
test('manager approval forwards only decision and request id; read messages never approves',async()=>{
  const e=setup('MANAGER',{results:{boostan_read_messages:0,boostan_message_count:3}});
  assert.equal((await (await e.send('GET','/messages/unread-count')).json()).unreadCount,3);
  assert.equal((await (await e.send('POST','/messages/read',{ids:[request,request]})).json()).unreadCount,0);
  assert.equal(e.calls[1].name,'boostan_read_messages');assert.equal(e.calls[1].args.p_ids.length,1);
  assert.equal((await e.send('POST','/messages/collections/'+request+'/decision',{decision:'APPROVED',amount:999999,customerId:product,note:'checked'})).status,200);
  assert.equal(e.calls[2].name,'boostan_decide_collection');assert.equal(e.calls[2].args.p_request,request);assert.equal(e.calls[2].args.p_decision,'APPROVED');assert.equal('p_amount'in e.calls[2].args,false);
  assert.equal((await e.send('POST','/messages/collections/'+request+'/decision',{decision:'PENDING'})).status,400);
});
test('inbox keyset pagination and fixed actor, invalid cursors rejected',async()=>{
  const e=setup('MANAGER',{results:{boostan_manager_messages:[]}});
  assert.equal((await e.send('GET','/messages?pending=1&beforeAt=2026-12-19T08%3A30%3A00Z&beforeId='+request)).status,200);
  const a=e.calls[0].args;assert.equal(a.p_actor,actor);assert.equal(a.p_pending,true);assert.equal(a.p_before_id,request);
  assert.equal((await e.send('GET','/messages?beforeAt=bad')).status,400);
});
test('role and active edit manager-only and cannot lock self out',async()=>{
  const e=setup('MANAGER');
  for(const [p,b] of [['/users/'+actor+'/role',{role:'SENIOR_OPERATOR'}],['/users/'+actor+'/active',{isActive:false}],['/users/'+customer+'/role',{role:'ADMIN'}],['/users/'+customer+'/active',{isActive:'false'}]])assert.equal((await e.send('PATCH',p,b)).status,400);
  assert.deepEqual(e.calls,[]);
  assert.equal((await e.send('PATCH','/users/'+customer+'/role',{role:'SENIOR_OPERATOR'})).status,200);
  assert.equal(e.calls[0].name,'boostan_edit_user_access');assert.equal(e.calls[0].args.p_role,'SENIOR_OPERATOR');assert.equal(e.calls[0].args.p_active,null);
});
test('inactive users cannot use new routes even with a nominal manager JWT',async()=>{
  const e=setup('SENIOR_OPERATOR',{inactive:true});
  assert.equal((await e.send('POST','/collections/submit',proposal)).status,401);assert.deepEqual(e.calls,[]);
});
test('both operator roles send original successful operations through atomic note wrappers',async()=>{
  for(const role of ['OPERATOR','SENIOR_OPERATOR']){
    const e=setup(role);
    assert.equal((await e.send('POST','/production/start',{productId:product,counterStart:'0000100',note:'start'})).status,201);
    assert.equal((await e.send('POST','/production/end',{defects:0,cleaningDone:true,note:'end'})).status,201);
    assert.equal((await e.send('POST','/sales',{items:[{productId:product,quantity:1}],note:'sale'})).status,201);
    assert.deepEqual(e.calls.map(x=>x.name),['boostan_start_shift_with_message','boostan_end_shift_with_message','boostan_create_sale_with_message']);
    assert.equal(e.calls[0].args.p_note,'start');assert.equal(e.calls[1].args.p_note,'end');assert.equal(e.calls[2].args.p_payload.note,'sale');
  }
});
test('migration source contracts for role guards, private tables, atomic post and per-manager reads (actual SQL tests separate)',()=>{
  const s=read('supabase/migrations/202612190001_senior_operator_inbox.sql');
  const submit=s.slice(s.indexOf('CREATE OR REPLACE FUNCTION public.boostan_submit_collection'),s.indexOf('CREATE OR REPLACE FUNCTION public.boostan_decide_collection'));
  assert.doesNotMatch(submit,/INSERT INTO public\.(payments|financial_entries|settlement_discounts)|boostan_payment_with_discount\(/i);
  const decide=s.slice(s.indexOf('CREATE OR REPLACE FUNCTION public.boostan_decide_collection'),s.indexOf('CREATE OR REPLACE FUNCTION public.boostan_collection_debtors'));
  assert.match(decide,/FOR UPDATE;/);assert.match(decide,/IF r\.status<>'PENDING'/);assert.match(decide,/boostan_payment_with_discount\(r\.customer_id,r\.amount,r\.discount_amount/);
  assert.match(s,/v_role<>''MANAGER''/);assert.match(s,/v_actor_role<>''MANAGER''/);assert.match(s,/PRIMARY KEY\(manager_id,notification_id\)/);
  assert.match(s,/REVOKE ALL ON public\.operator_collection_requests,public\.manager_notifications,public\.manager_notification_reads FROM PUBLIC,anon,authenticated,service_role/);
  assert.match(s,/duplicateRequest/);assert.match(s,/BEGIN;[\s\S]*COMMIT;/);
});
test('frontend authorization, forms, read-only view and independent message acknowledgement',()=>{
  const app=read('frontend/src/App.jsx'),op=read('frontend/src/pages/OperatorPanel.jsx'),inv=read('frontend/src/pages/Inventory.jsx'),layout=read('frontend/src/components/Layout.jsx'),inbox=read('frontend/src/pages/ManagerMessages.jsx'),form=read('frontend/src/components/SeniorCollectionForm.jsx');
  assert.match(app,/role=\{\['OPERATOR','SENIOR_OPERATOR'\]\}><OperatorPanel/);assert.match(app,/role=\{\['MANAGER','SENIOR_OPERATOR'\]\}><Inventory/);
  assert.match(app,/path="messages" element=\{<ProtectedRoute role="MANAGER"/);assert.match(app,/path="senior-collections" element=\{<ProtectedRoute role="SENIOR_OPERATOR"><SeniorCollections/);assert.doesNotMatch(op,/SeniorCollectionForm|EmployeeRequests|برنامه کاری من/);
  assert.match(inv,/(?:isManager\|\|isSeniorOperator)\)&&<InventoryEstimator/);assert.match(inv,/isManager&&<div className="grid2"><StocktakeForm/);
  assert.match(inv,/canReadMovement&&<div className="grid2"><div className="panel"><h3>گردش سبد/);assert.match(layout,/\{isManager&&<NavLink className="message-link"/);
  assert.doesNotMatch(form,/\.balance|\/customers\/|\/payments/);assert.doesNotMatch(inbox,/api\.post\('\/messages\/read'/);assert.match(inbox,/api\.post\('\/messages\/acknowledge',\{id:x\.id\}\)/);
  assert.match(read('frontend/src/services/api.js'),/protectedCreates=new Set\(\[[^\]]*'\/collections\/submit'/);
});

test('senior inventory movement is strictly read-only and excludes financial fields and free text',async()=>{
 const row={id:request,product_id:product,material_id:product,transaction_type:'PURCHASE',quantity:13,quantity_kg:20,occurred_at:'2026-12-20',unit_cost:73000,note:'sensitive price or customer information',reference_id:customer,reference_type:'PURCHASE',users:{full_name:'Manager'},products:{name:'Basket'}};
 const tables={inventory_transactions:[row],material_transactions:[row]};
 const e=setup('SENIOR_OPERATOR',{tables});
 const productResult=await e.send('GET','/inventory/movement/'+product);
 assert.equal(productResult.status,200);assert.deepEqual(await productResult.json(),[{id:request,productId:product,transactionType:'PURCHASE',quantity:13,occurredAt:'2026-12-20'}]);
 const materialResult=await e.send('GET','/materials/'+product+'/movement');
 assert.equal(materialResult.status,200);assert.deepEqual(await materialResult.json(),[{id:request,materialId:product,transactionType:'PURCHASE',quantityKg:20,occurredAt:'2026-12-20'}]);
 assert.ok(e.calls.every(c=>c.table&&!/unit_cost|note|reference_id|users/.test(c.fields)));
 const manager=setup('MANAGER',{tables});
 assert.equal((await (await manager.send('GET','/materials/'+product+'/movement')).json())[0].unitCost,73000);
 assert.equal((await (await manager.send('GET','/inventory/movement/'+product)).json())[0].note,row.note);
 for(const [m,p,b] of [['POST','/inventory/adjustments',{}],['POST','/inventory/set-actual',{}],['POST','/materials/set-actual',{}]])assert.equal((await e.send(m,p,b)).status,403);
 assert.equal(e.calls.length,2);
});
test('operator menu order, independent protected pages and compact inbox reveal',()=>{
 const app=read('frontend/src/App.jsx'),layout=read('frontend/src/components/Layout.jsx'),op=read('frontend/src/pages/OperatorPanel.jsx'),req=read('frontend/src/pages/OperatorRequests.jsx'),col=read('frontend/src/pages/SeniorCollections.jsx'),inbox=read('frontend/src/pages/ManagerMessages.jsx');
 assert.match(layout,/const operatorItems=\[\['\/operator','پنل عملیات'\],\['\/operator-requests','درخواست‌های من'\],\.\.\.\(isSeniorOperator\?\[\['\/inventory','انبار'\],\['\/senior-collections','وصول مطالبات'\]/);
 assert.match(app,/path="operator-requests" element=\{<ProtectedRoute role=\{\['OPERATOR','SENIOR_OPERATOR'\]\}>/);
 assert.match(app,/path="senior-collections" element=\{<ProtectedRoute role="SENIOR_OPERATOR">/);
 assert.doesNotMatch(op,/برنامه کاری من|EmployeeRequests|SeniorCollectionForm/);
 assert.ok(req.indexOf('<EmployeeRequests/>')<req.indexOf('برنامه کاری من'));
 assert.match(req,/api\.get\('\/workforce\/mine'\)/);assert.match(col,/<SeniorCollectionForm\/>/);
 assert.match(inbox,/useState\(null\);\n  const seq/);assert.match(inbox,/aria-expanded=\{expanded\}/);assert.match(inbox,/setExpandedId\(id=>id===x\.id\?null:x\.id\)/);
 assert.ok(inbox.indexOf('{expanded&&<div')<inbox.indexOf('x.note&&'));
 assert.doesNotMatch(inbox,/api\.post\('\/messages\/read'/);assert.match(inbox,/api\.post\('\/messages\/acknowledge',\{id:x\.id\}\)/);
});

test('explicit acknowledgement uses only the active manager and single valid message ID',async()=>{
  const e=setup('MANAGER',{results:{boostan_acknowledge_message:2}});
  assert.equal((await e.send('POST','/messages/acknowledge',{id:'invalid'})).status,400);
  assert.deepEqual(e.calls,[]);
  const r=await e.send('POST','/messages/acknowledge',{id:request,actor:customer,ids:[product]});
  assert.equal(r.status,200);assert.deepEqual(await r.json(),{unreadCount:2});
  assert.equal(e.calls.length,1);assert.equal(e.calls[0].name,'boostan_acknowledge_message');
  assert.equal(e.calls[0].args.p_actor,actor);assert.equal(e.calls[0].args.p_id,request);
});

test('hourly sales API passes the authenticated manager and exact report range, read-only',async()=>{
 const path='/dashboard/hourly-sales?from=2020-01-01&to=2020-01-31';
 const data=[{sellerId:actor,sellerName:'Example',hour:0,netAmount:100,netQuantity:1,invoiceCount:1}];
 const e=setup('MANAGER',{results:{boostan_dashboard_hourly_sales:data}});
 const result=await e.send('GET',path);
 assert.equal(result.status,200);
 assert.deepEqual(await result.json(),{from:'2020-01-01',to:'2020-01-31',rows:data});
 assert.equal(e.calls.length,1);
 assert.equal(e.calls[0].name,'boostan_dashboard_hourly_sales');
 assert.equal(e.calls[0].args.p_actor,actor);assert.equal(e.calls[0].args.p_from,'2020-01-01');assert.equal(e.calls[0].args.p_to,'2020-01-31');
 for(const role of ['SENIOR_OPERATOR','OPERATOR']){
  const forbidden=setup(role);
  assert.equal((await forbidden.send('GET',path)).status,403);assert.deepEqual(forbidden.calls,[]);
 }
 const invalid=setup('MANAGER');
 for(const suffix of ['','?from=2020-02-30&to=2020-03-01','?from=2020-02-01&to=2020-01-01','?from=2999-01-01&to=2999-01-02'])
  assert.equal((await invalid.send('GET','/dashboard/hourly-sales'+suffix)).status,400);
 assert.deepEqual(invalid.calls,[]);
});

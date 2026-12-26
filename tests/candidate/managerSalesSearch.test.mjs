import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
import {salesPeriod,salesRange,salesMonthDays} from '../../frontend/src/utils/salesDateFilter.js';
const read=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
const js=stripTypeScriptTypes(read('supabase/functions/erp-api/index.ts').replace(/^import .*\n/gm,'').replace(/const supabaseUrl =[^\n]*\nconst db = createClient\([\s\S]*?\n\}\)/,'').replace('export default {','const exported = {'));
const manager={id:'11111111-1111-4111-8111-111111111111',role:'MANAGER'};
const other='22222222-2222-4222-8222-222222222222';
const makeEngine=db=>{const scope=vm.createContext({db,Response,Request,URL,console,Intl,Date,Map,Set,Math,Number});vm.runInContext(js+'\nthis.sales=sales',scope);return scope.sales};
const call=(engine,params='',actor=manager)=>{const url=new URL('https://example.test/sales/search?'+params);return engine(new Request(url),'/sales/search','GET',actor,url)};
function mockDb(sales,items=[]){
 const log=[];
 return {log,from(table){
  log.push(table);
  let rows=[...(table==='sale_items'?items:sales)],head=false,orders=[];
  const comparand=(v)=>String(v).includes('T')?Date.parse(v):v;
  function sorted(){return rows.sort((a,b)=>{for(const [k,asc] of orders){if(a[k]!==b[k])return(a[k]<b[k]?-1:1)*(asc?1:-1)}return 0})}
  const q={select(_fields,opts){head=!!opts?.head;return this},eq(k,v){rows=rows.filter(x=>x[k]===v);return this},gte(k,v){rows=rows.filter(x=>comparand(x[k])>=comparand(v));return this},lt(k,v){rows=rows.filter(x=>comparand(x[k])<comparand(v));return this},ilike(k,v){rows=rows.filter(x=>String(x[k]||'').toLowerCase().includes(v.slice(1,-1).toLowerCase()));return this},in(k,ids){rows=rows.filter(x=>ids.includes(x[k]));return this},order(k,opt){orders.push([k,opt?.ascending!==false]);return this},range(a,b){return Promise.resolve({data:sorted().slice(a,b+1),error:null})},then(resolve){resolve({count:head?rows.length:null,data:head?null:sorted(),error:null})}};
  return q;
 }};
}
test('year, month-only current year, full month and day use inclusive Jalali boundaries',()=>{
 assert.deepEqual(salesPeriod({year:'1405'}),{from:'2026-03-21',to:'2027-03-20'});
 assert.deepEqual(salesPeriod({month:'9'},'1405/10/05'),{from:'2026-11-22',to:'2026-12-21'});
 assert.deepEqual(salesPeriod({year:'1405',month:'9',day:'1'}),{from:'2026-11-22',to:'2026-11-22'});
 assert.deepEqual(salesPeriod({}),{});
 assert.equal(salesMonthDays(1403,12),30);assert.equal(salesMonthDays(1405,12),29);
 assert.throws(()=>salesPeriod({year:'1405',month:'12',day:'30'}));
 assert.deepEqual(salesRange('1405/09','1405/10'),{from:'2026-11-22',to:'2027-01-20'});
 assert.throws(()=>salesRange('1406','1405'));
});
test('846 matching invoices accessible, exact count, tie-break, final page, metadata and distinct actor',async()=>{
 const rows=Array.from({length:846},(_,i)=>({id:String(i).padStart(4,'0'),sold_at:'2026-12-20T12:00:00Z',entered_by:manager.id,entered_by_name:'Registrar',operator_id:manager.id,operator_name:'Registrar',shift_operator_id:other,shift_operator_name:'Shift operator',shift_operator_status:'RESOLVED',customer_phone:'09123456789'}));
 rows.push({id:'excluded',sold_at:'2026-12-20T12:00:00Z',entered_by:other,customer_phone:'09123456789'});
 const items=Array.from({length:1250},(_,i)=>({id:String(i).padStart(5,'0'),sale_id:'0845',quantity:1,products:{name:'Basket'}}));
 const db=mockDb(rows,items),engine=makeEngine(db),ids=[];
 for(let page=1;page<=9;page++){
  const res=await call(engine,'enteredBy='+manager.id+'&q=09123456789&page='+page);
  assert.equal(res.status,200);
  const data=await res.json();assert.equal(data.total,846);assert.equal(data.page,page);assert.equal(data.rows.length,page===9?46:100);
  assert.equal(data.rows[0].enteredByName,'Registrar');assert.equal(data.rows[0].operatorName,'Shift operator');
  if(page===1){assert.equal(data.rows[0].id,'0845');assert.equal(data.rows[0].quantity,1250);assert.deepEqual(data.rows[0].productNames,['Basket']);}
  ids.push(...data.rows.map(x=>x.id));
 }
 assert.equal(new Set(ids).size,846);
 const last=await(await call(engine,'enteredBy='+manager.id+'&page=999')).json();assert.equal(last.page,9);
 assert.ok(db.log.every(t=>['v_manager_sales_search','sale_items'].includes(t)));
});
test('inclusive end date includes fractions of second and excludes next Tehran day',async()=>{
 const rows=[{id:'a',sold_at:'2026-12-21T20:29:59.999Z'},{id:'b',sold_at:'2026-12-21T20:30:00Z'},{id:'c',sold_at:'2026-12-20T20:29:59.999Z'}];
 const engine=makeEngine(mockDb(rows));const data=await(await call(engine,'from=2026-12-21&to=2026-12-21')).json();
 assert.equal(data.total,1);assert.equal(data.rows[0].id,'a');
});
test('manager-only, invalid dates/page, empty result and no lookup outside requested scope',async()=>{
 const db=mockDb([]),engine=makeEngine(db);
 await assert.rejects(()=>call(engine,'',{...manager,role:'OPERATOR'}),/Manager access required/);
 await assert.rejects(()=>call(engine,'',{...manager,role:'SENIOR_OPERATOR'}),/Manager access required/);
 for(const p of ['from=2026-02-30','from=2026-12-22&to=2026-12-21','page=0','pageSize=999','enteredBy=bad'])assert.equal((await call(engine,p)).status,400);
 assert.equal(db.log.length,0);
 assert.deepEqual(await(await call(engine,'page=9')).json(),{rows:[],total:0,page:1,pageSize:100});
});
test('SQL adds audited-purpose snapshot, keeps original operator and finance/stock fields intact',()=>{
 const sql=read('supabase/migrations/202612260001_manager_sales_search.sql');
 assert.match(sql,/BEFORE INSERT ON public.sales/);
 assert.match(sql,/boostan_operator_for_time\(NEW.sold_at\)/);
 assert.match(sql,/u.role='OPERATOR'/);
 assert.match(sql,/shift_operator_status:='NO_OPERATOR'/);
 assert.match(sql,/m.n=1/);
 assert.match(sql,/REVOKE ALL ON public.v_manager_sales_search FROM PUBLIC,anon,authenticated/);
 assert.doesNotMatch(sql,/UPDATE public\.(inventory_transactions|financial_entries|payments)|SET operator_id|SET entered_by/i);
});

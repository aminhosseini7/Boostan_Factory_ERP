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
const schedule={effectiveFrom:'2026-12-21',reason:'new plan',rows:[{name:'Night test',startTime:'22:00',endTime:'06:00',enabled:true,initialZone:2}]}
const assignment={shiftId:product,userId:customer,kind:'TEMPORARY',from:'2026-12-21',to:'2026-12-23',reason:'leave'}
const leave={requestId:request,type:'LEAVE',from:'2026-12-21',to:'2026-12-23',note:'leave application'}
test('only manager can change schedules, responsibility and finish others',async()=>{
 for(const role of ['OPERATOR','SENIOR_OPERATOR']){
  const e=setup(role);
  for(const [m,p,b] of [['GET','/workforce'],['POST','/workforce/schedules',schedule],['POST','/workforce/responsibility',assignment],['POST','/workforce/responsibility/'+request+'/cancel',{from:assignment.from,reason:'cancel'}],['POST','/workforce/finish',{runId:request,defects:0,note:'reason'}],['POST','/messages/employee-requests/'+request+'/decision',{decision:'APPROVED'}]])assert.equal((await e.send(m,p,b)).status,403,p);
  assert.deepEqual(e.calls,[]);
 }
});
test('overnight schedule and optimistic concurrency are forwarded; impossible dates and equal times fail',async()=>{
 const e=setup('MANAGER');
 assert.equal((await e.send('POST','/workforce/schedules',schedule)).status,201);
 assert.equal(e.calls[0].name,'boostan_save_shift_schedules');assert.equal(e.calls[0].args.p_rows[0].endTime,'06:00');
 const row={...schedule.rows[0],shiftId:product,expectedVersionId:request,expectedVersionAt:'2026-12-20T00:00:00Z'};
 assert.equal((await e.send('POST','/workforce/schedules',{...schedule,rows:[row]})).status,201);
 assert.equal(e.calls[1].args.p_rows[0].expectedVersionId,request);
 for(const bad of [{...schedule,effectiveFrom:'2026-02-30'},{...schedule,rows:[{...row,expectedVersionId:null}]},{...schedule,rows:[{...row,endTime:'22:00'}]}])assert.equal((await e.send('POST','/workforce/schedules',bad)).status,400);
 assert.equal(e.calls.length,2);
});
test('temporary and permanent plans use different dates; vacancy is explicit',async()=>{
 const e=setup('MANAGER');
 assert.equal((await e.send('POST','/workforce/responsibility',assignment)).status,201);
 assert.equal(e.calls[0].args.p_to,'2026-12-23');
 assert.equal((await e.send('POST','/workforce/responsibility',{...assignment,kind:'PERMANENT',userId:null,to:null})).status,201);
 assert.equal(e.calls[1].args.p_user,null);assert.equal(e.calls[1].args.p_to,null);
 assert.equal((await e.send('POST','/workforce/responsibility',{...assignment,to:'2026-12-20'})).status,400);
});
test('both operator roles can submit requests outside production shift; actor is not client supplied',async()=>{
 for(const role of ['OPERATOR','SENIOR_OPERATOR']){
  const e=setup(role);
  assert.equal((await e.send('GET','/workforce/mine')).status,200);
  assert.equal((await e.send('GET','/workforce/requests')).status,200);
  assert.equal((await e.send('POST','/workforce/requests/submit',{...leave,actor:customer})).status,201);
  assert.equal(e.calls[2].name,'boostan_submit_employee_request');assert.equal(e.calls[2].args.p_actor,actor);
  for(const bad of [{...leave,to:null},{...leave,from:'2026-02-30'},{...leave,note:' '},{...leave,type:'invalid'}])assert.equal((await e.send('POST','/workforce/requests/submit',bad)).status,400);
  assert.equal(e.calls.length,3);
 }
});
test('manager approval uses independent request RPC; selected end uses exact run',async()=>{
 const e=setup('MANAGER');
 assert.equal((await e.send('POST','/messages/employee-requests/'+request+'/decision',{decision:'APPROVED',note:'ok'})).status,200);
 assert.equal(e.calls[0].name,'boostan_decide_employee_request');
 assert.equal((await e.send('POST','/workforce/finish',{runId:product,defects:0,note:'operator absent'})).status,200);
 assert.equal(e.calls[1].args.p_cleaning_done,false);
 const o=setup('OPERATOR');
 assert.equal((await o.send('POST','/production/end',{runId:request,defects:2,cleaningDone:true})).status,201);
 assert.equal(o.calls[0].args.p_run,request);
});
test('migration contract: private dated plans, frozen run, atomic stock pipeline and independent requests',()=>{
 const sql=read('supabase/migrations/202612200001_workforce_planning.sql');
 for(const pattern of [/BEGIN;/,/COMMIT;/,/shift_schedule_versions ENABLE ROW LEVEL SECURITY/,/employee_requests ENABLE ROW LEVEL SECURITY/,/r.schedule_version_id IS NOT NULL AND r.shift_date=p_day/,/p_day\+CASE WHEN v.end_time<v.start_time THEN 1 ELSE 0 END/,/boostan_finalize_shift_run\(v_prev.id\)/,/v_prev.start_counter/,/pg_get_functiondef\('public.boostan_create_sale\(jsonb,uuid\)'/,/employee_request_id/,/p.kind='TEMPORARY'/])assert.match(sql,pattern);
 assert.doesNotMatch(sql,/CREATE OR REPLACE FUNCTION public.boostan_finalize_shift_run/);
 assert.doesNotMatch(sql,/UPDATE public\.production_records/);
});

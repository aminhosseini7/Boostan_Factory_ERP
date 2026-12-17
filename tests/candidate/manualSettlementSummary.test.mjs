import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {summarizeManualSettlements as summarize} from '../../frontend/src/utils/manualSettlementSummary.mjs';
const sales = [{id:1,netTotal:12500000,totalAmount:13000000,manualSettled:true},{id:2,netTotal:8300000,manualSettled:false},{id:3,netTotal:15200000,manualSettled:true},{id:4,netTotal:6400000,manualSettled:false}];
test('sum only manually marked net invoice amounts',()=>assert.deepEqual(summarize(sales),{count:2,total:27700000}));
test('mark and unmark update the derived summary without mutating sales',()=>{
  const before=JSON.stringify(sales);
  const next=sales.map(s=>s.id===2?{...s,manualSettled:true}:s);
  assert.deepEqual(summarize(next),{count:3,total:36000000});
  assert.deepEqual(summarize(next.map(s=>s.id===1?{...s,manualSettled:false}:s)),{count:2,total:23500000});
  assert.equal(JSON.stringify(sales),before);
});
test('empty, no marks and changed customer are independent',()=>{
  assert.deepEqual(summarize(),{count:0,total:0});
  assert.deepEqual(summarize(sales.map(s=>({...s,manualSettled:false}))),{count:0,total:0});
  assert.deepEqual(summarize([{id:5,netTotal:9000,manualSettled:true}]),{count:1,total:9000});
});
test('all rows counted beyond first thousand, including marked zero net amounts',()=>{
  assert.deepEqual(summarize([...Array.from({length:1501},(_,id)=>({id,netTotal:'100',manualSettled:true})),{netTotal:0,manualSettled:true}]),{count:1502,total:150100});
});
test('render from entire statement and place below sales table outside scroll wrapper',()=>{
  const src=readFileSync(new URL('../../frontend/src/pages/Customers.jsx',import.meta.url),'utf8');
  assert.match(src,/summarizeManualSettlements\(statement\?\.sales\)/);
  assert.match(src,/<\/tbody><\/table><\/div><div className="debt-preview"[^>]*aria-live="polite"/);
  assert.match(src,/formatToman\(settledSummary\.total\)/);
  assert.match(src,/formatBasketQuantity\(settledSummary\.count\)/);
  assert.match(src,/await api\.patch[\s\S]*?setStatement\(v=>v\?\.customer\?\.id===c/);
});

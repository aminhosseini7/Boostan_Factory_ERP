import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolveDashboardDateFilter,dashboardMonthDays} from '../../frontend/src/utils/dashboardDateFilter.js';
const today='1405/10/08';
test('year only and current-year default include only elapsed days',()=>{
  for(const filter of [{year:'1405'},{}]){
    const {from,to}=resolveDashboardDateFilter(filter,today);
    assert.equal(from,'1405/01/01');assert.equal(to,today);
  }
});
test('month only uses current year; all days in an elapsed month',()=>{
  const {from,to}=resolveDashboardDateFilter({month:'9'},today);
  assert.equal(from,'1405/09/01');assert.equal(to,'1405/09/30');
});
test('current calendar month caps to today; specific day works',()=>{
  assert.deepEqual(resolveDashboardDateFilter({year:'1405',month:'10'},today),{from:'1405/10/01',to:today,label:'ماه دی 1405'});
  assert.equal(resolveDashboardDateFilter({month:'10',day:'2'},today).from,'1405/10/02');
});
test('invalid and future days rejected; historical year includes last day of Esfand',()=>{
  assert.equal(dashboardMonthDays(1405,12),29);
  assert.equal(dashboardMonthDays(1408,12),30);
  for(const f of [{month:'12'},{month:'10',day:'9'},{month:'9',day:'31'},{day:'2'},{year:'1411'}])assert.throws(()=>resolveDashboardDateFilter(f,today));
  assert.equal(resolveDashboardDateFilter({year:'1405'},'1406/02/01').to,'1405/12/29');
});

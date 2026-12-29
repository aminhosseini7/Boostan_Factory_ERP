import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildHourlySalesChart,sellerColor,hourlyChartLayout,hourlyTableRows,hourlySellerNameLines} from '../../frontend/src/utils/hourlySalesChart.js';
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222';
const row=(sellerId,hour,netAmount,netQuantity,invoiceCount)=>({sellerId,sellerName:'هم‌نام',hour,netAmount,netQuantity,invoiceCount});
const rows=[row(a,0,400,4,2),row(b,0,100,1,1),row(a,23,200,2,1),row(a,0,50,1,1)];
test('all 24 hours, zero fills, multiple rows and distinct same-named recorders',()=>{
 const c=buildHourlySalesChart(rows,'netAmount');
 assert.equal(c.hours.length,24);
 assert.equal(c.hours[0].label,'00');assert.equal(c.hours[23].label,'23');
 assert.equal(c.hours[0].total,550);assert.equal(c.total,750);
 assert.equal(c.hours[14].total,0);assert.equal(c.sellers.length,2);
 assert.equal(c.hours[0]['seller_'+a],450);
 assert.equal(c.hours[0]['seller_'+b],100);
 assert.notEqual(c.sellers[0].displayName,c.sellers[1].displayName);
});
test('all three metrics and color remains fixed by user ID when filters change',()=>{
 assert.equal(buildHourlySalesChart(rows,'netQuantity').total,8);
 assert.equal(buildHourlySalesChart(rows,'invoiceCount').total,5);
 assert.equal(buildHourlySalesChart([rows[0]],'netAmount').sellers[0].color,sellerColor(a));
 assert.equal(buildHourlySalesChart(rows,'netQuantity').sellers.find(s=>s.id===a).color,sellerColor(a));
 assert.notEqual(sellerColor(a),sellerColor(b));
});
test('empty range shows 24 zero hours and bad data throws rather than lying',()=>{
 const c=buildHourlySalesChart([],'netAmount');
 assert.equal(c.total,0);assert.equal(c.hours.length,24);assert.deepEqual(c.sellers,[]);
 for(const invalid of [{...rows[0],hour:24},{...rows[0],netAmount:null},{...rows[0],sellerId:''}])
  assert.throws(()=>buildHourlySalesChart([invalid],'netAmount'));
});

test('responsive hourly labels retain first and last hour while every data bar remains',()=>{
 const chart=buildHourlySalesChart(rows,'netAmount');
 for(const width of [220,280,320,390,480,640,900]){
  const layout=hourlyChartLayout(width,chart,'netAmount');
  assert.equal(layout.ticks[0],0);
  assert.equal(layout.ticks.at(-1),23);
  assert.equal(chart.hours.length,24);
  assert.ok(layout.ticks.length<=24);
  assert.ok(layout.axisWidth<width);
 }
 assert.ok(hourlyChartLayout(280,chart,'netAmount').ticks.length<24);
 assert.equal(hourlyChartLayout(900,chart,'netAmount').ticks.length,24);
});
test('axis unit scales by individual positive and negative stacks without altering totals',()=>{
 const data=[row(a,8,28000000,100,5),row(b,8,-27000000,-50,1)];
 const chart=buildHourlySalesChart(data,'netAmount');
 const layout=hourlyChartLayout(300,chart,'netAmount');
 assert.equal(chart.hours[8].total,1000000);
 assert.equal(layout.divisor,1000000);
 assert.equal(layout.unit,'میلیون تومان');
 assert.equal(hourlyChartLayout(300,buildHourlySalesChart(data,'invoiceCount'),'invoiceCount').unit,'فاکتور');
});

test('table omits only fully zero hours, including when net total cancels out',()=>{
 const data=[row(a,2,100,0,1),row(b,2,-100,1,0),row(a,6,0,0,0),row(b,8,0,3,0),row(a,10,0,0,1)];
 const amount=buildHourlySalesChart(data,'netAmount');
 assert.equal(amount.hours.length,24);
 assert.deepEqual(hourlyTableRows(amount).map(h=>h.hour),[2]);
 assert.equal(hourlyTableRows(amount)[0].total,0);
 assert.deepEqual(hourlyTableRows(buildHourlySalesChart(data,'netQuantity')).map(h=>h.hour),[2,8]);
 assert.deepEqual(hourlyTableRows(buildHourlySalesChart(data,'invoiceCount')).map(h=>h.hour),[2,10]);
 assert.deepEqual(hourlyTableRows(buildHourlySalesChart([],'netAmount')),[]);
});
test('table headings split first name and preserve multiword family names and duplicate identifiers',()=>{
 assert.deepEqual(hourlySellerNameLines('حسن قلی پور'),['حسن','قلی پور']);
 assert.deepEqual(hourlySellerNameLines('محمد قاسمی (12345678)'),['محمد','قاسمی (12345678)']);
 assert.deepEqual(hourlySellerNameLines('آرش'),['آرش']);
 assert.deepEqual(hourlySellerNameLines('  بهنام   حسینی '),['بهنام','حسینی']);
});

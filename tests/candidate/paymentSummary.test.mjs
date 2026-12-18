import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {sumPaymentAmounts} from '../../frontend/src/utils/paymentSummary.mjs';

test('sum all payment amounts, excluding discounts and other amounts', () => {
  const payments = [
    {id:1,amount:12500000,discountAmount:100000,paymentMethod:'CASH'},
    {id:2,amount:'8300000',discountAmount:50000,paymentMethod:'BANK_TRANSFER'},
    {id:3,amount:2500000,paymentMethod:'CHECK'},
  ];
  const before = JSON.stringify(payments);
  assert.equal(sumPaymentAmounts(payments),23300000);
  assert.equal(JSON.stringify(payments),before);
});
test('initial and empty statements show zero', () => {
  assert.equal(sumPaymentAmounts(),0);
  assert.equal(sumPaymentAmounts([]),0);
});
test('switching customer or receiving new payment derives a fresh total', () => {
  const a = [{amount:10000},{amount:25000}];
  const b = [{amount:2000}];
  assert.equal(sumPaymentAmounts(a),35000);
  assert.equal(sumPaymentAmounts(b),2000);
  assert.equal(sumPaymentAmounts([...a,{amount:5000}]),40000);
  assert.equal(sumPaymentAmounts(a),35000);
});
test('includes all supplied rows, not just a page of rows', () => {
  assert.equal(sumPaymentAmounts(Array.from({length:1501},()=>({amount:'100'}))),150100);
});
test('customer page derives total from the same payments displayed in table and places card outside it', () => {
  const src = readFileSync(new URL('../../frontend/src/pages/Customers.jsx',import.meta.url),'utf8');
  assert.match(src,/const paymentTotal=sumPaymentAmounts\(statement\?\.payments\)/);
  assert.match(src,/<h4>پرداخت‌ها \/ وصول‌ها<\/h4>[\s\S]*?statement\.payments\.map\(x=>[\s\S]*?formatToman\(x\.amount\)[\s\S]*?<\/tbody><\/table><\/div><div className="debt-preview"[^>]*aria-live="polite"><div>مجموع پرداخت‌ها \/ وصول‌ها<\/div><strong[^>]*>\{formatToman\(paymentTotal\)\}/);
});

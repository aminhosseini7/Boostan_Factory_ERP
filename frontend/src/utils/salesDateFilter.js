import {jalaliToGregorianDate,todayJalali} from './jalali.js';
const two=n=>String(n).padStart(2,'0');
export function salesMonthDays(year,month){
  if(month>=1&&month<=6)return 31;
  if(month>=7&&month<=11)return 30;
  if(month!==12)return 0;
  try{jalaliToGregorianDate(`${year}/12/30`);return 30;}catch{return 29;}
}
// An empty year with a month means the current Tehran Jalali year, never all years.
export function salesPeriod({year='',month='',day=''}={},today=todayJalali()){
  if(!year&&!month&&!day)return {};
  const y=Number(year||today.slice(0,4)),m=Number(month),d=Number(day);
  if(!Number.isInteger(y)||y<1||!Number.isInteger(m)||m<0||m>12||!Number.isInteger(d)||d<0||(!m&&d)||(d>0&&d>salesMonthDays(y,m)))throw new Error('تاریخ فروش معتبر نیست');
  const convert=(mo,da)=>jalaliToGregorianDate(`${y}/${two(mo)}/${two(da)}`);
  return {from:convert(m||1,d||1),to:convert(m||12,d||salesMonthDays(y,m||12))};
}

// Optional precision on either bound, with inclusive end of its selected period.
export function salesRange(from,to){
  function bound(value,end){
    if(!value)return undefined;
    const m=String(value).match(/^(\d{4})(?:\/(\d{2})(?:\/(\d{2}))?)?$/);
    if(!m)throw new Error('تاریخ فروش معتبر نیست');
    const range=salesPeriod({year:m[1],month:m[2]||'',day:m[3]||''});
    return end?range.to:range.from;
  }
  const start=bound(from,false),end=bound(to,true);
  if(start&&end&&start>end)throw new Error('تاریخ شروع نباید بعد از تاریخ پایان باشد.');
  return {from:start,to:end};
}

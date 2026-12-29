import {jalaliToGregorianDate,todayJalali} from './jalali.js';

export const dashboardMonths=['فروردین','اردیبهشت','خرداد','تیر','مرداد','شهریور','مهر','آبان','آذر','دی','بهمن','اسفند'];
const two=v=>String(v).padStart(2,'0');
export function dashboardMonthDays(year,month){
  if(month>=1&&month<=6)return 31;
  if(month>=7&&month<=11)return 30;
  if(month!==12)return 0;
  try{jalaliToGregorianDate(year+'/12/30');return 30;}catch{return 29;}
}

// Dashboard is an as-of report, unlike the sales list: never query a future day.
export function resolveDashboardDateFilter({year='',month='',day=''},today=todayJalali()){
  const todayISO=jalaliToGregorianDate(today);
  const y=Number(year||today.slice(0,4));
  const m=month?Number(month):null;
  const d=day?Number(day):null;
  if(!Number.isInteger(y)||y<1405||y>1410)throw new Error('سال گزارش معتبر نیست.');
  if(m!==null&&(!Number.isInteger(m)||m<1||m>12))throw new Error('ماه گزارش معتبر نیست.');
  if(d!==null&&(m===null||!Number.isInteger(d)||d<1||d>dashboardMonthDays(y,m)))throw new Error('روز گزارش معتبر نیست.');
  const startMonth=m||1,endMonth=m||12;
  const from=y+'/'+two(startMonth)+'/'+two(d||1);
  let to=y+'/'+two(endMonth)+'/'+two(d||dashboardMonthDays(y,endMonth));
  if(jalaliToGregorianDate(from)>todayISO)throw new Error('بازه گزارش نمی‌تواند در آینده باشد.');
  if(jalaliToGregorianDate(to)>todayISO)to=today;
  const label=d?'روز انتخابی':m?'ماه '+dashboardMonths[m-1]+' '+y:'سال '+y;
  return {from,to,label};
}

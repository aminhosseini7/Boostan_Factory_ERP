import JalaliDateInput from './JalaliDateInput';
import {todayJalali} from '../utils/jalali';
import {dashboardMonths,dashboardMonthDays} from '../utils/dashboardDateFilter';
const fa=n=>Number(n).toLocaleString('fa-IR',{useGrouping:false});
export default function DashboardDateFilter({mode,onMode,parts,onParts,from,to,onFrom,onTo,onApply,busy}){
  const currentYear=Number(todayJalali().slice(0,4));
  const year=Number(parts.year||currentYear),month=Number(parts.month||0);
  function change(field,value){
    const next={...parts,[field]:value};
    if(field==='year'){next.month='';next.day='';}
    if(field==='month')next.day='';
    onParts(next);
  }
  return <div className="dashboard-dates dashboard-flexible-dates">
    <label className="dashboard-date-mode">نوع فیلتر تاریخ
      <select value={mode} disabled={busy} onChange={e=>onMode(e.target.value)}>
        <option value="period">روز، ماه یا سال</option>
        <option value="range">بازه تاریخ</option>
      </select>
    </label>
    {mode==='period'?<>
      <label className="dashboard-date-year">سال<select disabled={busy} value={parts.year} onChange={e=>change('year',e.target.value)}>
        <option value="">انتخاب سال (پیش‌فرض سال جاری)</option>
        {Array.from({length:Math.max(0,Math.min(currentYear,1410)-1405+1)},(_,i)=>1405+i).map(y=><option key={y} value={y}>{fa(y)}</option>)}
      </select></label>
      <label className="dashboard-date-month">ماه<select disabled={busy} value={parts.month} onChange={e=>change('month',e.target.value)}>
        <option value="">همه ماه‌ها</option>{dashboardMonths.map((name,i)=><option key={name} value={String(i+1)}>{name}</option>)}
      </select></label>
      {!!month&&<label className="dashboard-date-day">روز<select disabled={busy} value={parts.day} onChange={e=>change('day',e.target.value)}>
        <option value="">همه روزها</option>{Array.from({length:dashboardMonthDays(year,month)},(_,i)=>i+1).map(d=><option key={d} value={String(d)}>{fa(d)}</option>)}
      </select></label>}
    </>:<>
      <JalaliDateInput label="از تاریخ" value={from} onChange={onFrom}/>
      <JalaliDateInput label="تا تاریخ" value={to} onChange={onTo}/>
    </>}
    <button type="button" onClick={onApply} disabled={busy}>{busy?'در حال بارگذاری…':'اعمال بازه'}</button>
  </div>;
}

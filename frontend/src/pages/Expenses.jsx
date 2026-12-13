import {useEffect,useState} from 'react';
import NumericInput from '../components/NumericInput';
import api from '../services/api';
import {Page,ErrorBox,Empty} from '../components/Ui';
import {formatJalaliDateTime,todayJalali,jalaliToGregorianDate,formatGregorianDateString,normalizeDigits} from '../utils/jalali';
import {daysInJalaliMonth} from '../components/JalaliDateInput';
import {formatToman,toNumber} from '../utils/fa';

const cats={SALARY:'حقوق کارکنان',ELECTRICITY:'برق',WATER:'آب',OIL:'روغن',REPAIR:'تعمیرات',PARTS:'قطعات',TRANSPORT:'حمل‌ونقل',RENT:'اجاره',OTHER:'سایر'};
const monthNames=['فروردین','اردیبهشت','خرداد','تیر','مرداد','شهریور','مهر','آبان','آذر','دی','بهمن','اسفند'];
const two=x=>String(x).padStart(2,'0');
const localJalaliDate=value=>{
  if(!value)return '';
  const v=String(value);
  const iso=/^\d{4}-\d{2}-\d{2}$/.test(v)?`${v}T12:00:00+03:30`:v;
  const date=new Date(iso);
  if(!Number.isFinite(date.getTime()))return '';
  const parts=new Intl.DateTimeFormat('en-US-u-ca-persian-nu-latn',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(date);
  const get=type=>two(parts.find(x=>x.type===type)?.value||'');
  return `${get('year')}/${get('month')}/${get('day')}`;
};
const blank=()=>{
  const today=todayJalali();
  return {title:'',amount:'',category:'OTHER',costType:'NORMAL',allocationMonths:'',note:'',year:today.slice(0,4),month:today.slice(5,7),mode:'MONTH',day:today.slice(8,10)};
};
const fromRecord=row=>{
  const selected=localJalaliDate(row.effectiveStartDate||row.expenseDate) || todayJalali();
  return {title:row.title||'',amount:String(row.amount),category:row.category||'OTHER',costType:row.costType||'NORMAL',allocationMonths:String(row.allocationMonths||''),note:row.note||'',year:selected.slice(0,4),month:selected.slice(5,7),mode:row.effectiveStartDate&&selected.slice(8,10)!=='01'?'DAY':'MONTH',day:selected.slice(8,10)};
};
export default function Expenses(){
  const [rows,setRows]=useState([]),[form,setForm]=useState(blank),[editingId,setEditingId]=useState(null),[editingVersion,setEditingVersion]=useState(0),[dateOnly,setDateOnly]=useState(true);
  const [saving,setSaving]=useState(false),[error,setError]=useState(null),[ok,setOk]=useState('');
  async function load(){try{setRows((await api.get('/expenses')).data)}catch(e){setError(e)}}
  useEffect(()=>{load()},[]);
  const now=todayJalali(),currentYear=Number(now.slice(0,4));
  const years=Array.from({length:currentYear-1400+2},(_,i)=>1400+i);
  const countDays=daysInJalaliMonth(Number(form.year),Number(form.month));
  function field(key,value){setForm(old=>{
    const next={...old,[key]:value};
    if(key==='month'||key==='year'){
      const max=daysInJalaliMonth(Number(next.year),Number(next.month));
      if(Number(next.day)>max)next.day=two(max);
    }
    if(key==='costType'&&value==='HEAVY')next.mode='MONTH';
    return next;
  })}
  function selectedEffectiveDate(){
    const year=Number(form.year),month=Number(form.month);
    if(!Number.isInteger(year)||year<1300||year>1500||!Number.isInteger(month)||month<1||month>12)throw new Error('ماه تعلق هزینه معتبر نیست');
    const day=form.costType==='NORMAL'&&form.mode==='DAY'?Number(form.day):1;
    if(!Number.isInteger(day)||day<1||day>daysInJalaliMonth(year,month))throw new Error('روز شروع اثرگذاری معتبر نیست');
    const jalali=`${year}/${two(month)}/${two(day)}`;
    if(jalali>todayJalali())throw new Error('تاریخ اثرگذاری نباید بعد از امروز باشد.');
    return jalaliToGregorianDate(jalali);
  }
  function startEditing(row,only=true){setDateOnly(only);setEditingVersion(row.correctionVersion);setEditingId(row.id);setForm(fromRecord(row));setError(null);setOk('');window.scrollTo({top:0,behavior:'smooth'})}
  function cancelEditing(){setEditingId(null);setForm(blank());setError(null)}
  async function submit(e){
    e.preventDefault();if(saving)return;setSaving(true);setError(null);setOk('');
    try{
      const effectiveStartDate=selectedEffectiveDate();
      if(editingId&&dateOnly){
        const reason=window.prompt("علت اصلاح تاریخ تعلق (حداقل ۵ حرف)");if(!reason||reason.trim().length<5)return;
        await api.patch(`/expenses/${editingId}/effective-start`,{effectiveStartDate,expectedVersion:editingVersion,reason});
        setOk('تاریخ تعلق هزینه اصلاح شد. تاریخ ثبت، مبلغ و گردش نقدی بدون تغییر باقی ماندند.');
      } else {
        const value=toNumber(form.amount);
        if(!normalizeDigits(form.amount).trim()||!Number.isFinite(value)||value<0)throw new Error('مبلغ معتبر وارد کنید.');
        const months=form.costType==='HEAVY'?toNumber(form.allocationMonths):1;
        if(form.costType==='HEAVY'&&(!Number.isInteger(months)||months<2||months>120))throw new Error('هزینه سنگین باید بین ۲ تا ۱۲۰ ماه سرشکن شود.');
        const payload={title:form.title,amount:value,category:form.category,costType:form.costType,allocationMonths:months,note:form.note,effectiveStartDate};
        if(editingId){const reason=window.prompt('علت اصلاح سند اشتباه (حداقل ۵ حرف)؛ این عمل بازپرداخت واقعی نیست و گزارش تاریخی را تغییر می‌دهد.');if(!reason||reason.trim().length<5)return;if(!window.confirm('تأیید اصلاح سند و دفتر مالی؟'))return;await api.put(`/expenses/${editingId}`,{...payload,expectedVersion:editingVersion,reason});setOk('اصلاح سند و دفتر مالی ثبت شد.');}
        else{await api.post('/expenses',payload);setOk('هزینه با تاریخ تعلق انتخاب‌شده ثبت شد.');}
      }
      setEditingId(null);setForm(blank());await load();
    }catch(e){setError(e)}finally{setSaving(false)}
  }
  async function voidExpense(row){if(saving)return;const reason=window.prompt('علت ابطال سند اشتباه (حداقل ۵ حرف). این عمل بازپرداخت پول نیست.');if(!reason||reason.trim().length<5||!window.confirm('مبلغ سند و ثبت مالی مرتبط صفر می‌شوند و اصل اطلاعات در حسابرسی باقی می‌ماند. تأیید؟'))return;setSaving(true);setError(null);try{await api.delete(`/expenses/${row.id}`,{data:{expectedVersion:row.correctionVersion,reason}});setOk('سند اشتباه ابطال شد.');cancelEditing();await load()}catch(e){setError(e)}finally{setSaving(false)}}
  return <Page title="هزینه‌های کارخانه">
    <ErrorBox error={error}/>{ok&&<div className="success" role="status">{ok}</div>}
    <form className="panel form-grid" onSubmit={submit}>
      <h3 className="wide">{editingId?(dateOnly?'اصلاح تاریخ تعلق هزینه':'اصلاح سند هزینه'):'ثبت هزینه جدید'}</h3>
      {editingId&&<p className="wide hint">{dateOnly?"فقط تاریخ اثرگذاری تغییر می‌کند.":"فقط برای اصلاح ثبت اشتباه؛ گزارش تاریخی و سند مالی مرتبط تغییر می‌کند، نه یک پرداخت یا بازپرداخت جدید."}</p>}
      <label>عنوان هزینه<input required readOnly={Boolean(editingId&&dateOnly)} maxLength={200} value={form.title} onChange={e=>field('title',e.target.value)}/></label>
      <label>دسته‌بندی<select disabled={Boolean(editingId&&dateOnly)} value={form.category} onChange={e=>field('category',e.target.value)}>{Object.entries(cats).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
      <label>مبلغ (تومان)<NumericInput required type="text" inputMode="numeric" disabled={Boolean(editingId&&dateOnly)} value={form.amount} onChange={e=>field('amount',e.target.value)}/></label>
      <label>نوع هزینه<select disabled={Boolean(editingId&&dateOnly)} value={form.costType} onChange={e=>field('costType',e.target.value)}><option value="NORMAL">عادی / متعلق به یک ماه</option><option value="HEAVY">سنگین / سرشکن ماهانه با تورم ۴٪</option></select></label>
      {form.costType==='HEAVY'&&<label>تعداد ماه برای سرشکن شدن<NumericInput required type="text" inputMode="numeric" disabled={Boolean(editingId&&dateOnly)} value={form.allocationMonths} onChange={e=>field('allocationMonths',e.target.value)}/></label>}
      <label>سال تعلق (شمسی)<select aria-label="سال تعلق هزینه" value={form.year} onChange={e=>field('year',e.target.value)}>{years.includes(Number(form.year))?null:<option value={form.year}>{form.year}</option>}{years.map(y=><option key={y} value={String(y)}>{y.toLocaleString('fa-IR',{useGrouping:false})}</option>)}</select></label>
      <label>ماه تعلق (شمسی)<select aria-label="ماه تعلق هزینه" value={form.month} onChange={e=>field('month',e.target.value)}>{monthNames.map((name,i)=><option key={name} value={two(i+1)}>{name}</option>)}</select></label>
      {form.costType==='NORMAL'&&<label>شیوه تخصیص هزینه<select value={form.mode} onChange={e=>field('mode',e.target.value)}><option value="MONTH">کل ماه انتخاب‌شده</option><option value="DAY">از روز دلخواه تا پایان ماه</option></select></label>}
      {form.costType==='NORMAL'&&form.mode==='DAY'&&<label>روز شروع اثرگذاری<select aria-label="روز شروع اثرگذاری" value={form.day} onChange={e=>field('day',e.target.value)}>{Array.from({length:countDays},(_,i)=>i+1).map(day=><option key={day} value={two(day)}>{day.toLocaleString('fa-IR',{useGrouping:false})}</option>)}</select></label>}
      <p className="wide hint">برای حقوق یا برق یک ماه کامل «کل ماه» را انتخاب کن؛ حتی اگر هزینه وسط ماه ثبت شود. «از روز دلخواه» کل مبلغ را فقط بین روزهای باقیمانده همان ماه توزیع می‌کند. هزینه سنگین همچنان به‌صورت ماهانه با ضریب ۴٪ سرشکن می‌شود. تاریخ واقعی ثبت و پرداخت دست‌نخورده می‌ماند.</p>
      <label className="wide">توضیح<textarea readOnly={Boolean(editingId&&dateOnly)} value={form.note} onChange={e=>field('note',e.target.value)}/></label>
      <button disabled={saving} type="submit">{saving?'در حال ذخیره...':editingId?(dateOnly?'ذخیره تاریخ تعلق':'ذخیره اصلاح سند'):'ثبت هزینه'}</button>
      {editingId&&<button type="button" className="ghost" disabled={saving} onClick={cancelEditing}>انصراف از اصلاح</button>}
    </form>
    <div className="panel"><h3>سوابق هزینه</h3>
      <p className="hint">برای هزینه‌های قدیمی بدون تاریخ تعلق ذخیره‌شده، کل ماهِ تاریخ ثبت به‌صورت پیش‌فرض در نظر گرفته می‌شود. اگر قبلاً ماه دیگری در فرم انتخاب کرده بودی ولی ذخیره نشده، از دکمه «اصلاح تاریخ» آن را مشخص کن.</p>
      {rows.length===0?<Empty/>:<div className="report-table table-swipe"><table><thead><tr><th>عنوان</th><th>دسته</th><th>مبلغ</th><th>نوع</th><th>سرشکن</th><th>تاریخ تعلق</th><th>تاریخ ثبت</th><th>عملیات</th></tr></thead>
        <tbody>{rows.map(x=><tr key={x.id}><td>{x.title}{x.isVoided?" (ابطال‌شده)":""}</td><td>{cats[x.category]||x.category}</td><td>{formatToman(x.amount)}</td><td>{x.costType==='HEAVY'?'سنگین':'عادی'}</td><td>{x.costType==='HEAVY'?`${x.allocationMonths} ماه`:'—'}</td><td>{x.effectiveStartDate?formatGregorianDateString(x.effectiveStartDate):`${localJalaliDate(x.expenseDate).slice(0,7)} (ماه ثبت؛ قدیمی)`}</td><td>{formatJalaliDateTime(x.expenseDate)}</td><td>{!x.isVoided&&<><button type="button" className="ghost small" disabled={saving} onClick={()=>startEditing(x)}>اصلاح تاریخ</button><button type="button" className="ghost small" disabled={saving} onClick={()=>startEditing(x,false)}>ویرایش سند</button><button type="button" className="ghost small" disabled={saving} onClick={()=>voidExpense(x)}>ابطال ثبت اشتباه</button></>}</td></tr>)}</tbody>
      </table></div>}
    </div>
  </Page>;
}

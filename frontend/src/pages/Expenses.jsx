import {useEffect,useState} from 'react';
import NumericInput from '../components/NumericInput';
import api from '../services/api';
import {Page,ErrorBox,Empty} from '../components/Ui';
import {formatJalaliDateTime,todayJalali,normalizeDigits} from '../utils/jalali';
import {formatToman,toNumber} from '../utils/fa';

const cats={SALARY:'حقوق کارکنان',ELECTRICITY:'برق',WATER:'آب',OIL:'روغن',REPAIR:'تعمیرات',PARTS:'قطعات',TRANSPORT:'حمل‌ونقل',RENT:'اجاره',OTHER:'سایر'};
const emptyForm=()=>({title:'',amount:'',category:'OTHER',costType:'NORMAL',allocationMonths:'',accountingMonth:todayJalali().slice(0,7),note:''});
function normalizeMonth(raw){
  const month=normalizeDigits(raw).trim().replace('-', '/');
  if(!/^\d{4}\/(0[1-9]|1[0-2])$/.test(month))return null;
  return month.replace('/','-');
}
function expenseMonth(x){
  return (x.accountingMonth||'').replace('-','/') || '-';
}
export default function Expenses(){
  const [rows,setRows]=useState([]);
  const [form,setForm]=useState(emptyForm);
  const [editingId,setEditingId]=useState(null);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState(null);
  const [ok,setOk]=useState('');
  async function load(){
    try{setRows((await api.get('/expenses')).data)}catch(e){setError(e)}
  }
  useEffect(()=>{load()},[]);
  function startEditing(row){
    setEditingId(row.id);
    setForm({title:row.title||'',amount:String(row.amount),category:row.category||'OTHER',
      costType:row.costType||'NORMAL',allocationMonths:row.costType==='HEAVY'?String(row.allocationMonths):'',
      accountingMonth:expenseMonth(row),note:row.note||''});
    setError(null);setOk('');
    window.scrollTo({top:0,behavior:'smooth'});
  }
  function cancelEditing(){setEditingId(null);setForm(emptyForm());setError(null)}
  async function submit(e){
    e.preventDefault();
    if(saving)return;
    setError(null);setOk('');
    const month=normalizeMonth(form.accountingMonth);
    if(!month){setError(new Error('ماه تعلق هزینه را به صورت ۱۴۰۵/۰۷ وارد کنید.'));return}
    const nowMonth=normalizeMonth(todayJalali().slice(0,7));
    if(month>nowMonth){setError(new Error('ماه تعلق هزینه نمی‌تواند در آینده باشد.'));return}
    const value=toNumber(form.amount);
    if(!normalizeDigits(form.amount).trim()||!Number.isFinite(value)||value<0){setError(new Error('مبلغ معتبر وارد کنید.'));return}
    const months=form.costType==='HEAVY'?toNumber(form.allocationMonths):1;
    if(form.costType==='HEAVY'&&(!Number.isInteger(months)||months<2||months>120)){
      setError(new Error('هزینه سنگین باید بین ۲ تا ۱۲۰ ماه سرشکن شود.'));return;
    }
    setSaving(true);
    try{
      const payload={...form,amount:value,allocationMonths:months,accountingMonth:month};
      if(editingId)await api.put(`/expenses/${editingId}`,payload);
      else await api.post('/expenses',payload);
      setOk(editingId?'هزینه اصلاح شد و محاسبات مربوط به ماه‌های تحت تأثیر از داده اصلاح‌شده استفاده می‌کنند.':'هزینه با ماه تعلق مشخص ثبت شد.');
      setEditingId(null);setForm(emptyForm());
      await load();
    }catch(e){setError(e)}finally{setSaving(false)}
  }
  return <Page title="هزینه‌های کارخانه">
    <ErrorBox error={error}/>{ok&&<div className="success" role="status">{ok}</div>}
    <form className="panel form-grid" onSubmit={submit}>
      <h3 className="wide">{editingId?'اصلاح هزینه ثبت‌شده':'ثبت هزینه جدید'}</h3>
      <label>عنوان هزینه<input required maxLength={200} value={form.title} onChange={e=>setForm({...form,title:e.target.value})}/></label>
      <label>دسته‌بندی<select value={form.category} onChange={e=>setForm({...form,category:e.target.value})}>{Object.entries(cats).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
      <label>مبلغ (تومان)<NumericInput required type="text" inputMode="numeric" value={form.amount} onChange={e=>setForm({...form,amount:e.target.value})}/></label>
      <label>ماه تعلق هزینه (شمسی)
        <input required inputMode="numeric" dir="ltr" placeholder="1405/07" value={form.accountingMonth} onChange={e=>setForm({...form,accountingMonth:e.target.value})}/>
        <small>مثلاً هزینه برق مهر را ۱۴۰۵/۰۷ ثبت کنید؛ حتی اگر در آبان وارد نرم‌افزار می‌شود.</small>
      </label>
      <label>نوع هزینه<select value={form.costType} onChange={e=>setForm({...form,costType:e.target.value})}><option value="NORMAL">عادی / مربوط به ماه انتخاب‌شده</option><option value="HEAVY">سنگین / سرشکن از ماه انتخاب‌شده</option></select></label>
      {form.costType==='HEAVY'&&<label>تعداد ماه برای سرشکن شدن<NumericInput required type="text" inputMode="numeric" value={form.allocationMonths} onChange={e=>setForm({...form,allocationMonths:e.target.value})}/></label>}
      <label className="wide">توضیح<textarea value={form.note} onChange={e=>setForm({...form,note:e.target.value})}/></label>
      <button disabled={saving} type="submit">{saving?'در حال ذخیره...':editingId?'ثبت اصلاحات':'ثبت هزینه'}</button>
      {editingId&&<button type="button" className="ghost" disabled={saving} onClick={cancelEditing}>انصراف از ویرایش</button>}
    </form>
    <div className="panel"><h3>سوابق هزینه</h3>
      <p className="hint">ماه تعلق، مبنای محاسبه بهای تمام‌شده و سربار ماهانه است. تاریخ ثبت برای پیگیری سوابق حفظ می‌شود. سوابق قدیمی که ماه جداگانه نداشتند، بر اساس تاریخ سابقشان نمایش داده می‌شوند.</p>
      {rows.length===0?<Empty/>:<div className="report-table table-swipe"><table><thead><tr><th>عنوان</th><th>دسته</th><th>مبلغ</th><th>نوع</th><th>سرشکن</th><th>ماه تعلق</th><th>تاریخ ثبت</th><th>عملیات</th></tr></thead>
        <tbody>{rows.map(x=><tr key={x.id}><td>{x.title}</td><td>{cats[x.category]||x.category}</td><td>{formatToman(x.amount)}</td><td>{x.costType==='HEAVY'?'سنگین':'عادی'}</td><td>{x.costType==='HEAVY'?`${x.allocationMonths} ماه`:'—'}</td><td>{expenseMonth(x)}</td><td>{formatJalaliDateTime(x.expenseDate)}</td><td><button type="button" className="ghost" disabled={saving} onClick={()=>startEditing(x)}>اصلاح</button></td></tr>)}</tbody>
      </table></div>}
    </div>
  </Page>;
}

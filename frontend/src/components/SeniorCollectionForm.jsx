import {useEffect,useRef,useState} from 'react';
import api from '../services/api';
import NumericInput from './NumericInput';
import {ErrorBox,Empty} from './Ui';
import {formatToman,normalizeDigits} from '../utils/fa';
import {formatJalaliDateTime} from '../utils/jalali';
import {collectionMethodLabels,collectionStatusLabels} from '../utils/accessLabels';

const blank={customerId:'',amount:'',discountAmount:'',paymentMethod:'CASH',note:''};
export default function SeniorCollectionForm(){
  const [debtors,setDebtors]=useState([]),[history,setHistory]=useState([]),[form,setForm]=useState(blank);
  const [error,setError]=useState(null),[ok,setOk]=useState(''),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false);
  const locked=useRef(false),seq=useRef(0);
  async function load(){
    const request=++seq.current;setLoading(true);
    try{
      const [a,b]=await Promise.all([api.get('/collections/debtors'),api.get('/collections/mine')]);
      if(seq.current!==request)return;
      setDebtors(a.data);setHistory(b.data);
      setForm(f=>a.data.some(c=>c.id===f.customerId)?f:{...f,customerId:''});
    }catch(e){if(seq.current===request)setError(e)}
    finally{if(seq.current===request)setLoading(false)}
  }
  useEffect(()=>{load();return()=>{seq.current++}},[]);
  async function submit(e){
    e.preventDefault();
    if(locked.current)return;
    const amount=Number(normalizeDigits(form.amount||'0')),discount=Number(normalizeDigits(form.discountAmount||'0'));
    if(!debtors.some(c=>c.id===form.customerId)||![amount,discount].every(x=>Number.isSafeInteger(x)&&x>=0)||!Number.isSafeInteger(amount+discount)||amount+discount<=0){
      setError(new Error('مشتری و مبلغ معتبر را انتخاب کنید.'));return;
    }
    locked.current=true;setBusy(true);setError(null);setOk('');
    try{
      const {data}=await api.post('/collections/submit',{...form,amount,discountAmount:discount,note:form.note.trim()});
      setOk(data.status==='PENDING'?'درخواست ثبت شد و در انتظار تأیید مدیر است.':`درخواست قبلاً ثبت شده است: ${collectionStatusLabels[data.status]||data.status}`);
      setForm(blank);await load();
    }catch(e){setError(e)}
    finally{locked.current=false;setBusy(false)}
  }
  return <div className="panel">
    <div className="toolbar"><h3>ثبت درخواست وصول</h3><button type="button" className="ghost small" disabled={loading||busy} onClick={()=>{setError(null);load()}}>تازه‌سازی</button></div>
    <p className="hint">مبلغ دریافتی را وارد کنید. تا تأیید مدیر، هیچ مبلغی در حساب مشتری ثبت نمی‌شود.</p>
    <ErrorBox error={error}/>{ok&&<div className="success" role="status">{ok}</div>}
    <form className="form-grid" onSubmit={submit}>
      <label className="wide">مشتری بدهکار<select required value={form.customerId} disabled={loading||busy} onChange={e=>setForm(v=>({...v,customerId:e.target.value}))}><option value="">{loading?'در حال دریافت…':'انتخاب مشتری'}</option>{debtors.map(x=><option key={x.id} value={x.id}>{x.name}{x.phone?` — ${x.phone}`:''}</option>)}</select></label>
      <label>مبلغ وصول‌شده (تومان)<NumericInput inputMode="numeric" disabled={busy} value={form.amount} onChange={e=>setForm(v=>({...v,amount:e.target.value}))}/></label>
      <label>تخفیف پیشنهادی (اختیاری، تومان)<NumericInput inputMode="numeric" disabled={busy} value={form.discountAmount} onChange={e=>setForm(v=>({...v,discountAmount:e.target.value}))}/></label>
      <label>روش پرداخت<select disabled={busy} value={form.paymentMethod} onChange={e=>setForm(v=>({...v,paymentMethod:e.target.value}))}>{Object.entries(collectionMethodLabels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
      <label className="wide">توضیحات اختیاری<textarea maxLength={2000} disabled={busy} value={form.note} onChange={e=>setForm(v=>({...v,note:e.target.value}))}/></label>
      <button disabled={busy||loading||!form.customerId}>{busy?'در حال ارسال…':'ارسال برای تأیید مدیر'}</button>
    </form>
    <h3>۵۰ درخواست اخیر شما</h3>
    {!history.length?<Empty text={loading?'در حال دریافت…':'درخواستی ثبت نشده است.'}/>:<div className="report-table table-swipe"><table><thead><tr><th>مشتری</th><th>وجه دریافتی</th><th>تخفیف</th><th>زمان درخواست</th><th>وضعیت</th></tr></thead><tbody>{history.map(x=><tr key={x.id}><td>{x.customerName}</td><td>{formatToman(x.amount)}</td><td>{formatToman(x.discountAmount)}</td><td>{formatJalaliDateTime(x.submittedAt)}</td><td><span className={'message-status '+x.status.toLowerCase()}>{collectionStatusLabels[x.status]||x.status}</span></td></tr>)}</tbody></table></div>}
  </div>
}

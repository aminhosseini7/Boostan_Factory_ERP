import {useEffect,useRef,useState} from 'react';
import api from '../services/api';
import JalaliDateInput,{validateJalaliRange} from './JalaliDateInput';
import {ErrorBox,Empty} from './Ui';
import {formatGregorianDateString,formatJalaliDateTime} from '../utils/jalali';
import {requestTypes,requestStatuses} from '../utils/workforceLabels';

const blank={type:'LEAVE',from:'',to:'',note:''};
export default function EmployeeRequests(){
 const [rows,setRows]=useState([]),[form,setForm]=useState(blank),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[error,setError]=useState(null),[ok,setOk]=useState('');
 const lock=useRef(false);
 async function load(){setLoading(true);try{setRows((await api.get('/workforce/requests')).data)}catch(e){setError(e)}finally{setLoading(false)}}
 useEffect(()=>{load()},[]);
 const needsDate=['LEAVE','SHIFT_CHANGE','SHIFT_SWAP'].includes(form.type);
 function set(k,v){setForm(x=>({...x,[k]:v}))}
 async function submit(e){e.preventDefault();if(lock.current)return;setError(null);setOk('');lock.current=true;setBusy(true);
  try{
   const dates=validateJalaliRange(form.from,form.to||form.from);
   if((needsDate&&!dates.from)||(dates.to&&!dates.from)||!form.note.trim())throw new Error('تاریخ و توضیحات لازم را وارد کنید.');
   await api.post('/workforce/requests/submit',{type:form.type,from:dates.from||null,to:dates.to||null,note:form.note.trim()});
   setForm(blank);setOk('درخواست برای مدیر ارسال شد.');await load()
  }catch(e){setError(e)}finally{lock.current=false;setBusy(false)}
 }
 return <div className="panel"><div className="toolbar"><h3>ثبت درخواست جدید</h3><button type="button" className="ghost small" disabled={loading||busy} onClick={load}>تازه‌سازی</button></div>
  <ErrorBox error={error}/>{ok&&<div className="success">{ok}</div>}
  <form className="form-grid" onSubmit={submit}>
   <label>نوع درخواست<select value={form.type} disabled={busy} onChange={e=>set('type',e.target.value)}>{Object.entries(requestTypes).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
   <JalaliDateInput label={needsDate?'از تاریخ (الزامی)':'از تاریخ (اختیاری)'} value={form.from} onChange={v=>set('from',v)}/>
   <JalaliDateInput label="تا تاریخ (خالی = همان روز)" value={form.to} onChange={v=>set('to',v)}/>
   <label className="wide">شرح درخواست<textarea required maxLength={2000} value={form.note} onChange={e=>set('note',e.target.value)}/></label>
   <button disabled={busy}>{busy?'در حال ارسال…':'ارسال درخواست'}</button>
  </form>
  <h4>۱۰۰ درخواست اخیر</h4>{!rows.length?<Empty text={loading?'در حال دریافت…':'درخواستی ثبت نشده است.'}/>:rows.map(r=><article key={r.id} className="panel workforce-request"><div className="message-heading"><b>{requestTypes[r.type]||r.type}</b><span className={'message-status '+r.status.toLowerCase()}>{requestStatuses[r.status]}</span></div>
  <div className="hint">{formatJalaliDateTime(r.createdAt)}{r.from&&<> | {formatGregorianDateString(r.from)} تا {formatGregorianDateString(r.to)}</>}</div><div className="message-note">{r.note}</div>
  {r.decidedAt&&<div className="hint">پاسخ مدیریت: {formatJalaliDateTime(r.decidedAt)}{r.decisionNote&&<> — {r.decisionNote}</>}</div>}</article>)}
 </div>
}

import {useEffect,useRef,useState} from 'react';
import api from '../services/api';
import './ManagerMessages.css';
import {Page,ErrorBox,Empty} from '../components/Ui';
import {formatNumber,formatToman,paymentLabel,saleStatusLabel,shiftStatusLabel} from '../utils/fa';
import {formatGregorianDateString,formatJalaliDateTime} from '../utils/jalali';
import {collectionMethodLabels,collectionStatusLabels} from '../utils/accessLabels';

import {requestTypes,requestStatuses} from '../utils/workforceLabels';
const kinds={EMPLOYEE_REQUEST:'درخواست کارمند',SHIFT_START:'توضیحات شروع شیفت',SHIFT_END:'توضیحات پایان شیفت',SALE:'توضیحات فروش',COLLECTION:'درخواست وصول مطالبات'};
export default function ManagerMessages(){
  const [rows,setRows]=useState([]),[pending,setPending]=useState(false),[loading,setLoading]=useState(true),[hasMore,setHasMore]=useState(false);
  const [error,setError]=useState(null),[ok,setOk]=useState(''),[busy,setBusy]=useState(null),[notes,setNotes]=useState({});
  const [expandedId,setExpandedId]=useState(null);
  const seq=useRef(0),decisionLock=useRef(false);
  async function load(onlyPending=pending,append=false){
    const serial=++seq.current;setLoading(true);setError(null);
    const last=append?rows.at(-1):null;
    try{
      const params={pending:onlyPending?'1':'0',...(last?{beforeAt:last.createdAt,beforeId:last.id}:{})};
      const {data}=await api.get('/messages',{params});
      if(serial!==seq.current)return;
      setRows(v=>append?[...v,...data.filter(x=>!v.some(y=>y.id===x.id))]:data);
      setHasMore(data.length===50);
      if(!append)setExpandedId(id=>data.some(x=>x.id===id)?id:null);
    }catch(e){if(serial===seq.current)setError(e)}
    finally{if(serial===seq.current)setLoading(false)}
  }
  useEffect(()=>{load(false);return()=>{seq.current++}},[]);
  function selectFilter(next){if(next===pending)return;setPending(next);setExpandedId(null);setRows([]);setHasMore(false);setOk('');load(next)}
  async function decide(x,decision){
    if(decisionLock.current)return;
    const c=x.collection||x.employeeRequest;
    const employee=!!x.employeeRequest;
    if(!c||c.status!=='PENDING')return;
    const prompt=employee?(decision==='APPROVED'?'درخواست کارمند تأیید شود؟ هیچ تغییر خودکار مالی یا برنامه کاری انجام نمی‌شود.':'درخواست کارمند رد شود؟'):decision==='APPROVED'?`تأیید وصول ${formatToman(c.amount)} و تخفیف ${formatToman(c.discountAmount)} برای ${c.customerName}؟ این عملیات مالی ثبت خواهد شد.`:'رد درخواست وصول؟ هیچ ثبت مالی انجام نمی‌شود.';
    if(!window.confirm(prompt))return;
    decisionLock.current=true;setBusy(c.id);setError(null);setOk('');
    try{
      await api.post(`/messages/${employee?'employee-requests':'collections'}/${c.id}/decision`,{decision,note:notes[c.id]||''});
      setOk(employee?'نتیجه بررسی درخواست ثبت شد.':decision==='APPROVED'?'وصول تأیید و در حساب مشتری ثبت شد.':'درخواست رد شد؛ ثبت مالی انجام نشد.');
      setNotes(v=>({...v,[c.id]:''}));
      window.dispatchEvent(new Event('boostan:messages-changed'));
      await load(pending);
    }catch(e){setError(e)}
    finally{decisionLock.current=false;setBusy(null)}
  }
  async function acknowledge(x){
    if(decisionLock.current||x.isRead||x.collection||x.employeeRequest)return;
    decisionLock.current=true;setBusy(x.id);setError(null);setOk('');
    try{
      await api.post('/messages/acknowledge',{id:x.id});
      window.dispatchEvent(new Event('boostan:messages-changed'));
      setRows(v=>pending?v.filter(y=>y.id!==x.id):v.map(y=>y.id===x.id?{...y,isRead:true}:y));
      setOk('پیام خوانده‌شده ثبت شد.');
      // Refresh first page after removing a completed item; cursor remains valid.
      if(pending)await load(true);
    }catch(e){setError(e)}
    finally{decisionLock.current=false;setBusy(null)}
  }
  return <Page title="پیام‌ها" actions={<button type="button" className="ghost small" disabled={loading||!!busy} onClick={()=>load()}>تازه‌سازی</button>}>
    <div className="toolbar message-filters"><button type="button" className={!pending?'active-action':'ghost'} disabled={!!busy} onClick={()=>selectFilter(false)}>همه پیام‌ها</button><button type="button" className={pending?'active-action':'ghost'} disabled={!!busy} onClick={()=>selectFilter(true)}>نیازمند بررسی</button></div>
    <ErrorBox error={error}/>{ok&&<div className="success" role="status">{ok}</div>}
    {loading&&!rows.length?<Empty text="در حال دریافت پیام‌ها…"/>:!rows.length?<Empty text={pending?'پیام نیازمند بررسی وجود ندارد.':'پیامی وجود ندارد.'}/>:<div className="panel manager-message-list">{rows.map(x=>{
      const c=x.collection,e=x.employeeRequest,s=x.sale,r=x.shift;
      const expanded=expandedId===x.id;
      const title=e?(requestTypes[e.type]||kinds[x.kind]):(kinds[x.kind]||x.kind);
      const summary=s?[s.customerName||'مشتری متفرقه',...(s.items||[]).slice(0,2).map(i=>i.productName+' × '+formatNumber(i.quantity)),formatToman(s.totalAmount)].join(' · '):r?[r.shiftName,r.productName,r.shiftDate&&formatGregorianDateString(r.shiftDate)].filter(Boolean).join(' · '):c?c.customerName+' · '+formatToman(c.amount):e&&e.from?formatGregorianDateString(e.from)+' تا '+formatGregorianDateString(e.to):'';
      return <article className={'manager-message manager-message-row'+(!x.isRead?' message-needs-action':'')} key={x.id}>
        <button type="button" className="message-row-toggle" aria-expanded={expanded} aria-controls={expanded?'message-detail-'+x.id:undefined} disabled={!!busy} onClick={()=>setExpandedId(id=>id===x.id?null:x.id)}>
          <span className="message-row-main"><span className="message-row-heading"><strong>{title}</strong><span className="message-row-meta">{x.senderName} — {formatJalaliDateTime(x.createdAt)}</span></span>{(summary||x.note)&&<span className="message-row-preview" title={[summary,x.note].filter(Boolean).join(' — ')}>{[summary,x.note].filter(Boolean).join(' — ')}</span>}</span>
          {(c||e)&&<span className={'message-status '+(c||e).status.toLowerCase()}>{e?requestStatuses[e.status]:collectionStatusLabels[c.status]||c.status}</span>}
          {!c&&!e&&<span className={'message-status '+(x.isRead?'read':'pending')}>{x.isRead?'خوانده شد':'خوانده‌نشده'}</span>}
          <span className="message-row-chevron" aria-hidden="true">{expanded?'−':'＋'}</span>
        </button>
        {expanded&&<div className="message-row-body" id={'message-detail-'+x.id}>
        {c&&<div className="message-details">
          <div>مشتری: <b>{c.customerName}</b></div><div>وجه دریافتی: <b>{formatToman(c.amount)}</b></div><div>تخفیف پیشنهادی: <b>{formatToman(c.discountAmount)}</b></div>
          <div>روش پرداخت: <b>{collectionMethodLabels[c.paymentMethod]||c.paymentMethod}</b></div>
          <div>مانده فعلی مشتری: <b>{c.currentBalance==null?'نامشخص':formatToman(c.currentBalance)}</b></div>
        </div>}
        {e&&<div className="message-details"><div>نوع: <b>{requestTypes[e.type]||e.type}</b></div>{e.from&&<div>بازه: {formatGregorianDateString(e.from)} تا {formatGregorianDateString(e.to)}</div>}</div>}
        {s&&<>
          <div className="message-details">
            <div>مشتری: <b>{s.customerName||'مشتری متفرقه'}</b></div>
            <div>زمان فروش: <b>{formatJalaliDateTime(s.soldAt)}</b></div>
            <div>ثبت‌کننده فروش: <b>{s.enteredByName||'—'}</b></div>
            <div>مبلغ فروش: <b>{formatToman(s.totalAmount)}</b></div>
            <div>تخفیف: <b>{formatToman(s.discountAmount)}</b></div>
            <div>نوع پرداخت: <b>{s.paymentType==='MIXED'?'ترکیبی / بخشی نسیه':paymentLabel[s.paymentType]||s.paymentType}</b></div>
            <div>دریافت ثبت‌شده در فروش: <b>{formatToman(s.paymentAmount)}</b></div>
            <div>وضعیت فروش: <b>{saleStatusLabel[s.status]||s.status}</b></div>
            <div>مبلغ مرجوعی: <b>{formatToman(s.returnedAmount)}</b></div>
            <div>فروش خالص: <b>{formatToman(s.netTotal)}</b></div>
          </div>
          <div className="message-invoice-wrap"><table className="message-invoice"><thead><tr><th>محصول</th><th>تعداد</th><th>قیمت واحد</th><th>مبلغ</th></tr></thead><tbody>{(s.items||[]).map(i=><tr key={i.id}><td>{i.productName}</td><td>{formatNumber(i.quantity)}</td><td>{formatToman(i.unitPrice)}</td><td>{formatToman(i.lineTotal)}</td></tr>)}</tbody></table></div>
          <p className="hint">جزئیات فعلی فاکتور؛ اصلاحات و مرجوعی‌های بعدی در ارقام منعکس می‌شوند. توضیح اصلی پیام بدون تغییر باقی می‌ماند.</p>
        </>}
        {r&&<div className="message-details">
          <div>شیفت: <b>{r.shiftName}</b></div><div>تاریخ شیفت: <b>{formatGregorianDateString(r.shiftDate)}</b></div>
          <div>مسئول شیفت: <b>{r.operatorName}</b></div><div>محصول: <b>{r.productName}</b></div>
          <div>زمان شروع: <b>{formatJalaliDateTime(r.startedAt)}</b></div><div>کانتر شروع: <b>{formatNumber(r.startCounter)}</b></div>
          {x.kind==='SHIFT_END'&&<><div>زمان ثبت معیوب: <b>{formatJalaliDateTime(r.defectRecordedAt)}</b></div><div>معیوب: <b>{r.defects==null?'—':formatNumber(r.defects)}</b></div><div>کانتر پایان: <b>{r.endCounter==null?'—':formatNumber(r.endCounter)}</b></div><div>تولید سالم: <b>{r.goodQuantity==null?'—':formatNumber(r.goodQuantity)}</b></div></>}
          <div>وضعیت فعلی: <b>{shiftStatusLabel[r.status]||r.status}</b></div>
        </div>}
        {x.note&&<div className="message-note"><b>توضیح: </b>{x.note}</div>}
        {!c&&!e&&!s&&!r&&<p className="hint">جزئیات عملیات اصلی در دسترس نیست؛ متن پیام حفظ شده است.</p>}

        {!c&&!e&&<div className="hint message-ref">{s?'شناسه فاکتور':'شناسه عملیات'}: <bdi>{x.sourceId}</bdi></div>}
        {!c&&!e&&!x.isRead&&<div className="message-ack"><button type="button" className="small" disabled={!!busy||loading} onClick={()=>acknowledge(x)}>{busy===x.id?'در حال ثبت…':'✓ خوانده شد'}</button></div>}
        {c?.status==='PENDING'&&<div className="message-decision">
          <label>توضیح بررسی (اختیاری)<textarea maxLength={2000} disabled={!!busy} value={notes[c.id]||''} onChange={e=>setNotes(v=>({...v,[c.id]:e.target.value}))}/></label>
          <div className="toolbar"><button type="button" disabled={!!busy||loading} onClick={()=>decide(x,'APPROVED')}>{busy===c.id?'در حال بررسی…':'تأیید و ثبت وصول'}</button><button type="button" className="danger" disabled={!!busy||loading} onClick={()=>decide(x,'REJECTED')}>رد درخواست</button></div>
        </div>}
        {e?.status==='PENDING'&&<div className="message-decision">
          <label>پاسخ مدیر (اختیاری)<textarea maxLength={2000} disabled={!!busy} value={notes[e.id]||''} onChange={x=>setNotes(v=>({...v,[e.id]:x.target.value}))}/></label>
          <div className="toolbar"><button type="button" disabled={!!busy||loading} onClick={()=>decide(x,'APPROVED')}>تأیید درخواست</button><button type="button" className="danger" disabled={!!busy||loading} onClick={()=>decide(x,'REJECTED')}>رد درخواست</button></div>
          <p className="hint">تأیید این درخواست به‌تنهایی شیفت، مانده، حقوق یا موجودی را تغییر نمی‌دهد.</p>
        </div>}
        {e&&e.status!=='PENDING'&&<p className="hint">بررسی: {e.decidedByName||'—'} — {e.decidedAt?formatJalaliDateTime(e.decidedAt):'—'}{e.decisionNote&&<> — {e.decisionNote}</>}</p>}
        {c&&c.status!=='PENDING'&&<p className="hint">بررسی: {c.decidedByName||'—'} — {c.decidedAt?formatJalaliDateTime(c.decidedAt):'—'}{c.decisionNote&&<> — {c.decisionNote}</>}</p>}
        </div>}
      </article>
    })}</div>}
    {hasMore&&<button type="button" className="ghost" disabled={loading||!!busy} onClick={()=>load(pending,true)}>{loading?'در حال دریافت…':'پیام‌های قدیمی‌تر'}</button>}
  </Page>
}

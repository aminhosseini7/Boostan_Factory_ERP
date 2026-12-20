import {useEffect,useRef,useState} from 'react';
import {Link} from 'react-router-dom';
import api from '../services/api';
import JalaliDateInput from '../components/JalaliDateInput';
import NumericInput from '../components/NumericInput';
import {Page,ErrorBox,Empty} from '../components/Ui';
import {formatGregorianDateString,formatJalaliDateTime,todayJalali,jalaliToGregorianDate,gregorianKeyToJalali} from '../utils/jalali';
import {normalizeDigits} from '../utils/fa';
import {planKinds} from '../utils/workforceLabels';
import {roleLabels} from '../utils/accessLabels';

const jd=iso=>normalizeDigits(gregorianKeyToJalali(iso));
const date=jalaliToGregorianDate;
const tomorrow=()=>{const d=new Date(date(todayJalali())+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+1);return jd(d.toISOString().slice(0,10))};
const newShift=()=>({key:crypto.randomUUID(),shiftId:null,name:'',startTime:'',endTime:'',enabled:true,initialZone:1});
const cleanRow=s=>({key:s.id,shiftId:s.id,name:s.name,startTime:s.startTime||'',endTime:s.endTime||'',enabled:s.enabled,initialZone:s.initialZone??null,expectedVersionId:s.versionId||null,expectedVersionAt:s.versionAt||null});
const blankAssign={shiftId:'',userId:'',kind:'PERMANENT',from:'',to:'',reason:''};
const shiftTime=x=>x.startTime&&x.endTime?`${x.startTime} تا ${x.endTime}${x.endTime<x.startTime?' (روز بعد)':''}`:'—';
export default function Workforce(){
 const [tab,setTab]=useState('assign'),[preview,setPreview]=useState(todayJalali),[data,setData]=useState(null),[draft,setDraft]=useState([]),[assign,setAssign]=useState({...blankAssign,from:todayJalali()}),[reason,setReason]=useState(''),[cancel,setCancel]=useState(null),[finish,setFinish]=useState(null),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[error,setError]=useState(null),[ok,setOk]=useState('');
 const seq=useRef(0),lock=useRef(false);
 async function load(day=preview){
  const serial=++seq.current;setLoading(true);setError(null);
  try{const {data:r}=await api.get('/workforce',{params:{day:date(day)}});if(seq.current!==serial)return;setData(r);setDraft(r.shifts.filter(x=>x.versionId).map(cleanRow));}
  catch(e){if(seq.current===serial)setError(e)}finally{if(seq.current===serial)setLoading(false)}
 }
 useEffect(()=>{load();return()=>{seq.current++}},[]);
 async function run(fn,msg){if(lock.current)return;lock.current=true;setBusy(true);setError(null);setOk('');try{await fn();setOk(msg);await load()}catch(e){setError(e)}finally{lock.current=false;setBusy(false)}}
 function openTab(t){setTab(t);setOk('');setError(null);setCancel(null);setFinish(null);const next=t==='schedule'?tomorrow():todayJalali();setPreview(next);if(t==='assign')setAssign(x=>({...x,from:next}));load(next)}
 const ready=data&&!loading&&!busy&&(()=>{try{return data.day===date(preview)}catch{return false}})();
 function updateDraft(key,k,v){setDraft(rows=>rows.map(x=>x.key===key?{...x,[k]:v}:x))}
 function saveSchedules(e){e.preventDefault();if(!ready)return;
 const base=new Map(data.shifts.map(s=>[s.id,cleanRow(s)]));
 const rows=draft.filter(r=>!r.shiftId||JSON.stringify(r)!==JSON.stringify(base.get(r.shiftId)));
 if(!rows.length){setError(new Error('تغییری در برنامه ایجاد نشده است.'));return}
 if(data.day<=data.today){setError(new Error('تغییر ساعت از فردا به بعد مجاز است.'));return}
 if(!window.confirm('تغییر برنامه از تاریخ انتخاب‌شده ثبت شود؟ سوابق قبل حفظ می‌شوند.'))return;
 run(async()=>{await api.post('/workforce/schedules',{effectiveFrom:data.day,rows,reason});setReason('')},'برنامه ساعات و نظافت ذخیره شد.')
 }
 function saveAssign(e){e.preventDefault();if(!ready)return;
 try{const from=date(assign.from),to=assign.kind==='TEMPORARY'?date(assign.to||assign.from):null;
 if(!window.confirm(assign.kind==='TEMPORARY'?'جانشینی موقت در بازه انتخاب‌شده ثبت شود؟':'مسئولیت از تاریخ انتخاب‌شده منتقل شود؟'))return;
 run(async()=>{await api.post('/workforce/responsibility',{...assign,userId:assign.userId==='VACANT'?null:assign.userId,from,to});setAssign({...blankAssign,from:preview})},'برنامه مسئولیت ثبت شد.')
 }catch(e){setError(e)}
 }
 function saveCancel(e){e.preventDefault();if(!cancel)return;try{const from=date(cancel.from);if(!window.confirm('لغو یا پایان جانشینی از تاریخ انتخاب‌شده؟'))return;
 run(async()=>{await api.post('/workforce/responsibility/'+cancel.id+'/cancel',{from,reason:cancel.reason});setCancel(null)},'لغو برنامه ثبت شد.')
 }catch(e){setError(e)}}
 function saveFinish(e){e.preventDefault();if(!finish)return;if(!window.confirm('معیوب این شیفت به نام مسئول اصلی ثبت شود؟ اگر کانتر پایان ثبت شده باشد، تولید نهایی می‌شود.'))return;
 run(async()=>{await api.post('/workforce/finish',{runId:finish.id,defects:finish.defects,note:finish.note});setFinish(null)},'پایان شیفت با ثبت علت و حفظ مسئول اصلی تکمیل شد.')
 }
 return <Page title="مدیریت کارکنان و شیفت‌ها" actions={<Link className="ghost users-workforce-link" to="/users">بازگشت به کاربران</Link>}>
 <div className="toolbar message-filters">{[['assign','مسئولیت و جانشینی'],['schedule','تعریف شیفت، ساعت و نظافت'],['open','شیفت‌های باز'],['history','تاریخچه']].map(([k,v])=><button key={k} type="button" disabled={busy} className={tab===k?'active-action':'ghost'} onClick={()=>openTab(k)}>{v}</button>)}</div>
 <ErrorBox error={error}/>{ok&&<div className="success">{ok}</div>}
 <div className="panel form-grid"><JalaliDateInput label={tab==='schedule'?'تاریخ اثر برنامه (از فردا)':'تاریخ عملیاتی نمایش'} value={preview} onChange={setPreview}/><button disabled={busy||loading} type="button" onClick={()=>load()}>نمایش برنامه این تاریخ</button><p className="wide hint">تاریخ عملیاتی شیفت شب، تاریخ شروع آن است؛ حتی اگر پایان بعد از نیمه‌شب باشد.</p></div>
 {!data?<Empty text={loading?'در حال دریافت…':'برنامه دریافت نشد.'}/>:<>
 <div className="panel"><h3>برنامه {formatGregorianDateString(data.day)}</h3><div className="report-table table-swipe"><table><thead><tr><th>شیفت</th><th>ساعت</th><th>مسئول</th><th>وضعیت</th></tr></thead><tbody>{data.shifts.map(s=><tr key={s.id}><td>{s.name}</td><td>{shiftTime(s)}</td><td>{s.operatorName||'بدون مسئول'}</td><td>{s.runId?'کانتر ثبت شده':s.enabled?'برنامه فعال':'غیرفعال'}</td></tr>)}</tbody></table></div></div>
 {tab==='schedule'&&<form className="panel" onSubmit={saveSchedules}><h3>ویرایش گروهی ساعات و نظافت</h3><p className="hint">ساعات شیفت‌های مجاور را در یک مرحله اصلاح کنید تا تداخل نداشته باشند. ناحیه پایه با چرخه ۱۰ روزه فعلی می‌چرخد و به جانشین همان شیفت منتقل می‌شود. فاصله بین شیفت‌ها مجاز است ولی در آن بازه اپراتوری مسئول ثبت فروش نیست.</p>{draft.map(r=><div key={r.key} className="form-grid workforce-schedule-row">
 {r.shiftId?<b className="wide">{r.name}</b>:<label className="wide">نام شیفت جدید<input required maxLength={50} value={r.name} onChange={e=>updateDraft(r.key,'name',e.target.value)}/></label>}
 <label>شروع<input type="time" required value={r.startTime} onChange={e=>updateDraft(r.key,'startTime',e.target.value)}/></label><label>پایان<input type="time" required value={r.endTime} onChange={e=>updateDraft(r.key,'endTime',e.target.value)}/></label>
 <label>ناحیه پایه نظافت<select value={r.initialZone??''} onChange={e=>updateDraft(r.key,'initialZone',e.target.value?Number(e.target.value):null)}><option value="">پیش‌فرض قبلی کاربر</option>{[1,2,3].map(n=><option key={n} value={n}>Zone {n}</option>)}</select></label>
 <label>وضعیت<select value={r.enabled?'1':'0'} onChange={e=>updateDraft(r.key,'enabled',e.target.value==='1')}><option value="1">فعال</option><option value="0">غیرفعال</option></select></label>
 {!r.shiftId&&<button type="button" className="ghost" onClick={()=>setDraft(x=>x.filter(y=>y.key!==r.key))}>حذف از فرم</button>}
 </div>)}<div className="form-grid"><button className="ghost" type="button" disabled={!ready} onClick={()=>setDraft(x=>[...x,newShift()])}>افزودن شیفت</button><label className="wide">علت تغییر<input required maxLength={500} value={reason} onChange={e=>setReason(e.target.value)}/></label><button disabled={!ready||data.day<=data.today}>ثبت برنامه از تاریخ انتخاب‌شده</button></div></form>}
 {tab==='assign'&&<><form className="panel form-grid" onSubmit={saveAssign}><h3 className="wide">تعیین مسئولیت</h3>
 <label>شیفت<select required value={assign.shiftId} onChange={e=>setAssign(x=>({...x,shiftId:e.target.value}))}><option value="">انتخاب کنید</option>{data.shifts.filter(s=>s.enabled).map(s=><option key={s.id} value={s.id}>{s.name} — {s.operatorName||'بدون مسئول'}</option>)}</select></label>
 <label>نوع<select value={assign.kind} onChange={e=>setAssign(x=>({...x,kind:e.target.value,to:'',userId:''}))}>{Object.entries(planKinds).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
 <label>کاربر<select required value={assign.userId} onChange={e=>setAssign(x=>({...x,userId:e.target.value}))}><option value="">انتخاب کنید</option>{assign.kind==='PERMANENT'&&<option value="VACANT">عمداً بدون مسئول</option>}{data.workers.map(u=><option key={u.id} value={u.id}>{u.name} — {roleLabels[u.role]}</option>)}</select></label>
 <JalaliDateInput label="تاریخ شروع مسئولیت" value={assign.from} onChange={v=>setAssign(x=>({...x,from:v}))}/>
 {assign.kind==='TEMPORARY'&&<JalaliDateInput label="آخرین روز جانشینی (خالی = همان روز)" value={assign.to} onChange={v=>setAssign(x=>({...x,to:v}))}/>}
 <label className="wide">علت<input required maxLength={500} value={assign.reason} onChange={e=>setAssign(x=>({...x,reason:e.target.value}))}/></label>
 <p className="wide hint">شیفتی که کانتر یا فروش آن ثبت شده یا پایان یافته، قابل انتقال نیست. جانشین پس از پایان بازه به‌طور خودکار از مسئولیت خارج می‌شود.</p><button disabled={!ready}>ثبت مسئولیت</button>
 </form><div className="panel"><h3>برنامه‌های ثبت‌شده</h3>{!data.plans.length?<Empty/>:data.plans.map(p=><article className="workforce-plan" key={p.id}><div><b>{p.shiftName} — {planKinds[p.kind]}</b><p>{p.userName||'بدون مسئول'} | {formatGregorianDateString(p.from)}{p.to&&<> تا {formatGregorianDateString(p.to)}</>}{p.cancelledAt&&' — لغوشده'}</p><p className="hint">{p.reason}</p></div>{!p.cancelledAt&&(p.kind==='PERMANENT'?p.from>=data.today:p.to>=data.today)&&<button disabled={busy} className="ghost small" onClick={()=>setCancel({...p,from:jd(p.from>=data.today?p.from:data.today),reason:''})}>{p.kind==='TEMPORARY'?'لغو / پایان زودتر':'لغو برنامه آینده'}</button>}</article>)}
 {cancel&&<form className="form-grid" onSubmit={saveCancel}><h4 className="wide">لغو برنامه {cancel.shiftName}</h4><JalaliDateInput label="لغو از تاریخ" value={cancel.from} onChange={v=>setCancel(x=>({...x,from:v}))}/><label>علت<input required maxLength={500} value={cancel.reason} onChange={e=>setCancel(x=>({...x,reason:e.target.value}))}/></label><button disabled={busy}>تأیید لغو</button><button type="button" className="ghost" onClick={()=>setCancel(null)}>انصراف</button></form>}</div></>}
 {tab==='open'&&<div className="panel"><h3>شیفت‌های هنوز نهایی‌نشده</h3>{!data.openRuns.length?<Empty/>:data.openRuns.map(r=><article className="workforce-plan" key={r.id}><div><b>{r.shiftName} — {r.operatorName}</b><p>{formatGregorianDateString(r.shiftDate)} | {r.defects==null?'معیوب ثبت نشده':'در انتظار کانتر / نهایی‌سازی'}</p></div>{r.defects==null&&<button type="button" className="ghost small" disabled={busy} onClick={()=>setFinish({...r,defects:'',note:''})}>تکمیل معیوب توسط مدیر</button>}</article>)}{finish&&<form className="form-grid" onSubmit={saveFinish}><h4 className="wide">{finish.operatorName} — {finish.shiftName}</h4><label>معیوب<NumericInput required value={finish.defects} onChange={e=>setFinish(x=>({...x,defects:e.target.value}))}/></label><label>علت تکمیل (الزامی)<textarea required minLength={5} maxLength={2000} value={finish.note} onChange={e=>setFinish(x=>({...x,note:e.target.value}))}/></label><p className="wide hint">نام مسئول اصلی و سوابق تولید تغییر نمی‌کند. مدیر نظافت را به جای اپراتور تأیید نمی‌کند.</p><button disabled={busy}>ثبت معیوب</button><button type="button" className="ghost" onClick={()=>setFinish(null)}>انصراف</button></form>}</div>}
 {tab==='history'&&<><div className="panel"><h3>تاریخچه ساعات و ناحیه نظافت</h3><div className="report-table table-swipe"><table><thead><tr><th>شیفت</th><th>از تاریخ</th><th>ساعت</th><th>ناحیه پایه</th><th>وضعیت</th></tr></thead><tbody>{data.scheduleHistory.map((s,i)=><tr key={s.shiftId+'-'+i}><td>{s.shiftName}</td><td>{s.effectiveFrom==='1900-01-01'?'برنامه قبلی':formatGregorianDateString(s.effectiveFrom)}</td><td>{shiftTime(s)}</td><td>{s.initialZone??'پیش‌فرض'}</td><td>{s.enabled?'فعال':'غیرفعال'}</td></tr>)}</tbody></table></div></div><div className="panel"><h3>انتساب‌های قبل از ارتقا (فقط نمایش)</h3><div className="report-table table-swipe"><table><thead><tr><th>شیفت</th><th>کاربر</th><th>شروع</th><th>پایان</th><th>وضعیت</th></tr></thead><tbody>{data.legacy.map(r=><tr key={r.id}><td>{r.shiftName}</td><td>{r.userName}</td><td>{formatGregorianDateString(r.from)}</td><td>{r.to?formatGregorianDateString(r.to):'—'}</td><td>{r.active?'فعال در ساختار قبلی':'غیرفعال'}</td></tr>)}</tbody></table></div><p className="hint">برنامه‌های جدید در تب مسئولیت و جانشینی قابل مشاهده‌اند؛ جزئیات هر تغییر در دفتر فعالیت‌ها ذخیره می‌شوند.</p></div></>}
 </>}
 </Page>
}

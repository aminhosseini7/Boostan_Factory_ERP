import {useEffect,useRef,useState} from 'react';
import api from '../services/api';
import {Page,ErrorBox,Empty} from '../components/Ui';
import SaleEntry from '../components/SaleEntry';
import ManagerSaleEditor from '../components/ManagerSaleEditor';
import JalaliDateInput from '../components/JalaliDateInput';
import {formatJalaliDateTime,todayJalali} from '../utils/jalali';
import {salesPeriod,salesMonthDays,salesRange} from '../utils/salesDateFilter';
import {formatToman,paymentLabel,saleStatusLabel} from '../utils/fa';

export default function Sales(){
 const [customers,setCustomers]=useState([]),[products,setProducts]=useState([]),[sales,setSales]=useState([]);
 const [error,setError]=useState(null),[ok,setOk]=useState(''),[busy,setBusy]=useState(false);
 const [query,setQuery]=useState(''),[from,setFrom]=useState(''),[to,setTo]=useState('');
 const [enteredBy,setEnteredBy]=useState('');
 const [creators,setCreators]=useState([]);
 const [selected,setSelected]=useState(''),[searching,setSearching]=useState(false);

 const [mode,setMode]=useState('period'),[period,setPeriod]=useState({year:'',month:'',day:''});
 const [pageInfo,setPageInfo]=useState({total:0,page:1,pageSize:100});
 const [applied,setApplied]=useState(null);
 const requestVersion=useRef(0),activeParams=useRef(null);
 const currentYear=Number(todayJalali().slice(0,4));
 const years=Array.from({length:Math.max(1410,currentYear)-1405+1},(_,i)=>1405+i);
 const months=['فروردین','اردیبهشت','خرداد','تیر','مرداد','شهریور','مهر','آبان','آذر','دی','بهمن','اسفند'];
 const recent=()=>({since:new Date(Date.now()-50*60*60*1000).toISOString()});
 const nf=v=>Number(v).toLocaleString('fa-IR');
 async function loadCatalog(){
  try{
   const [c,p]=await Promise.all([api.get('/customers'),api.get('/products')]);
   setCustomers(c.data.filter(x=>x.isActive));setProducts(p.data);
  }catch(e){setError(e)}
 }
 async function load(options,page=1,pageSize=pageInfo.pageSize){
  const params=options??activeParams.current??recent();
  activeParams.current=params;
  const version=++requestVersion.current;
  setSearching(true);setError(null);
  try{
   const {data}=await api.get('/sales/search',{params:{...params,page,pageSize}});
   if(version!==requestVersion.current)return;
   if(!Array.isArray(data?.rows)||!Number.isSafeInteger(data.total))throw new Error('پاسخ جستجوی فروش معتبر نیست؛ نسخه API را بررسی کنید.');
   setSales(data.rows);setPageInfo({total:data.total,page:data.page,pageSize:data.pageSize});setApplied(params);
   setCreators(previous=>{
    const byId=new Map(previous.map(person=>[person.id,person]));
    for(const record of data.rows){
     if(record.enteredBy)byId.set(record.enteredBy,{id:record.enteredBy,fullName:record.enteredByName||byId.get(record.enteredBy)?.fullName||'ثبت‌کننده بدون نام'});
    }
    return [...byId.values()].sort((a,b)=>a.fullName.localeCompare(b.fullName,'fa'));
   });
  }catch(e){if(version===requestVersion.current){setSales([]);setApplied(null);setPageInfo({total:0,page:1,pageSize});setError(e)}}
  finally{if(version===requestVersion.current)setSearching(false)}
 }
 async function refresh(){
  await Promise.all([loadCatalog(),load(activeParams.current?.since?recent():undefined,pageInfo.page)]);
 }
 useEffect(()=>{
  loadCatalog();load(recent());
  // This manager-only endpoint supplies all registered users, including ones
  // with no sale in the default 50-hour search window.
  api.get('/users').then(response=>{
   setCreators(previous=>{
    const byId=new Map(previous.map(person=>[person.id,person]));
    for(const person of response.data||[]){
     if(person.id)byId.set(person.id,{id:person.id,fullName:person.fullName||byId.get(person.id)?.fullName||'ثبت‌کننده بدون نام'});
    }
    return [...byId.values()].sort((a,b)=>a.fullName.localeCompare(b.fullName,'fa'));
   });
  }).catch(()=>{}); // Sales still works if the users list is unavailable.
 },[]);

 function runSearch(nextMode=mode,nextPeriod=period){
  try{
   const range=nextMode==='period'?salesPeriod(nextPeriod):salesRange(from,to);
   return load({q:query.trim()||undefined,enteredBy:enteredBy||undefined,...range});
  }catch(e){setError(e)}
 }
 function search(e){e.preventDefault();runSearch()}
 function changePeriod(field,value){
  const next={...period,[field]:value};
  if(!next.month)next.day='';
  if(next.day&&Number(next.day)>salesMonthDays(Number(next.year)||currentYear,Number(next.month)))next.day='';
  setPeriod(next);runSearch('period',next);
 }
 function clearSearch(){
  setFrom('');setTo('');setQuery('');setEnteredBy('');setPeriod({year:'',month:'',day:''});setMode('period');load(recent());
 }
 const pages=Math.max(1,Math.ceil(pageInfo.total/pageInfo.pageSize));
 const visibleStart=pageInfo.total?(pageInfo.page-1)*pageInfo.pageSize+1:0;
 const visibleEnd=visibleStart?sales.length+visibleStart-1:0;

 function saleQuantity(x){
 return x.quantity==null?'—':Number(x.quantity).toLocaleString('fa-IR');
}

function saleProductCodes(sale){
  // Product names in the sales API and product codes in /products both
  // refer to the current products catalog. Never guess when a name is ambiguous.
  const names=Array.isArray(sale.productNames)
    ? sale.productNames
    : (sale.productNames ? [sale.productNames] : []);
  if(!names.length)return '—';
  return names.map(name=>{
    const matches=products.filter(product=>product.name===name);
    return matches.length===1 && String(matches[0].code??'').trim()
      ? String(matches[0].code).trim()
      : '—';
  }).join('، ');
}

 return <Page title="فروش">
 <ErrorBox error={error}/>
 {ok&&<div className="success">{ok}</div>}

 <SaleEntry products={products.filter(x=>x.isActive)} customers={customers}
 setCustomers={setCustomers} onSaved={refresh} busy={busy}
 setBusy={setBusy} setError={setError} setOk={setOk}
 allowDuplicateOverride/>

 <div className="panel">
 <h3>جستجوی فروش برای اصلاح توسط مدیر</h3>

 <form className="toolbar manager-date-toolbar" onSubmit={search}>
 <label>مشتری / تلفن یا شناسه فاکتور
 <input value={query} onChange={e=>setQuery(e.target.value)} placeholder="جستجو"/>
 </label>

 <label>ثبت‌کننده
 <select value={enteredBy} onChange={e=>setEnteredBy(e.target.value)}>
 <option value="">همه</option>
 {creators.map(person=><option key={person.id} value={person.id}>{person.fullName}</option>)}
 </select>
 </label>

 <label>نوع فیلتر تاریخ<select value={mode} onChange={e=>setMode(e.target.value)}>
 <option value="period">روز، ماه یا سال</option><option value="range">بازه دلخواه</option>
 </select></label>
 {mode==='period'?<>
 <label>سال<select value={period.year} onChange={e=>changePeriod('year',e.target.value)}>
 <option value="">انتخاب سال (پیش‌فرض سال جاری برای ماه)</option>{years.map(y=><option key={y} value={y}>{y.toLocaleString('fa-IR',{useGrouping:false})}</option>)}</select></label>
 <label>ماه<select value={period.month} onChange={e=>changePeriod('month',e.target.value)}>
 <option value="">همه ماه‌ها</option>{months.map((m,i)=><option key={m} value={i+1}>{m}</option>)}</select></label>
 <label>روز<select disabled={!period.month} value={period.day} onChange={e=>changePeriod('day',e.target.value)}>
 <option value="">همه روزها</option>{Array.from({length:salesMonthDays(Number(period.year)||currentYear,Number(period.month))},(_,i)=>i+1).map(d=><option key={d} value={d}>{nf(d)}</option>)}</select></label>
 </>:<>
 <JalaliDateInput label="از تاریخ" allowPartial value={from} onChange={setFrom}/>
 <JalaliDateInput label="تا تاریخ" allowPartial value={to} onChange={setTo}/>
 </>}

 <button disabled={searching}>{searching?'در حال جستجو...':'جستجو'}</button>
 <button type="button" className="ghost" onClick={clearSearch}>پاک کردن</button>
 </form>

 {searching?<p role="status">در حال دریافت نتایج…</p>:applied&&<div className="sales-results-summary" role="status">
 <strong>تعداد کل رکوردها: {nf(pageInfo.total)}</strong>
 <span>{applied.since?'فروش‌های ۵۰ ساعت اخیر':applied.from||applied.to?'بازه انتخاب‌شده':'تمام تاریخ‌ها'}</span>
 </div>}
 {!searching&&applied&&sales.length===0?<Empty text="فروش منطبق با فیلتر وجود ندارد"/>:
 !searching&&applied&&sales.length>0&&
 <div className="report-table recent-scroll"><table>
 <thead><tr>
 <th>مشتری</th><th>کد سبد</th><th>تعداد</th><th>تخفیف (تومان)</th><th>مبلغ خالص</th><th>پرداخت</th>
 <th>ثبت‌کننده</th><th>اپراتور</th><th>وضعیت</th><th>زمان</th><th>اصلاح</th>
 </tr></thead>
 <tbody>
 {sales.map(x=><tr key={x.id}>
 <td>{x.customerName||'فروش نقدی'}</td>
 <td title={Array.isArray(x.productNames)?x.productNames.join('، '):String(x.productNames||'')}>{saleProductCodes(x)}</td>
 <td>{saleQuantity(x)}</td>
 <td>{Number(x.discountAmount??0).toLocaleString('fa-IR')}</td>
 <td>{formatToman(x.netTotal)}</td>
 <td>{paymentLabel[x.paymentType]||x.paymentType}</td>
 <td>{x.enteredByName||'-'}</td>
 <td>{x.operatorName||(x.shiftOperatorStatus==='NO_OPERATOR'?'بدون اپراتور شیفت':'شیفت نامشخص')}</td>
 <td>{saleStatusLabel[x.status]||'فعال'}</td>
 <td>{formatJalaliDateTime(x.soldAt)}</td>
 <td><button type="button" className="small" onClick={()=>setSelected(x.id)}>اصلاح</button></td>
 </tr>)}
 </tbody></table></div>}
 {applied&&<div className="toolbar sales-pagination">
 <span>نمایش {nf(visibleStart)} تا {nf(visibleEnd)} از {nf(pageInfo.total)}</span>
 <label>تعداد در صفحه<select disabled={searching} value={pageInfo.pageSize} onChange={e=>load(applied,1,Number(e.target.value))}>{[25,50,100].map(n=><option key={n} value={n}>{nf(n)}</option>)}</select></label>
 <button type="button" className="ghost" disabled={searching||pageInfo.page<=1} onClick={()=>load(applied,1)}>ابتدا</button>
 <button type="button" className="ghost" disabled={searching||pageInfo.page<=1} onClick={()=>load(applied,pageInfo.page-1)}>قبلی</button>
 <span>صفحه {nf(pageInfo.page)} از {nf(pages)}</span>
 <button type="button" className="ghost" disabled={searching||pageInfo.page>=pages} onClick={()=>load(applied,pageInfo.page+1)}>بعدی</button>
 <button type="button" className="ghost" disabled={searching||pageInfo.page>=pages} onClick={()=>load(applied,pages)}>انتها</button>
 </div>}
 </div>

 {selected&&<ManagerSaleEditor saleId={selected} products={products}
 onClose={()=>setSelected('')}
 onSaved={async()=>{setSelected('');setOk('اصلاح شد');await refresh()}}/>}

 </Page>;
}

import {useEffect,useMemo,useState} from 'react';
import {Bar,BarChart,CartesianGrid,ReferenceLine,ResponsiveContainer,Tooltip,XAxis,YAxis} from 'recharts';
import api from '../services/api';
import {formatNumber,formatToman} from '../utils/fa';
import {buildHourlySalesChart,hourlyModes} from '../utils/hourlySalesChart';
import './HourlySalesChart.css';

const faHour=h=>String(h).padStart(2,'0').replace(/\d/g,d=>'۰۱۲۳۴۵۶۷۸۹'[Number(d)]);
const valueLabel=(v,mode)=>mode==='netAmount'?formatToman(v):`${formatNumber(v,{maximumFractionDigits:3})} ${hourlyModes[mode].unit}`;
function shortValue(v,mode){
  if(mode!=='netAmount')return formatNumber(v,{maximumFractionDigits:1});
  const abs=Math.abs(v);
  if(abs>=1e9)return formatNumber(v/1e9)+' میلیارد';
  if(abs>=1e6)return formatNumber(v/1e6)+' میلیون';
  if(abs>=1e3)return formatNumber(v/1e3)+' هزار';
  return formatNumber(v);
}
function HourTooltip({active,payload,mode,sellers}){
  if(!active||!payload?.length)return null;
  const hour=payload[0].payload;
  if(!hour)return null;
  return <div className="hourly-tooltip" dir="rtl">
    <strong>ساعت {faHour(hour.hour)}:۰۰ تا {faHour(hour.hour)}:۵۹</strong>
    {sellers.filter(s=>hour[s.key]!==0).map(s=><div className="hourly-tooltip-line" key={s.id}><span><i style={{background:s.color}}/>{s.displayName}</span><b>{valueLabel(hour[s.key],mode)}</b></div>)}
    <div className="hourly-tooltip-total"><span>مجموع ساعت</span><b>{valueLabel(hour.total,mode)}</b></div>
  </div>;
}
export default function HourlySalesChart({from,to,mode,onMode}){
  const [state,setState]=useState({from:null,to:null,rows:null,error:null});
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    let live=true;
    setState({from,to,rows:null,error:null});
    if(!from||!to)return ()=>{live=false;controller.abort();};
    api.get('/dashboard/hourly-sales',{params:{from,to},signal:controller.signal})
      .then(({data})=>{
        if(!live)return;
        if(data?.from!==from||data?.to!==to||!Array.isArray(data?.rows))throw new Error('پاسخ نمودار فروش معتبر نیست.');
        // Validate each metric before displaying any; never silently replace invalid data with zeros.
        for(const key of Object.keys(hourlyModes))buildHourlySalesChart(data.rows,key);
        setState({from,to,rows:data.rows,error:null});
      })
      .catch(e=>{if(live)setState({from,to,rows:null,error:e});});
    return ()=>{live=false;controller.abort();};
  },[from,to,retry]);
  const current=state.from===from&&state.to===to;
  const chart=useMemo(()=>current&&state.rows!==null?buildHourlySalesChart(state.rows,mode):null,[current,state.rows,mode]);
  return <section className="panel dashboard-chart hourly-sales-panel" aria-label="فروش ساعتی به تفکیک ثبت‌کننده">
    <div className="hourly-sales-heading"><h3>فروش ۲۴ ساعته به تفکیک ثبت‌کننده</h3>
      <div className="hourly-sales-modes" role="group" aria-label="شاخص نمودار">{Object.entries(hourlyModes).map(([id,x])=><button key={id} type="button" className={mode===id?'small':'small ghost'} aria-pressed={mode===id} onClick={()=>onMode(id)}>{x.label}</button>)}</div>
    </div>
    {current&&state.error?<div role="alert" className="hourly-chart-error">دریافت داده‌های نمودار فروش ناموفق بود. <button type="button" className="small ghost" onClick={()=>setRetry(v=>v+1)}>تلاش مجدد</button></div>:!chart?<p role="status" className="hint">در حال دریافت آمار فروش ساعتی…</p>:<>
      <p className="hourly-sales-total">مجموع بازه: <b>{valueLabel(chart.total,mode)}</b></p>
      <div className="hourly-sales-scroll" tabIndex={0} aria-label="نمودار؛ در صفحه کوچک برای مشاهده همه ساعت‌ها به طرفین پیمایش کنید">
        <div className="hourly-sales-chart" dir="ltr">
          <ResponsiveContainer width="100%" height={310}>
            <BarChart data={chart.hours} stackOffset="sign" margin={{top:12,right:13,left:6,bottom:8}} barCategoryGap="20%">
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="currentColor" strokeOpacity={.15}/>
              <XAxis dataKey="hour" interval={0} tick={{fontSize:11,fill:'currentColor'}} tickFormatter={faHour}/>
              <YAxis width={mode==='netAmount'?92:55} tick={{fontSize:11,fill:'currentColor'}} tickFormatter={v=>shortValue(v,mode)} allowDecimals={mode!=='invoiceCount'}/>
              <ReferenceLine y={0} stroke="currentColor" strokeOpacity={.45}/>
              <Tooltip content={<HourTooltip mode={mode} sellers={chart.sellers}/>} cursor={{fill:'currentColor',opacity:.08}} isAnimationActive={false}/>
              {chart.sellers.map(s=><Bar key={s.id} dataKey={s.key} name={s.displayName} stackId="sales" fill={s.color} isAnimationActive={false}/>)}
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
      {chart.sellers.length?<ul className="hourly-sales-legend" aria-label="راهنمای رنگ‌ها">{chart.sellers.map(s=><li key={s.id}><i style={{background:s.color}}/>{s.displayName}</li>)}</ul>:<p className="hint">در این بازه هیچ فروشی ثبت نشده است.</p>}
      <p className="dashboard-chart-note">ساعت فروش به وقت تهران است؛ برگشت‌ها و ابطال‌های ثبت‌شده تا پایان بازه از همان فاکتور و ساعت فروش کسر می‌شوند. فاکتورهای کامل مرجوع یا ابطال‌شده در تعداد خالص فاکتورها حساب نمی‌شوند. مجموع نمودار ممکن است با فروش خالص اصلی داشبورد (بر اساس تاریخ وقوع مرجوعی) متفاوت باشد.</p>
      <details className="hourly-sales-table"><summary>جدول دقیق فروش ساعتی</summary><div className="report-table"><table><thead><tr><th>ساعت</th>{chart.sellers.map(s=><th key={s.id}>{s.displayName}</th>)}<th>مجموع</th></tr></thead><tbody>{chart.hours.map(h=><tr key={h.hour}><td>{faHour(h.hour)}:۰۰</td>{chart.sellers.map(s=><td key={s.id}>{valueLabel(h[s.key],mode)}</td>)}<td><b>{valueLabel(h.total,mode)}</b></td></tr>)}</tbody></table></div></details>
    </>}
  </section>;
}

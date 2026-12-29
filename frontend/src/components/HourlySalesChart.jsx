import {Fragment,useEffect,useMemo,useState} from 'react';
import {Bar,BarChart,CartesianGrid,ReferenceLine,ResponsiveContainer,Tooltip,XAxis,YAxis} from 'recharts';
import api from '../services/api';
import {formatNumber,formatToman} from '../utils/fa';
import {buildHourlySalesChart,hourlyModes,hourlyChartLayout,hourlyTableRows,hourlySellerNameLines} from '../utils/hourlySalesChart';
import './HourlySalesChart.css';

const faHour=h=>String(h).padStart(2,'0').replace(/\d/g,d=>'۰۱۲۳۴۵۶۷۸۹'[Number(d)]);
const valueLabel=(v,mode)=>mode==='netAmount'?formatToman(v):`${formatNumber(v,{maximumFractionDigits:3})} ${hourlyModes[mode].unit}`;
function TableNumber({value,mode}){
  const parts=formatNumber(value,{maximumFractionDigits:mode==='netAmount'?0:3}).split('٬');
  return <bdi dir="ltr" className="hourly-table-number">{parts.map((part,i)=><Fragment key={i}>{i>0&&<>٬<wbr/></>}{part}</Fragment>)}</bdi>;
}
function HourlyDetailsTable({chart,mode}){
  const rows=hourlyTableRows(chart);
  return <details className="hourly-sales-table">
    <summary>جدول دقیق فروش ساعتی</summary>
    {rows.length?<div className="hourly-table-wrap">
      <table className="hourly-table">
        <colgroup><col className="hourly-col-hour"/>{chart.sellers.map(s=><col key={s.id}/>)}<col className="hourly-col-total"/></colgroup>
        <thead><tr><th scope="col">ساعت</th>{chart.sellers.map(s=><th scope="col" key={s.id}>{hourlySellerNameLines(s.displayName).map((line,i)=><span className="hourly-table-name" key={i}>{line}</span>)}</th>)}<th scope="col">مجموع</th></tr></thead>
        <tbody>{rows.map(h=><tr key={h.hour}><th scope="row" className="hourly-table-hour"><bdi dir="ltr">{faHour(h.hour)}:۰۰</bdi></th>{chart.sellers.map(s=><td key={s.id}><TableNumber value={h[s.key]} mode={mode}/></td>)}<td className="hourly-table-total"><TableNumber value={h.total} mode={mode}/></td></tr>)}</tbody>
      </table>
    </div>:<p className="hint hourly-table-empty">در این شاخص هیچ مقدار غیرصفری وجود ندارد.</p>}
  </details>;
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
  const [chartWidth,setChartWidth]=useState(0);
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
  const layout=chart?hourlyChartLayout(chartWidth,chart,mode):null;
  return <section className="panel dashboard-chart hourly-sales-panel" aria-label="فروش ساعتی به تفکیک ثبت‌کننده">
    <div className="hourly-sales-heading"><h3>فروش ۲۴ ساعته به تفکیک ثبت‌کننده</h3>
      <div className="hourly-sales-modes" role="group" aria-label="شاخص نمودار">{Object.entries(hourlyModes).map(([id,x])=><button key={id} type="button" className={mode===id?'small':'small ghost'} aria-pressed={mode===id} onClick={()=>onMode(id)}>{x.label}</button>)}</div>
    </div>
    {current&&state.error?<div role="alert" className="hourly-chart-error">دریافت داده‌های نمودار فروش ناموفق بود. <button type="button" className="small ghost" onClick={()=>setRetry(v=>v+1)}>تلاش مجدد</button></div>:!chart?<p role="status" className="hint">در حال دریافت آمار فروش ساعتی…</p>:<>
      <div className="hourly-sales-summary"><p className="hourly-sales-total">مجموع بازه: <b>{valueLabel(chart.total,mode)}</b></p><span className="hourly-sales-unit">محور عمودی: {layout.unit}</span></div>
      <div className="hourly-sales-chart" dir="ltr" aria-label="نمودار تمامی ۲۴ ساعت به وقت تهران">
          <ResponsiveContainer width="100%" height="100%" minWidth={0} onResize={width=>setChartWidth(Math.round(width))}>
            <BarChart data={chart.hours} stackOffset="sign" margin={{top:5,right:5,left:0,bottom:1}} barCategoryGap={layout.compact?'14%':'20%'}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="currentColor" strokeOpacity={.15}/>
              <XAxis dataKey="hour" ticks={layout.ticks} interval={0} height={23} tickMargin={4} tick={{fontSize:layout.compact?10:11,fill:'currentColor'}} tickFormatter={faHour}/>
              <YAxis width={layout.axisWidth} tickCount={layout.compact?4:5} tickMargin={3} tick={{fontSize:layout.compact?10:11,fill:'currentColor'}} tickFormatter={v=>formatNumber(v/layout.divisor,{maximumFractionDigits:2})} allowDecimals={mode!=='invoiceCount'}/>
              <ReferenceLine y={0} stroke="currentColor" strokeOpacity={.45}/>
              <Tooltip content={<HourTooltip mode={mode} sellers={chart.sellers}/>} cursor={{fill:'currentColor',opacity:.08}} isAnimationActive={false}/>
              {chart.sellers.map(s=><Bar key={s.id} dataKey={s.key} name={s.displayName} stackId="sales" fill={s.color} isAnimationActive={false}/>)}
            </BarChart>
          </ResponsiveContainer>
      </div>
      {chart.sellers.length?<ul className="hourly-sales-legend" aria-label="راهنمای رنگ‌ها">{chart.sellers.map(s=><li key={s.id}><i style={{background:s.color}}/>{s.displayName}</li>)}</ul>:<p className="hint">در این بازه هیچ فروشی ثبت نشده است.</p>}
      <HourlyDetailsTable chart={chart} mode={mode}/>
    </>}
  </section>;
}

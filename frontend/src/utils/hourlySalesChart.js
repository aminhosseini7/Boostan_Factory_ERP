// Stable seller identity across filters, same name for different people stays separate.
export function sellerColor(id){
  let hash=2166136261;
  for(const ch of String(id))hash=Math.imul(hash^ch.charCodeAt(0),16777619);
  const h=hash>>>0;
  return `hsl(${(h>>>15)%360}, ${64+(h>>>9)%14}%, ${45+(h>>>17)%10}%)`;
}
export const hourlyModes={
  netAmount:{label:'مبلغ فروش خالص',unit:'تومان'},
  netQuantity:{label:'تعداد سبد خالص',unit:'سبد'},
  invoiceCount:{label:'تعداد فاکتور',unit:'فاکتور'}
};
export function buildHourlySalesChart(rows,mode){
  if(!Object.hasOwn(hourlyModes,mode)||!Array.isArray(rows))throw new Error('داده نمودار فروش معتبر نیست.');
  const people=new Map();
  const hours=Array.from({length:24},(_,hour)=>({hour,label:String(hour).padStart(2,'0'),total:0}));
  for(const row of rows){
    if(!row||typeof row.sellerId!=='string'||!row.sellerId||!Number.isInteger(row.hour)||row.hour<0||row.hour>23||row[mode]==null||!Number.isFinite(Number(row[mode])))throw new Error('داده نمودار فروش معتبر نیست.');
    if(!people.has(row.sellerId))people.set(row.sellerId,{id:row.sellerId,key:'seller_'+row.sellerId,name:row.sellerName||'ثبت‌کننده بدون نام',color:sellerColor(row.sellerId)});
  }
  const sellers=[...people.values()].sort((a,b)=>a.name.localeCompare(b.name,'fa')||a.id.localeCompare(b.id));
  for(const seller of sellers){
    if(sellers.filter(p=>p.name===seller.name).length>1)seller.displayName=seller.name+' ('+seller.id.slice(0,8)+')';
    else seller.displayName=seller.name;
    for(const hour of hours)hour[seller.key]=0;
  }
  for(const row of rows){
    const hour=hours[row.hour],key=people.get(row.sellerId).key,value=Number(row[mode]);
    hour[key]+=value;hour.total+=value;
  }
  return {hours,sellers,total:hours.reduce((s,h)=>s+h.total,0)};
}

// Adapt labels, never the hourly data, to the available chart width.
export function hourlyChartLayout(width,chart,mode){
  const w=Number.isFinite(width)&&width>0?width:320;
  const compact=w<520;
  const step=w<250?4:w<365?3:w<650?2:1;
  const ticks=Array.from({length:24},(_,hour)=>hour).filter(hour=>hour%step===0||hour===23);
  // Use the largest positive/negative stack, not the potentially cancelling hourly net.
  const peak=chart.hours.reduce((max,h)=>{
    let positive=0,negative=0;
    for(const seller of chart.sellers){
      const value=h[seller.key]||0;
      if(value>=0)positive+=value;
      else negative-=value;
    }
    return Math.max(max,positive,negative);
  },0);
  const divisor=peak>=1e9?1e9:peak>=1e6?1e6:peak>=1e4||(mode==='netAmount'&&peak>=1e3)?1e3:1;
  const prefix=divisor===1e9?'میلیارد ':divisor===1e6?'میلیون ':divisor===1e3?'هزار ':'';
  return {ticks,compact,divisor,unit:prefix+hourlyModes[mode].unit,axisWidth:compact?(divisor===1&&peak>=1000?47:38):65};
}

// The chart always retains 24 hours. Only the table hides entirely zero rows.
export function hourlyTableRows(chart){
  return chart.hours.filter(hour=>hour.total!==0||chart.sellers.some(s=>hour[s.key]!==0));
}
export function hourlySellerNameLines(displayName){
  const parts=String(displayName||'').trim().split(/\s+/);
  return [parts[0],parts.slice(1).join(' ')].filter(Boolean);
}

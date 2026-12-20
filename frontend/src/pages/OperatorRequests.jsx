import {useEffect,useRef,useState} from 'react';
import api from '../services/api';
import EmployeeRequests from '../components/EmployeeRequests';
import {Page,ErrorBox,Empty} from '../components/Ui';
import {formatGregorianDateString,formatJalaliDateTime} from '../utils/jalali';

export default function OperatorRequests(){
  const [assignments,setAssignments]=useState([]),[loading,setLoading]=useState(true),[error,setError]=useState(null);
  const seq=useRef(0);
  async function load(){
    const serial=++seq.current;setError(null);setLoading(true);
    try{const {data}=await api.get('/workforce/mine');if(seq.current===serial)setAssignments(data.assignments||[])}
    catch(e){if(seq.current===serial)setError(e)}
    finally{if(seq.current===serial)setLoading(false)}
  }
  useEffect(()=>{load();return()=>{seq.current++}},[]);
  return <Page title="درخواست‌های من">
    <EmployeeRequests/>
    <div className="panel">
      <div className="toolbar"><h3>برنامه کاری من</h3><button type="button" className="ghost small" disabled={loading} onClick={load}>تازه‌سازی</button></div>
      <ErrorBox error={error}/>
      {loading?<Empty text="در حال دریافت برنامه…"/>:error?<Empty text="برنامه کاری دریافت نشد. دوباره تلاش کنید."/>:!assignments.length?<p className="hint">در ۷ روز آینده شیفت ثابتی یا جانشینی برای شما تعریف نشده است.</p>:<div className="report-table table-swipe"><table><thead><tr><th>شیفت</th><th>تاریخ</th><th>شروع</th><th>پایان</th><th>نظافت</th></tr></thead><tbody>{assignments.map(x=><tr key={x.shiftId+'/'+x.shiftDate}><td>{x.shiftName}</td><td>{formatGregorianDateString(x.shiftDate)}</td><td>{formatJalaliDateTime(x.startAt)}</td><td>{formatJalaliDateTime(x.endAt)}</td><td>{x.cleaningZone??'—'}</td></tr>)}</tbody></table></div>}
    </div>
  </Page>
}

import {useEffect,useRef,useState} from 'react';
import {Link} from 'react-router-dom';
import api from '../services/api';
import {useAuth} from '../context/AuthContext';
import {Page,ErrorBox,Empty} from '../components/Ui';
import {roleLabels} from '../utils/accessLabels';
const blank={username:'',fullName:'',password:'',role:'OPERATOR'};
function RoleSelect({value,onChange,disabled}){return <select value={value} onChange={e=>onChange(e.target.value)} disabled={disabled}>{Object.entries(roleLabels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>}
export default function Users(){
  const {user}=useAuth();
  const [rows,setRows]=useState([]),[error,setError]=useState(null),[form,setForm]=useState(blank),[editing,setEditing]=useState(null),[busy,setBusy]=useState(false);
  const lock=useRef(false);
  async function load(){try{setRows((await api.get('/users')).data)}catch(e){setError(e)}}
  useEffect(()=>{load()},[]);
  async function run(fn){if(lock.current)return;lock.current=true;setBusy(true);setError(null);try{await fn();await load()}catch(e){setError(e)}finally{lock.current=false;setBusy(false)}}
  function create(e){e.preventDefault();run(async()=>{await api.post('/users',form);setForm(blank)})}
  function toggle(x){if(!window.confirm(`${x.isActive?'غیرفعال':'فعال'} کردن حساب ${x.fullName}؟`))return;run(()=>api.patch(`/users/${x.id}/active`,{isActive:!x.isActive}))}
  function saveRole(x){
    if(!editing||editing.id!==x.id)return;
    if(!window.confirm(`تغییر نقش ${x.fullName} به «${roleLabels[editing.role]}»؟`))return;
    run(async()=>{await api.patch(`/users/${x.id}/role`,{role:editing.role});setEditing(null)});
  }
  return <Page title="کاربران" actions={<Link className="ghost users-workforce-link" to="/workforce">مدیریت کارکنان و شیفت‌ها</Link>}><ErrorBox error={error}/>
    <form className="panel form-grid" onSubmit={create}><label>نام کاربری<input required minLength="3" autoComplete="off" value={form.username} onChange={e=>setForm({...form,username:e.target.value})}/></label><label>نام و نام خانوادگی<input required value={form.fullName} onChange={e=>setForm({...form,fullName:e.target.value})}/></label><label>رمز عبور<input required type="password" autoComplete="new-password" minLength="8" value={form.password} onChange={e=>setForm({...form,password:e.target.value})}/></label><label>نقش<RoleSelect disabled={busy} value={form.role} onChange={role=>setForm({...form,role})}/></label><button disabled={busy}>ساخت کاربر</button></form>
    <div className="panel">{rows.length===0?<Empty/>:<div className="report-table table-swipe"><table><thead><tr><th>کاربر</th><th>نام</th><th>نقش</th><th>وضعیت</th><th>عملیات</th></tr></thead><tbody>{rows.map(x=><tr key={x.id}><td>{x.username}</td><td>{x.fullName}</td><td>{editing?.id===x.id?<RoleSelect value={editing.role} disabled={busy} onChange={role=>setEditing({...editing,role})}/>:roleLabels[x.role]||x.role}</td><td>{x.isActive?'فعال':'غیرفعال'}</td><td><div className="toolbar">{editing?.id===x.id?<><button className="small" disabled={busy||editing.role===x.role} onClick={()=>saveRole(x)}>ذخیره</button><button className="ghost small" disabled={busy} onClick={()=>setEditing(null)}>انصراف</button></>:<button className="ghost small" disabled={busy||x.id===user?.id} onClick={()=>setEditing({id:x.id,role:x.role})}>اصلاح</button>}<button className="small" disabled={busy||x.id===user?.id} onClick={()=>toggle(x)}>{x.isActive?'غیرفعال کردن':'فعال کردن'}</button></div></td></tr>)}</tbody></table></div>}</div>
  </Page>
}

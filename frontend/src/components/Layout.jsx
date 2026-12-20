import {NavLink,Outlet,useNavigate} from 'react-router-dom';
import {useEffect,useState} from 'react';
import {useAuth} from '../context/AuthContext';
import api from '../services/api';
import {roleLabels} from '../utils/accessLabels';
export default function Layout(){
  const{user,logout,isManager,isSeniorOperator}=useAuth();const nav=useNavigate();
  const [moreOpen,setMoreOpen]=useState(false);
  const [dark,setDark]=useState(()=>localStorage.getItem('boostan_theme')==='dark');
  const [unread,setUnread]=useState(null);
  useEffect(()=>{document.documentElement.dataset.theme=dark?'dark':'light';localStorage.setItem('boostan_theme',dark?'dark':'light')},[dark]);
  useEffect(()=>{
    setUnread(null);
    if(!isManager)return;
    let live=true,serial=0;
    async function refresh(){const attempt=++serial;try{const r=await api.get('/messages/unread-count');if(live&&attempt===serial)setUnread(r.data.unreadCount)}catch{if(live&&attempt===serial)setUnread(null)}}
    refresh();const timer=setInterval(refresh,20000);
    window.addEventListener('focus',refresh);window.addEventListener('boostan:messages-changed',refresh);
    return()=>{live=false;clearInterval(timer);window.removeEventListener('focus',refresh);window.removeEventListener('boostan:messages-changed',refresh)};
  },[isManager,user?.id]);
  const importantItems=[['/','داشبورد'],['/sales','فروش'],['/production','تولید و شیفت‌ها']];
  const managerItems=[['/customers','مشتریان نسیه / وصول مطالبات'],['/purchases','خریدها'],['/grinding','آسیاب'],['/inventory','انبار']];
  const moreItems=[['/expenses','هزینه‌ها'],['/returns','مرجوعی / ابطال'],['/reports','گزارش‌ها و سود'],['/operations-ledger','دیتابیس / دفتر کل'],['/products','محصولات'],['/workforce','مدیریت کارکنان و شیفت‌ها'],['/users','کاربران']];
  const operatorItems=[['/operator','پنل عملیات'],['/operator-requests','درخواست‌های من'],...(isSeniorOperator?[['/inventory','انبار'],['/senior-collections','وصول مطالبات']]:[])];
  const navItem=([to,label])=><NavLink key={to} to={to} end={to==='/'}>{label}</NavLink>;
  return <div className="app-shell"><aside className="sidebar">
    <div className="brand brand-sidebar"><img className="brand-logo" src={`${import.meta.env.BASE_URL}brand/boostan-logo.webp`} alt="Boostan Basket Manufacturing Factory"/><span>سامانه مدیریت کارخانه</span></div>
    <nav>{isManager?<>{importantItems.map(navItem)}<div className="manager-menu-divider" role="separator"/>{managerItems.map(navItem)}<button type="button" className="manager-more-toggle ghost" aria-expanded={moreOpen} onClick={()=>setMoreOpen(v=>!v)}>{moreOpen?'−':'＋'} سایر امکانات مدیریت</button>{moreOpen&&<div className="manager-more-items">{moreItems.map(navItem)}</div>}</>:operatorItems.map(navItem)}</nav>
    <div className="userbox"><div>{user?.fullName||user?.username}</div><small>{roleLabels[user?.role]||user?.role}</small><button className="ghost" onClick={()=>{logout();nav('/login')}}>خروج</button></div>
    </aside><main className="main">
      <div className="app-top-actions">
        {isManager&&<NavLink className="message-link" to="/messages" aria-label={`پیام‌ها، ${unread==null?'تعداد نامشخص':unread} خوانده‌نشده`}><span aria-hidden="true">🔔</span> پیام‌ها <span className={unread>0?'unread-pill has-unread':'unread-pill'}>{unread==null?'—':unread.toLocaleString('fa-IR')}</span></NavLink>}
        <button type="button" className="ghost theme-toggle" title={dark?'نمایش روشن':'نمایش تاریک'} aria-label={dark?'نمایش روشن':'نمایش تاریک'} onClick={()=>setDark(v=>!v)}>{dark?'☀':'☾'}</button>
      </div>
      <Outlet/>
    </main></div>
}

import axios from 'axios';

const api=axios.create({
  baseURL:import.meta.env.VITE_API_URL||'http://localhost:5000/api',
  timeout:20000
});

const protectedCreates=new Set(['/grinding','/purchases','/payments','/collections/submit','/workforce/requests/submit','/expenses','/returns','/assets']);
const pendingCreates=new Map();
function canonical(v){if(Array.isArray(v))return v.map(canonical);if(v&&typeof v==='object')return Object.fromEntries(Object.keys(v).sort().filter(k=>v[k]!==undefined).map(k=>[k,canonical(v[k])]));return v}
api.interceptors.request.use(async c=>{
  const t=localStorage.getItem('boostan_token');
  if(t)c.headers.Authorization=`Bearer ${t}`;
  if(c.method==='post'&&protectedCreates.has(c.url)&&c.data&&!c.data.requestId){
    // A digest scopes the retry to the exact operation and account; no financial payload is persisted.
    const fingerprint={...c.data};if(c.url==='/grinding')delete fingerprint.duplicateOverride;
    const text=JSON.stringify([t,c.url,canonical(fingerprint)]);
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)))).map(v=>v.toString(16).padStart(2,'0')).join('');
    const key=`boostan_pending_${digest}`;
    let id=pendingCreates.get(key);try{id=id||sessionStorage.getItem(key)}catch{}
    if(!id)id=crypto.randomUUID();pendingCreates.set(key,id);try{sessionStorage.setItem(key,id)}catch{}
    c.data={...c.data,requestId:id};c.boostanRequestKey=key;
  }
  return c;
});

api.interceptors.response.use(r=>{const key=r.config.boostanRequestKey;if(key){pendingCreates.delete(key);try{sessionStorage.removeItem(key)}catch{}}return r},e=>{
  if(e.response?.status===401&&!String(e.config?.url||'').includes('/auth/login')){
    localStorage.removeItem('boostan_token');
    localStorage.removeItem('boostan_user');
    window.location.hash='#/login';
  }
  return Promise.reject(e);
});
export default api;

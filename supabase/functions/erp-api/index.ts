import { createClient } from 'npm:@supabase/supabase-js@2.95.0'
import bcrypt from 'npm:bcryptjs@2.4.3'
import jwt from 'npm:jsonwebtoken@9.0.2'

type AppUser = { id: string; username: string; fullName: string; role: 'MANAGER' | 'OPERATOR' | 'SENIOR_OPERATOR' }

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
}

function secretKey() {
  const legacy = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (legacy) return legacy
  const raw = Deno.env.get('SUPABASE_SECRET_KEYS')
  if (raw) {
    try {
      const parsed = JSON.parse(raw)
      if (typeof parsed?.default === 'string') return parsed.default
      const first = Object.values(parsed).find((x) => typeof x === 'string')
      if (first) return String(first)
    } catch (_) { /* ignore */ }
  }
  throw new Error('Supabase secret key is not available to the Edge Function')
}

const supabaseUrl = Deno.env.get('SUPABASE_URL') || ''
const db = createClient(supabaseUrl, secretKey(), {
  auth: { persistSession: false, autoRefreshToken: false },
})

function json(data: unknown, status = 200, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8', ...extra },
  })
}

function fail(message: string, status = 400, details?: unknown) {
  return json({ success: false, message, ...(details ? { details } : {}) }, status)
}

function normalizePath(pathname: string) {
  let p = pathname.replace(/^\/functions\/v1\/erp-api/, '').replace(/^\/erp-api/, '')
  if (!p) p = '/'
  return p
}

function jwtSecret() {
  const s = Deno.env.get('BOOSTAN_JWT_SECRET')
  if (!s || s.length < 24) throw new Error('BOOSTAN_JWT_SECRET is missing or too short')
  return s
}

async function authUser(req: Request): Promise<AppUser> {
  const h = req.headers.get('authorization') || ''
  if (!h.startsWith('Bearer ')) throw Object.assign(new Error('Authentication required'), { status: 401 })
  let payload: any
  try { payload = jwt.verify(h.slice(7), jwtSecret()) } catch (_) {
    throw Object.assign(new Error('Session expired or invalid'), { status: 401 })
  }
  const { data, error } = await db.from('users').select('id,username,full_name,role,is_active').eq('id', payload.id).maybeSingle()
  if (error) throw error
  if (!data || !data.is_active || !isUserRole(data.role)) throw Object.assign(new Error('User is inactive'), { status: 401 })
  return { id: data.id, username: data.username, fullName: data.full_name, role: data.role }
}

function manager(user: AppUser) {
  if (user.role !== 'MANAGER') throw Object.assign(new Error('Manager access required'), { status: 403 })
}
function seniorOperator(user: AppUser) {
  if (user.role !== 'SENIOR_OPERATOR') throw Object.assign(new Error('Senior operator access required'), {status:403})
}
function inventoryReader(user: AppUser) {
  if (user.role !== 'MANAGER' && user.role !== 'SENIOR_OPERATOR') manager(user)
}
function isUserRole(role: any): role is AppUser['role'] {
  return ['MANAGER','OPERATOR','SENIOR_OPERATOR'].includes(role)
}
function validUuid(x:any): x is string {
  return typeof x==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x)
}
function validNote(x:any) {return x==null || (typeof x==='string' && x.length<=2000)}
function parseCollectionAmount(x:any,optional=false): number | null {
  if(optional&&(x==null||x===''))return 0
  if(typeof x!=='string'&&typeof x!=='number')return null
  const raw=normalizeDigits(x).trim()
  if(!/^\d+$/.test(raw))return null
  const value=Number(raw)
  return Number.isSafeInteger(value)&&value>=0?value:null
}

async function body(req: Request) {
  try { return await req.json() } catch (_) { return {} }
}

function normalizeDigits(v:any){return String(v??'').replace(/[۰-۹]/g,(d)=>String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/[٠-٩]/g,(d)=>String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[٬,]/g,'').replace(/٫/g,'.')}
function n(v: any) { const x=Number(normalizeDigits(v)); return Number.isFinite(x)?x:0 }

function mapProduct(x: any) {
  return { id: x.id, code: x.code, name: x.name, unit: x.unit, price: n(x.price), weightKg: n(x.weight_kg), minimumStock: n(x.minimum_stock), isActive: x.is_active, createdAt: x.created_at, updatedAt: x.updated_at }
}
function mapCustomer(x: any) {
  return { id: x.id, name: x.name, phone: x.phone, address: x.address, isActive: x.is_active, createdAt: x.created_at }
}
function mapSale(x: any) {
  return { id: x.id, customerId: x.customer_id, customerName: x.customer_name || null, operatorId: x.operator_id, operatorName: x.operator_name, enteredBy: x.entered_by, enteredByName: x.entered_by_name, subtotal: n(x.subtotal), discountAmount: n(x.discount_amount), totalAmount: n(x.total_amount), returnedAmount: n(x.returned_amount), netTotal: x.net_total == null ? n(x.total_amount) : n(x.net_total), paymentType: x.payment_type, paymentAmount: n(x.payment_amount), driverName: x.driver_name, driverPhone: x.driver_phone, driverVehicle: x.driver_vehicle, status: x.status || 'ACTIVE', note: x.note, soldAt: x.sold_at }
}
function mapProduction(x: any) {
  return { id: x.id, productId: x.product_id, productName: x.product_name, productCode: x.product_code || null, operatorId: x.operator_id, operatorName: x.operator_name, quantity: n(x.quantity), grossQuantity: n(x.gross_quantity), defects: n(x.defects), shift: x.shift, productionAt: x.production_at, note: x.note, shiftRunId: x.shift_run_id, cleaningZone: x.cleaning_zone == null ? null : n(x.cleaning_zone), cleaningDone: Boolean(x.cleaning_done), cleaningConfirmedAt: x.cleaning_confirmed_at || null }
}
function mapRun(x: any) {
  return { id: x.id, shiftId: x.shift_id, shiftCode: x.shift_code, shiftName: x.shift_name, operatorId: x.operator_id, operatorName: x.operator_name, productId: x.product_id, productName: x.product_name, productCode: x.product_code || null, shiftDate: x.shift_date, startCounter: n(x.start_counter), endCounter: x.end_counter == null ? null : n(x.end_counter), defects: x.defects == null ? null : n(x.defects), grossQuantity: x.gross_quantity == null ? null : n(x.gross_quantity), goodQuantity: x.good_quantity == null ? null : n(x.good_quantity), startedAt: x.started_at, defectRecordedAt: x.defect_recorded_at, finalizedAt: x.finalized_at, status: x.status, note: x.note, cleaningZone: x.cleaning_zone == null ? null : n(x.cleaning_zone), cleaningDone: Boolean(x.cleaning_done), cleaningConfirmedAt: x.cleaning_confirmed_at || null }
}

async function login(req: Request) {
  const b = await body(req)
  const username = String(b.username || '').trim()
  const password = String(b.password || '')
  if (!username || !password || username.length>100 || password.length>256) return fail('نام کاربری و رمز عبور معتبر الزامی است', 400)
  const reservation=await db.rpc('boostan_reserve_login',{p_username:username})
  if(reservation.error)throw reservation.error
  if(reservation.data!==true)return fail('تعداد تلاش ورود بیش از حد مجاز است؛ پس از ۱۵ دقیقه دوباره تلاش کنید',429)
  const { data, error } = await db.from('users').select('id,username,full_name,password_hash,role,is_active').eq('username', username).maybeSingle()
  if (error) throw error
  if (!data || !data.is_active || !isUserRole(data.role) || !(await bcrypt.compare(password, data.password_hash))) return fail('نام کاربری یا رمز عبور اشتباه است', 401)
  const user: AppUser = { id: data.id, username: data.username, fullName: data.full_name, role: data.role }
  const token = jwt.sign({ id: user.id, username: user.username, fullName: user.fullName, role: user.role }, jwtSecret(), { expiresIn: '7d' })
  await db.from('activity_logs').insert({ user_id: user.id, action: 'LOGIN', entity_type: 'USER', entity_id: user.id, details: { username } })
  return json({ token, user })
}

async function products(req: Request, path: string, method: string, user: AppUser, url: URL) {
  const id = path.match(/^\/products\/([0-9a-f-]+)$/i)?.[1]
  if (method === 'GET' && path === '/products') {
    const q = (url.searchParams.get('search') || '').trim()
    let query = db.from('products').select('*').order('is_active', { ascending: false }).order('name')
    if (q) query = query.or(`name.ilike.%${q.replaceAll(',', '')}%,code.ilike.%${q.replaceAll(',', '')}%`)
    const { data, error } = await query
    if (error) throw error
    return json((data || []).map(mapProduct))
  }
  if (method === 'GET' && id) {
    const { data, error } = await db.from('products').select('*').eq('id', id).maybeSingle(); if (error) throw error
    if (!data) return fail('محصول پیدا نشد', 404)
    return json(mapProduct(data))
  }
  if (method === 'POST' && path === '/products') {
    manager(user); const b = await body(req)
    const price = n(b.price), opening = n(b.openingStock), minimum = n(b.minimumStock), weightKg = n(b.weightKg)
    if (!String(b.name || '').trim() || !String(b.unit || '').trim() || price < 0 || minimum < 0 || opening < 0 || weightKg < 0) return fail('اطلاعات محصول معتبر نیست')
    const { data, error } = await db.from('products').insert({ code: b.code || null, name: String(b.name).trim(), unit: String(b.unit).trim(), price, minimum_stock: minimum, weight_kg: weightKg }).select().single(); if (error) throw error
    await db.from('product_prices').insert({ product_id: data.id, price, valid_from: new Date().toISOString(), created_by: user.id })
    if (opening > 0) await db.from('inventory_transactions').insert({ product_id: data.id, transaction_type: 'OPENING', quantity: opening, reference_type: 'PRODUCT', operator_id: user.id, note: 'Opening stock' })
    await db.from('activity_logs').insert({ user_id: user.id, action: 'CREATE_PRODUCT', entity_type: 'PRODUCT', entity_id: data.id, details: { name: data.name } })
    return json(mapProduct(data), 201)
  }
  if (method === 'PUT' && id) {
    manager(user); const b = await body(req)
    const { data: old, error: e0 } = await db.from('products').select('*').eq('id', id).maybeSingle(); if (e0) throw e0
    if (!old) return fail('محصول پیدا نشد', 404)
    const price = n(b.price), minimum = n(b.minimumStock), weightKg = n(b.weightKg)
    const { data, error } = await db.from('products').update({ code: b.code || null, name: String(b.name || '').trim(), unit: String(b.unit || '').trim(), price, minimum_stock: minimum, weight_kg: weightKg, updated_at: new Date().toISOString() }).eq('id', id).select().single(); if (error) throw error
    if (n(old.price) !== price) await db.from('product_prices').insert({ product_id: id, price, valid_from: new Date().toISOString(), created_by: user.id })
    await db.from('activity_logs').insert({ user_id: user.id, action: 'UPDATE_PRODUCT', entity_type: 'PRODUCT', entity_id: id, details: { oldPrice: n(old.price), newPrice: price } })
    return json(mapProduct(data))
  }
  if (method === 'PATCH' && path.match(/^\/products\/[0-9a-f-]+\/active$/i)) {
    manager(user); const productId=path.split('/')[2]; const b=await body(req)
    if(typeof b.isActive!=='boolean')return fail('وضعیت محصول معتبر نیست')
    const {data,error}=await db.from('products').update({is_active:b.isActive,updated_at:new Date().toISOString()}).eq('id',productId).select('*').maybeSingle()
    if(error)throw error;if(!data)return fail('محصول پیدا نشد',404)
    await db.from('activity_logs').insert({user_id:user.id,action:b.isActive?'ACTIVATE_PRODUCT':'DEACTIVATE_PRODUCT',entity_type:'PRODUCT',entity_id:productId,details:{}})
    return json(mapProduct(data))
  }
  if (method === 'DELETE' && id) {
    manager(user); const { data, error } = await db.from('products').update({ is_active: false, updated_at: new Date().toISOString() }).eq('id', id).select('id').maybeSingle(); if (error) throw error
    if (!data) return fail('محصول پیدا نشد', 404)
    return json({ id, deactivated: true })
  }
  return null
}

async function customers(req: Request, path: string, method: string, user: AppUser, url: URL) {
  const statementId = path.match(/^\/customers\/([0-9a-f-]+)\/statement$/i)?.[1]
  const id = path.match(/^\/customers\/([0-9a-f-]+)$/i)?.[1]
  if (method === 'GET' && path === '/customers') {
    const q = (url.searchParams.get('search') || '').trim()
    const data=await fetchAllRows(()=>{
      let query=db.from('customers').select('*').order('is_active',{ascending:false}).order('name').order('id')
      if(q)query=query.or(`name.ilike.%${q.replaceAll(',', '')}%,phone.ilike.%${q.replaceAll(',', '')}%`)
      return query
    })
    if(user.role!=='MANAGER'){
      const debtors=await fetchAllRows(()=>db.from('v_customer_balances').select('customer_id').gt('balance',0).order('customer_id'))
      const ids=new Set(debtors.map(x=>x.customer_id))
      return json(data.map(x=>({...mapCustomer(x),hasDebt:ids.has(x.id)})).sort((a,b)=>a.name.localeCompare(b.name,'fa')))
    }
    const balances=await fetchAllRows(()=>db.from('v_customer_balances').select('customer_id,balance').order('customer_id'))
    const balanceMap=new Map(balances.map(x=>[x.customer_id,n(x.balance)]))
    return json(data.map(x=>({...mapCustomer(x),balance:balanceMap.get(x.id)||0,hasDebt:(balanceMap.get(x.id)||0)>0})).sort((a,b)=>b.balance-a.balance||a.name.localeCompare(b.name,'fa')))
  }
  const manualMark = path.match(/^\/customers\/([0-9a-f-]{36})\/sales\/([0-9a-f-]{36})\/manual-mark$/i)
  if (method==='PATCH' && manualMark) {
    manager(user); const b=await body(req)
    if(typeof b.marked!=='boolean') return fail('وضعیت نشانگر معتبر نیست')
    const {data,error}=await db.rpc('boostan_mark_sale_manual',{p_customer:manualMark[1],p_sale:manualMark[2],p_marked:b.marked,p_actor:user.id})
    if(error)throw error;return json(data)
  }
  if (method === 'GET' && statementId) {
    manager(user)
    const [{ data: customer, error: ec }, { data: sales, error: es }, { data: pays, error: ep }, { data: bal, error: eb }] = await Promise.all([
      db.from('customers').select('*').eq('id', statementId).maybeSingle(),
      fullRows(()=>db.from('v_sales_summary').select('id,total_amount,net_total,returned_amount,payment_type,payment_amount,status,sold_at').eq('customer_id', statementId).order('sold_at', { ascending: false }).order('id')),
      fullRows(()=>db.from('payments').select('id,sale_id,amount,payment_method,paid_at,note').eq('customer_id', statementId).order('paid_at', { ascending: false }).order('id')),
      db.from('v_customer_balances').select('balance,discounts_total').eq('customer_id', statementId).maybeSingle(),
    ])
    if (ec || es || ep || eb) throw ec || es || ep || eb
    if (!customer) return fail('مشتری پیدا نشد', 404)
    const {data:discountRows,error:discountError}=await fullRows(()=>db.from('settlement_discounts').select('id,amount,note,created_at,payment_id').eq('customer_id',statementId).order('created_at',{ascending:false}).order('id'))
    if(discountError)throw discountError
    // Enrich ONLY the manager customer statement response. Never modify accounting records.
    // Query in ID batches and page results to avoid Supabase's default 1000-row cap.
    const statementSaleIds=(sales||[]).map((sale:any)=>String(sale.id)).filter(Boolean)
    const statementItemsBySale=new Map<string,Map<string,{productId:string,productCode:string|null,quantity:number}>>()
    for(let batchStart=0;batchStart<statementSaleIds.length;batchStart+=75){
      const saleBatch=statementSaleIds.slice(batchStart,batchStart+75)
      let rowStart=0
      while(true){
        const {data:lineRows,error:lineError}=await db.from('sale_items')
          .select('id,sale_id,product_id,quantity,products(code)')
          .in('sale_id',saleBatch)
          .order('id',{ascending:true})
          .range(rowStart,rowStart+499)
        if(lineError)throw lineError
        for(const line of lineRows||[]){
          const saleId=String(line.sale_id),productId=String(line.product_id)
          let byProduct=statementItemsBySale.get(saleId)
          if(!byProduct){byProduct=new Map();statementItemsBySale.set(saleId,byProduct)}
          const embeddedProduct=(line as any).products
          const product=Array.isArray(embeddedProduct)?embeddedProduct[0]:embeddedProduct
          const code=String(product?.code||'').trim()||null
          const existing=byProduct.get(productId)
          if(existing){existing.quantity+=n(line.quantity);if(!existing.productCode)existing.productCode=code}
          else byProduct.set(productId,{productId,productCode:code,quantity:n(line.quantity)})
        }
        if((lineRows||[]).length<500)break
        rowStart+=500
      }
    }
    const manualMarks=new Map<string,boolean>()
    for(let i=0;i<statementSaleIds.length;i+=75){
      const {data,error}=await db.from('sale_manual_marks').select('sale_id,marked').in('sale_id',statementSaleIds.slice(i,i+75))
      if(error)throw error
      for(const mark of data||[])manualMarks.set(mark.sale_id,mark.marked===true)
    }
    return json({discounts:(discountRows||[]).map(x=>({id:x.id,amount:n(x.amount),note:x.note,createdAt:x.created_at,paymentId:x.payment_id})),discountTotal:n(bal?.discounts_total), customer: mapCustomer(customer), sales: (sales || []).map(x => ({ id: x.id, totalAmount: n(x.total_amount), netTotal: n(x.net_total), returnedAmount: n(x.returned_amount), paymentType: x.payment_type, paymentAmount: n(x.payment_amount), status: x.status, soldAt: x.sold_at, manualSettled:manualMarks.get(x.id)===true, items: [...(statementItemsBySale.get(String(x.id))?.values()||[])].sort((a,b)=>(a.productCode||'').localeCompare(b.productCode||'','fa')) })), payments: (pays || []).map(x => ({ id: x.id, saleId: x.sale_id, amount: n(x.amount), paymentMethod: x.payment_method, paidAt: x.paid_at, note: x.note })), balance: n(bal?.balance) })
  }
  if (method === 'GET' && id) {
    const { data, error } = await db.from('customers').select('*').eq('id', id).maybeSingle(); if (error) throw error
    if (!data) return fail('مشتری پیدا نشد', 404)
    return json(mapCustomer(data))
  }
  if (method === 'POST' && path === '/customers') {
    const b = await body(req); const name = String(b.name || '').trim(); if (!name) return fail('نام مشتری الزامی است')
    const phone = normalizeDigits(String(b.phone || '').trim()) || null
    if(phone&&!/^\d{11}$/.test(phone))return fail('شماره تماس مشتری باید ۱۱ رقم باشد')
    const { data, error } = await db.from('customers').insert({ name, phone, address: String(b.address || '').trim() || null }).select().single(); if (error) throw error
    await db.from('activity_logs').insert({ user_id: user.id, action: 'CREATE_CUSTOMER', entity_type: 'CUSTOMER', entity_id: data.id, details: { name } })
    return json(mapCustomer(data), 201)
  }
  if (method === 'PUT' && id) {
    manager(user); const b = await body(req)
    const customerPhone = normalizeDigits(String(b.phone || '').trim()) || null
    if(customerPhone&&!/^\d{11}$/.test(customerPhone))return fail('شماره تماس مشتری باید ۱۱ رقم باشد')
    const { data, error } = await db.from('customers').update({ name: String(b.name || '').trim(), phone: customerPhone, address: String(b.address || '').trim() || null, updated_at: new Date().toISOString() }).eq('id', id).select().maybeSingle(); if (error) throw error
    if (!data) return fail('مشتری پیدا نشد', 404)
    return json(mapCustomer(data))
  }
  return null
}

async function production(req: Request, path: string, method: string, user: AppUser) {
  if (method === 'GET' && path === '/production') {
    let q = db.from('v_production_summary').select('*').order('production_at', { ascending: false }).limit(500)
    if (user.role !== 'MANAGER') q = q.eq('operator_id', user.id)
    const { data, error } = await q; if (error) throw error
    return json((data || []).map(mapProduction))
  }
  if (method === 'GET' && path === '/production/runs') {
    let q = db.from('v_shift_runs').select('*').order('started_at', { ascending: false }).limit(500)
    if (user.role !== 'MANAGER') q = q.eq('operator_id', user.id)
    const { data, error } = await q; if (error) throw error
    return json((data || []).map(mapRun))
  }
  if (method === 'GET' && path === '/production/status') {
    const { data, error } = await db.from('v_shift_runs').select('*').eq('operator_id', user.id).neq('status', 'FINALIZED').order('started_at', { ascending: false }).limit(1); if (error) throw error
    return json(data?.[0] ? mapRun(data[0]) : null)
  }
  if (method === 'POST' && path === '/production/start') {
    const b = await body(req)
    if (!b.productId || b.counterStart === '' || b.counterStart == null) return fail('محصول و کانتر شروع الزامی است')
    if (!/^\d{7}$/.test(normalizeDigits(String(b.counterStart ?? '')))) return fail('کانتر دستگاه باید دقیقاً ۷ رقم باشد؛ صفرهای ابتدای عدد را نیز وارد کنید')
    const { data, error } = await db.rpc('boostan_start_shift_with_message', { p_actor: user.id, p_product: b.productId, p_counter: n(b.counterStart), p_at: new Date().toISOString(), p_note: b.note || null }); if (error) throw error
    return json(data, 201)
  }
  if (method === 'POST' && path === '/production/end') {
    const b = await body(req)
    if (b.defects === '' || b.defects == null || n(b.defects) < 0) return fail('تعداد معیوب معتبر نیست')
    if(b.runId!=null){
      const defects=parseCollectionAmount(b.defects)
      if(!validUuid(b.runId)||defects===null||!validNote(b.note))return fail('شیفت یا تعداد معیوب معتبر نیست')
      const {data,error}=await db.rpc('boostan_finish_selected_run',{p_actor:user.id,p_run:b.runId,p_defects:defects,p_cleaning_done:Boolean(b.cleaningDone),p_note:b.note||null});if(error)throw error;return json(data,201)
    }
    const { data, error } = await db.rpc('boostan_end_shift_with_message', { p_actor: user.id, p_defects: n(b.defects), p_cleaning_done: Boolean(b.cleaningDone), p_at: new Date().toISOString(), p_note: b.note || null }); if (error) throw error
    return json(data, 201)
  }
  return null
}

async function sales(req: Request, path: string, method: string, user: AppUser, url: URL) {
  const id = path.match(/^\/sales\/([0-9a-f-]+)$/i)?.[1]
  // Manager search is a separate response contract. Existing returns/operator clients keep their array API.
  if(method==='GET' && path==='/sales/search'){
    manager(user)
    const since=url.searchParams.get('since'),from=url.searchParams.get('from'),to=url.searchParams.get('to'),enteredBy=url.searchParams.get('enteredBy')
    const rawPage=url.searchParams.get('page')||'1',rawSize=url.searchParams.get('pageSize')||'100'
    const requested=Number(rawPage),pageSize=Number(rawSize)
    if(!/^\d+$/.test(rawPage)||!/^\d+$/.test(rawSize)||!Number.isSafeInteger(requested)||requested<1||![25,50,100].includes(pageSize))return fail('شماره یا اندازه صفحه معتبر نیست')
    if((from&&!validWorkDate(from))||(to&&!validWorkDate(to))||(from&&to&&from>to))return fail('بازه تاریخ فروش معتبر نیست')
    if(since&&!Number.isFinite(Date.parse(since)))return fail('زمان شروع جستجو معتبر نیست')
    if(enteredBy&&!validUuid(enteredBy))return fail('ثبت‌کننده معتبر نیست')
    const search=normalizeDigits(url.searchParams.get('q')||'').trim()
    const safe=search.replace(/[,().%*_"\\]/g,'').slice(0,80).trim()
    if(search&&!safe)return json({rows:[],total:0,page:1,pageSize})
    function filter(q:any){
      if(enteredBy)q=q.eq('entered_by',enteredBy)
      if(since)q=q.gte('sold_at',new Date(since).toISOString())
      if(from)q=q.gte('sold_at',from+'T00:00:00+03:30')
      if(to){const next=new Date(to+'T00:00:00Z');next.setUTCDate(next.getUTCDate()+1);q=q.lt('sold_at',next.toISOString().slice(0,10)+'T00:00:00+03:30')}
      if(safe){
        if(/^\d{7,11}$/.test(safe))q=q.ilike('customer_phone',`%${safe}%`)
        else if(validUuid(safe))q=q.eq('id',safe)
        else q=q.ilike('customer_name',`%${safe}%`)
      }
      return q
    }
    const {count,error:countError}=await filter(db.from('v_manager_sales_search').select('id',{count:'exact',head:true}))
    if(countError)throw countError
    if(!Number.isSafeInteger(count)||count<0)throw new Error('تعداد نتایج فروش دریافت نشد')
    const page=Math.min(requested,Math.max(1,Math.ceil(count/pageSize))),offset=(page-1)*pageSize
    if(!count)return json({rows:[],total:0,page:1,pageSize})
    const {data,error}=await filter(db.from('v_manager_sales_search').select('*')).order('sold_at',{ascending:false}).order('id',{ascending:false}).range(offset,offset+pageSize-1)
    if(error)throw error
    const rows=data||[],ids=rows.map((x:any)=>x.id)
    const items=ids.length?await fetchAllRows(()=>db.from('sale_items').select('id,sale_id,quantity,products(name)').in('sale_id',ids).order('id')):[]
    const meta=new Map<string,{quantity:number,productNames:string[]}>()
    for(const item of items){
      const current=meta.get(item.sale_id)||{quantity:0,productNames:[]}
      current.quantity+=n(item.quantity)
      if(item.products?.name&&!current.productNames.includes(item.products.name))current.productNames.push(item.products.name)
      meta.set(item.sale_id,current)
    }
    return json({total:count,page,pageSize,rows:rows.map((x:any)=>({...mapSale(x),operatorId:x.shift_operator_id,operatorName:x.shift_operator_name,shiftOperatorStatus:x.shift_operator_status,quantity:meta.get(x.id)?.quantity||0,productNames:meta.get(x.id)?.productNames||[]}))})
  }
  if (method === 'GET' && path === '/sales') {
    // Server-side filters allow finding an older invoice for a return without
    // loading every sale into a mobile browser. 'since' is used only for the
    // manager's recent sales panel; return search deliberately omits it.
    const since=url.searchParams.get('since'),from=url.searchParams.get('from'),to=url.searchParams.get('to'),enteredBy=url.searchParams.get('enteredBy')
    const search=normalizeDigits(url.searchParams.get('q')||'').trim()
    let q=db.from('v_sales_summary').select('*').order('sold_at',{ascending:false}).limit(150)
    if(user.role!=='MANAGER')q=q.eq('operator_id',user.id)
    if(enteredBy) q=q.eq('entered_by', enteredBy)
    if(since){if(!Number.isFinite(Date.parse(since)))return fail('زمان شروع جستجو معتبر نیست');q=q.gte('sold_at',new Date(since).toISOString())}
    if(from){if(!/^\d{4}-\d{2}-\d{2}$/.test(from))return fail('تاریخ شروع جستجو معتبر نیست');q=q.gte('sold_at',`${from}T00:00:00+03:30`)}
    if(to){if(!/^\d{4}-\d{2}-\d{2}$/.test(to))return fail('تاریخ پایان جستجو معتبر نیست');q=q.lte('sold_at',`${to}T23:59:59+03:30`)}
    if(search){
      const safe=search.replace(/[,().%*]/g,'').slice(0,80)
      if(!safe)return json([])
      if(/^\d{7,11}$/.test(safe)){
        const {data:matches,error:ec}=await db.from('customers').select('id').ilike('phone',`%${safe}%`).limit(150)
        if(ec)throw ec
        if(!matches?.length)return json([])
        q=q.in('customer_id',matches.map(x=>x.id))
      }else if(/^[0-9a-f-]{36}$/i.test(safe))q=q.eq('id',safe)
      else q=q.ilike('customer_name',`%${safe}%`)
    }
    const {data,error}=await q;if(error)throw error
    const salesRows=data||[]
    const saleIds=salesRows.map((x:any)=>x.id)
    let saleMeta=new Map<string,{quantity:number,productNames:string[]}>()
    if(saleIds.length){
      const {data:items,error:itemError}=await db.from('sale_items')
        .select('sale_id,quantity,products(name)')
        .in('sale_id',saleIds)
      if(itemError)throw itemError
      for(const item of items||[]){
        const current=saleMeta.get(item.sale_id)||{quantity:0,productNames:[]}
        current.quantity+=n(item.quantity)
        if(item.products?.name && !current.productNames.includes(item.products.name))
          current.productNames.push(item.products.name)
        saleMeta.set(item.sale_id,current)
      }
    }
    return json(salesRows.map((x:any)=>({
      ...mapSale(x),
      quantity:saleMeta.get(x.id)?.quantity||0,
      productNames:saleMeta.get(x.id)?.productNames||[]
    })))
  }
  if (method === 'GET' && id) {
    let q = db.from('v_sales_summary').select('*').eq('id', id)
    if (user.role !== 'MANAGER') q = q.eq('operator_id', user.id)
    const { data, error } = await q.maybeSingle(); if (error) throw error
    if (!data) return fail('فروش پیدا نشد', 404)
    const { data: items, error: ei } = await db.from('sale_items').select('id,product_id,quantity,unit_price,line_total,products(name)').eq('sale_id', id); if (ei) throw ei
    const itemIds=(items||[]).map((x:any)=>x.id)
    let returned:any[]=[]
    if(itemIds.length){const {data:ri,error:er}=await db.from('sale_return_items').select('sale_item_id,quantity').in('sale_item_id',itemIds);if(er)throw er;returned=ri||[]}
    const returnedMap=new Map<string,number>();for(const r of returned)returnedMap.set(r.sale_item_id,(returnedMap.get(r.sale_item_id)||0)+n(r.quantity))
    const {data:initialPayment,error:initialError}=await db.from('payments').select('payment_method').eq('sale_id',id).limit(1).maybeSingle()
    if(initialError)throw initialError
    return json({ ...mapSale(data), paymentMethod:initialPayment?.payment_method||null, items: (items || []).map((x: any) => ({ id:x.id, productId: x.product_id, productName: x.products?.name, quantity: n(x.quantity), returnedQuantity:returnedMap.get(x.id)||0, availableReturnQuantity:n(x.quantity)-(returnedMap.get(x.id)||0), unitPrice: n(x.unit_price), lineTotal: n(x.line_total) })) })
  }
  if (method === 'POST' && path === '/sales') {
    const b = await body(req)
    const driverPhone = normalizeDigits(String(b.driverPhone || '').trim())
    if(driverPhone&&!/^\d{11}$/.test(driverPhone))return fail('شماره تماس راننده باید ۱۱ رقم باشد')
    if(b.driverVehicle&& !/^\d{2} [آ-ی] \d{3} - \d{2}$/.test(normalizeDigits(String(b.driverVehicle)).replace(/[ي]/g,'ی').replace(/[ك]/g,'ک')))return fail('فرمت پلاک ایران معتبر نیست')
    if(b.duplicateOverride && user.role!=='MANAGER')return fail('تأیید فروش مشابه فقط توسط مدیر مجاز است',403)
    const { data, error } = await db.rpc('boostan_create_sale_with_message', { p_payload: {...b,driverPhone,driverVehicle: b.driverVehicle?normalizeDigits(String(b.driverVehicle)).replace(/[ي]/g,'ی').replace(/[ك]/g,'ک'):null}, p_actor: user.id }); if (error) throw error
    return json(data, 201)
  }
  if(method==='PUT' && id){
    manager(user);const b=await body(req)
    const {data,error}=await db.rpc('boostan_manager_edit_sale',{p_sale:id,p_payload:b,p_actor:user.id});if(error)throw error
    return json(data)
  }
  if(method==='GET'&&path.match(/^\/sales\/[0-9a-f-]+\/edits$/i)){
    manager(user);const saleId=path.split('/')[2]
    const {data,error}=await db.from('sale_edits').select('id,edited_at,reason,users(full_name),before_data,after_data').eq('sale_id',saleId).order('edited_at',{ascending:false}).limit(30)
    if(error)throw error;return json(data||[])
  }
  return null
}

async function createOnce(kind:string,b:any,user:AppUser,payload:any){
  manager(user)
  if(typeof b.requestId!=='string'||!/^[0-9a-f-]{36}$/i.test(b.requestId))return fail('صفحه را تازه‌سازی کنید؛ شناسه یکتای ثبت لازم است',409)
  const {data,error}=await db.rpc('boostan_manager_create_once',{p_request:b.requestId,p_operation:kind,p_payload:payload,p_actor:user.id})
  if(error)throw error
  return json(data,201)
}
async function payments(req: Request, path: string, method: string, user: AppUser) {
  manager(user)
  if (method === 'GET' && path === '/payments') {
    const { data, error } = await db.from('payments').select('id,customer_id,sale_id,amount,payment_method,paid_at,note,customers(name)').order('paid_at', { ascending: false }).limit(500); if (error) throw error
    return json((data || []).map((x: any) => ({ id: x.id, customerId: x.customer_id, customerName: x.customers?.name, saleId: x.sale_id, amount: n(x.amount), paymentMethod: x.payment_method, paidAt: x.paid_at, note: x.note })))
  }
  if (method === 'POST' && path === '/payments') {
    const b = await body(req)
    if(!Number.isFinite(Number(normalizeDigits(b.amount))) || !Number.isFinite(Number(normalizeDigits(b.discountAmount ?? 0))) || n(b.amount)<0 || n(b.discountAmount)<0) return fail('مبلغ وصول یا تخفیف معتبر نیست')
    return createOnce('PAYMENT',b,user,{customerId:b.customerId,amount:n(b.amount),discountAmount:n(b.discountAmount),paymentMethod:String(b.paymentMethod||'CASH'),note:b.note||null})
  }
  return null
}

// The request flow never calls the posting routine from an operator session.
async function collectionRequests(req:Request,path:string,method:string,user:AppUser){
  seniorOperator(user)
  if(method==='GET'&&(path==='/collections/debtors'||path==='/collections/mine')){
    const debtors=path==='/collections/debtors'
    const {data,error}=await db.rpc(debtors?'boostan_collection_debtors':'boostan_my_collections',{p_actor:user.id})
    if(error)throw error
    return json((data||[]).map((x:any)=>debtors?{id:x.id,name:x.name,phone:x.phone}:{id:x.id,customerName:x.customerName,amount:x.amount,discountAmount:x.discountAmount,paymentMethod:x.paymentMethod,status:x.status,submittedAt:x.submittedAt}))
  }
  if(method==='POST'&&path==='/collections/submit'){
    const b=await body(req),amount=parseCollectionAmount(b.amount),discount=parseCollectionAmount(b.discountAmount,true)
    if(!validUuid(b.requestId)||!validUuid(b.customerId)||amount===null||discount===null||
      !Number.isSafeInteger(amount+discount)||amount+discount<=0||
      !['CASH','CARD','BANK_TRANSFER','CHECK','OTHER'].includes(b.paymentMethod)||!validNote(b.note))return fail('اطلاعات درخواست وصول معتبر نیست')
    const {data,error}=await db.rpc('boostan_submit_collection',{p_actor:user.id,p_request:b.requestId,p_customer:b.customerId,p_amount:amount,p_discount:discount,p_method:b.paymentMethod,p_note:String(b.note||'').trim()})
    if(error)throw error
    // Explicit projection: even a future RPC result must not leak debt or other customer data.
    return json({id:data.id,status:data.status},201)
  }
  return fail('مسیر API پیدا نشد',404)
}
// Workforce planning is manager-only; operator self-service reveals only own work.
function validWorkDate(value:any):value is string {
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false
  const d=new Date(value+'T00:00:00Z')
  return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value
}
function opOnly(user:AppUser){if(!['OPERATOR','SENIOR_OPERATOR'].includes(user.role))throw Object.assign(new Error('Operator access required'),{status:403})}
const employeeRequestTypes=['LEAVE','SHIFT_CHANGE','SHIFT_SWAP','SALARY_ADVANCE','MAINTENANCE','SUGGESTION','OTHER']
async function workforce(req:Request,path:string,method:string,user:AppUser,url:URL){
  if(path==='/workforce/mine'&&method==='GET'){
    opOnly(user);const {data,error}=await db.rpc('boostan_my_work_plan',{p_actor:user.id});if(error)throw error;return json(data)
  }
  if(path==='/workforce/requests'||path==='/workforce/requests/submit'){
    opOnly(user)
    if(method==='GET'&&path==='/workforce/requests'){
      const {data,error}=await db.rpc('boostan_my_employee_requests',{p_actor:user.id});if(error)throw error;return json(data||[])
    }
    if(method==='POST'&&path==='/workforce/requests/submit'){
      const b=await body(req),from=b.from||null,to=b.to||null
      if(!validUuid(b.requestId)||!employeeRequestTypes.includes(b.type)||!validNote(b.note)||!String(b.note||'').trim()
        ||((from===null)!==(to===null))||(from!==null&&(!validWorkDate(from)||!validWorkDate(to)||from>to))
        ||(['LEAVE','SHIFT_CHANGE','SHIFT_SWAP'].includes(b.type)&&from===null))return fail('نوع، تاریخ یا توضیحات درخواست معتبر نیست')
      const {data,error}=await db.rpc('boostan_submit_employee_request',{p_actor:user.id,p_id:b.requestId,p_type:b.type,p_from:from,p_to:to,p_note:String(b.note).trim()})
      if(error)throw error;return json({id:data.id,status:data.status},201)
    }
    return fail('مسیر API پیدا نشد',404)
  }
  manager(user)
  if(method==='GET'&&path==='/workforce'){
    const day=url.searchParams.get('day')||tehranTodayKey()
    if(!validWorkDate(day))return fail('تاریخ برنامه معتبر نیست')
    const {data,error}=await db.rpc('boostan_workforce_overview',{p_actor:user.id,p_day:day});if(error)throw error;return json(data)
  }
  if(method==='POST'&&path==='/workforce/schedules'){
    const b=await body(req),rows=b.rows
    if(!validWorkDate(b.effectiveFrom)||typeof b.reason!=='string'||b.reason.trim().length<1||b.reason.length>500||!Array.isArray(rows)||rows.length<1||rows.length>50||
     rows.some((r:any)=>!r||typeof r!=='object'||(r.shiftId!=null&&(!validUuid(r.shiftId)||!validUuid(r.expectedVersionId)||!Number.isFinite(Date.parse(r.expectedVersionAt))))||(!r.shiftId&&(typeof r.name!=='string'||!r.name.trim()||r.name.length>50))||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(r.startTime)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(r.endTime)||r.startTime===r.endTime||typeof r.enabled!=='boolean'||
      (r.initialZone!=null&&![1,2,3].includes(r.initialZone))||(!r.shiftId&&r.initialZone==null)))return fail('اطلاعات برنامه شیفت معتبر نیست')
    const {data,error}=await db.rpc('boostan_save_shift_schedules',{p_actor:user.id,p_day:b.effectiveFrom,p_rows:rows.map((r:any)=>({shiftId:r.shiftId??null,name:r.name??'',startTime:r.startTime,endTime:r.endTime,enabled:r.enabled,initialZone:r.initialZone??null,expectedVersionId:r.expectedVersionId??null,expectedVersionAt:r.expectedVersionAt??null})),p_reason:b.reason.trim()})
    if(error)throw error;return json(data,201)
  }
  if(method==='POST'&&path==='/workforce/responsibility'){
    const b=await body(req),to=b.to||null
    if(!validUuid(b.shiftId)||(b.userId!=null&&!validUuid(b.userId))||!['PERMANENT','TEMPORARY'].includes(b.kind)||!validWorkDate(b.from)||typeof b.reason!=='string'||!b.reason.trim()||b.reason.length>500||
       (b.kind==='TEMPORARY'&&(!validUuid(b.userId)||!validWorkDate(to)||to<b.from))||(b.kind==='PERMANENT'&&to!==null))return fail('اطلاعات انتساب معتبر نیست')
    const {data,error}=await db.rpc('boostan_save_responsibility',{p_actor:user.id,p_shift:b.shiftId,p_user:b.userId??null,p_kind:b.kind,p_from:b.from,p_to:to,p_reason:b.reason.trim()})
    if(error)throw error;return json(data,201)
  }
  const cancel=path.match(/^\/workforce\/responsibility\/([0-9a-f-]+)\/cancel$/i)
  if(method==='POST'&&cancel){
    const b=await body(req);if(!validUuid(cancel[1])||!validWorkDate(b.from)||typeof b.reason!=='string'||!b.reason.trim()||b.reason.length>500)return fail('اطلاعات لغو معتبر نیست')
    const {data,error}=await db.rpc('boostan_cancel_responsibility',{p_actor:user.id,p_id:cancel[1],p_from:b.from,p_reason:b.reason.trim()});if(error)throw error;return json(data)
  }
  if(method==='POST'&&path==='/workforce/finish'){
    const b=await body(req),defects=parseCollectionAmount(b.defects)
    if(!validUuid(b.runId)||defects===null||!validNote(b.note)||String(b.note||'').trim().length<5)return fail('شیفت، معیوب و علت تکمیل معتبر لازم است')
    const {data,error}=await db.rpc('boostan_finish_selected_run',{p_actor:user.id,p_run:b.runId,p_defects:defects,p_cleaning_done:false,p_note:String(b.note).trim()});if(error)throw error;return json(data)
  }
  return fail('مسیر API پیدا نشد',404)
}
async function managerMessages(req:Request,path:string,method:string,user:AppUser,url:URL){
  manager(user)
  if(method==='GET'&&path==='/messages/unread-count'){
    const {data,error}=await db.rpc('boostan_message_count',{p_actor:user.id});if(error)throw error
    return json({unreadCount:n(data)})
  }
  if(method==='GET'&&path==='/messages'){
    const at=url.searchParams.get('beforeAt'),id=url.searchParams.get('beforeId')
    if((at===null)!==(id===null)||(at!==null&&(!Number.isFinite(Date.parse(at))||!validUuid(id))))return fail('صفحه پیام معتبر نیست')
    const {data,error}=await db.rpc('boostan_manager_messages',{p_actor:user.id,p_pending:url.searchParams.get('pending')==='1',p_before_at:at,p_before_id:id})
    if(error)throw error;return json(data||[])
  }
  if(method==='POST'&&path==='/messages/acknowledge'){
    const b=await body(req)
    if(!validUuid(b.id))return fail('شناسه پیام معتبر نیست')
    const {data,error}=await db.rpc('boostan_acknowledge_message',{p_actor:user.id,p_id:b.id})
    if(error)throw error;return json({unreadCount:n(data)})
  }
  if(method==='POST'&&path==='/messages/read'){
    const b=await body(req)
    if(!Array.isArray(b.ids)||b.ids.length>50||!b.ids.every(validUuid))return fail('فهرست پیام معتبر نیست')
    const {data,error}=await db.rpc('boostan_read_messages',{p_actor:user.id,p_ids:[...new Set(b.ids)]})
    if(error)throw error;return json({unreadCount:n(data)})
  }
  const staffDecision=path.match(/^\/messages\/employee-requests\/([0-9a-f-]+)\/decision$/i)
  if(method==='POST'&&staffDecision){
    const b=await body(req)
    if(!validUuid(staffDecision[1])||!['APPROVED','REJECTED'].includes(b.decision)||!validNote(b.note))return fail('تصمیم معتبر نیست')
    const {data,error}=await db.rpc('boostan_decide_employee_request',{p_actor:user.id,p_id:staffDecision[1],p_decision:b.decision,p_note:String(b.note||'').trim()})
    if(error)throw error;return json(data)
  }
  const decision=path.match(/^\/messages\/collections\/([0-9a-f-]+)\/decision$/i)
  if(method==='POST'&&decision){
    const b=await body(req)
    if(!validUuid(decision[1])||!['APPROVED','REJECTED'].includes(b.decision)||!validNote(b.note))return fail('تصمیم معتبر نیست')
    const {data,error}=await db.rpc('boostan_decide_collection',{p_actor:user.id,p_request:decision[1],p_decision:b.decision,p_note:String(b.note||'').trim()})
    if(error)throw error;return json(data)
  }
  return fail('مسیر API پیدا نشد',404)
}

async function inventory(req: Request, path: string, method: string, user: AppUser) {
  const movementId = path.match(/^\/inventory\/movement\/([0-9a-f-]+)$/i)?.[1]
  if (method === 'GET' && path === '/inventory') {
    inventoryReader(user)
    const fields=user.role==='MANAGER'?'*':'product_id,code,name,unit,minimum_stock,stock'
    const data=await fetchAllRows(()=>db.from('v_inventory_stock').select(fields).order('name').order('product_id'))
    return json(data.map(x=>({productId:x.product_id,code:x.code,name:x.name,unit:x.unit,minimumStock:n(x.minimum_stock),stock:n(x.stock),
      ...(user.role==='MANAGER'?{price:n(x.price),stockValue:n(x.stock)*n(x.price)}:{})})))
  }
  if (method === 'GET' && path === '/inventory/low-stock') {
    manager(user)
    const { data, error } = await db.from('v_inventory_stock').select('*').order('name'); if (error) throw error
    return json((data || []).filter(x => n(x.stock) <= n(x.minimum_stock)).map(x => ({ productId: x.product_id, code: x.code, name: x.name, unit: x.unit, minimumStock: n(x.minimum_stock), stock: n(x.stock) })))
  }
  if (method === 'GET' && movementId) {
    inventoryReader(user)
    if(!validUuid(movementId))return fail('محصول معتبر نیست')
    const full=user.role==='MANAGER'
    const fields=full?'id,product_id,transaction_type,quantity,reference_type,reference_id,occurred_at,note,users(full_name),products(name)':'id,product_id,transaction_type,quantity,occurred_at'
    const { data, error } = await db.from('inventory_transactions').select(fields).eq('product_id', movementId).order('occurred_at', { ascending: false }).order('id',{ascending:false}).limit(1000); if (error) throw error
    return json((data || []).map((x: any) => ({ id:x.id,productId:x.product_id,transactionType:x.transaction_type,quantity:n(x.quantity),occurredAt:x.occurred_at,...(full?{productName:x.products?.name,referenceType:x.reference_type,referenceId:x.reference_id,note:x.note,operatorName:x.users?.full_name}:{}) })))
  }
  if(method==='POST' && path==='/inventory/estimate'){
    inventoryReader(user);const b=await body(req)
    const raw=normalizeDigits(String(b.counter ?? ''))
    if(!/^\d{7}$/.test(raw))return fail('کانتر باید دقیقاً هفت رقم باشد')
    const defective=Number(normalizeDigits(b.defects ?? '0'))
    if(!Number.isInteger(defective)||defective<0)return fail('تعداد معیوب باید عدد صحیح نامنفی باشد')
    const {data:runs,error:er}=await db.from('v_shift_runs').select('*').is('end_counter',null).neq('status','FINALIZED').order('started_at',{ascending:false}).limit(5)
    if(er)throw er
    if(!runs?.length)return fail('شیفت فعالی با کانتر پایان ثبت‌نشده پیدا نشد')
    if(runs.length>1)return fail('چند شیفت باز وجود دارد؛ ابتدا وضعیت شیفت‌ها را بررسی کنید')
    const run=runs[0]; const current=Number(raw),gross=current-n(run.start_counter)
    if(gross<0)return fail('کانتر فعلی از کانتر شروع کمتر است؛ احتمال دورزدن شمارنده را بررسی کنید')
    if(gross>99999)return fail('اختلاف کانتر غیرعادی است؛ کانتر و شیفت را بررسی کنید')
    if(defective>gross)return fail('تعداد معیوب از تولید ناخالص بیشتر است')
    const {data:row,error:ei}=await db.from('v_inventory_stock').select('stock').eq('product_id',run.product_id).maybeSingle();if(ei)throw ei
    if(!row)return fail('موجودی محصول پیدا نشد')
    return json({productId:run.product_id,productName:run.product_name,operatorName:run.operator_name,
      shiftName:run.shift_name,startedAt:run.started_at,asOf:new Date().toISOString(),startCounter:n(run.start_counter),
      currentCounter:current,gross,defects:defective,estimatedGood:gross-defective,
      postedStock:n(row.stock),estimatedStock:n(row.stock)+gross-defective,
      note:'فقط برآورد است؛ به انبار و کانتر اصلی هیچ تراکنشی اضافه نشد. فرض: یک نوع محصول در این شیفت تولید شده و فروش‌ها قبلاً در موجودی ثبت شده‌اند.'})
  }
  if (method === 'POST' && path === '/inventory/adjustments') {
    manager(user); const b = await body(req)
    const { data, error } = await db.rpc('boostan_adjust_inventory', { p_product: b.productId, p_direction: b.direction, p_quantity: n(b.quantity), p_actor: user.id, p_at: new Date().toISOString(), p_note: b.note || null }); if (error) throw error
    return json(data, 201)
  }
  if(method==='GET' && path==='/inventory/stocktake-context'){
    manager(user);const product=new URL(req.url).searchParams.get('productId')
    if(!product||!/^[0-9a-f-]{36}$/i.test(product))return fail('محصول معتبر نیست')
    const {data,error}=await db.rpc('boostan_stocktake_context',{p_product:product,p_actor:user.id});if(error)throw error
    return json(data)
  }
  if (method === 'POST' && path === '/inventory/set-actual') {
    manager(user); const b = await body(req)
    if(!b.context||!b.requestId)return fail('صفحه انبار را تازه‌سازی کنید و شمارش جدید انجام دهید',409)
    const actual=Number(normalizeDigits(b.actualStock))
    if(b.actualStock==null||String(b.actualStock).trim()===''||!Number.isSafeInteger(actual)||actual<0)return fail('موجودی واقعی باید عدد صحیح نامنفی باشد')
    const payload={productId:b.productId,actualStock:actual,note:String(b.note||'').trim(),context:b.context,requestId:b.requestId,counter:normalizeDigits(b.counter),defects:normalizeDigits(b.defects)}
    const {data,error}=await db.rpc('boostan_stocktake_checkpoint',{p_payload:payload,p_actor:user.id});if(error)throw error
    return json(data,201)
  }
  return null
}


async function materials(req: Request, path: string, method: string, user: AppUser) {
  if (method === 'GET' && path === '/materials') {
    inventoryReader(user)
    const data=await fetchAllRows(()=>db.from('v_material_stock').select('material_id,code,name,material_type,unit,minimum_stock_kg,stock_kg,is_active').order('material_type').order('name').order('material_id'))
    return json(data.map(x=>({materialId:x.material_id,code:x.code,name:x.name,materialType:x.material_type,unit:x.unit,minimumStockKg:n(x.minimum_stock_kg),stockKg:n(x.stock_kg),isActive:x.is_active})))
  }
  const movementId=path.match(/^\/materials\/([0-9a-f-]+)\/movement$/i)?.[1]
  if(method==='GET'&&movementId){
    inventoryReader(user)
    if(!validUuid(movementId))return fail('ماده معتبر نیست')
    const full=user.role==='MANAGER'
    const fields=full?'id,material_id,transaction_type,quantity_kg,unit_cost,reference_type,reference_id,occurred_at,note,users(full_name)':'id,material_id,transaction_type,quantity_kg,occurred_at'
    const {data,error}=await db.from('material_transactions').select(fields).eq('material_id',movementId).order('occurred_at',{ascending:false}).order('id',{ascending:false}).limit(1000);if(error)throw error
    return json((data||[]).map((x:any)=>({id:x.id,materialId:x.material_id,transactionType:x.transaction_type,quantityKg:n(x.quantity_kg),occurredAt:x.occurred_at,...(full?{unitCost:n(x.unit_cost),referenceType:x.reference_type,referenceId:x.reference_id,note:x.note,userName:x.users?.full_name||null}:{})})))
  }
  manager(user)
  if(method==='POST'&&path==='/materials/set-actual'){
    const b=await body(req);if(!b.materialId||b.actualStockKg==null||n(b.actualStockKg)<0||!String(b.note||'').trim())return fail('موجودی واقعی و علت اصلاح الزامی است')
    const {data,error}=await db.rpc('boostan_set_material_actual',{p_material:b.materialId,p_actual:n(b.actualStockKg),p_actor:user.id,p_note:String(b.note).trim()});if(error)throw error
    return json(data,201)
  }
  return null
}


async function operations(req: Request, path: string, method: string, user: AppUser) {
  manager(user)
  if(method==='GET'&&path==='/assets')return json(await fetchAllRows(()=>db.from('factory_fixed_assets').select('*').order('code').order('id')))
  const assetChange=path.match(/^\/assets\/([0-9a-f-]{36})$/i)
  if((method==='POST'&&path==='/assets')||(method==='PUT'&&assetChange)){
    const b=await body(req), code=String(b.code||'').trim(),name=String(b.name||'').trim(),cost=Number(b.cost),residual=Number(b.residual),months=Number(b.months),inServiceDate=String(b.inServiceDate||'')
    const date=new Date(`${inServiceDate}T12:00:00Z`)
    if(!code||code.length>80||!name||name.length>200||!Number.isFinite(cost)||cost<=0||!Number.isFinite(residual)||residual<0||residual>cost||!Number.isInteger(months)||months<1||months>600||!/^\d{4}-\d{2}-\d{2}$/.test(inServiceDate)||!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==inServiceDate)return fail('مشخصات دارایی معتبر نیست')
    const payload={code,name,cost,residual,months,inServiceDate,note:String(b.note||'').trim()||null}
    if(assetChange){const {data,error}=await db.rpc('boostan_correct_asset',{p_id:assetChange[1],p_actor:user.id,p_action:'EDIT',p_expected:b.expectedVersion,p_payload:payload,p_reason:b.reason});if(error)throw error;return json(data)}
    return createOnce('ASSET',b,user,payload)
  }
  if(method==='DELETE'&&assetChange){const b=await body(req);const {data,error}=await db.rpc('boostan_correct_asset',{p_id:assetChange[1],p_actor:user.id,p_action:'VOID',p_expected:b.expectedVersion,p_payload:{},p_reason:b.reason});if(error)throw error;return json(data)}
  if (method === 'GET' && path === '/purchases') {
    const { data, error } = await db.from('purchases').select('*').order('purchased_at', { ascending: false }).limit(500); if (error) throw error
    return json((data || []).map(x => ({ id:x.id,purchaseType:x.purchase_type,supplierName:x.supplier_name,itemName:x.item_name,productId:x.product_id,materialId:x.inventory_material_id,quantity:n(x.quantity),weightKg:n(x.weight_kg),unit:x.unit,unitPrice:n(x.unit_price),totalAmount:n(x.total_amount),purchasedAt:x.purchased_at,note:x.note })))
  }
  if (method === 'POST' && path === '/purchases') {
    const b=await body(req)
    // The database routine maps RAW_MATERIAL to RAW-READY and USED_SCRAP/OTHER
    // to SCRAP-GRIND; FINISHED_PRODUCT goes to its selected product's warehouse.
    // Ignore any older client-provided manual destination to prevent misrouting.
    const {materialId:_ignored,requestId:_request,...payload}=b
    return createOnce('PURCHASE',b,user,payload)
  }
  if (method === 'GET' && path === '/grinding') {
    const { data,error }=await db.from('grinding_records').select('*').order('ground_at',{ascending:false}).limit(500);if(error)throw error
    return json((data||[]).map(x=>{
      const original=x.is_voided&&x.void_snapshot?x.void_snapshot:x
      return {
        id:x.id,bagCount:Number(original.bag_count||original.defective_count||0),
        bagWeightKg:n(original.bag_weight_kg||original.approx_weight_each),
        totalWeightKg:n(original.total_weight),costMode:original.cost_mode||'DAILY',
        dailyCost:n(original.daily_cost),costPerKg:n(original.cost_per_kg),
        totalCost:n(original.labor_cost),groundAt:x.ground_at,
        note:original.note,isVoided:Boolean(x.is_voided),
        voidedAt:x.voided_at||null,voidReason:x.void_reason||null
      }
    }))
  }
  if (method === 'POST' && path === '/grinding') {
    const b=await body(req)
    const {requestId:_request,...payload}=b
    return createOnce('GRINDING',b,user,payload)
  }
  const grindingChangeMatch=path.match(/^\/grinding\/([0-9a-f-]{36})$/i)
  if (grindingChangeMatch && (method==='PUT'||method==='DELETE')) {
    manager(user)
    const b=await body(req)
    const reason=String(b.reason||'').trim()
    if(reason.length<6||reason.length>500)return fail('علت اصلاح یا ابطال باید حداقل ۶ و حداکثر ۵۰۰ حرف باشد')
    if(!Number.isFinite(Number(b.expectedTotalWeightKg))||!Number.isFinite(Number(b.expectedTotalCost)))
      return fail('اطلاعات نسخه فعلی رکورد برای کنترل همزمانی الزامی است')
    const action=method==='DELETE'?'VOID':'EDIT'
    const payload=action==='EDIT'?{
      bagCount:b.bagCount,bagWeightKg:b.bagWeightKg,costMode:b.costMode,
      dailyCost:b.dailyCost,costPerKg:b.costPerKg,note:b.note,
      expectedTotalWeightKg:b.expectedTotalWeightKg,expectedTotalCost:b.expectedTotalCost
    }:{expectedTotalWeightKg:b.expectedTotalWeightKg,expectedTotalCost:b.expectedTotalCost}
    const {data,error}=await db.rpc('boostan_manager_change_grinding',{
      p_grinding:grindingChangeMatch[1],p_action:action,p_payload:payload,p_actor:user.id,p_reason:reason
    })
    if(error)throw error
    return json(data)
  }
  if (method === 'GET' && path === '/expenses') {
    manager(user)
    const {data,error}=await db.from('expenses').select('*').order('expense_date',{ascending:false}).limit(1000);if(error)throw error
    return json((data||[]).map(x=>({id:x.id,title:x.title,amount:n(x.amount),category:x.category,costType:x.cost_type,allocationMonths:x.allocation_months,expenseDate:x.expense_date,effectiveStartDate:x.effective_start_date||null,note:x.note,isVoided:Boolean(x.is_voided),correctionVersion:n(x.correction_version)})))
  }
  const expenseChange=path.match(/^\/expenses\/([0-9a-f-]{36})$/i)
  if ((method === 'POST' && path === '/expenses')||(method==='PUT'&&expenseChange)) {
    manager(user)
    const b=await body(req)
    const title=String(b.title||'').trim(), category=String(b.category||'OTHER').toUpperCase()
    const amountRaw=b.amount, amount=Number(normalizeDigits(amountRaw))
    const costType=String(b.costType||'NORMAL').toUpperCase()
    const requestedMonths=Number(normalizeDigits(b.allocationMonths ?? 1))
    const months=costType==='HEAVY'?requestedMonths:1
    if(!title||title.length>200||amountRaw==null||amountRaw===''||!Number.isFinite(amount)||amount<0||!['NORMAL','HEAVY'].includes(costType))return fail('اطلاعات هزینه معتبر نیست')
    if(!['SALARY','ELECTRICITY','WATER','OIL','REPAIR','PARTS','TRANSPORT','RENT','OTHER'].includes(category))return fail('دسته هزینه معتبر نیست')
    if(costType==='HEAVY'&&(!Number.isInteger(months)||months<2||months>120))return fail('مدت سرشکن هزینه سنگین باید بین ۲ تا ۱۲۰ ماه باشد')
    const effectiveStartDate=expenseValidateEffectiveDate(b.effectiveStartDate,costType)
    const payload={title,amount,category,costType,allocationMonths:months,effectiveStartDate,note:String(b.note||'').trim()||null}
    if(expenseChange){const {data,error}=await db.rpc('boostan_correct_expense',{p_id:expenseChange[1],p_actor:user.id,p_action:'EDIT',p_expected:b.expectedVersion,p_payload:payload,p_reason:b.reason});if(error)throw error;return json(data)}
    return createOnce('EXPENSE',b,user,payload)
  }
  const expenseEffectiveMatch=path.match(/^\/expenses\/([0-9a-f-]{36})\/effective-start$/i)
  if((method==='PATCH'&&expenseEffectiveMatch)||(method==='DELETE'&&expenseChange)){
    const b=await body(req),id=(expenseEffectiveMatch||expenseChange)![1]
    let payload:any={};const action=method==='DELETE'?'VOID':'DATE'
    if(action==='DATE'){const {data:prior,error}=await db.from('expenses').select('cost_type').eq('id',id).maybeSingle();if(error)throw error;if(!prior)return fail('هزینه یافت نشد',404);payload={effectiveStartDate:expenseValidateEffectiveDate(b.effectiveStartDate,prior.cost_type)}}
    const {data,error}=await db.rpc('boostan_correct_expense',{p_id:id,p_actor:user.id,p_action:action,p_expected:b.expectedVersion,p_payload:payload,p_reason:b.reason});if(error)throw error;return json(data)
  }
  if (method === 'GET' && path === '/returns') {
    const {data,error}=await db.from('sale_returns').select('id,sale_id,return_type,amount_reduction,refund_amount,reason,note,returned_at,sales(customer_id,total_amount,customers(name))').order('returned_at',{ascending:false}).limit(500);if(error)throw error
    return json((data||[]).map((x:any)=>({id:x.id,saleId:x.sale_id,returnType:x.return_type,amountReduction:n(x.amount_reduction),refundAmount:n(x.refund_amount),reason:x.reason,note:x.note,returnedAt:x.returned_at,customerName:x.sales?.customers?.name||null,saleTotal:n(x.sales?.total_amount)})))
  }
  if (method === 'POST' && path === '/returns') {
    const b=await body(req);const {requestId:_request,...payload}=b;return createOnce('RETURN',b,user,payload)
  }
  return null
}

function expenseValidateEffectiveDate(input:any,costType:string):string{
  const d=String(input??'').trim()
  if(!/^\d{4}-\d{2}-\d{2}$/.test(d))throw Object.assign(new Error('تاریخ شروع اثرگذاری هزینه را مشخص کنید'),{status:400})
  const parsed=new Date(`${d}T12:00:00Z`)
  if(!Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==d)throw Object.assign(new Error('تاریخ شروع اثرگذاری هزینه معتبر نیست'),{status:400})
  if(d>tehranTodayKey())throw Object.assign(new Error('تاریخ اثرگذاری نمی‌تواند در آینده باشد'),{status:400})
  if(String(costType).toUpperCase()==='HEAVY' && costingPersianDay(`${d}T12:00:00+03:30`)!==1)
    throw Object.assign(new Error('هزینه سنگین در مدل فعلی از ابتدای ماه شمسی انتخابی سرشکن می‌شود'),{status:400})
  return d
}

function monthKey(iso:string){return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit'}).format(new Date(iso))}
function dateKey(iso:string){return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(iso))}
function tehranTodayKey(){return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())}
function addMonthsKey(key:string,delta:number){const [y,m]=key.split('-').map(Number);const d=new Date(Date.UTC(y,m-1+delta,1));return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}`}

async function fullRows(query:()=>any):Promise<{data:any[],error:null}>{return {data:await fetchAllRows(query),error:null}}

async function financeSummary(user: AppUser, url: URL) {
  manager(user)
  const tehranToday=tehranTodayKey()
  const from=url.searchParams.get('from')||`${tehranToday.slice(0,7)}-01`
  const to=url.searchParams.get('to')||tehranToday
  if(!/^\d{4}-\d{2}-\d{2}$/.test(from)||!/^\d{4}-\d{2}-\d{2}$/.test(to)||from>to)return fail('بازه زمانی معتبر نیست')
  if(to>tehranToday)return fail('تاریخ پایان گزارش نمی‌تواند بعد از امروز باشد؛ سود و زیان فقط برای دوره تحقق‌یافته محاسبه می‌شود')
  const fromIso=`${from}T00:00:00+03:30`,toIso=`${to}T23:59:59.999+03:30`
  const [{data:prod,error:ep},{data:salesData,error:es},{data:returnsData,error:er},{data:materialsData,error:em},{data:cashData,error:ec},pnl] = await Promise.all([
    fullRows(()=>db.from('v_production_summary').select('quantity,weight_kg,production_at').gte('production_at',fromIso).lte('production_at',toIso).order('id',{ascending:true})),
    fullRows(()=>db.from('sales').select('subtotal,discount_amount,total_amount,sold_at').gte('sold_at',fromIso).lte('sold_at',toIso).order('id',{ascending:true})),
    fullRows(()=>db.from('sale_returns').select('amount_reduction,returned_at').gte('returned_at',fromIso).lte('returned_at',toIso).order('id',{ascending:true})),
    fullRows(()=>db.from('v_material_stock').select('*').order('name').order('material_id',{ascending:true})),
    fullRows(()=>db.from('financial_entries').select('direction,amount,cash_effect,occurred_at').eq('cash_effect',true).gte('occurred_at',fromIso).lte('occurred_at',toIso).order('id',{ascending:true})),
    operationalProfitLoss(fromIso,toIso),
  ])
  if(ep||es||er||em||ec)throw ep||es||er||em||ec
  const productionUnits=(prod||[]).reduce((a,x)=>a+n(x.quantity),0)
  const productionKg=(prod||[]).reduce((a:any,x:any)=>a+n(x.quantity)*n(x.weight_kg),0)
  const grossRevenue=(salesData||[]).reduce((a,x)=>a+n(x.subtotal),0)
  const invoiceDiscounts=(salesData||[]).reduce((a,x)=>a+n(x.discount_amount),0)
  const salesAfterInvoiceDiscount=(salesData||[]).reduce((a,x)=>a+n(x.total_amount),0)
  const returnsAmount=(returnsData||[]).reduce((a,x)=>a+n(x.amount_reduction),0)
  const salesAfterReturns=salesAfterInvoiceDiscount-returnsAmount
  const revenue=salesAfterReturns-n(pnl.settlementDiscounts)
  const grossProfit=revenue-n(pnl.materialCogs)
  const operatingProfit=grossProfit-n(pnl.overheadAllocated)-n(pnl.inventoryAdjustmentLoss)
  const cashIn=(cashData||[]).filter(x=>x.direction==='IN').reduce((a,x)=>a+n(x.amount),0)
  const cashOut=(cashData||[]).filter(x=>x.direction==='OUT').reduce((a,x)=>a+n(x.amount),0)
  return json({
    from,to,productionUnits,productionKg,grossRevenue,invoiceDiscounts,salesAfterInvoiceDiscount,returnsAmount,
    settlementDiscounts:n(pnl.settlementDiscounts),revenue,
    materialCogs:n(pnl.materialCogs),saleCogs:n(pnl.saleCogs),returnCogs:n(pnl.returnCogs),grossProfit,
    normalExpenses:n(pnl.normalExpenses),heavyExpensesAllocated:n(pnl.heavyExpensesAllocated),overheadAllocated:n(pnl.overheadAllocated),
    overheadBreakdown:pnl.overheadBreakdown,heavyNominal:pnl.heavyNominal,inflationComponent:pnl.inflationComponent,nominalOperatingProfit:operatingProfit+n(pnl.inflationComponent),inventoryAdjustmentLoss:n(pnl.inventoryAdjustmentLoss),operatingProfit,
    estimatedCogs:n(pnl.estimatedCogs),estimatedCogsQty:n(pnl.estimatedCogsQty),estimatedShare:n(pnl.estimatedShare),
    costingConfidence:pnl.costingConfidence,materialUnderflowQty:n(pnl.materialUnderflowQty),finishedUnderflowQty:n(pnl.finishedUnderflowQty),
    openingBasisSource:pnl.openingBasisSource,method:'MOVING_WEIGHTED_AVERAGE_MATERIAL',
    cashIn,cashOut,netCashFlow:cashIn-cashOut,
    materials:(materialsData||[]).map(x=>({materialId:x.material_id,name:x.name,materialType:x.material_type,stockKg:n(x.stock_kg),minimumStockKg:n(x.minimum_stock_kg)}))
  })
}

async function currentStatus(user: AppUser) {
  manager(user)
  const todayKey=tehranTodayKey(), dayStart=`${todayKey}T00:00:00+03:30`, monthStart=new Date(`${todayKey.slice(0,7)}-01T00:00:00+03:30`)
  const [{data:inv,error:ei},{data:materialsData,error:em},{data:debts,error:ed},{data:salesData,error:es},{data:prod,error:ep},{data:fin,error:ef}] = await Promise.all([
    fullRows(()=>db.from('v_inventory_stock').select('*').order('name').order('product_id',{ascending:true})),
    fullRows(()=>db.from('v_material_stock').select('*').order('name').order('material_id',{ascending:true})),
    fullRows(()=>db.from('v_customer_balances').select('*').order('balance',{ascending:false}).order('customer_id',{ascending:true})),
    fullRows(()=>db.from('v_sales_summary').select('subtotal,total_amount,net_total,sold_at').gte('sold_at',dayStart).order('id',{ascending:true})),
    fullRows(()=>db.from('v_production_summary').select('quantity,gross_quantity,defects,production_at').gte('production_at',dayStart).order('id',{ascending:true})),
    fullRows(()=>db.from('financial_entries').select('direction,amount,cash_effect,occurred_at').eq('cash_effect',true).gte('occurred_at',monthStart.toISOString()).order('id',{ascending:true})),
  ])
  if(ei||em||ed||es||ep||ef)throw ei||em||ed||es||ep||ef
  const today=dateKey(new Date().toISOString()),todaySales=(salesData||[]).filter(x=>dateKey(x.sold_at)===today),todayProd=(prod||[]).filter(x=>dateKey(x.production_at)===today)
  const gross=todaySales.reduce((a,x)=>a+n(x.subtotal),0),net=todaySales.reduce((a,x)=>a+n(x.net_total),0),grossProd=todayProd.reduce((a,x)=>a+n(x.gross_quantity),0),healthy=todayProd.reduce((a,x)=>a+n(x.quantity),0),defects=todayProd.reduce((a,x)=>a+n(x.defects),0)
  const raw=(materialsData||[]).find(x=>x.code==='RAW-READY'),scrap=(materialsData||[]).find(x=>x.code==='SCRAP-GRIND')
  const cashIn=(fin||[]).filter(x=>x.direction==='IN').reduce((a,x)=>a+n(x.amount),0),cashOut=(fin||[]).filter(x=>x.direction==='OUT').reduce((a,x)=>a+n(x.amount),0)
  return json({
    asOf:new Date().toISOString(),
    inventory:(inv||[]).map(x=>({productId:x.product_id,name:x.name,stock:n(x.stock),minimumStock:n(x.minimum_stock),price:n(x.price),stockValue:n(x.stock)*n(x.price)})),
    materials:(materialsData||[]).map(x=>({materialId:x.material_id,code:x.code,name:x.name,materialType:x.material_type,stockKg:n(x.stock_kg),minimumStockKg:n(x.minimum_stock_kg)})),
    rawMaterialReadyKg:n(raw?.stock_kg),grindableScrapKg:n(scrap?.stock_kg),
    totalReceivables:(debts||[]).reduce((a,x)=>a+Math.max(0,n(x.balance)),0),
    debtors:(debts||[]).filter(x=>n(x.balance)>0).map(x=>({customerId:x.customer_id,name:x.name,phone:x.phone,balance:n(x.balance)})),
    todayGrossSales:gross,todayNetSales:net,todaySales:net,todayGrossProduction:grossProd,todayProduction:healthy,todayDefects:defects,todayDefectRate:grossProd>0?defects/grossProd*100:0,
    monthCashIn:cashIn,monthCashOut:cashOut,monthNetCashFlow:cashIn-cashOut,
  })
}

async function users(req: Request, path: string, method: string, user: AppUser) {
  manager(user)
  if (method === 'GET' && path === '/users') {
    const { data, error } = await db.from('users').select('id,username,full_name,role,is_active,created_at').order('created_at', { ascending: false }); if (error) throw error
    return json((data || []).map(x => ({ id: x.id, username: x.username, fullName: x.full_name, role: x.role, isActive: x.is_active, createdAt: x.created_at })))
  }
  if (method === 'POST' && path === '/users') {
    const b = await body(req); const username = String(b.username || '').trim(), fullName = String(b.fullName || '').trim(), password = String(b.password || ''), role = b.role ?? 'OPERATOR'
    if(!isUserRole(role))return fail('نقش کاربر معتبر نیست')
    if (username.length < 3 || fullName.length < 2 || password.length < 4) return fail('اطلاعات کاربر معتبر نیست')
    const hash = await bcrypt.hash(password, 10)
    const { data, error } = await db.from('users').insert({ username, full_name: fullName, password_hash: hash, role }).select('id,username,full_name,role,is_active,created_at').single(); if (error) throw error
    await db.from('activity_logs').insert({ user_id: user.id, action: 'CREATE_USER', entity_type: 'USER', entity_id: data.id, details: { username, role } })
    return json({ id: data.id, username: data.username, fullName: data.full_name, role: data.role, isActive: data.is_active, createdAt: data.created_at }, 201)
  }
  const change = path.match(/^\/users\/([0-9a-f-]+)\/(active|role)$/i)
  if(method==='PATCH' && change){
    const id=change[1],field=change[2],b=await body(req)
    if(!validUuid(id))return fail('کاربر معتبر نیست')
    if(field==='active'&&typeof b.isActive!=='boolean')return fail('وضعیت کاربر معتبر نیست')
    if(field==='role'&&!isUserRole(b.role))return fail('نقش کاربر معتبر نیست')
    if(id.toLowerCase()===user.id.toLowerCase()&&((field==='active'&&!b.isActive)||(field==='role'&&b.role!=='MANAGER')))return fail('نقش یا وضعیت مدیر فعلی قابل محدودسازی نیست')
    const {data,error}=await db.rpc('boostan_edit_user_access',{p_actor:user.id,p_target:id,p_role:field==='role'?b.role:null,p_active:field==='active'?b.isActive:null})
    if(error)throw error
    return json(data)
  }
  return null
}

// Forecasting for the manager-only product costing assistant. This deliberately
// does not change the historical finance reports or the existing database views.
const costingPersianMonthFormatter = new Intl.DateTimeFormat('en-US-u-ca-persian', {
  timeZone: 'Asia/Tehran', year: 'numeric', month: 'numeric'
})
const COSTING_MONTH_SECONDS = 26 * 23 * 60 * 60 // 26 working days, 1h downtime per day

function costingPersianMonthIndex(iso: string): number {
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) throw new Error('تاریخ هزینه معتبر نیست')
  const parts = costingPersianMonthFormatter.formatToParts(date)
  const year = Number(parts.find(x => x.type === 'year')?.value)
  const month = Number(parts.find(x => x.type === 'month')?.value)
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12)
    throw new Error('ماه شمسی هزینه قابل تشخیص نیست')
  return year * 12 + month - 1
}

function costingMonthLabel(index: number): string {
  const month = index % 12 + 1
  const year = Math.floor(index / 12)
  return `${year}/${String(month).padStart(2, '0')}`
}

function costingExpenseEffectiveIso(x:any):string{
  const date=x.effective_start_date==null?'':String(x.effective_start_date)
  return /^\d{4}-\d{2}-\d{2}$/.test(date)?`${date}T12:00:00+03:30`:String(x.expense_date)
}

function costingExpensesForMonth(expenses: any[], currentMonthIndex: number) {
  let normal = 0, heavy = 0, normalCount = 0, heavyCount = 0
  for (const x of expenses) {
    const start = costingPersianMonthIndex(costingExpenseEffectiveIso(x))
    const age = currentMonthIndex - start
    if (age < 0) continue
    const amount = Number(x.amount)
    if (!Number.isFinite(amount) || amount < 0)
      throw new Error('مبلغ هزینه ثبت‌شده معتبر نیست')
    if (String(x.cost_type).toUpperCase() === 'HEAVY') {
      const months = Number(x.allocation_months)
      if (!Number.isInteger(months) || months < 1)
        throw new Error('مدت سرشکن شدن هزینه سنگین معتبر نیست')
      if (age < months) {
        heavy += amount / months * Math.pow(1.04, age)
        heavyCount++
      }
    } else if (age === 0) {
      // ALL other expense categories (including SALARY) are overhead of this month.
      normal += amount
      normalCount++
    }
  }
  return { normal, heavy, total: normal + heavy, normalCount, heavyCount }
}

async function costingReadExpenseRows(_asOf: string): Promise<any[]> {
  // Fetch every matching expense: default PostgREST row limits must not silently
  // omit a part of the cost base, even after the factory accumulates many expenses.
  return fetchAllRows(()=>db.from('expenses').select('id,amount,cost_type,allocation_months,expense_date,effective_start_date').order('expense_date',{ascending:true}).order('id',{ascending:true}))
}


type CostingOverheadMonthAllocation = {
  monthIndex:number
  month:string
  selectedDays:number
  daysInMonth:number
  monthlyNormal:number
  monthlyHeavy:number
  monthlyTotal:number
  allocatedNormal:number
  allocatedHeavy:number
  allocatedTotal:number
}

const costingPersianDateFormatter = new Intl.DateTimeFormat('en-US-u-ca-persian-nu-latn', {
  timeZone: 'Asia/Tehran', year: 'numeric', month: 'numeric', day: 'numeric'
})

function costingPersianDay(iso:string):number{
  const date=new Date(iso)
  if(!Number.isFinite(date.getTime()))throw new Error('تاریخ بازه معتبر نیست')
  const parts=costingPersianDateFormatter.formatToParts(date)
  const day=Number(parts.find(x=>x.type==='day')?.value)
  if(!Number.isInteger(day)||day<1||day>31)throw new Error('روز شمسی بازه قابل تشخیص نیست')
  return day
}

function costingGregorianDateKeyToNoonUtc(key:string):Date{
  if(!/^\d{4}-\d{2}-\d{2}$/.test(key))throw new Error('تاریخ بازه معتبر نیست')
  const d=new Date(`${key}T12:00:00Z`)
  if(!Number.isFinite(d.getTime()))throw new Error('تاریخ بازه معتبر نیست')
  return d
}

function costingDaysInPersianMonth(sampleIso:string):number{
  const sample=new Date(sampleIso)
  const monthIndex=costingPersianMonthIndex(sample.toISOString())
  const day=costingPersianDay(sample.toISOString())
  const first=new Date(sample.getTime())
  first.setUTCDate(first.getUTCDate()-(day-1))
  let count=0
  for(let cursor=new Date(first.getTime());count<32;cursor.setUTCDate(cursor.getUTCDate()+1)){
    if(costingPersianMonthIndex(cursor.toISOString())!==monthIndex)break
    count++
  }
  if(count<29||count>31)throw new Error('تعداد روزهای ماه شمسی قابل تشخیص نیست')
  return count
}

function costingAllocateOverheadForRange(expenses:any[],fromIso:string,toIso:string){
  const fromKey=String(fromIso).slice(0,10),toKey=String(toIso).slice(0,10)
  const fromDate=costingGregorianDateKeyToNoonUtc(fromKey),toDate=costingGregorianDateKeyToNoonUtc(toKey)
  if(fromDate.getTime()>toDate.getTime())throw new Error('بازه هزینه معتبر نیست')

  const months=new Map<number,{selectedDays:number;sampleIso:string;firstDay:number;lastDay:number}>()
  let safety=0
  for(let cursor=new Date(fromDate.getTime());cursor.getTime()<=toDate.getTime();cursor.setUTCDate(cursor.getUTCDate()+1)){
    if(++safety>10000)throw new Error('بازه گزارش برای محاسبه سربار بیش از حد طولانی است')
    const iso=cursor.toISOString(),monthIndex=costingPersianMonthIndex(iso),day=costingPersianDay(iso)
    const current=months.get(monthIndex)
    if(current){current.selectedDays++;current.lastDay=day}
    else months.set(monthIndex,{selectedDays:1,sampleIso:iso,firstDay:day,lastDay:day})
  }

  let normal=0,heavy=0,total=0,heavyNominal=0
  const breakdown:CostingOverheadMonthAllocation[]=[]
  for(const [monthIndex,span] of [...months.entries()].sort((a,b)=>a[0]-b[0])){
    const daysInMonth=costingDaysInPersianMonth(span.sampleIso)
    const monthExpense=costingExpensesForMonth(expenses,monthIndex)
    const ratio=span.selectedDays/daysInMonth
    // NORMAL: distribute over the manager-selected active days of the Persian
    // month. Explicit start=first day => full month, regardless of entry date.
    // NULL legacy dates => full registration month (never infer day 10).
    const allocatedNormal=expenses.reduce((sum:number,x:any)=>{
      if(String(x.cost_type).toUpperCase()==='HEAVY')return sum
      const effectiveIso=costingExpenseEffectiveIso(x)
      if(costingPersianMonthIndex(effectiveIso)!==monthIndex)return sum
      const firstActiveDay=x.effective_start_date?costingPersianDay(effectiveIso):1
      const totalEligibleDays=daysInMonth-firstActiveDay+1
      const eligibleDays=Math.max(0,span.lastDay-Math.max(span.firstDay,firstActiveDay)+1)
      const amount=Number(x.amount)
      if(!Number.isFinite(amount)||amount<0)throw new Error('مبلغ هزینه معتبر نیست')
      return sum+amount*eligibleDays/totalEligibleDays
    },0)
    // HEAVY: retain the existing monthly 4% compound managerial schedule.
    const allocatedHeavy=monthExpense.heavy*ratio
    const nominal=expenses.reduce((sum:number,x:any)=>{const age=monthIndex-costingPersianMonthIndex(costingExpenseEffectiveIso(x));return sum+(String(x.cost_type).toUpperCase()==='HEAVY'&&age>=0&&age<Number(x.allocation_months)?Number(x.amount)/Number(x.allocation_months)*ratio:0)},0)
    heavyNominal+=nominal
    const allocatedTotal=allocatedNormal+allocatedHeavy
    normal+=allocatedNormal;heavy+=allocatedHeavy;total+=allocatedTotal
    breakdown.push({
      monthIndex,month:costingMonthLabel(monthIndex),selectedDays:span.selectedDays,daysInMonth,
      monthlyNormal:monthExpense.normal,monthlyHeavy:monthExpense.heavy,monthlyTotal:monthExpense.total,
      allocatedNormal,allocatedHeavy,allocatedTotal,
    })
  }
  return {normal,heavy,total,breakdown,heavyNominal,inflationComponent:heavy-heavyNominal}
}

const COSTING_OBSERVED_LOOKBACK_DAYS = 90
const COSTING_MAX_OBSERVED_SHIFT_SECONDS = 12 * 60 * 60

async function costingObservedProductionStats(productId:string){
  const nowMs = Date.now()
  const cutoffMs = nowMs - COSTING_OBSERVED_LOOKBACK_DAYS * 24 * 60 * 60 * 1000
  // Pull one extra possible shift-length before the cutoff so the chronological
  // chain remains intact near the boundary. A finalized run gets its end counter
  // when the next shift starts, therefore the next run's started_at is the best
  // persisted timestamp for the end of its counter interval.
  const querySince = new Date(cutoffMs - COSTING_MAX_OBSERVED_SHIFT_SECONDS * 1000).toISOString()
  const {data,error}=await db.from('shift_runs')
    .select('id,product_id,gross_quantity,defects,started_at,status')
    .gte('started_at',querySince)
    .order('started_at',{ascending:true})
    .limit(1000)
  if(error)throw error

  const runs:any[] = data || []
  let finalizedRuns=0, timedRuns=0, grossUnits=0, defectUnits=0
  let timedGrossUnits=0, timedSeconds=0
  let latestObservedAt:string|null=null

  for(let i=0;i<runs.length;i++){
    const r:any=runs[i]
    const startedMs=Date.parse(String(r.started_at||''))
    if(r.product_id!==productId || r.status!=='FINALIZED' || !Number.isFinite(startedMs) || startedMs<cutoffMs)continue
    const gross=n(r.gross_quantity), defects=n(r.defects)
    if(gross<=0 || defects<0 || defects>gross)continue
    finalizedRuns++
    grossUnits+=gross
    defectUnits+=defects
    if(!latestObservedAt || startedMs>Date.parse(latestObservedAt))latestObservedAt=String(r.started_at)

    const next:any=runs[i+1]
    const nextStartedMs=next?.started_at?Date.parse(String(next.started_at)):NaN
    if(!Number.isFinite(nextStartedMs))continue
    const elapsedSeconds=(nextStartedMs-startedMs)/1000
    if(elapsedSeconds<=0 || elapsedSeconds>COSTING_MAX_OBSERVED_SHIFT_SECONDS)continue
    timedRuns++
    timedGrossUnits+=gross
    timedSeconds+=elapsedSeconds
  }

  const cycleSeconds=timedGrossUnits>0?timedSeconds/timedGrossUnits:null
  const defectPct=grossUnits>0?(defectUnits/grossUnits)*100:null
  const confidence=timedRuns>=6&&grossUnits>=1000?'HIGH':timedRuns>=3&&grossUnits>=300?'MEDIUM':'LOW'
  return {
    available:cycleSeconds!==null&&defectPct!==null,
    cycleSeconds,defectPct,confidence,
    lookbackDays:COSTING_OBSERVED_LOOKBACK_DAYS,
    finalizedRuns,timedRuns,grossUnits,defectUnits,timedGrossUnits,
    latestObservedAt
  }
}

async function productAnalytics(user:AppUser,url:URL){
  manager(user)
  const from=url.searchParams.get('from')||new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())
  const to=url.searchParams.get('to')||from
  const marginRaw = url.searchParams.get('margin') ?? '20'
  const margin = Number(normalizeDigits(marginRaw))
  if (!Number.isFinite(margin) || margin < 0 || margin >= 100)
    return fail('حاشیه سود باید عددی از صفر تا کمتر از ۱۰۰ درصد باشد')
  if(!/^\d{4}-\d{2}-\d{2}$/.test(from)||!/^\d{4}-\d{2}-\d{2}$/.test(to)||from>to)return fail('بازه زمانی معتبر نیست')

  const selectedProductId = url.searchParams.get('productId')
  const secondsRaw = url.searchParams.get('cycleSeconds')
  const defectPctRaw = url.searchParams.get('defectPct')
  const forecasting = Boolean(selectedProductId)
  const manualForecast = forecasting && secondsRaw !== null
  let observedStats:any = null
  let defectPct = 0
  let cycleSeconds = 0
  if (forecasting) {
    if (!selectedProductId || !/^[0-9a-f-]{36}$/i.test(selectedProductId))
      return fail('برای برآورد تولید، محصول معتبر انتخاب کنید')
    if (manualForecast) {
      if (secondsRaw === '') return fail('زمان تولید هر سبد را وارد کنید')
      cycleSeconds = Number(normalizeDigits(secondsRaw))
      if (!Number.isFinite(cycleSeconds) || cycleSeconds <= 0 || cycleSeconds > 86400)
        return fail('زمان تولید هر سبد باید عددی مثبت و حداکثر ۸۶۴۰۰ ثانیه باشد')
      if (defectPctRaw === null || defectPctRaw.trim() === '')
        return fail('در سناریوی دستی نرخ معیوب را وارد کنید؛ صفر نیز معتبر است')
      defectPct = Number(normalizeDigits(defectPctRaw))
      if (!Number.isFinite(defectPct) || defectPct < 0 || defectPct >= 100)
        return fail('نرخ معیوب باید بین صفر و کمتر از ۱۰۰ درصدِ کل تولید باشد')
    } else {
      observedStats=await costingObservedProductionStats(selectedProductId)
      if(!observedStats.available)
        return fail('برای این محصول هنوز داده شیفت واقعی کافی برای محاسبه خودکار زمان تولید و نرخ معیوب وجود ندارد؛ پس از نهایی‌شدن حداقل یک شیفت متوالی دوباره محاسبه کنید یا موقتاً از سناریوی دستی استفاده کنید')
      cycleSeconds=Number(observedStats.cycleSeconds)
      defectPct=Number(observedStats.defectPct)
    }
  }

  // Preserve all existing performance/standard-material queries and response fields.
  const [performance,productsCostResponse,productsResponse]=await Promise.all([
    db.rpc('boostan_product_performance',{p_from:`${from}T00:00:00+03:30`,p_to:`${to}T23:59:59.999+03:30`}),
    db.from('v_final_product_standard_cost').select('*'),
    db.from('products').select('id,name,price,weight_kg,is_active').order('name')
  ])

  if(performance.error||productsCostResponse.error||productsResponse.error)
    throw performance.error||productsCostResponse.error||productsResponse.error

  const costMap=new Map((productsCostResponse.data||[]).map((x:any)=>[x.product_id,x]))
  const byId=new Map((performance.data||[]).map((x:any)=>[x.product_id,x]))
  if (forecasting && !(productsResponse.data || []).some((p:any) => p.id === selectedProductId))
    return fail('محصول انتخاب‌شده پیدا نشد', 404)
  const selectedCost: any = forecasting ? costMap.get(selectedProductId) : null
  if (forecasting && (selectedCost?.material_cost == null))
    return fail('هزینه مواد محصول مشخص نیست؛ اطلاعات خرید و ترکیب مواد را بررسی کنید')

  // This monthly forecast is separate from the historical view. Its legacy
  // overhead and production_cost MUST NOT be added: ALL /expenses entries,
  // including wages, are already counted as monthly overhead below.
  const asOf = new Date().toISOString()
  const monthIndex = costingPersianMonthIndex(asOf)
  const expenseRows=await costingReadExpenseRows(asOf)
  const expenses=forecasting?costingExpensesForMonth(expenseRows,monthIndex):null
  const periodOverhead=costingAllocateOverheadForRange(expenseRows,`${from}T00:00:00+03:30`,`${to}T23:59:59.999+03:30`)
  const periodGood=(performance.data||[]).reduce((sum:number,x:any)=>sum+n(x.produced_units),0)
  const periodOverheadPerUnit=periodGood>0?periodOverhead.total/periodGood:null
  const capacity = forecasting ? Math.floor(COSTING_MONTH_SECONDS / cycleSeconds) : null
  const saleableFraction = 1 - defectPct / 100
  // Distribute the cost of unsuccessful cycles over saleable baskets.
  // Monthly overhead already includes wages; never charge wages separately.
  const forecastOverhead = forecasting && expenses
    ? (expenses.total * cycleSeconds / COSTING_MONTH_SECONDS) / saleableFraction : null
  // Capacities are approximate whole baskets; unit cost uses continuous time
  // to preserve the previous exact 0%-defect forecast formula.
  const goodCapacity = forecasting && capacity !== null ? Math.floor(capacity * saleableFraction) : null
  const defectiveCapacity = forecasting && capacity !== null && goodCapacity !== null
    ? capacity - goodCapacity : null

  const rows=(productsResponse.data||[]).map((p:any)=>{
    const x:any=byId.get(p.id)||{}
    const c:any=costMap.get(p.id)||{}
    const isForecastRow = forecasting && p.id === selectedProductId
    const sold=n(x.sold_units)
    const returned=n(x.return_units)
    const netQty=sold-returned
    const netRevenue=n(x.net_revenue)
    const materialCost=n(c.material_cost)
    const overheadCost=isForecastRow ? Number(forecastOverhead) : periodOverheadPerUnit
    const productionCost=0
    // Existing material-cost view already prices the raw/regrind mix. Do not
    // charge a second grinding amount unless a separate non-overlapping source
    // is implemented and audited.
    const grindingCost=0
    // Factory assumption for this forecast: defective baskets return to the
    // scrap inventory and retain their full MATERIAL value (not their overhead).
    // Therefore do not gross up material cost for defective cycles; doing so
    // would charge recoverable material to saleable baskets a second time.
    // Unsuccessful cycles still consume capacity and increase overhead per good basket.
    const defectMaterialAllowance=0
    const unitCost=c.material_cost==null||materialCost<=0||overheadCost===null?null:materialCost+overheadCost
    const unitProfit=unitCost===null?null:n(p.price)-unitCost
    const grossProfit=unitCost===null?null:netRevenue-(netQty*unitCost)

    return {
      productId:p.id, productName:p.name, weightKg:n(p.weight_kg),
      price:n(p.price), isActive:p.is_active,
      soldUnits:sold, returnUnits:returned, netUnits:netQty,
      grossRevenue:n(x.gross_revenue), netRevenue,
      producedUnits:n(x.produced_units),
      defectiveUnits:Math.max(0,n(x.gross_units)-n(x.produced_units)),
      materialCost, grindingCost, productionCost, overheadCost,
      estimatedUnitCost:unitCost,
      estimatedGrossProfit:grossProfit,
      estimatedUnitProfit:unitProfit,
      estimatedMarginPct:unitProfit===null||n(p.price)<=0?null:(unitProfit/n(p.price))*100,
      suggestedSalePrice:unitCost===null?null:Math.ceil(unitCost / (1 - margin / 100)),
      ...(isForecastRow ? {
        costingMode:'CURRENT_MONTH_FORECAST',
        costingInputMode:manualForecast?'MANUAL':'AUTO_OBSERVED',
        productionSeconds:cycleSeconds,
        defectPct,
        observedLookbackDays:observedStats?.lookbackDays??null,
        observedFinalizedRuns:observedStats?.finalizedRuns??null,
        observedTimedRuns:observedStats?.timedRuns??null,
        observedGrossUnits:observedStats?.grossUnits??null,
        observedDefectUnits:observedStats?.defectUnits??null,
        observedTimedGrossUnits:observedStats?.timedGrossUnits??null,
        observedConfidence:observedStats?.confidence??null,
        observedLatestAt:observedStats?.latestObservedAt??null,
        estimatedMonthlyCapacity:capacity,
        estimatedMonthlyGoodCapacity:goodCapacity,
        estimatedMonthlyDefectCapacity:defectiveCapacity,
        defectMaterialAllowance,
        overheadPerCycleBeforeDefects:expenses ? expenses.total * cycleSeconds / COSTING_MONTH_SECONDS : null,
        recyclingCreditApplied:0,
        monthlyWorkingDays:26, productiveHoursPerDay:23,
        monthlyOverhead:expenses?.total,
        monthlyNormalExpenses:expenses?.normal,
        monthlyHeavyAllocation:expenses?.heavy,
        overheadExpenseCount:(expenses?.normalCount||0)+(expenses?.heavyCount||0),
        expenseMonth:costingMonthLabel(monthIndex)
      } : {})
    }
  })

  return json({
    from,to,rows,
    disclaimer:forecasting
      ? (manualForecast
        ? 'سناریوی دستی مدیریت: ۲۶ روز کاری × ۲۳ ساعت مفید در روز، زمان تولید و نرخ معیوب واردشده توسط مدیر و همه هزینه‌های ثبت‌شده ماه شمسی جاری (شامل حقوق) به‌عنوان سربار. این حالت برای سناریوسازی است و داده واقعی تولید را جایگزین نمی‌کند.'
        : 'برآورد خودکار مدیریت: زمان متوسط مؤثر تولید از فاصله زمانی ثبت کانتر شروع این شیفت تا ثبت کانتر شروع شیفت بعد، به‌صورت وزنی بر تعداد تولید ناخالص در حداکثر ۹۰ روز اخیر محاسبه می‌شود؛ نرخ معیوب نیز از مجموع معیوب تقسیم بر مجموع تولید ناخالص همان سوابق واقعی به‌دست می‌آید. شیفت‌های با فاصله زمانی نامعتبر یا بیش از ۱۲ ساعت از محاسبه زمان حذف می‌شوند. ۲۶ روز کاری × ۲۳ ساعت مفید در روز و همه هزینه‌های ثبت‌شده ماه شمسی جاری (شامل حقوق) مبنای سربار ماهانه هستند. این خروجی برآورد مدیریتی است و بهای تاریخی حسابداری محسوب نمی‌شود.')
      : 'برآورد مدیریتی: قیمت فعلی مواد + سربار تخصیص‌یافته بازه انتخابی تقسیم بر کل تولید سالم کارخانه در همان بازه؛ حقوق دوباره اضافه نمی‌شود. بدون تولید سالم بهای کامل نامشخص است. این برآورد بهای تاریخی حسابداری نیست.'
  })
}

const COST_EPS = 1e-9

type CostBucket = { qty: number; value: number; estimatedValue: number; estimatedQty: number }
type CostRemoval = { value: number; estimatedValue: number; estimatedQty: number; unitCost: number; missingQty: number }

function costBucket(map: Map<string, CostBucket>, id: string) {
  let x = map.get(id)
  if (!x) { x = { qty: 0, value: 0, estimatedValue: 0, estimatedQty: 0 }; map.set(id, x) }
  return x
}

function bucketAverage(x: CostBucket) { return x.qty > COST_EPS && x.value > COST_EPS ? x.value / x.qty : 0 }
function bucketEstimatedValueRatio(x: CostBucket) { return x.value > COST_EPS ? Math.max(0, Math.min(1, x.estimatedValue / x.value)) : 0 }
function bucketEstimatedQtyRatio(x: CostBucket) { return x.qty > COST_EPS ? Math.max(0, Math.min(1, x.estimatedQty / x.qty)) : 0 }

function addBucketCost(x: CostBucket, qty: number, value: number, estimatedValue = 0, estimatedQty = 0) {
  if (qty <= 0) return
  const safeValue=Math.max(0,value)
  x.qty += qty
  x.value += safeValue
  x.estimatedValue += Math.max(0, Math.min(safeValue, estimatedValue))
  x.estimatedQty += Math.max(0, Math.min(qty, estimatedQty))
}

function removeBucketCost(x: CostBucket, qty: number, fallbackUnitCost: number): CostRemoval {
  const requested = Math.max(0, qty)
  if (requested <= COST_EPS) return { value: 0, estimatedValue: 0, estimatedQty: 0, unitCost: 0, missingQty: 0 }
  const available = Math.min(requested, Math.max(0, x.qty))
  const avg = bucketAverage(x)
  const valueRatio = bucketEstimatedValueRatio(x)
  const qtyRatio = bucketEstimatedQtyRatio(x)
  const availableValue = available * avg
  const availableEstimatedValue = availableValue * valueRatio
  const availableEstimatedQty = available * qtyRatio
  x.qty = Math.max(0, x.qty - available)
  x.value = Math.max(0, x.value - availableValue)
  x.estimatedValue = Math.max(0, x.estimatedValue - availableEstimatedValue)
  x.estimatedQty = Math.max(0, x.estimatedQty - availableEstimatedQty)
  if (x.qty <= COST_EPS) { x.qty = 0; x.value = 0; x.estimatedValue = 0; x.estimatedQty = 0 }
  const missingQty = Math.max(0, requested - available)
  const fallback = Math.max(0, fallbackUnitCost)
  const missingValue = missingQty * fallback
  const totalValue = availableValue + missingValue
  const totalEstimatedValue = availableEstimatedValue + missingValue
  const totalEstimatedQty = availableEstimatedQty + missingQty
  return { value: totalValue, estimatedValue: totalEstimatedValue, estimatedQty: totalEstimatedQty, unitCost: requested > 0 ? totalValue / requested : 0, missingQty }
}

async function fetchAllRows<T = any>(queryFactory: () => any, hardLimit = 50000): Promise<T[]> {
  const pageSize = 500
  const rows: T[] = []
  for (let start = 0; start <= hardLimit;) {
    const { data, error } = await queryFactory().range(start, start + pageSize - 1)
    if (error) throw error
    const page = (data || []) as T[]
    if (!page.length) return rows
    if (rows.length+page.length>hardLimit) break
    rows.push(...page)
    start+=page.length
  }
  throw new Error(`Costing replay exceeded safety limit of ${hardLimit} rows`)
}

async function operationalProfitLoss(fromIso: string, toIso: string) {
  const fromMs = new Date(fromIso).getTime(), toMs = new Date(toIso).getTime()
  const inRange = (iso: string) => { const t = new Date(iso).getTime(); return t >= fromMs && t <= toMs }

  const [materialTx, inventoryTx, purchaseRows, grindingRows, returnRows, standardRows, productRows, materialItems, expenseRows, settlementRows] = await Promise.all([
    fetchAllRows<any>(() => db.from('material_transactions').select('id,material_id,transaction_type,quantity_kg,unit_cost,reference_type,reference_id,occurred_at,created_at').lte('occurred_at', toIso).order('occurred_at',{ascending:true}).order('created_at',{ascending:true}).order('id',{ascending:true})),
    fetchAllRows<any>(() => db.from('inventory_transactions').select('id,product_id,transaction_type,quantity,reference_type,reference_id,occurred_at,created_at').lte('occurred_at', toIso).order('occurred_at',{ascending:true}).order('created_at',{ascending:true}).order('id',{ascending:true})),
    fetchAllRows<any>(() => db.from('purchases').select('id,purchase_type,product_id,unit_price,purchased_at').lte('purchased_at', toIso).order('purchased_at',{ascending:true}).order('id',{ascending:true})),
    fetchAllRows<any>(() => db.from('grinding_records').select('id,labor_cost,ground_at').eq('is_voided',false).lte('ground_at', toIso).order('ground_at',{ascending:true}).order('id',{ascending:true})),
    fetchAllRows<any>(() => db.from('sale_returns').select('id,sale_id,returned_at').lte('returned_at', toIso).order('returned_at',{ascending:true}).order('id',{ascending:true})),
    fetchAllRows<any>(() => db.from('v_final_product_standard_cost').select('product_id,material_cost').order('product_id')),
    fetchAllRows<any>(() => db.from('products').select('id,weight_kg').order('id')),
    fetchAllRows<any>(() => db.from('material_items').select('id,code').order('id')),
    costingReadExpenseRows(toIso),
    fetchAllRows<any>(() => db.from('settlement_discounts').select('amount,created_at').gte('created_at',fromIso).lte('created_at',toIso).order('created_at',{ascending:true}).order('id')),
  ])

  const firstExactMaterialCost = new Map<string, number>()
  for (const x of materialTx) {
    const c = n(x.unit_cost)
    if (x.transaction_type === 'PURCHASE' && c > 0 && !firstExactMaterialCost.has(x.material_id)) firstExactMaterialCost.set(x.material_id, c)
  }

  const materialStates = new Map<string, CostBucket>()
  const materialLastKnown = new Map<string, number>()
  const grindingById = new Map(grindingRows.map((x:any)=>[x.id,x]))
  const grindingTransfer = new Map<string, { value:number; estimatedValue:number; estimatedQty:number; qty:number }>()
  const shiftConsumption = new Map<string, { value:number; estimatedValue:number; estimatedQty:number; qty:number; unitCost:number }>()
  const shiftScrap = new Map<string, { value:number; estimatedValue:number; estimatedQty:number; qty:number }>()
  let materialUnderflowQty = 0

  const eventPriority=(x:any)=>['GRINDING_OUT','PRODUCTION_CONSUMPTION'].includes(x.transaction_type)?0:['GRINDING_IN','PRODUCTION_SCRAP'].includes(x.transaction_type)?2:1
  // SQL already sorted precise timestamps; only reorder identical timestamp groups.
  for(let i=0;i<materialTx.length;){let j=i+1;while(j<materialTx.length&&materialTx[j].occurred_at===materialTx[i].occurred_at&&materialTx[j].created_at===materialTx[i].created_at)j++;if(j-i>1)materialTx.splice(i,j-i,...materialTx.slice(i,j).sort((a,b)=>eventPriority(a)-eventPriority(b)));i=j}
  for (const x of materialTx) {
    const state = costBucket(materialStates, x.material_id)
    const qty = n(x.quantity_kg)
    const fallback = materialLastKnown.get(x.material_id) || firstExactMaterialCost.get(x.material_id) || bucketAverage(state)
    if (x.transaction_type === 'PURCHASE') {
      const exact=n(x.unit_cost)>0
      const unit = n(x.unit_cost) || fallback
      addBucketCost(state, qty, qty * unit, exact ? 0 : qty * unit, exact ? 0 : qty)
      if (exact) materialLastKnown.set(x.material_id, n(x.unit_cost))
    } else if (x.transaction_type === 'OPENING') {
      const exact = n(x.unit_cost)
      const unit = exact || fallback
      addBucketCost(state, qty, qty * unit, exact > 0 ? 0 : qty * unit, exact > 0 ? 0 : qty)
    } else if (x.transaction_type === 'ADJUSTMENT_IN') {
      const avg=bucketAverage(state), unit = avg || fallback, value = qty * unit
      if(avg>0)addBucketCost(state, qty, value, value*bucketEstimatedValueRatio(state), qty*bucketEstimatedQtyRatio(state))
      else addBucketCost(state, qty, value, value, qty)
    } else if (x.transaction_type === 'GRINDING_IN') {
      const transfer = x.reference_id ? grindingTransfer.get(x.reference_id) : null
      const labor = x.reference_id ? n(grindingById.get(x.reference_id)?.labor_cost) : 0
      if (transfer && qty > 0) addBucketCost(state, qty, transfer.value + labor, transfer.estimatedValue, Math.min(qty,transfer.estimatedQty))
      else {
        const unit = bucketAverage(state) || fallback
        addBucketCost(state, qty, qty * unit, qty * unit, qty)
      }
    } else if (x.transaction_type === 'PRODUCTION_SCRAP') {
      const cons = x.reference_id ? shiftConsumption.get(x.reference_id) : null
      if (cons && qty > 0) {
        const value = qty * cons.unitCost
        const valueRatio = cons.value > COST_EPS ? Math.max(0, Math.min(1, cons.estimatedValue / cons.value)) : 0
        const qtyRatio = cons.qty > COST_EPS ? Math.max(0, Math.min(1, cons.estimatedQty / cons.qty)) : 1
        const estimatedValue = value * valueRatio
        const estimatedQty=qty*qtyRatio
        addBucketCost(state, qty, value, estimatedValue, estimatedQty)
        if (x.reference_id) shiftScrap.set(x.reference_id, { value, estimatedValue, estimatedQty, qty })
      } else {
        const unit = bucketAverage(state) || fallback
        const value = qty * unit
        addBucketCost(state, qty, value, value, qty)
        if (x.reference_id) shiftScrap.set(x.reference_id, { value, estimatedValue:value, estimatedQty:qty, qty })
      }
    } else if (x.transaction_type === 'GRINDING_OUT' || x.transaction_type === 'PRODUCTION_CONSUMPTION' || x.transaction_type === 'ADJUSTMENT_OUT') {
      const removed = removeBucketCost(state, qty, fallback)
      materialUnderflowQty += removed.missingQty
      if (x.transaction_type === 'GRINDING_OUT' && x.reference_id) grindingTransfer.set(x.reference_id, { value:removed.value, estimatedValue:removed.estimatedValue, estimatedQty:removed.estimatedQty, qty })
      if (x.transaction_type === 'PRODUCTION_CONSUMPTION' && x.reference_id) shiftConsumption.set(x.reference_id, { value:removed.value, estimatedValue:removed.estimatedValue, estimatedQty:removed.estimatedQty, qty, unitCost:removed.unitCost })
    }
  }

  const currentStandardCost = new Map(standardRows.map((x:any)=>[x.product_id,n(x.material_cost)]))
  const rawReadyId = materialItems.find((x:any)=>x.code==='RAW-READY')?.id || null
  const earliestRawUnitCost = rawReadyId ? (firstExactMaterialCost.get(rawReadyId) || 0) : 0
  const standardCost = new Map<string,number>()
  for(const p of productRows){
    const historicalOpeningBasis=earliestRawUnitCost>0&&n(p.weight_kg)>0?n(p.weight_kg)*earliestRawUnitCost:0
    standardCost.set(p.id,historicalOpeningBasis||currentStandardCost.get(p.id)||0)
  }
  const openingBasisSource=earliestRawUnitCost>0?'EARLIEST_RAW_PURCHASE':'CURRENT_STANDARD_FALLBACK'
  const finishedPurchase = new Map(purchaseRows.filter((x:any)=>x.purchase_type==='FINISHED_PRODUCT').map((x:any)=>[x.id,n(x.unit_price)]))
  const returnToSale = new Map(returnRows.map((x:any)=>[x.id,x.sale_id]))
  const productStates = new Map<string, CostBucket>()
  const saleUnitCost = new Map<string, { unitCost:number; estimatedValueRatio:number; estimatedQtyRatio:number }>()
  let saleCogs = 0, returnCogs = 0, estimatedSaleCogs = 0, estimatedReturnCogs = 0
  let estimatedSaleQty=0,estimatedReturnQty=0
  let inventoryAdjustmentLoss = 0, estimatedAdjustmentLoss = 0, finishedUnderflowQty = 0

  for (const x of inventoryTx) {
    const state = costBucket(productStates, x.product_id)
    const qty = n(x.quantity)
    const fallback = standardCost.get(x.product_id) || bucketAverage(state)
    if (x.transaction_type === 'OPENING') {
      addBucketCost(state, qty, qty * fallback, qty * fallback, qty)
    } else if (x.transaction_type === 'PRODUCTION') {
      const cons = x.reference_id ? shiftConsumption.get(x.reference_id) : null
      const scrap = x.reference_id ? shiftScrap.get(x.reference_id) : null
      const value = cons ? Math.max(0, cons.value - (scrap?.value || 0)) : 0
      const estimatedValue = cons ? Math.max(0, cons.estimatedValue - (scrap?.estimatedValue || 0)) : 0
      const netMaterialQty=cons?Math.max(0,cons.qty-(scrap?.qty||0)):0
      const netEstimatedQty=cons?Math.max(0,cons.estimatedQty-(scrap?.estimatedQty||0)):0
      const estimatedQty=netMaterialQty>COST_EPS?qty*Math.max(0,Math.min(1,netEstimatedQty/netMaterialQty)):qty
      if (qty > 0 && value > 0) addBucketCost(state, qty, value, estimatedValue, estimatedQty)
      else addBucketCost(state, qty, qty * fallback, qty * fallback, qty)
    } else if (x.transaction_type === 'ADJUSTMENT_IN') {
      const exactPurchase = x.reference_type === 'PURCHASE' && x.reference_id ? finishedPurchase.get(x.reference_id) : null
      if (exactPurchase != null && exactPurchase >= 0) addBucketCost(state, qty, qty * exactPurchase, 0, 0)
      else {
        const avg = bucketAverage(state), unit = avg || fallback, value = qty * unit
        if(avg>0)addBucketCost(state, qty, value, value*bucketEstimatedValueRatio(state), qty*bucketEstimatedQtyRatio(state))
        else addBucketCost(state, qty, value, value, qty)
      }
    } else if (x.transaction_type === 'SALE_RETURN') {
      const saleId = x.reference_id ? returnToSale.get(x.reference_id) : null
      const original = saleId ? saleUnitCost.get(`${saleId}:${x.product_id}`) : null
      if (original) {
        const value = qty * original.unitCost
        const estimatedValue = value * original.estimatedValueRatio
        const estimatedQty=qty*original.estimatedQtyRatio
        addBucketCost(state, qty, value, estimatedValue, estimatedQty)
        if (inRange(x.occurred_at)) { returnCogs += value; estimatedReturnCogs += estimatedValue; estimatedReturnQty+=estimatedQty }
      } else {
        const avg = bucketAverage(state), unit = avg || fallback, value = qty * unit
        const estimatedValue = avg > 0 ? value * bucketEstimatedValueRatio(state) : value
        const estimatedQty=avg>0?qty*bucketEstimatedQtyRatio(state):qty
        addBucketCost(state, qty, value, estimatedValue, estimatedQty)
        if (inRange(x.occurred_at)) { returnCogs += value; estimatedReturnCogs += estimatedValue; estimatedReturnQty+=estimatedQty }
      }
    } else if (x.transaction_type === 'SALE' || x.transaction_type === 'ADJUSTMENT_OUT') {
      const removed = removeBucketCost(state, qty, fallback)
      finishedUnderflowQty += removed.missingQty
      if (x.transaction_type === 'SALE') {
        if (x.reference_id) saleUnitCost.set(`${x.reference_id}:${x.product_id}`, {
          unitCost:removed.unitCost,
          estimatedValueRatio:removed.value > COST_EPS ? Math.max(0,Math.min(1,removed.estimatedValue/removed.value)) : (removed.estimatedQty>0?1:0),
          estimatedQtyRatio:qty > COST_EPS ? Math.max(0,Math.min(1,removed.estimatedQty/qty)) : 0,
        })
        if (inRange(x.occurred_at)) { saleCogs += removed.value; estimatedSaleCogs += removed.estimatedValue; estimatedSaleQty+=removed.estimatedQty }
      } else if (inRange(x.occurred_at)) {
        inventoryAdjustmentLoss += removed.value
        estimatedAdjustmentLoss += removed.estimatedValue
      }
    }
  }

  const materialCogs = saleCogs - returnCogs
  const estimatedCogs = estimatedSaleCogs - estimatedReturnCogs
  const estimatedCogsQty=estimatedSaleQty+estimatedReturnQty
  const overheadAllocation=costingAllocateOverheadForRange(expenseRows,fromIso,toIso)
  const settlementDiscounts = settlementRows.reduce((s:any,x:any)=>s+n(x.amount),0)
  const hasUnderflow = materialUnderflowQty > COST_EPS || finishedUnderflowQty > COST_EPS
  const estimatedShare = saleCogs+returnCogs > COST_EPS ? Math.max(0, Math.min(1, (estimatedSaleCogs+estimatedReturnCogs)/(saleCogs+returnCogs))) : 0

  return {
    materialCogs, saleCogs, returnCogs, estimatedCogs, estimatedCogsQty, estimatedShare,
    normalExpenses:overheadAllocation.normal,
    heavyExpensesAllocated:overheadAllocation.heavy,
    overheadAllocated:overheadAllocation.total,
    overheadBreakdown:overheadAllocation.breakdown,heavyNominal:overheadAllocation.heavyNominal,inflationComponent:overheadAllocation.inflationComponent,
    settlementDiscounts,
    inventoryAdjustmentLoss, estimatedAdjustmentLoss,
    costingConfidence: hasUnderflow ? 'REVIEW' : estimatedCogsQty > COST_EPS ? 'ESTIMATED' : 'HIGH',
    materialUnderflowQty, finishedUnderflowQty, openingBasisSource,
  }
}

async function dashboardHourlySales(user: AppUser,url:URL) {
  manager(user)
  const from=url.searchParams.get('from'),to=url.searchParams.get('to')
  const validDay=(v:string|null):v is string=>{
    if(!v||!/^\d{4}-\d{2}-\d{2}$/.test(v))return false
    const parsed=new Date(v+'T12:00:00Z')
    return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===v
  }
  if(!validDay(from)||!validDay(to)||from>to||to>tehranTodayKey())return fail('بازه زمانی گزارش معتبر نیست')
  const {data,error}=await db.rpc('boostan_dashboard_hourly_sales',{p_actor:user.id,p_from:from,p_to:to})
  if(error)throw error
  return json({from,to,rows:data||[]})
}

async function dashboard(user: AppUser,url:URL) {
  manager(user)
  const tehranToday=tehranTodayKey()
  const from=url.searchParams.get('from')||tehranToday
  const to=url.searchParams.get('to')||from
  if(!/^\d{4}-\d{2}-\d{2}$/.test(from)||!/^\d{4}-\d{2}-\d{2}$/.test(to)||from>to)return fail('بازه زمانی معتبر نیست')
  if(to>tehranToday)return fail('تاریخ پایان گزارش نمی‌تواند بعد از امروز باشد؛ سود و زیان فقط برای دوره تحقق‌یافته محاسبه می‌شود')
  const fromIso=`${from}T00:00:00+03:30`,toIso=`${to}T23:59:59.999+03:30`,endExclusive=`${to}T23:59:59.999+03:30`
  const recentSince=new Date(Date.now()-50*60*60*1000).toISOString()
  const [{data:prod,error:ep},{data:salesData,error:es},{data:returnsData,error:ert},{data:snapshot,error:ess},{data:acts,error:ea},{data:fin,error:ef},pnl] = await Promise.all([
    fullRows(()=>db.from('v_production_summary').select('quantity,gross_quantity,defects,production_at').gte('production_at',fromIso).lte('production_at',toIso).order('id',{ascending:true})),
    fullRows(()=>db.from('sales').select('subtotal,total_amount,sold_at').gte('sold_at',fromIso).lte('sold_at',toIso).order('id',{ascending:true})),
    fullRows(()=>db.from('sale_returns').select('amount_reduction,returned_at').gte('returned_at',fromIso).lte('returned_at',toIso).order('id',{ascending:true})),
    db.rpc('boostan_snapshot_at',{p_end:new Date(new Date(toIso).getTime()+1).toISOString()}),
    db.from('activity_logs').select('id,action,created_at,user_id,users(full_name)').gte('created_at',recentSince).order('created_at',{ascending:false}).limit(500),
    fullRows(()=>db.from('financial_entries').select('direction,amount,cash_effect,occurred_at').eq('cash_effect',true).gte('occurred_at',fromIso).lte('occurred_at',toIso).order('id',{ascending:true})),
    operationalProfitLoss(fromIso,toIso),
  ])
  if(ep||es||ert||ess||ea||ef)throw ep||es||ert||ess||ea||ef
  const day=(iso:string)=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(iso))
  const prodSeries=new Map<string,number>(),saleSeries=new Map<string,number>()
  for(const x of prod||[])prodSeries.set(day(x.production_at),(prodSeries.get(day(x.production_at))||0)+n(x.quantity))
  for(const x of salesData||[])saleSeries.set(day(x.sold_at),(saleSeries.get(day(x.sold_at))||0)+n(x.total_amount))
  for(const x of returnsData||[])saleSeries.set(day(x.returned_at),(saleSeries.get(day(x.returned_at))||0)-n(x.amount_reduction))
  const grossProduction=(prod||[]).reduce((s,x)=>s+n(x.gross_quantity),0),defects=(prod||[]).reduce((s,x)=>s+n(x.defects),0)
  const cashIn=(fin||[]).filter(x=>x.direction==='IN').reduce((a,x)=>a+n(x.amount),0),cashOut=(fin||[]).filter(x=>x.direction==='OUT').reduce((a,x)=>a+n(x.amount),0)
  const salesAfterReturns=(salesData||[]).reduce((s,x)=>s+n(x.total_amount),0)-(returnsData||[]).reduce((s,x)=>s+n(x.amount_reduction),0)
  const pnlNetSales=salesAfterReturns-n(pnl.settlementDiscounts)
  const grossProfit=pnlNetSales-n(pnl.materialCogs)
  const operatingProfit=grossProfit-n(pnl.overheadAllocated)-n(pnl.inventoryAdjustmentLoss)
  return json({from,to,todayProduction:(prod||[]).reduce((s,x)=>s+n(x.quantity),0),todayGrossProduction:grossProduction,
    todayDefects:defects,todayDefectRate:grossProduction>0?defects/grossProduction*100:0,
    todayGrossSales:(salesData||[]).reduce((s,x)=>s+n(x.subtotal),0),todaySales:salesAfterReturns,
    inventoryValue:n(snapshot?.inventoryValue),customerDebt:n(snapshot?.customerDebt),rawMaterialReadyKg:n(snapshot?.rawMaterialReadyKg),grindableScrapKg:n(snapshot?.grindableScrapKg),
    monthCashIn:cashIn,monthCashOut:cashOut,monthNetCashFlow:cashIn-cashOut,
    profitLoss:{
      netSales:pnlNetSales,materialCogs:n(pnl.materialCogs),grossProfit,
      normalExpenses:n(pnl.normalExpenses),heavyExpensesAllocated:n(pnl.heavyExpensesAllocated),overheadAllocated:n(pnl.overheadAllocated),overheadBreakdown:pnl.overheadBreakdown,
      heavyNominal:pnl.heavyNominal,inflationComponent:pnl.inflationComponent,nominalOperatingProfit:operatingProfit+n(pnl.inflationComponent),inventoryAdjustmentLoss:n(pnl.inventoryAdjustmentLoss),operatingProfit,settlementDiscounts:n(pnl.settlementDiscounts),
      saleCogs:n(pnl.saleCogs),returnCogs:n(pnl.returnCogs),estimatedCogs:n(pnl.estimatedCogs),estimatedCogsQty:n(pnl.estimatedCogsQty),estimatedShare:n(pnl.estimatedShare),
      costingConfidence:pnl.costingConfidence,
      materialUnderflowQty:n(pnl.materialUnderflowQty),finishedUnderflowQty:n(pnl.finishedUnderflowQty),
      openingBasisSource:pnl.openingBasisSource,method:'MOVING_WEIGHTED_AVERAGE_MATERIAL'
    },
    productionSeries:[...prodSeries.entries()].map(([date,total])=>({date,total})).sort((a,b)=>a.date.localeCompare(b.date)),
    salesSeries:[...saleSeries.entries()].map(([date,total])=>({date,total})).sort((a,b)=>a.date.localeCompare(b.date)),
    recentActivities:(acts||[]).map((x:any)=>({id:x.id,action:x.action,createdAt:x.created_at,userName:x.users?.full_name||null}))})
}

function jalaliReportDate(key:string){
  if(/^\d{4}-\d{2}-\d{2}$/.test(key)) return new Intl.DateTimeFormat('fa-IR-u-ca-persian',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(`${key}T12:00:00+03:30`))
  if(/^\d{4}-\d{2}$/.test(key)) return new Intl.DateTimeFormat('fa-IR-u-ca-persian',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit'}).format(new Date(`${key}-01T12:00:00+03:30`))
  return key
}

async function reports(path: string, user: AppUser, url: URL) {
  manager(user)
  const m = path.match(/^\/reports\/([^/]+)(?:\/export\/csv)?$/)
  if (!m) return null
  const type = m[1], from = url.searchParams.get('from'), to = url.searchParams.get('to')
  const productId=url.searchParams.get('productId')
  if(productId&&!/^[0-9a-f-]{36}$/i.test(productId))return fail('شناسه محصول معتبر نیست')
  if((from&&!/^\d{4}-\d{2}-\d{2}$/.test(from))||(to&&!/^\d{4}-\d{2}-\d{2}$/.test(to))||(from&&to&&from>to))return fail('بازه گزارش معتبر نیست')
  const fromIso = from ? `${from}T00:00:00+03:30` : new Date(Date.now() - 30 * 86400000).toISOString()
  const toIso = to ? `${to}T23:59:59.999+03:30` : new Date().toISOString()
  let rows: any[] = []
  if (type === 'production' || type === 'production-monthly' || type === 'operators') {
    const data=await fetchAllRows(()=>{let query=db.from('v_production_summary').select('*').gte('production_at',fromIso).lte('production_at',toIso).order('id');if(productId)query=query.eq('product_id',productId);return query})
    if (type === 'operators') {
      const g = new Map<string, any>(); for (const x of data || []) { const k=x.operator_id; const a=g.get(k)||{operator:x.operator_name,total:0,defects:0}; a.total+=n(x.quantity); a.defects+=n(x.defects); g.set(k,a) } rows=[...g.values()]
    } else {
      const monthly = type.endsWith('monthly'); const g=new Map<string,number>(); for(const x of data||[]){const d=new Date(x.production_at);const key=monthly?new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit'}).format(d):new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit',day:'2-digit'}).format(d);g.set(key,(g.get(key)||0)+n(x.quantity))} rows=[...g.entries()].map(([date,total])=>({date,total})).sort((a,b)=>String(b.date).localeCompare(String(a.date)))
    }
  } else if (type === 'sales' || type === 'sales-monthly') {
    const endExclusive=to?new Date(Date.parse(`${to}T00:00:00+03:30`)+86400000).toISOString():new Date(Date.parse(toIso)+1).toISOString()
    const {data,error}=await db.rpc('boostan_sales_period_report',{p_from:fromIso,p_to:endExclusive,p_product:productId||null,p_monthly:type.endsWith('monthly')})
    if(error)throw error
    rows=(data||[]).map((x:any)=>({date:x.period_key,total:n(x.total)}))
  } else if (type === 'inventory') {
    let inventoryQuery=db.from('v_inventory_stock').select('*').order('name');if(productId)inventoryQuery=inventoryQuery.eq('product_id',productId);const{data,error}=await inventoryQuery;if(error)throw error;rows=(data||[]).map(x=>({product:x.name,stock:n(x.stock),minimumStock:n(x.minimum_stock),price:n(x.price),stockValue:n(x.stock)*n(x.price)}))
  } else if (type === 'debtors') {
    const { data,error }=await db.from('v_customer_balances').select('*').gt('balance',0).order('balance',{ascending:false});if(error)throw error;rows=(data||[]).map(x=>({customer:x.name,phone:x.phone,balance:n(x.balance)}))
  } else return fail('گزارش ناشناخته است',404)
  rows=rows.map(r=>Object.prototype.hasOwnProperty.call(r,'date')?{...r,date:jalaliReportDate(String(r.date))}:r)
  if (path.endsWith('/export/csv')) {
    const keys = rows[0] ? Object.keys(rows[0]) : []
    const esc=(v:any)=>{let value=String(v??'');if(typeof v==='string'&&/^[\s]*[=+@-]|^[\t\r\n]/.test(value))value="'"+value;return `"${value.replaceAll('"','""')}"`}
    const csv='\uFEFF'+[keys.map(esc).join(','),...rows.map(r=>keys.map(k=>esc(r[k])).join(','))].join('\r\n')
    return new Response(csv,{status:200,headers:{...corsHeaders,'Content-Type':'text/csv; charset=utf-8','Content-Disposition':`attachment; filename=${type}.csv`}})
  }
  return json(rows)
}


async function operationsLedger(user: AppUser, url: URL) {
  manager(user)
  const from=url.searchParams.get('from'),to=url.searchParams.get('to'),flow=(url.searchParams.get('flow')||'ALL').toUpperCase(),kind=(url.searchParams.get('kind')||'ALL').toUpperCase(),q=(url.searchParams.get('q')||'').trim().toLowerCase()
  const fromIso=from?`${from}T00:00:00+03:30`:new Date(Date.now()-180*86400000).toISOString(),toIso=to?`${to}T23:59:59+03:30`:new Date().toISOString()
  const entries:any[]=[]
  const push=(x:any)=>{const hay=`${x.type||''} ${x.title||''} ${x.detail||''} ${x.reason||''}`.toLowerCase();if((flow==='ALL'||x.flow===flow)&&(kind==='ALL'||x.type===kind)&&(!q||hay.includes(q)))entries.push(x)}
  const [prod,salesQ,pur,gr,exp,pay,ret,mat,fin,acts]=await Promise.all([
    fullRows(()=>db.from('v_production_summary').select('*').gte('production_at',fromIso).lte('production_at',toIso).order('id')),
    fullRows(()=>db.from('v_sales_summary').select('*').gte('sold_at',fromIso).lte('sold_at',toIso).order('id')),
    fullRows(()=>db.from('purchases').select('*').gte('purchased_at',fromIso).lte('purchased_at',toIso).order('id')),
    fullRows(()=>db.from('grinding_records').select('*').eq('is_voided',false).gte('ground_at',fromIso).lte('ground_at',toIso).order('id')),
    fullRows(()=>db.from('expenses').select('*').gte('expense_date',fromIso).lte('expense_date',toIso).order('id')),
    fullRows(()=>db.from('payments').select('*,customers(name)').gte('paid_at',fromIso).lte('paid_at',toIso).order('id')),
    fullRows(()=>db.from('sale_returns').select('*').gte('returned_at',fromIso).lte('returned_at',toIso).order('id')),
    fullRows(()=>db.from('material_transactions').select('*,material_items(name)').gte('occurred_at',fromIso).lte('occurred_at',toIso).order('id')),
    fullRows(()=>db.from('financial_entries').select('*').gte('occurred_at',fromIso).lte('occurred_at',toIso).order('id')),
    fullRows(()=>db.from('activity_logs').select('*,users(full_name)').gte('created_at',fromIso).lte('created_at',toIso).order('id')),
  ])
  for(const r of [prod,salesQ,pur,gr,exp,pay,ret,mat,fin,acts])if(r.error)throw r.error
  for(const x of prod.data||[])push({id:`P-${x.id}`,flow:'MATERIAL',type:'PRODUCTION',title:'تولید',detail:`${x.product_name}: سالم ${n(x.quantity)} / ناخالص ${n(x.gross_quantity)} / معیوب ${n(x.defects)}`,amount:null,quantity:n(x.quantity),occurredAt:x.production_at,reason:x.note||''})
  for(const x of salesQ.data||[])push({id:`S-${x.id}`,flow:'FINANCIAL',type:'SALE',title:'فروش',detail:`${x.customer_name||'فروش غیرنسیه'} — اپراتور ${x.operator_name||'-'}`,amount:n(x.net_total),quantity:null,occurredAt:x.sold_at,reason:x.status||''})
  for(const x of pur.data||[])push({id:`B-${x.id}`,flow:'MATERIAL',type:'PURCHASE',title:'خرید',detail:`${x.item_name} — ${x.supplier_name||'-'} — ${n(x.weight_kg)} kg`,amount:n(x.total_amount),quantity:n(x.weight_kg||x.quantity),occurredAt:x.purchased_at,reason:x.note||''})
  for(const x of gr.data||[])push({id:`G-${x.id}`,flow:'MATERIAL',type:'GRINDING',title:'آسیاب',detail:`${Number(x.bag_count||0)} گونی × ${n(x.bag_weight_kg)} kg = ${n(x.total_weight)} kg`,amount:n(x.labor_cost),quantity:n(x.total_weight),occurredAt:x.ground_at,reason:x.note||''})
  for(const x of exp.data||[])push({id:`E-${x.id}`,flow:'FINANCIAL',type:'EXPENSE',title:'هزینه کارخانه',detail:x.title,amount:n(x.amount),quantity:null,occurredAt:x.expense_date,reason:x.note||''})
  for(const x of pay.data||[])push({id:`R-${x.id}`,flow:'FINANCIAL',type:'RECEIPT',title:'وصول مطالبات',detail:(x as any).customers?.name||'',amount:n(x.amount),quantity:null,occurredAt:x.paid_at,reason:x.note||''})
  for(const x of ret.data||[])push({id:`X-${x.id}`,flow:'FINANCIAL',type:'RETURN',title:'مرجوعی/ابطال',detail:x.return_type,amount:n(x.amount_reduction),quantity:null,occurredAt:x.returned_at,reason:x.reason||''})
  for(const x of mat.data||[])push({id:`M-${x.id}`,flow:'MATERIAL',type:x.transaction_type,title:'گردش مواد',detail:`${(x as any).material_items?.name||''}: ${n(x.quantity_kg)} kg`,amount:null,quantity:n(x.quantity_kg),occurredAt:x.occurred_at,reason:x.note||''})
  for(const x of fin.data||[])push({id:`F-${x.id}`,flow:'FINANCIAL',type:x.entry_kind,title:x.direction==='IN'?'ورودی مالی':'خروجی مالی',detail:x.description||x.source_type,amount:n(x.amount),quantity:null,occurredAt:x.occurred_at,reason:x.cash_effect?'اثر نقدی':'تعهدی'})
  for(const x of acts.data||[])push({id:`I-${x.id}`,flow:'INFORMATION',type:x.action,title:'رویداد اطلاعاتی',detail:`${(x as any).users?.full_name||'-'} — ${x.entity_type}`,amount:null,quantity:null,occurredAt:x.created_at,reason:x.details?JSON.stringify(x.details):''})
  entries.sort((a,b)=>new Date(b.occurredAt).getTime()-new Date(a.occurredAt).getTime())
  if(entries.length>2500)return fail('بیش از ۲۵۰۰ رویداد مطابق فیلتر است؛ بازه را کوتاه‌تر یا نوع عملیات را محدود کنید',422)
  return json(entries)
}

/** Read-only checks. These are alerts, not an accounting audit or an automatic correction. */
async function reconciliation(user:AppUser){
  manager(user)
  const cutoff=new Date(Date.now()-90*86400000).toISOString()
  const [inv,mats,debts,runs,salesQ,grinds,productsQ]=await Promise.all([
    db.from('v_inventory_stock').select('product_id,name,stock').lt('stock',0).limit(100),
    db.from('v_material_stock').select('material_id,name,stock_kg').lt('stock_kg',0).limit(100),
    db.from('v_customer_balances').select('customer_id,name,phone,balance').gt('balance',0).limit(1000),
    db.from('v_shift_runs').select('id,operator_name,shift_name,status,started_at').neq('status','FINALIZED').lt('started_at',new Date(Date.now()-12*3600000).toISOString()).limit(100),
    db.from('sales').select('id,total_amount,sold_at').gte('sold_at',cutoff).order('sold_at',{ascending:false}).limit(100),
    db.from('grinding_records').select('id,total_weight,ground_at').eq('is_voided',false).gte('ground_at',cutoff).order('ground_at',{ascending:false}).limit(100),
    db.from('products').select('id,name,weight_kg').eq('is_active',true).limit(100),
  ])
  for(const r of [inv,mats,debts,runs,salesQ,grinds,productsQ])if(r.error)throw r.error
  const warnings:any[]=[]
  function warn(flow:string,code:string,title:string,detail:string,entityId?:string){
    if(warnings.length<300)warnings.push({id:`${code}-${entityId||warnings.length}`,flow,code,title,detail,entityId:entityId||null})
  }
  for(const x of inv.data||[])warn('MATERIAL','NEGATIVE_FINISHED','موجودی سبد منفی است',`${x.name}: ${n(x.stock)} عدد؛ ممکن است پیش‌فروش یا ثبت‌نشدن تولید باشد.`,x.product_id)
  for(const x of mats.data||[])warn('MATERIAL','NEGATIVE_MATERIAL','موجودی مواد منفی است',`${x.name}: ${n(x.stock_kg)} کیلوگرم؛ ورود، مصرف و اصلاح موجودی را کنترل کنید.`,x.material_id)
  for(const x of debts.data||[])if(!/^\d{11}$/.test(normalizeDigits(x.phone||'')))warn('INFORMATION','DEBTOR_PHONE','شماره تماس بدهکار کامل نیست',`${x.name}: شماره تماس ۱۱ رقمی معتبر ندارد.`,x.customer_id)
  for(const x of runs.data||[])warn('INFORMATION','OPEN_SHIFT','شیفت ثبت‌شده هنوز نهایی نشده',`${x.operator_name||'-'} — ${x.shift_name||'-'} — ${x.status}; کانتر شیفت بعد و تعداد معیوب را بررسی کنید.`,x.id)
  for(const x of productsQ.data||[])if(n(x.weight_kg)<=0)warn('INFORMATION','MISSING_WEIGHT','وزن محصول تعریف نشده',`${x.name}: برآورد مصرف مواد و بهای تمام‌شده ممکن است ناقص باشد.`,x.id)
  const saleIds=(salesQ.data||[]).map(x=>x.id)
  if(saleIds.length){
    const [lines,movements,ledger]=await Promise.all([
      db.from('sale_items').select('sale_id,product_id,quantity').in('sale_id',saleIds).limit(1000),
      db.from('inventory_transactions').select('reference_id,product_id,quantity').eq('reference_type','SALE').eq('transaction_type','SALE').in('reference_id',saleIds).limit(1000),
      db.from('financial_entries').select('source_id,amount').eq('source_type','SALE').eq('entry_kind','SALE_REVENUE').in('source_id',saleIds).limit(1000),
    ])
    for(const r of [lines,movements,ledger])if(r.error)throw r.error
    const map=new Map<string,number>(),posted=new Map<string,number>(),revenue=new Map<string,number>()
    for(const x of lines.data||[]){const k=`${x.sale_id}/${x.product_id}`;map.set(k,(map.get(k)||0)+n(x.quantity))}
    for(const x of movements.data||[]){const k=`${x.reference_id}/${x.product_id}`;posted.set(k,(posted.get(k)||0)+n(x.quantity))}
    for(const x of ledger.data||[])revenue.set(x.source_id,(revenue.get(x.source_id)||0)+n(x.amount))
    if((lines.data||[]).length<1000&&(movements.data||[]).length<1000&&(ledger.data||[]).length<1000){
      for(const[k,qty]of map)if(Math.abs(qty-(posted.get(k)||0))>0.001)warn('MATERIAL','SALE_STOCK_MISMATCH','مغایرت فروش با خروجی انبار',`فاکتور ${k.split('/')[0].slice(0,8)}: فروش ${qty} عدد؛ خروجی انبار ${posted.get(k)||0} عدد.`,k.split('/')[0])
      for(const sale of salesQ.data||[])if(Math.abs(n(sale.total_amount)-(revenue.get(sale.id)||0))>0.01)warn('FINANCIAL','SALE_LEDGER_MISMATCH','مغایرت مبلغ فروش و دفتر مالی',`فاکتور ${sale.id.slice(0,8)}: مبلغ ${n(sale.total_amount)} تومان؛ ثبت درآمد ${revenue.get(sale.id)||0} تومان.`,sale.id)
    }else warn('INFORMATION','LIMITED_SCOPE','سقف جستجو پر شده','بعضی کنترل‌های فروش تکمیل نشدند؛ نتیجه این صفحه گزارش حسابرسی کامل نیست.')
  }
  const grindIds=(grinds.data||[]).map(x=>x.id)
  if(grindIds.length){
    const {data:tx,error}=await db.from('material_transactions').select('reference_id,transaction_type,quantity_kg').eq('reference_type','GRINDING').in('reference_id',grindIds).limit(1000)
    if(error)throw error
    if((tx||[]).length<1000){const totals=new Map<string,{inQty:number,outQty:number}>();for(const x of tx||[]){const p=totals.get(x.reference_id)||{inQty:0,outQty:0};if(x.transaction_type==='GRINDING_IN')p.inQty+=n(x.quantity_kg);if(x.transaction_type==='GRINDING_OUT')p.outQty+=n(x.quantity_kg);totals.set(x.reference_id,p)}
      for(const g of grinds.data||[]){const t=totals.get(g.id)||{inQty:0,outQty:0};if(Math.abs(t.inQty-n(g.total_weight))>0.001||Math.abs(t.outQty-n(g.total_weight))>0.001)warn('MATERIAL','GRINDING_MISMATCH','مغایرت انتقال مواد آسیاب',`آسیاب ${g.id.slice(0,8)}: وزن ثبت‌شده ${n(g.total_weight)}؛ خروج ${t.outQty} و ورود ${t.inQty} کیلوگرم.`,g.id)}
    }else warn('INFORMATION','LIMITED_GRIND','سقف جستجوی آسیاب پر شده','کنترل وزن بعضی آسیاب‌ها تکمیل نشده است.')
  }
  // Match committed source documents against their corresponding financial
  // postings. Missing/duplicate postings are alerts; no data is modified.
  const financialSources:[string,string,string][]=[
    ['payments','paid_at','PAYMENT'],['purchases','purchased_at','PURCHASE'],
    ['expenses','expense_date','EXPENSE'],['grinding_records','ground_at','GRINDING'],
  ]
  for(const [table,dateColumn,sourceType] of financialSources){
    let docsQuery=db.from(table).select(sourceType==='PURCHASE'?'id,total_amount':sourceType==='GRINDING'?'id,labor_cost':'id,amount').gte(dateColumn,cutoff)
    if(sourceType==='GRINDING')docsQuery=docsQuery.eq('is_voided',false)
    const {data:docs,error:docsError}=await docsQuery.order(dateColumn,{ascending:false}).limit(100)
    if(docsError)throw docsError
    const ids=(docs||[]).map((x:any)=>x.id)
    if(!ids.length)continue
    const {data:posts,error:postsError}=await db.from('financial_entries').select('source_id,amount,entry_kind').eq('source_type',sourceType).in('source_id',ids).limit(1000)
    if(postsError)throw postsError
    if((posts||[]).length>=1000){warn('INFORMATION','FINANCE_LIMIT','سقف بررسی دفتر مالی پر شده',`کنترل کامل ${sourceType} انجام نشد.`);continue}
    const sums=new Map<string,number>()
    for(const x of posts||[]){if(sourceType==='PAYMENT'&&x.entry_kind!=='CUSTOMER_RECEIPT')continue;const key=x.source_id;sums.set(key,(sums.get(key)||0)+n(x.amount))}
    for(const d of docs||[]){const expected=n(sourceType==='PURCHASE'?d.total_amount:sourceType==='GRINDING'?d.labor_cost:d.amount);if(expected<=0)continue;const actual=sums.get(d.id)||0;if(Math.abs(expected-actual)>0.01)warn('FINANCIAL','SOURCE_LEDGER_MISMATCH','مغایرت سند و ثبت مالی',`${table} — کد ${d.id.slice(0,8)}: سند ${expected} تومان؛ دفتر مالی ${actual} تومان.`,d.id)}
  }
  const fullAudit=await db.rpc('boostan_full_audit_counts');if(fullAudit.error)throw fullAudit.error
  return json({fullAudit:fullAudit.data,checkedAt:new Date().toISOString(),scope:'حداکثر ۱۰۰ سند اخیر از هر نوع در ۹۰ روز گذشته، مغایرت‌های موجودی جاری و شیفت‌های باز؛ این بررسی جایگزین حسابرسی کامل نیست.',warnings,counts:{MATERIAL:warnings.filter(x=>x.flow==='MATERIAL').length,FINANCIAL:warnings.filter(x=>x.flow==='FINANCIAL').length,INFORMATION:warnings.filter(x=>x.flow==='INFORMATION').length}})
}

async function handler(req: Request) {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  const url = new URL(req.url), path = normalizePath(url.pathname), method = req.method.toUpperCase()
  if (method === 'GET' && path === '/health') {
    const { error } = await db.from('factory_settings').select('key').limit(1)
    return error ? fail('ارتباط با پایگاه داده برقرار نشد', 503, error.message) : json({ project: 'سامانه مدیریت کارخانه بوستان', version: '2.3-cloud-rc2', status: 'فعال', database: 'متصل', time: new Date().toISOString() })
  }
  if (method === 'POST' && path === '/auth/login') return login(req)

  const user = await authUser(req)
  if (method === 'GET' && path === '/auth/me') return json(user)
  if(path==='/workforce'||path.startsWith('/workforce/'))return workforce(req,path,method,user,url)
  if(path.startsWith('/collections/'))return collectionRequests(req,path,method,user)
  if(path==='/messages'||path.startsWith('/messages/'))return managerMessages(req,path,method,user,url)
  if (method === 'GET' && path === '/dashboard') return dashboard(user,url)
  if (method === 'GET' && path === '/dashboard/hourly-sales') return dashboardHourlySales(user,url)
  if (method === 'GET' && path === '/products/analytics') return productAnalytics(user,url)
  if (method === 'GET' && path === '/current-status') return currentStatus(user)
  if (method === 'GET' && path === '/finance/summary') return financeSummary(user,url)
  if (method === 'GET' && path === '/operations-ledger') return operationsLedger(user,url)
  if (method === 'GET' && path === '/reconciliation') return reconciliation(user)

  const handlers = [products, customers]
  for (const h of handlers) { const r = await h(req, path, method, user, url); if (r) return r }
  const saleResult=await sales(req,path,method,user,url);if(saleResult)return saleResult
  const routed = path.startsWith('/production') ? production : path.startsWith('/payments') ? payments : path.startsWith('/inventory') ? inventory : path.startsWith('/materials') ? materials : /^\/(purchases|grinding|expenses|returns|assets)(?:\/|$)/.test(path) ? operations : path.startsWith('/users') ? users : null
  if(routed){
    const readInventory=(method==='GET'&&(path==='/inventory'||path==='/materials'||/^\/inventory\/movement\/[0-9a-f-]+$/i.test(path)||/^\/materials\/[0-9a-f-]+\/movement$/i.test(path)))||(method==='POST'&&path==='/inventory/estimate')
    if(readInventory)inventoryReader(user)
    else if(routed!==production)manager(user)
    const r=await routed(req,path,method,user);if(r)return r
  }
  if(path.startsWith('/reports/')){const rr=await reports(path,user,url);if(rr)return rr}
  if (method === 'GET' && path === '/activity') {
    manager(user); const { data,error }=await db.from('activity_logs').select('id,action,entity_type,entity_id,details,created_at,users(full_name)').order('created_at',{ascending:false}).limit(500);if(error)throw error;return json((data||[]).map((x:any)=>({id:x.id,action:x.action,entityType:x.entity_type,entityId:x.entity_id,details:x.details,createdAt:x.created_at,userName:x.users?.full_name||null})))
  }
  return fail('مسیر API پیدا نشد', 404)
}

export default {
  fetch: async (req: Request) => {
    try { return await handler(req) }
    catch (e: any) {
      console.error(e)
      const raw = String(e?.message || 'خطای غیرمنتظره در سرور'); const translations:any={ 'Authentication required':'برای ادامه وارد حساب کاربری شوید','Session expired or invalid':'نشست شما منقضی شده است؛ دوباره وارد شوید','User is inactive':'حساب کاربری غیرفعال است','Manager access required':'این بخش فقط برای مدیر قابل دسترسی است','Senior operator access required':'این بخش فقط برای اپراتور ارشد قابل دسترسی است','Insufficient stock':'موجودی ثبت‌شده کافی نیست','Grindable scrap stock is insufficient. Correct material inventory first.':'موجودی ثبت‌شده ضایعات کافی نیست'}; const msg = translations[raw] || raw
      const status = Number(e?.status || (e?.code==='42501'?403:msg.toLowerCase().includes('duplicate') ? 409 : 400))
      return fail(msg, status)
    }
  },
}

import { useEffect, useState } from 'react';
import NumericInput from '../components/NumericInput';
import api from '../services/api';
import { Page, ErrorBox, Empty } from '../components/Ui';
import { formatJalaliDateTime } from '../utils/jalali';
import { formatNumber, formatToman, toNumber } from '../utils/fa';

const blank = { bagCount: '', bagWeightKg: '', costMode: 'DAILY', dailyCost: '', costPerKg: '', note: '' };

export default function Grinding() {
  const [rows, setRows] = useState([]);
  const [materials, setMaterials] = useState([]);
  const [form, setForm] = useState(blank);
  const [editing, setEditing] = useState(null);
  const [reason, setReason] = useState('');
  const [showVoided, setShowVoided] = useState(false);
  const [error, setError] = useState(null);
  const [ok, setOk] = useState('');
  const [busy, setBusy] = useState(false);

  async function load() {
    const [a, m] = await Promise.all([api.get('/grinding'), api.get('/materials')]);
    setRows(a.data);
    setMaterials(m.data);
  }
  useEffect(() => { load().catch(setError); }, []);

  const total = toNumber(form.bagCount) * toNumber(form.bagWeightKg);
  const cost = form.costMode === 'PER_KG' ? total * toNumber(form.costPerKg) : toNumber(form.dailyCost);
  const scrap = materials.find(x => x.code === 'SCRAP-GRIND');
  const raw = materials.find(x => x.code === 'RAW-READY');
  const visibleRows = showVoided ? rows : rows.filter(x => !x.isVoided);

  function startEdit(row) {
    if (busy || row.isVoided) return;
    setEditing(row);
    setReason('');
    setForm({
      bagCount: String(row.bagCount), bagWeightKg: String(row.bagWeightKg),
      costMode: row.costMode, dailyCost: String(row.dailyCost),
      costPerKg: String(row.costPerKg), note: row.note || ''
    });
    setError(null);
    setOk('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function cancelEdit() {
    setEditing(null);
    setReason('');
    setForm(blank);
    setError(null);
  }
  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    setError(null); setOk('');
    const count = toNumber(form.bagCount), weight = toNumber(form.bagWeightKg);
    if (!Number.isInteger(count) || count <= 0 || !Number.isFinite(weight) || weight <= 0 || Number(weight.toFixed(3)) !== weight) {
      setError(new Error('تعداد گونی باید صحیح و وزن هر گونی مثبت و با حداکثر ۳ رقم اعشار باشد.')); return;
    }
    const payload = {
      ...form, bagCount: count, bagWeightKg: weight,
      dailyCost: toNumber(form.dailyCost), costPerKg: toNumber(form.costPerKg)
    };
    if (editing && (reason.trim().length < 6 || reason.trim().length > 500)) {
      setError(new Error('برای اصلاح سابقه، دلیل ۶ تا ۵۰۰ حرفی بنویسید.')); return;
    }
    if (editing && !window.confirm('آیا اصلاح این آسیاب و آثار آن روی موجودی مواد و دفتر مالی را تأیید می‌کنید؟')) return;
    if (!editing) {
      const duplicate = rows.find(row => !row.isVoided && row.bagCount === count &&
        Math.abs(row.bagWeightKg - weight) < 0.001 && row.costMode === form.costMode &&
        Math.abs(row.totalCost - cost) < 0.01 &&
        Date.now() - Date.parse(row.groundAt) >= 0 &&
        Date.now() - Date.parse(row.groundAt) < 10 * 60 * 1000);
      if (duplicate && !window.confirm('یک آسیاب با همین تعداد، وزن و هزینه در ۱۰ دقیقه اخیر ثبت شده است. آیا مطمئن هستید این آسیاب جدید و مستقل است؟')) return;
      if(duplicate)payload.duplicateOverride=true;
    }
    setBusy(true);
    try {
      if (editing) {
        await api.put(`/grinding/${editing.id}`, {
          ...payload, reason: reason.trim(),
          expectedTotalWeightKg: editing.totalWeightKg, expectedTotalCost: editing.totalCost
        });
        setOk('سابقه آسیاب، انتقال مواد و سند هزینه به‌صورت یکپارچه اصلاح و در تاریخچه ثبت شد.');
      } else {
        await api.post('/grinding', payload);
        setOk('آسیاب ثبت شد؛ وزن محاسبه‌شده از ضایعات کسر و به مواد اولیه آماده اضافه شد.');
      }
      setEditing(null); setReason(''); setForm(blank);
      await load();
    } catch (err) { setError(err); await load(); } finally { setBusy(false); }
  }
  async function voidRow(row) {
    if (busy || row.isVoided) return;
    const description = window.prompt(
      `علت ابطال آسیاب ${formatNumber(row.bagCount)} گونی، ${formatNumber(row.totalWeightKg)} کیلوگرم، ${formatToman(row.totalCost)} را وارد کنید.\nمثلاً: ثبت تکراری به اشتباه`,
      ''
    );
    if (description === null) return;
    const why = description.trim();
    if (why.length < 6 || why.length > 500) {
      setError(new Error('علت ابطال باید حداقل ۶ و حداکثر ۵۰۰ حرف باشد.'));
      return;
    }
    if (!window.confirm('ابطال این سابقه، انتقال اشتباه مواد و سند هزینه وابسته را از محاسبات حذف می‌کند. این کار در تاریخچه حسابرسی ثبت می‌شود. آیا مطمئن هستید؟')) return;
    setBusy(true); setError(null); setOk('');
    try {
      await api.delete(`/grinding/${row.id}`, {
        data: { reason: why, expectedTotalWeightKg: row.totalWeightKg, expectedTotalCost: row.totalCost }
      });
      if (editing?.id === row.id) cancelEdit();
      setOk('سابقه اشتباه ابطال و آثار موجودی مواد و دفتر مالی آن اصلاح شد؛ اطلاعات برای حسابرسی محفوظ است.');
      await load();
    } catch (err) { setError(err); } finally { setBusy(false); }
  }

  return <Page title="آسیاب">
    <ErrorBox error={error} />
    {ok && <div className="success">{ok}</div>}
    <div className="cards">
      <div className="card"><span>ضایعات قابل آسیاب</span><strong>{formatNumber(scrap?.stockKg || 0)} کیلوگرم</strong></div>
      <div className="card"><span>مواد اولیه آماده</span><strong>{formatNumber(raw?.stockKg || 0)} کیلوگرم</strong></div>
    </div>
    <form className="panel form-grid" onSubmit={submit}>
      <h3 className="wide">{editing ? `اصلاح سابقه آسیاب – ${formatJalaliDateTime(editing.groundAt)}` : 'ثبت آسیاب جدید'}</h3>
      {editing && <div className="wide warning">اصلاح این رکورد، وزن و هزینه ثبت‌شده در گزارش‌ها را نیز اصلاح می‌کند. تاریخ اصلی ثبت حفظ می‌شود.</div>}
      <label>تعداد گونی آسیاب‌شده
        <NumericInput required inputMode="numeric" value={form.bagCount} onChange={e => setForm({ ...form, bagCount: e.target.value })} disabled={busy} />
      </label>
      <label>وزن هر گونی (کیلوگرم)
        <NumericInput required inputMode="decimal" value={form.bagWeightKg} onChange={e => setForm({ ...form, bagWeightKg: e.target.value })} disabled={busy} />
      </label>
      <div className="estimate">وزن محاسبه‌شده: {formatNumber(total)} کیلوگرم</div>
      <label>روش محاسبه هزینه
        <select value={form.costMode} onChange={e => setForm({ ...form, costMode: e.target.value })} disabled={busy}>
          <option value="DAILY">هزینه روزانه آسیاب</option><option value="PER_KG">هزینه به ازای هر کیلوگرم</option>
        </select>
      </label>
      {form.costMode === 'DAILY'
        ? <label>هزینه روزانه (تومان)<NumericInput required inputMode="numeric" value={form.dailyCost} onChange={e => setForm({ ...form, dailyCost: e.target.value })} disabled={busy} /></label>
        : <label>هزینه هر کیلوگرم (تومان)<NumericInput required inputMode="decimal" value={form.costPerKg} onChange={e => setForm({ ...form, costPerKg: e.target.value })} disabled={busy} /></label>}
      <div className="estimate">هزینه کل آسیاب: {formatToman(cost)}</div>
      <label className="wide">توضیحات
        <textarea value={form.note} onChange={e => setForm({ ...form, note: e.target.value })} disabled={busy} />
      </label>
      {editing && <label className="wide">دلیل اصلاح (الزامی)
        <textarea required minLength={6} maxLength={500} value={reason} onChange={e => setReason(e.target.value)} disabled={busy} placeholder="مثلاً: وزن هر گونی اشتباه وارد شده بود" />
      </label>}
      <div className="wide hint">ثبت آسیاب حتی در صورت مغایرت موقت موجودی ضایعات مجاز است؛ موجودی منفی به‌عنوان هشدار حسابداری نمایش داده می‌شود تا بعداً با شمارش واقعی اصلاح شود.</div>
      <div className="wide toolbar">
        <button disabled={busy}>{busy ? 'در حال پردازش…' : editing ? 'ذخیره اصلاحات آسیاب' : 'ثبت آسیاب'}</button>
        {editing && <button type="button" className="ghost" disabled={busy} onClick={cancelEdit}>انصراف از ویرایش</button>}
      </div>
    </form>
    <div className="panel">
      <div className="toolbar" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
        <h3 style={{ margin: 0 }}>سوابق آسیاب</h3>
        <label style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
          <input type="checkbox" style={{ width: 16, height: 16 }} checked={showVoided} onChange={e => setShowVoided(e.target.checked)} />
          نمایش سوابق ابطال‌شده
        </label>
      </div>
      {visibleRows.length === 0 ? <Empty /> : <div className="report-table" dir="rtl">
        <table><thead><tr>
          <th>گونی</th><th>وزن هر گونی</th><th>وزن کل</th><th>روش هزینه</th>
          <th>هزینه کل</th><th>تاریخ</th><th>شناسه</th><th>وضعیت</th><th>عملیات مدیر</th>
        </tr></thead><tbody>{visibleRows.map(row => <tr key={row.id} className={row.isVoided ? 'muted' : ''}>
          <td>{formatNumber(row.bagCount)}</td>
          <td>{formatNumber(row.bagWeightKg)} کیلوگرم</td>
          <td>{formatNumber(row.totalWeightKg)} کیلوگرم</td>
          <td>{row.costMode === 'PER_KG' ? 'کیلویی' : 'روزانه'}</td>
          <td>{formatToman(row.totalCost)}</td>
          <td>{formatJalaliDateTime(row.groundAt)}</td>
          <td title={row.id}><code>{row.id.slice(0, 8)}</code></td>
          <td>{row.isVoided ? <span title={row.voidReason || ''}>ابطال‌شده</span> : 'فعال'}</td>
          <td>{row.isVoided ? '—' : <div className="toolbar" style={{ flexWrap: 'nowrap' }}>
            <button type="button" className="ghost small" disabled={busy} onClick={() => startEdit(row)}>ویرایش</button>
            <button type="button" className="danger small" disabled={busy} onClick={() => voidRow(row)}>ابطال</button>
          </div>}</td>
        </tr>)}</tbody></table>
      </div>}
    </div>
  </Page>;
}

import { useCallback, useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { businessAPI } from '../../services/api';
import Button from '../../components/ui/Button';

const inputClass = 'h-11 px-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-800 text-sm text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all';
const cardClass = 'bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-100 dark:border-zinc-800 p-5';
const fmtRs = (paise) => `₹${((paise || 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');

/**
 * Phase 5 salon customer directory (owner): search phone/name, sort,
 * pagination, profile detail with visit + bill history, notes/preferences,
 * manual create, merge duplicate, link registered user by phone.
 */
export default function CustomersPage() {
  const [customers, setCustomers] = useState([]);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('recent');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null); // {customer, visits, bills, appointments}
  const [detailLoading, setDetailLoading] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({ name: '', phone: '' });
  const [edit, setEdit] = useState({ notes: '', preferences: '', tags: '' });
  const [mergeSourceId, setMergeSourceId] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await businessAPI.getCustomers({ search, sort, page, limit: 20 });
      setCustomers(res.data.customers || []);
      setTotalPages(res.data.totalPages || 1);
      setTotal(res.data.total || 0);
      setError('');
    } catch (e) {
      setError(e.response?.data?.message || 'Could not load customers');
    } finally { setLoading(false); }
  }, [search, sort, page]);

  useEffect(() => {
    const t = setTimeout(load, search ? 300 : 0);
    return () => clearTimeout(t);
  }, [load, search]);

  const openDetail = async (id) => {
    setDetailLoading(true);
    try {
      const res = await businessAPI.getCustomer(id);
      setSelected(res.data);
      setEdit({
        notes: res.data.customer.notes || '',
        preferences: res.data.customer.preferences || '',
        tags: (res.data.customer.tags || []).join(', '),
      });
      setMergeSourceId('');
    } catch (e) {
      setError(e.response?.data?.message || 'Could not load customer');
    } finally { setDetailLoading(false); }
  };

  const create = async () => {
    try {
      const res = await businessAPI.createCustomer(form);
      setShowCreate(false);
      setForm({ name: '', phone: '' });
      await load();
      openDetail(res.data.customer._id);
    } catch (e) {
      if (e.response?.status === 409 && e.response.data.customer) {
        setError('Customer already exists with this phone — opening their profile.');
        setShowCreate(false);
        openDetail(e.response.data.customer._id);
      } else setError(e.response?.data?.message || 'Could not create customer');
    }
  };

  const saveEdit = async () => {
    if (!selected) return;
    try {
      await businessAPI.updateCustomer(selected.customer._id, {
        notes: edit.notes,
        preferences: edit.preferences,
        tags: edit.tags.split(',').map((t) => t.trim()).filter(Boolean),
      });
      await openDetail(selected.customer._id);
      load();
    } catch (e) { setError(e.response?.data?.message || 'Could not save'); }
  };

  const merge = async () => {
    if (!selected || !mergeSourceId) return;
    if (!window.confirm('Merge the selected duplicate into this customer? Their visits and bills will move here.')) return;
    try {
      await businessAPI.mergeCustomer(selected.customer._id, mergeSourceId);
      await openDetail(selected.customer._id);
      load();
    } catch (e) { setError(e.response?.data?.message || 'Merge failed'); }
  };

  const linkUser = async () => {
    if (!selected) return;
    try {
      const res = await businessAPI.linkCustomerUser(selected.customer._id);
      setError(res.data.linked ? '' : 'No registered account found with this phone yet.');
      await openDetail(selected.customer._id);
    } catch (e) { setError(e.response?.data?.message || 'Link failed'); }
  };

  const c = selected?.customer;

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-xl font-bold text-zinc-900 dark:text-zinc-100 tracking-tight">Customers</h1>
        <Button onClick={() => setShowCreate(!showCreate)}>Add Customer</Button>
      </div>

      {error && <p className="text-sm font-medium text-red-500 mb-4">{error}</p>}

      {showCreate && (
        <div className={`${cardClass} mb-5 flex flex-wrap gap-3 items-center`}>
          <input className={inputClass} placeholder="Customer name" value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <input className={inputClass} placeholder="Phone (10-digit)" value={form.phone}
            onChange={(e) => setForm({ ...form, phone: e.target.value })} />
          <Button onClick={create} disabled={!form.name.trim()}>Create</Button>
        </div>
      )}

      <div className="flex flex-wrap gap-3 mb-5">
        <input className={`${inputClass} flex-1 min-w-[200px]`} placeholder="Search name or phone…"
          value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        <select className={inputClass} value={sort} onChange={(e) => { setSort(e.target.value); setPage(1); }}>
          <option value="recent">Recent visit</option>
          <option value="spend">Total spend</option>
          <option value="visits">Visit count</option>
          <option value="name">Name</option>
        </select>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
        <div className={cardClass}>
          <p className="text-sm text-zinc-500 mb-3">{total} customers</p>
          {loading ? (
            <div className="flex justify-center py-10"><div className="w-6 h-6 border-2 border-primary/20 border-t-primary rounded-full animate-spin" /></div>
          ) : customers.length === 0 ? (
            <p className="text-sm text-zinc-500 text-center py-10">No customers found. Walk-ins with a phone number appear here automatically.</p>
          ) : (
            <div className="space-y-1">
              {customers.map((cu) => (
                <button key={cu._id} onClick={() => openDetail(cu._id)}
                  className={`w-full flex items-center gap-3 p-3 rounded-xl text-left transition-colors ${c?._id === cu._id ? 'bg-primary/10' : 'hover:bg-zinc-50 dark:hover:bg-zinc-800/30'}`}>
                  <div className="w-9 h-9 rounded-full bg-primary/10 flex items-center justify-center text-primary text-xs font-bold flex-shrink-0">
                    {cu.name?.charAt(0)?.toUpperCase() || 'C'}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-zinc-800 dark:text-zinc-200 truncate">
                      {cu.name} {cu.user && <span className="text-[10px] font-bold text-primary">APP USER</span>}
                    </p>
                    <p className="text-xs text-zinc-400">{cu.phone || 'No phone'} · {cu.visitCount || 0} visits · last {fmtDate(cu.lastVisitAt)}</p>
                  </div>
                  <p className="text-sm font-bold text-zinc-800 dark:text-zinc-200">{fmtRs(cu.totalSpendPaise)}</p>
                </button>
              ))}
            </div>
          )}
          {totalPages > 1 && (
            <div className="flex items-center justify-between mt-4">
              <Button variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
              <span className="text-xs text-zinc-400">Page {page} of {totalPages}</span>
              <Button variant="outline" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>Next</Button>
            </div>
          )}
        </div>

        <div className={cardClass}>
          {detailLoading ? (
            <div className="flex justify-center py-10"><div className="w-6 h-6 border-2 border-primary/20 border-t-primary rounded-full animate-spin" /></div>
          ) : !c ? (
            <p className="text-sm text-zinc-500 text-center py-10">Select a customer to see visit and bill history.</p>
          ) : (
            <div className="space-y-5">
              <div>
                <h2 className="text-lg font-bold text-zinc-900 dark:text-zinc-100">{c.name}</h2>
                <p className="text-sm text-zinc-500">{c.phone || 'No phone'} {c.user ? '· linked app account' : ''}</p>
                <div className="grid grid-cols-4 gap-2 mt-4 text-center">
                  {[['Visits', c.visitCount || 0], ['Spend', fmtRs(c.totalSpendPaise)], ['No-shows', c.noShowCount || 0], ['Last visit', fmtDate(c.lastVisitAt)]].map(([label, value]) => (
                    <div key={label} className="bg-zinc-50 dark:bg-zinc-800/50 rounded-xl py-3 px-1">
                      <p className="text-sm font-bold text-zinc-800 dark:text-zinc-200 truncate">{value}</p>
                      <p className="text-[10px] text-zinc-400">{label}</p>
                    </div>
                  ))}
                </div>
                {!c.user && c.phone && (
                  <button onClick={linkUser} className="text-xs font-semibold text-primary mt-3">Link registered account by phone</button>
                )}
              </div>

              <div className="space-y-2">
                <label className="text-xs font-bold text-zinc-500">PREFERENCES</label>
                <input className={`${inputClass} w-full`} value={edit.preferences}
                  onChange={(e) => setEdit({ ...edit, preferences: e.target.value })}
                  placeholder="e.g. Skin fade, no. 2 on sides" />
                <label className="text-xs font-bold text-zinc-500">NOTES</label>
                <textarea className={`${inputClass} w-full h-20 py-3`} value={edit.notes}
                  onChange={(e) => setEdit({ ...edit, notes: e.target.value })} placeholder="Notes" />
                <label className="text-xs font-bold text-zinc-500">TAGS (comma separated)</label>
                <input className={`${inputClass} w-full`} value={edit.tags}
                  onChange={(e) => setEdit({ ...edit, tags: e.target.value })} placeholder="regular, vip" />
                <Button onClick={saveEdit}>Save</Button>
              </div>

              <div>
                <h3 className="text-sm font-bold text-zinc-800 dark:text-zinc-200 mb-2">Merge duplicate</h3>
                <div className="flex gap-2">
                  <select className={`${inputClass} flex-1`} value={mergeSourceId} onChange={(e) => setMergeSourceId(e.target.value)}>
                    <option value="">Select duplicate profile…</option>
                    {customers.filter((cu) => cu._id !== c._id).map((cu) => (
                      <option key={cu._id} value={cu._id}>{cu.name} · {cu.phone || 'no phone'}</option>
                    ))}
                  </select>
                  <Button variant="outline" onClick={merge} disabled={!mergeSourceId}>Merge</Button>
                </div>
              </div>

              <div>
                <h3 className="text-sm font-bold text-zinc-800 dark:text-zinc-200 mb-2">Visit history</h3>
                {selected.visits?.length ? selected.visits.map((v) => (
                  <div key={v._id} className="flex justify-between py-2 border-b border-zinc-50 dark:border-zinc-800/50 text-sm">
                    <span className="text-zinc-700 dark:text-zinc-300">{v.serviceName || 'Visit'}{v.staffName ? ` · ${v.staffName}` : ''}</span>
                    <span className="text-zinc-400">{fmtDate(v.completedAt || v.queueDate)} · {v.status}</span>
                  </div>
                )) : <p className="text-sm text-zinc-400">No visits yet.</p>}
              </div>

              <div>
                <h3 className="text-sm font-bold text-zinc-800 dark:text-zinc-200 mb-2">Bills</h3>
                {selected.bills?.length ? selected.bills.map((b) => (
                  <div key={b._id} className="flex justify-between py-2 border-b border-zinc-50 dark:border-zinc-800/50 text-sm">
                    <span className="text-zinc-700 dark:text-zinc-300">{b.invoiceNo} · {fmtDate(b.createdAt)}</span>
                    <span className="text-zinc-500">
                      {fmtRs(b.totalPaise)} · {b.status}
                      {b.balanceDuePaise > 0 ? ` · due ${fmtRs(b.balanceDuePaise)}` : ''}
                    </span>
                  </div>
                )) : <p className="text-sm text-zinc-400">No bills yet.</p>}
              </div>
            </div>
          )}
        </div>
      </div>
    </motion.div>
  );
}

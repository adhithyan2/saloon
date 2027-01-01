import { useCallback, useEffect, useState } from 'react';
import { businessAPI } from '../../services/api';
import Button from '../../components/ui/Button';

const inputClass = 'h-11 px-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-800 text-sm text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary';
const cardClass = 'bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-100 dark:border-zinc-800 p-5';
const fmtRs = (paise) => `₹${((paise || 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const emptyForm = {
  name: '', sku: '', unit: 'piece', purchasePrice: '', salePrice: '',
  reorderLevel: '', openingStock: '',
};

/**
 * Phase 6 inventory (owner): products CRUD, purchase/consumption/adjustment
 * stock movements with ledger history, low-stock badges. Retail sale via
 * bill decrements stock automatically (server-side).
 */
export default function InventoryPage() {
  const [products, setProducts] = useState([]);
  const [search, setSearch] = useState('');
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState(null);
  const [stockForm, setStockForm] = useState({ productId: '', type: 'purchase', qty: '', note: '' });
  const [history, setHistory] = useState(null); // {product, movements}
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await businessAPI.getProducts(search ? { search } : {});
      setProducts(res.data.products || []);
      setError('');
    } catch (e) {
      setError(e.response?.data?.message || 'Could not load products');
    } finally { setLoading(false); }
  }, [search]);

  useEffect(() => {
    const t = setTimeout(load, search ? 300 : 0);
    return () => clearTimeout(t);
  }, [load, search]);

  const saveProduct = async () => {
    try {
      const payload = {
        name: form.name, sku: form.sku, unit: form.unit,
        purchasePrice: form.purchasePrice === '' ? undefined : Number(form.purchasePrice),
        salePrice: form.salePrice === '' ? undefined : Number(form.salePrice),
        reorderLevel: form.reorderLevel === '' ? undefined : Number(form.reorderLevel),
      };
      if (editingId) await businessAPI.updateProduct(editingId, payload);
      else await businessAPI.createProduct({
        ...payload,
        openingStock: form.openingStock === '' ? 0 : Number(form.openingStock),
      });
      setForm(emptyForm);
      setEditingId(null);
      await load();
    } catch (e) { setError(e.response?.data?.message || 'Could not save product'); }
  };

  const saveStock = async () => {
    if (!stockForm.productId) { setError('Choose a product first'); return; }
    try {
      await businessAPI.recordStockMovement(stockForm.productId, {
        type: stockForm.type, qty: Number(stockForm.qty), note: stockForm.note,
      });
      setStockForm({ productId: '', type: 'purchase', qty: '', note: '' });
      await load();
      if (history?.product?._id === stockForm.productId) openHistory(stockForm.productId);
    } catch (e) { setError(e.response?.data?.message || 'Could not record stock movement'); }
  };

  const openHistory = async (id) => {
    try {
      const res = await businessAPI.getProductMovements(id);
      setHistory(res.data);
    } catch (e) { setError(e.response?.data?.message || 'Could not load stock history'); }
  };

  const lowStock = products.filter((p) => p.lowStock);

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <h1 className="text-xl font-bold text-zinc-900 dark:text-zinc-100">Inventory</h1>
        <input className={inputClass} placeholder="Search name or SKU" value={search}
          onChange={(e) => setSearch(e.target.value)} />
      </div>

      {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}

      {lowStock.length > 0 && (
        <div className="rounded-2xl border border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/10 p-4">
          <p className="text-sm font-bold text-amber-800 dark:text-amber-300">
            Low stock ({lowStock.length})
          </p>
          <p className="text-sm text-amber-700 dark:text-amber-400 mt-1">
            {lowStock.map((p) => `${p.name}: ${p.stockQty} ${p.unit} left`).join(' · ')}
          </p>
        </div>
      )}

      <div className={cardClass}>
        <h2 className="text-sm font-bold mb-3 text-zinc-900 dark:text-zinc-100">
          {editingId ? 'Edit product' : 'Add product'}
        </h2>
        <div className="flex gap-2 flex-wrap">
          <input className={inputClass} placeholder="Name" value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <input className={inputClass} placeholder="SKU (optional)" value={form.sku}
            onChange={(e) => setForm({ ...form, sku: e.target.value })} />
          <input className={`${inputClass} w-28`} placeholder="Unit" value={form.unit}
            onChange={(e) => setForm({ ...form, unit: e.target.value })} />
          <input className={`${inputClass} w-36`} placeholder="Purchase ₹" type="number" min="0" value={form.purchasePrice}
            onChange={(e) => setForm({ ...form, purchasePrice: e.target.value })} />
          <input className={`${inputClass} w-32`} placeholder="Sale ₹" type="number" min="0" value={form.salePrice}
            onChange={(e) => setForm({ ...form, salePrice: e.target.value })} />
          <input className={`${inputClass} w-36`} placeholder="Reorder at" type="number" min="0" value={form.reorderLevel}
            onChange={(e) => setForm({ ...form, reorderLevel: e.target.value })} />
          {!editingId && (
            <input className={`${inputClass} w-36`} placeholder="Opening stock" type="number" min="0" value={form.openingStock}
              onChange={(e) => setForm({ ...form, openingStock: e.target.value })} />
          )}
          <Button onClick={saveProduct}>{editingId ? 'Save' : 'Add'}</Button>
          {editingId && (
            <Button onClick={() => { setEditingId(null); setForm(emptyForm); }}>Cancel</Button>
          )}
        </div>
      </div>

      <div className={cardClass}>
        <h2 className="text-sm font-bold mb-3 text-zinc-900 dark:text-zinc-100">Record stock movement</h2>
        <div className="flex gap-2 flex-wrap">
          <select className={inputClass} value={stockForm.productId}
            onChange={(e) => setStockForm({ ...stockForm, productId: e.target.value })}>
            <option value="">Choose product</option>
            {products.filter((p) => p.isActive !== false).map((p) => (
              <option key={p._id} value={p._id}>{p.name} ({p.stockQty} {p.unit})</option>
            ))}
          </select>
          <select className={inputClass} value={stockForm.type}
            onChange={(e) => setStockForm({ ...stockForm, type: e.target.value })}>
            <option value="purchase">Purchase (stock in)</option>
            <option value="consumption">Consumption (used in salon)</option>
            <option value="adjustment">Adjustment (stock in)</option>
          </select>
          <input className={`${inputClass} w-28`} placeholder="Qty" type="number" min="1" value={stockForm.qty}
            onChange={(e) => setStockForm({ ...stockForm, qty: e.target.value })} />
          <input className={`${inputClass} flex-1 min-w-[140px]`} placeholder="Note" value={stockForm.note}
            onChange={(e) => setStockForm({ ...stockForm, note: e.target.value })} />
          <Button onClick={saveStock}>Record</Button>
        </div>
      </div>

      <div className={cardClass}>
        <h2 className="text-sm font-bold mb-3 text-zinc-900 dark:text-zinc-100">Products</h2>
        {loading && <p className="text-sm text-zinc-500">Loading…</p>}
        {!loading && products.length === 0 && (
          <p className="text-sm text-zinc-500">No products yet. Add hair gel, shampoo, blades…</p>
        )}
        {products.map((p) => (
          <div key={p._id} className="flex justify-between items-center py-2.5 text-sm border-b border-zinc-50 dark:border-zinc-800 last:border-0 flex-wrap gap-2">
            <span className="text-zinc-700 dark:text-zinc-300">
              <span className="font-semibold text-zinc-900 dark:text-zinc-100">{p.name}</span>
              {p.sku && <span className="text-zinc-400"> · {p.sku}</span>}
              {p.isActive === false && <span className="text-zinc-400"> · inactive</span>}
              {p.lowStock && (
                <span className="ml-2 px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-300 text-[11px] font-bold">
                  Low stock
                </span>
              )}
              <span className="block text-xs text-zinc-400 mt-0.5">
                Sale {fmtRs(p.salePricePaise)} · Purchase {fmtRs(p.purchasePricePaise)}
                {p.reorderLevel > 0 ? ` · reorder at ${p.reorderLevel}` : ''}
              </span>
            </span>
            <span className="flex items-center gap-3">
              <span className="font-bold text-zinc-900 dark:text-zinc-100">{p.stockQty} {p.unit}</span>
              <button className="text-primary text-xs font-semibold" onClick={() => openHistory(p._id)}>History</button>
              <button className="text-primary text-xs font-semibold" onClick={() => {
                setEditingId(p._id);
                setForm({
                  name: p.name, sku: p.sku || '', unit: p.unit || 'piece',
                  purchasePrice: (p.purchasePricePaise || 0) / 100,
                  salePrice: (p.salePricePaise || 0) / 100,
                  reorderLevel: p.reorderLevel || '', openingStock: '',
                });
              }}>Edit</button>
              {p.isActive !== false && (
                <button className="text-red-500 text-xs font-semibold" onClick={async () => {
                  await businessAPI.deleteProduct(p._id); load();
                }}>Deactivate</button>
              )}
            </span>
          </div>
        ))}
      </div>

      {history && (
        <div className={cardClass}>
          <div className="flex justify-between mb-3">
            <h2 className="text-sm font-bold text-zinc-900 dark:text-zinc-100">
              {history.product.name} — stock history
            </h2>
            <button className="text-zinc-400 text-xs font-semibold" onClick={() => setHistory(null)}>Close</button>
          </div>
          {history.movements.length === 0 && <p className="text-sm text-zinc-500">No movements yet.</p>}
          {history.movements.map((m) => (
            <div key={m._id} className="flex justify-between py-1.5 text-sm">
              <span className="capitalize text-zinc-500">
                {m.type}
                <span className="normal-case text-zinc-400">
                  {' '}· {new Date(m.createdAt).toLocaleDateString('en-IN')}{m.note ? ` · ${m.note}` : ''}
                </span>
              </span>
              <span className={`font-semibold ${m.qtyDelta > 0 ? 'text-emerald-600' : 'text-red-500'}`}>
                {m.qtyDelta > 0 ? '+' : ''}{m.qtyDelta}
                <span className="text-zinc-400 font-normal"> → {m.stockAfter}</span>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

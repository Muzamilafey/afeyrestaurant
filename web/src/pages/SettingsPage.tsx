import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CloudOff, Croissant, CupSoda, ExternalLink, Globe, Plus, RefreshCw, Sandwich, Unplug, Upload, Utensils } from 'lucide-react';
import { api, ApiError, get, patch, post, put } from '@/lib/api';
import { dateTime, fromCents, money, titleCase, toCents } from '@/lib/format';
import { Button, Card, cx, DataTable, Field, Input, Modal, PageHeader, Pill, Select, StatusPill, Tabs, Textarea, Toggle } from '@/components/ui';
import { useFeedback } from '@/components/feedback';
import { useAuth } from '@/auth/AuthContext';
import { makeAppIcons } from '@/lib/appIcons';
import { AccountMenu } from '@/layout/AccountMenu';
import { QrOrderingSettings } from '@/components/QrOrderingSettings';

type TabId = 'live' | 'business' | 'branches' | 'users' | 'roles' | 'menu' | 'taxes' | 'tables' | 'audit' | 'account';

export default function SettingsPage() {
  const { can } = useAuth();
  const [tab, setTab] = useState<TabId>(can('menu.manage') ? 'menu' : can('settings.manage') ? 'business' : 'account');
  return (
    <div>
      <PageHeader title="Settings" />
      <Tabs<TabId> tabs={[
        { id: 'menu', label: 'Menu & products', hidden: !can('menu.manage') },
        { id: 'business', label: 'Business', hidden: !can('settings.manage') },
        { id: 'branches', label: 'Branches', hidden: !can('branches.manage') },
        { id: 'users', label: 'Users', hidden: !can('users.manage') },
        { id: 'roles', label: 'Roles', hidden: !can('roles.manage') },
        { id: 'taxes', label: 'Taxes', hidden: !can('settings.manage') },
        { id: 'live', label: 'Live server', hidden: !can('settings.manage') },
        { id: 'tables', label: 'Tables', hidden: !can('tables.manage') },
        { id: 'audit', label: 'Audit log', hidden: !can('audit.view') },
        { id: 'account', label: 'My account' },
      ]} value={tab} onChange={setTab} />
      {tab === 'menu' && <Menu />}
      {tab === 'business' && <Business />}
      {tab === 'branches' && <Branches />}
      {tab === 'users' && <Users />}
      {tab === 'roles' && <Roles />}
      {tab === 'taxes' && <Taxes />}
      {tab === 'live' && <LiveServer />}
      {tab === 'tables' && <div className="space-y-4"><TablesAdmin /><QrOrderingSettings /></div>}
      {tab === 'audit' && <Audit />}
      {tab === 'account' && <Account />}
    </div>
  );
}

interface Product { _id: string; name: string; categoryId: string; categoryIds?: string[]; price: number; sku?: string; barcode?: string; plu?: string; status: string; imageUrl?: string; description?: string; dietary: string[]; allergens: string[]; ageRestricted: boolean; modifierGroupIds: string[]; taxRateIds: string[]; happyHourPrice?: number | null; station: string; variants: Array<{ name: string; price: number }>; branchPrices: Array<{ branchId: string; price: number }>; combo?: { isCombo: boolean; items: Array<{ productId: string; qty: number }> }; etims?: { itemClsCd?: string; taxTyCd?: string } }
interface Cat { _id: string; name: string; icon: string; kind: string; station: string; sortOrder: number }
const PRODUCT_QUICK_CATEGORIES = [
  { name: 'Breakfast', iconName: 'croissant', Icon: Croissant, kind: 'food', station: 'kitchen', tone: 'bg-amber-50 text-amber-700' },
  { name: 'Lunch', iconName: 'utensils', Icon: Utensils, kind: 'food', station: 'kitchen', tone: 'bg-orange-50 text-orange-700' },
  { name: 'Drinks', iconName: 'cup-soda', Icon: CupSoda, kind: 'soft_drink', station: 'bar', tone: 'bg-sky-50 text-sky-700' },
  { name: 'Snacks', iconName: 'sandwich', Icon: Sandwich, kind: 'food', station: 'kitchen', tone: 'bg-violet-50 text-violet-700' },
] as const;

function Menu() {
  const { handleError, toast , prompt } = useFeedback();
  const qc = useQueryClient();
  const products = useQuery<Product[]>({ queryKey: ['products'], queryFn: () => get('/menu/products') });
  const cats = useQuery<Cat[]>({ queryKey: ['categories'], queryFn: () => get('/menu/categories') });
  const groups = useQuery<Array<{ _id: string; name: string; minSelect: number; maxSelect: number; options: Array<{ _id?: string; name: string; priceDelta: number }> }>>({ queryKey: ['modifier-groups'], queryFn: () => get('/menu/modifier-groups') });
  const taxes = useQuery<Array<{ _id: string; name: string; active: boolean }>>({ queryKey: ['taxes'], queryFn: () => get('/admin/taxes') });
  const [edit, setEdit] = useState<Partial<Product> | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [creatingQuickCategory, setCreatingQuickCategory] = useState<string | null>(null);
  const [cat, setCat] = useState<Partial<Cat> | null>(null);
  const [grp, setGrp] = useState<null | { _id?: string; name: string; minSelect: number; maxSelect: number; options: Array<{ _id?: string; name: string; priceDelta: number }> }>(null);
  const cname = (id: string) => cats.data?.find((c) => c._id === id)?.name ?? '—';
  const assignedIds = (product: Partial<Product>) => product.categoryIds?.length ? product.categoryIds : (product.categoryId ? [product.categoryId] : []);
  const setPrimaryCategory = (id: string) => setEdit((current) => current ? { ...current, categoryId: id, categoryIds: [...new Set([...assignedIds(current), id])] } : current);
  const toggleAssignedCategory = (id: string, checked: boolean) => setEdit((current) => {
    if (!current) return current;
    const currentIds = assignedIds(current);
    const nextIds = checked ? [...new Set([...currentIds, id])] : currentIds.filter((categoryId) => categoryId !== id);
    if (!nextIds.length) return current;
    return { ...current, categoryIds: nextIds, categoryId: nextIds.includes(current.categoryId ?? '') ? current.categoryId : nextIds[0] };
  });
  const invalidate = () => { qc.invalidateQueries({ queryKey: ['products'] }); qc.invalidateQueries({ queryKey: ['catalog'] }); qc.invalidateQueries({ queryKey: ['categories'] }); qc.invalidateQueries({ queryKey: ['modifier-groups'] }); };

  async function chooseQuickCategory(choice: typeof PRODUCT_QUICK_CATEGORIES[number]) {
    if (!edit || !cats.data || creatingQuickCategory) return;
    const existing = cats.data.find((c) => c.name.trim().toLowerCase() === choice.name.toLowerCase());
    if (existing) {
      setEdit((current) => current ? { ...current, categoryId: existing._id, categoryIds: [...new Set([...assignedIds(current), existing._id])], station: 'inherit' } : current);
      return;
    }
    setCreatingQuickCategory(choice.name);
    try {
      const created = await post<Cat>('/menu/categories', { name: choice.name, icon: choice.iconName, kind: choice.kind, station: choice.station, sortOrder: cats.data.length });
      qc.setQueryData<Cat[]>(['categories'], (current) => [...(current ?? []), created]);
      qc.invalidateQueries({ queryKey: ['catalog'] });
      setEdit((current) => current ? { ...current, categoryId: created._id, categoryIds: [...new Set([...assignedIds(current), created._id])], station: 'inherit' } : current);
      toast(`${choice.name} category added`);
    } catch (e) {
      handleError(e);
    } finally {
      setCreatingQuickCategory(null);
    }
  }

  async function saveProduct() {
    if (!edit) return;
    const body = { categoryId: edit.categoryId, categoryIds: assignedIds(edit), name: edit.name, description: edit.description || undefined, imageUrl: edit.imageUrl, sku: edit.sku || undefined, barcode: edit.barcode || undefined, plu: edit.plu || undefined, price: edit.price, happyHourPrice: edit.happyHourPrice ?? null, status: edit.status, dietary: edit.dietary, allergens: edit.allergens, ageRestricted: edit.ageRestricted, modifierGroupIds: edit.modifierGroupIds, taxRateIds: edit.taxRateIds, station: edit.station, variants: edit.variants, combo: edit.combo?.isCombo ? { isCombo: true, items: (edit.combo.items ?? []).filter((c) => c.productId && c.qty > 0) } : { isCombo: false, items: [] }, etims: { itemClsCd: edit.etims?.itemClsCd?.trim() ?? '', taxTyCd: edit.etims?.taxTyCd ?? '' } };
    try {
      if (edit._id) {
        let reason: string | undefined;
        if (products.data?.find((p) => p._id === edit._id)?.price !== edit.price) {
          const r = await prompt({ title: 'Price change', label: 'Reason for the price change', placeholder: 'e.g. Supplier price increase', hint: 'Kept in the audit log.', confirmLabel: 'Save product', minLength: 3 });
          if (r === null) return;
          reason = r;
        }
        await patch(`/menu/products/${edit._id}`, { ...body, priceChangeReason: reason });
      } else await post('/menu/products', body);
      invalidate();
      setEdit(null);
      toast('Product saved');
    } catch (e) {
      handleError(e);
    }
  }
  async function upload(file: File) {
    if (file.size > 5 * 1024 * 1024) return toast('Choose an image smaller than 5 MB', 'error');
    const fd = new FormData();
    fd.append('file', file);
    setUploadingImage(true);
    try {
      const r = await api<{ url: string }>('/menu/uploads/image', { method: 'POST', body: fd });
      setEdit((e) => ({ ...e, imageUrl: r.url }));
    } catch (e) {
      handleError(e);
    } finally {
      setUploadingImage(false);
    }
  }
  const DIET = ['vegetarian', 'vegan', 'halal', 'gluten_free', 'spicy', 'dairy_free', 'contains_nuts'];
  return (
    <div className="space-y-4">
      <Card title="Products" actions={<Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setEdit({ status: 'available', dietary: [], allergens: [], modifierGroupIds: [], taxRateIds: taxes.data?.filter((t) => t.active).map((t) => t._id) ?? [], station: 'inherit', variants: [], price: 0, categoryId: cats.data?.[0]?._id, categoryIds: cats.data?.[0]?._id ? [cats.data[0]._id] : [] })}>Product</Button>}>
        <DataTable rows={products.data} loading={products.isLoading} rowKey={(r) => r._id} onRowClick={(r) => setEdit({ ...r, categoryIds: assignedIds(r) })} columns={[
          { key: 'n', header: 'Product', render: (r) => <div><p className="font-semibold">{r.name}</p><p className="text-xs text-ink-soft">{r.sku} {r.plu && `· PLU ${r.plu}`} {r.barcode && `· ${r.barcode}`}</p></div> },
          { key: 'c', header: 'Categories', render: (r) => assignedIds(r).map(cname).join(', ') }, { key: 'p', header: 'Price', render: (r) => money(r.price) },
          { key: 'd', header: 'Labels', render: (r) => <div className="flex flex-wrap gap-1">{r.ageRestricted && <Pill color="dark">18+</Pill>}{r.dietary.map((d) => <Pill key={d}>{d}</Pill>)}</div> },
          { key: 's', header: 'Status', render: (r) => <StatusPill status={r.status === 'sold_out' ? 'out' : r.status === 'available' ? 'available' : r.status} /> },
        ]} />
      </Card>
      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Categories" actions={<Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setCat({ kind: 'food', station: 'kitchen', icon: 'utensils' })}>Category</Button>}>
          <DataTable rows={cats.data} loading={cats.isLoading} rowKey={(r) => r._id} onRowClick={(r) => setCat(r)} columns={[{ key: 'n', header: 'Name', render: (r) => r.name }, { key: 'k', header: 'Kind', render: (r) => titleCase(r.kind) }, { key: 's', header: 'Routes to', render: (r) => <Pill>{r.station}</Pill> }]} />
        </Card>
        <Card title="Modifier groups" actions={<Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setGrp({ name: '', minSelect: 0, maxSelect: 1, options: [{ name: '', priceDelta: 0 }] })}>Group</Button>}>
          <DataTable rows={groups.data} loading={groups.isLoading} rowKey={(r) => r._id} onRowClick={(r) => setGrp(r)} columns={[{ key: 'n', header: 'Group', render: (r) => r.name }, { key: 'r', header: 'Rule', render: (r) => `${r.minSelect}–${r.maxSelect}` }, { key: 'o', header: 'Options', render: (r) => <span className="text-xs">{r.options.map((o) => o.name).join(', ')}</span> }]} />
        </Card>
      </div>

      {edit && (
        <Modal open onClose={() => !uploadingImage && setEdit(null)} title={edit._id ? `Edit ${edit.name}` : 'New product'} size="xl" footer={<Button disabled={uploadingImage} onClick={saveProduct}>{uploadingImage ? 'Uploading image…' : 'Save'}</Button>}>
          <div className="grid gap-3 md:grid-cols-3">
            <Field label="Name" className="md:col-span-2"><Input value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
            <Field label="Primary category" hint="Controls prep station routing. Category promotions use all assigned categories."><Select value={edit.categoryId ?? ''} onChange={(e) => setPrimaryCategory(e.target.value)}>{cats.data?.map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}</Select></Field>
            <div className="md:col-span-3">
              <p className="label">Assigned categories</p>
              <p className="mb-2 text-xs text-ink-soft">Choose every menu category where this product should appear (up to 20). The primary category controls preparation routing; assigned categories also apply to category promotions.</p>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {cats.data?.map((c) => {
                  const selected = assignedIds(edit).includes(c._id);
                  const onlyCategory = selected && assignedIds(edit).length === 1;
                  return <label key={c._id} className={cx('flex min-h-11 items-center gap-2 rounded-xl border px-3 py-2 text-sm font-medium', selected ? 'border-brand bg-brand-pale text-brand-dark' : 'border-line')}>
                    <input type="checkbox" checked={selected} disabled={onlyCategory || (!selected && assignedIds(edit).length >= 20)} onChange={(e) => toggleAssignedCategory(c._id, e.target.checked)} />
                    <span>{c.name}</span>{edit.categoryId === c._id && <span className="ml-auto text-[10px] font-bold uppercase tracking-wide">Primary</span>}
                  </label>;
                })}
              </div>
            </div>
            <div className="md:col-span-3">
              <p className="label">Quick categories</p>
              <p className="mb-2 text-xs text-ink-soft">Choose a category, or add it to your menu if it does not exist yet.</p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {PRODUCT_QUICK_CATEGORIES.map((choice) => {
                  const { name, Icon, tone } = choice;
                  const existing = cats.data?.find((c) => c.name.trim().toLowerCase() === name.toLowerCase());
                  const selected = !!existing && assignedIds(edit).includes(existing._id);
                  return <button key={name} type="button" disabled={!cats.data || !!creatingQuickCategory || (assignedIds(edit).length >= 20 && !selected)} onClick={() => void chooseQuickCategory(choice)} className={cx('flex items-center gap-2 rounded-xl border-2 p-2.5 text-left text-sm font-semibold transition disabled:opacity-60', selected ? 'border-brand bg-brand-pale text-brand-dark' : 'border-line bg-card hover:border-brand/40')}>
                    <span className={cx('grid h-10 w-10 shrink-0 place-items-center rounded-xl', selected ? 'bg-brand text-white' : tone)}>{creatingQuickCategory === name ? <span className="h-5 w-5 animate-spin rounded-full border-2 border-current border-r-transparent" /> : <Icon className="h-5 w-5" />}</span>
                    <span className="min-w-0"><span className="block truncate">{name}</span><span className="block text-[11px] font-normal text-ink-soft">{existing ? 'Select' : 'Add & select'}</span></span>
                  </button>;
                })}
              </div>
            </div>
            <Field label="Price (KSh)"><Input inputMode="decimal" value={fromCents(edit.price ?? 0)} onChange={(e) => setEdit({ ...edit, price: toCents(e.target.value || 0) })} /></Field>
            <Field label="Happy-hour price (KSh)" hint="Optional"><Input inputMode="decimal" value={edit.happyHourPrice != null ? fromCents(edit.happyHourPrice) : ''} onChange={(e) => setEdit({ ...edit, happyHourPrice: e.target.value ? toCents(e.target.value) : null })} /></Field>
            <Field label="Status"><Select value={edit.status} onChange={(e) => setEdit({ ...edit, status: e.target.value })}>{['available', 'sold_out', 'seasonal', 'archived'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</Select></Field>
            <Field label="SKU"><Input value={edit.sku ?? ''} onChange={(e) => setEdit({ ...edit, sku: e.target.value })} /></Field>
            <Field label="Barcode"><Input value={edit.barcode ?? ''} onChange={(e) => setEdit({ ...edit, barcode: e.target.value })} /></Field>
            <Field label="PLU"><Input value={edit.plu ?? ''} onChange={(e) => setEdit({ ...edit, plu: e.target.value })} /></Field>
            <Field label="Station"><Select value={edit.station} onChange={(e) => setEdit({ ...edit, station: e.target.value })}><option value="inherit">From category</option><option value="kitchen">Kitchen</option><option value="bar">Bar</option><option value="none">None (counter)</option></Select></Field>
            <Field label="Product image" hint="Upload a JPG, PNG or WebP from this device (up to 5 MB)." className="md:col-span-2"><div className="flex flex-wrap items-center gap-3">{edit.imageUrl ? <img src={edit.imageUrl} alt={`${edit.name ?? 'Product'} preview`} className="h-20 w-24 rounded-xl border border-line object-cover" /> : <div className="grid h-20 w-24 place-items-center rounded-xl border border-dashed border-line bg-page text-xs text-ink-soft">No image</div>}<div className="flex items-center gap-2"><label className={`btn-secondary cursor-pointer ${uploadingImage ? 'pointer-events-none opacity-60' : ''}`}><Upload className="h-4 w-4" />{uploadingImage ? 'Uploading…' : 'Upload from device'}<input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" disabled={uploadingImage} onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void upload(file); }} /></label>{edit.imageUrl && <Button variant="ghost" disabled={uploadingImage} onClick={() => setEdit({ ...edit, imageUrl: '' })}>Remove image</Button>}</div></div></Field>
            <Field label="Description" className="md:col-span-3"><Textarea value={edit.description ?? ''} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></Field>
            <div className="md:col-span-3"><p className="label">Dietary labels</p><div className="flex flex-wrap gap-2">{DIET.map((d) => <button type="button" key={d} onClick={() => setEdit({ ...edit, dietary: edit.dietary?.includes(d) ? edit.dietary.filter((x) => x !== d) : [...(edit.dietary ?? []), d] })} className={`rounded-full border px-3 py-1 text-xs font-semibold ${edit.dietary?.includes(d) ? 'border-brand bg-brand-pale text-brand-dark' : 'border-line'}`}>{titleCase(d)}</button>)}</div></div>
            <Field label="Allergens (comma separated)" className="md:col-span-2"><Input value={(edit.allergens ?? []).join(', ')} onChange={(e) => setEdit({ ...edit, allergens: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} /></Field>
            <div className="flex items-end"><Toggle checked={!!edit.ageRestricted} onChange={(v) => setEdit({ ...edit, ageRestricted: v })} label="Age-restricted (18+)" /></div>
            <div className="md:col-span-3"><p className="label">Modifier groups</p><div className="flex flex-wrap gap-2">{groups.data?.map((g) => <button type="button" key={g._id} onClick={() => setEdit({ ...edit, modifierGroupIds: edit.modifierGroupIds?.includes(g._id) ? edit.modifierGroupIds.filter((x) => x !== g._id) : [...(edit.modifierGroupIds ?? []), g._id] })} className={`rounded-full border px-3 py-1 text-xs font-semibold ${edit.modifierGroupIds?.includes(g._id) ? 'border-brand bg-brand-pale text-brand-dark' : 'border-line'}`}>{g.name}</button>)}</div></div>
            <Field label="KRA eTIMS item classification" hint="Blank = the default under Integrations → KRA eTIMS"><Input inputMode="numeric" value={edit.etims?.itemClsCd ?? ''} onChange={(e) => setEdit({ ...edit, etims: { ...edit.etims, itemClsCd: e.target.value.replace(/\D/g, '').slice(0, 10) } })} placeholder="Default" /></Field>
            <Field label="KRA tax type"><Select value={edit.etims?.taxTyCd ?? ''} onChange={(e) => setEdit({ ...edit, etims: { ...edit.etims, taxTyCd: e.target.value } })}><option value="">From the taxes below</option><option value="B">B — VAT 16%</option><option value="E">E — VAT 8%</option><option value="A">A — Exempt</option><option value="C">C — Zero-rated</option><option value="D">D — Non-VAT</option></Select></Field>
            <div />
            <div className="md:col-span-3"><p className="label">Taxes</p><div className="flex flex-wrap gap-2">{taxes.data?.map((t) => <button type="button" key={t._id} onClick={() => setEdit({ ...edit, taxRateIds: edit.taxRateIds?.includes(t._id) ? edit.taxRateIds.filter((x) => x !== t._id) : [...(edit.taxRateIds ?? []), t._id] })} className={`rounded-full border px-3 py-1 text-xs font-semibold ${edit.taxRateIds?.includes(t._id) ? 'border-brand bg-brand-pale text-brand-dark' : 'border-line'}`}>{t.name}{!t.active && ' (inactive)'}</button>)}</div></div>
            <div className="md:col-span-3 rounded-2xl border border-line p-3">
              <Toggle checked={!!edit.combo?.isCombo} onChange={(v) => setEdit({ ...edit, combo: { isCombo: v, items: edit.combo?.items?.length ? edit.combo.items : [{ productId: '', qty: 1 }] } })} label="Combo / set menu (one price for several items)" />
              {edit.combo?.isCombo && (
                <div className="mt-3 space-y-2">
                  <p className="text-xs text-ink-soft">Each part goes to its own station (kitchen or bar) and deducts its own recipe stock; the price above is charged once for the combo.</p>
                  {(edit.combo.items ?? []).map((c, i) => (
                    <div key={i} className="flex gap-2">
                      <Select value={c.productId} onChange={(e) => setEdit({ ...edit, combo: { ...edit.combo!, items: edit.combo!.items.map((x, j) => (j === i ? { ...x, productId: e.target.value } : x)) } })} aria-label="Combo part">
                        <option value="">Choose an item…</option>
                        {products.data?.filter((p) => p._id !== edit._id && !p.combo?.isCombo && p.status !== 'archived').map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
                      </Select>
                      <Input inputMode="decimal" className="w-20" value={String(c.qty)} onChange={(e) => setEdit({ ...edit, combo: { ...edit.combo!, items: edit.combo!.items.map((x, j) => (j === i ? { ...x, qty: Number(e.target.value.replace(/[^\d.]/g, '')) || 0 } : x)) } })} aria-label="Quantity" />
                      <Button variant="ghost" size="sm" onClick={() => setEdit({ ...edit, combo: { ...edit.combo!, items: edit.combo!.items.filter((_, j) => j !== i) } })}>✕</Button>
                    </div>
                  ))}
                  <Button size="sm" variant="ghost" icon={<Plus className="h-4 w-4" />} onClick={() => setEdit({ ...edit, combo: { ...edit.combo!, items: [...(edit.combo!.items ?? []), { productId: '', qty: 1 }] } })}>Add part</Button>
                </div>
              )}
            </div>
            <div className="md:col-span-3"><p className="label">Sizes / variants</p>{(edit.variants ?? []).map((v, i) => <div key={i} className="mb-2 flex gap-2"><Input value={v.name} placeholder="e.g. Glass" onChange={(e) => setEdit({ ...edit, variants: edit.variants!.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} /><Input inputMode="decimal" value={fromCents(v.price)} onChange={(e) => setEdit({ ...edit, variants: edit.variants!.map((x, j) => (j === i ? { ...x, price: toCents(e.target.value || 0) } : x)) })} /><Button variant="ghost" size="sm" onClick={() => setEdit({ ...edit, variants: edit.variants!.filter((_, j) => j !== i) })}>✕</Button></div>)}<Button size="sm" variant="ghost" onClick={() => setEdit({ ...edit, variants: [...(edit.variants ?? []), { name: '', price: edit.price ?? 0 }] })}>Add size</Button></div>
          </div>
        </Modal>
      )}
      {cat && <Modal open onClose={() => setCat(null)} title={cat._id ? 'Edit category' : 'New category'} footer={<Button onClick={() => (cat._id ? patch(`/menu/categories/${cat._id}`, { name: cat.name, icon: cat.icon, kind: cat.kind, station: cat.station, sortOrder: Number(cat.sortOrder ?? 0) }) : post('/menu/categories', { name: cat.name, icon: cat.icon, kind: cat.kind, station: cat.station, sortOrder: Number(cat.sortOrder ?? 0) })).then(() => { invalidate(); setCat(null); }).catch(handleError)}>Save</Button>}>
        <div className="grid gap-3 sm:grid-cols-2"><Field label="Name"><Input value={cat.name ?? ''} onChange={(e) => setCat({ ...cat, name: e.target.value })} /></Field><Field label="Icon (lucide name)" hint="utensils, beef, salad, sandwich, cup-soda, beer, martini, wine, pizza, coffee, ice-cream, fish, soup, cake, drumstick, glass-water"><Input value={cat.icon ?? ''} onChange={(e) => setCat({ ...cat, icon: e.target.value })} /></Field><Field label="Kind"><Select value={cat.kind} onChange={(e) => setCat({ ...cat, kind: e.target.value })}>{['food', 'soft_drink', 'alcohol', 'cocktail', 'beer', 'wine', 'spirit', 'other'].map((k) => <option key={k} value={k}>{titleCase(k)}</option>)}</Select></Field><Field label="Route tickets to"><Select value={cat.station} onChange={(e) => setCat({ ...cat, station: e.target.value })}><option value="kitchen">Kitchen</option><option value="bar">Bar</option><option value="none">None</option></Select></Field></div>
      </Modal>}
      {grp && <Modal open onClose={() => setGrp(null)} title={grp._id ? 'Edit modifier group' : 'New modifier group'} footer={<Button onClick={() => (grp._id ? put(`/menu/modifier-groups/${grp._id}`, { name: grp.name, minSelect: grp.minSelect, maxSelect: grp.maxSelect, options: grp.options }) : post('/menu/modifier-groups', grp)).then(() => { invalidate(); setGrp(null); }).catch(handleError)}>Save</Button>}>
        <div className="space-y-3"><div className="grid grid-cols-3 gap-2"><Field label="Name"><Input value={grp.name} onChange={(e) => setGrp({ ...grp, name: e.target.value })} /></Field><Field label="Min"><Input type="number" value={grp.minSelect} onChange={(e) => setGrp({ ...grp, minSelect: Number(e.target.value) })} /></Field><Field label="Max"><Input type="number" value={grp.maxSelect} onChange={(e) => setGrp({ ...grp, maxSelect: Number(e.target.value) })} /></Field></div>
          {grp.options.map((o, i) => <div key={i} className="flex gap-2"><Input placeholder="Option" value={o.name} onChange={(e) => setGrp({ ...grp, options: grp.options.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} /><Input inputMode="decimal" placeholder="+KSh" value={fromCents(o.priceDelta)} onChange={(e) => setGrp({ ...grp, options: grp.options.map((x, j) => (j === i ? { ...x, priceDelta: toCents(e.target.value || 0) } : x)) })} /></div>)}
          <Button size="sm" variant="ghost" onClick={() => setGrp({ ...grp, options: [...grp.options, { name: '', priceDelta: 0 }] })}>Add option</Button></div>
      </Modal>}
    </div>
  );
}

function Business() {
  const { handleError, toast } = useFeedback();
  const { refreshSession } = useAuth();
  const qc = useQueryClient();
  const { data } = useQuery<{ name: string; kraPin?: string; contactEmail?: string; contactPhone?: string; branding: Record<string, string>; settings: Record<string, any> }>({ queryKey: ['tenant'], queryFn: () => get('/admin/tenant') });
  const [uploading, setUploading] = useState(false);
  const [f, setF] = useState<any>(null);
  useEffect(() => { if (data) setF(JSON.parse(JSON.stringify(data))); }, [data]);
  if (!f) return null;
  const s = f.settings;
  const uploadLogo = async (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    setUploading(true);
    try {
      const r = await api<{ url: string }>('/menu/uploads/image', { method: 'POST', body: fd });
      setF((x: any) => ({ ...x, branding: { ...x.branding, logoUrl: r.url } }));
    } catch (e) {
      handleError(e);
    } finally {
      setUploading(false);
    }
  };
  const save = async () => {
    // The logo also becomes the app icon (browser tab, home screen, installed app): make PNG icons when it changes.
    let appIcons = f.branding.appIcons ?? null;
    if (!f.branding.logoUrl) appIcons = null;
    else if (!appIcons || appIcons.source !== f.branding.logoUrl) {
      try {
        appIcons = await makeAppIcons(f.branding.logoUrl);
      } catch (e) {
        appIcons = null;
        toast(`Logo saved, but the app icon could not be made: ${(e as Error).message}`, 'info');
      }
    }
    return patch('/admin/tenant', { name: f.name, kraPin: f.kraPin, contactEmail: f.contactEmail || undefined, contactPhone: f.contactPhone, branding: { primaryColor: f.branding.primaryColor, receiptHeader: f.branding.receiptHeader, receiptFooter: f.branding.receiptFooter, logoUrl: f.branding.logoUrl ?? '', appIcons }, settings: { discountApprovalThresholdBps: Number(s.discountApprovalThresholdBps), loyaltyPointsPer100: Number(s.loyaltyPointsPer100), costingPolicy: s.costingPolicy, allowNegativeStock: s.allowNegativeStock, mpesaTimeoutSeconds: Number(s.mpesaTimeoutSeconds), offlineAllowedActions: s.offlineAllowedActions, alertEmails: s.alertEmails, dailySummary: s.dailySummary, dailyReportPdfEnabled: !!s.dailyReportPdfEnabled, dailyReportPdfEmail: s.dailyReportPdfEmail?.trim() ?? '', dailyReportPdfTime: s.dailyReportPdfTime ?? '20:00', lowStockAlerts: s.lowStockAlerts, barEnabled: !!s.barEnabled, accommodationEnabled: !!s.accommodationEnabled } }).then(async () => { await refreshSession(); qc.invalidateQueries({ queryKey: ['public-business'] }); toast('Business settings saved'); }).catch(handleError);
  };
  return (
    <Card title="Business settings" actions={<Button size="sm" onClick={save}>Save</Button>}>
      <div className="mb-5 flex flex-wrap items-center gap-4 rounded-2xl bg-page p-4">
        {f.branding.logoUrl ? <img src={f.branding.logoUrl} alt="Logo" className="h-16 w-16 rounded-2xl object-cover" /> : <span className="grid h-16 w-16 place-items-center rounded-2xl bg-brand text-2xl font-black text-white">{f.name?.[0]?.toUpperCase()}</span>}
        <div className="min-w-[200px] flex-1">
          <Field label="Business name" hint="Shown on the sign-in screen, sidebar, receipts and customer messages"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        </div>
        <div className="flex gap-2">
          <label className="btn-secondary cursor-pointer"><Upload className="h-4 w-4" /> {uploading ? 'Uploading…' : f.branding.logoUrl ? 'Change logo' : 'Upload logo'}<input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => e.target.files?.[0] && uploadLogo(e.target.files[0])} /></label>
          {f.branding.logoUrl && <Button variant="ghost" onClick={() => setF({ ...f, branding: { ...f.branding, logoUrl: '' } })}>Remove</Button>}
        </div>
        <p className="w-full text-xs text-ink-soft">Square PNG, JPG or WebP, up to 5 MB. Changes apply after you press Save.</p>
        {f.branding.logoUrl && (
          <div className="flex w-full items-center gap-3 rounded-xl border border-line bg-card p-3 text-xs text-ink-soft">
            {f.branding.appIcons?.icon192 && f.branding.appIcons.source === f.branding.logoUrl
              ? <img src={f.branding.appIcons.icon192} alt="App icon" className="h-12 w-12 shrink-0 rounded-xl shadow-soft" />
              : <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-dashed border-line text-[10px]">Save</span>}
            <p><b className="text-ink">App icon.</b> The logo is also the icon of the installed app (desktop, taskbar, phone home screen). An app installed before the logo was set keeps its old icon: on that till, uninstall the app (right-click its icon → Uninstall, or in the app's ⋮ menu) and install it again from the browser.</p>
          </div>
        )}
      </div>
      <SystemStatus />
      <div className="grid gap-3 md:grid-cols-3">
        <Field label="KRA PIN"><Input value={f.kraPin ?? ''} onChange={(e) => setF({ ...f, kraPin: e.target.value })} /></Field>
        <Field label="Contact email"><Input value={f.contactEmail ?? ''} onChange={(e) => setF({ ...f, contactEmail: e.target.value })} /></Field>
        <Field label="Receipt header" hint="Printed bold at the bottom center of receipts."><Input value={f.branding.receiptHeader ?? ''} onChange={(e) => setF({ ...f, branding: { ...f.branding, receiptHeader: e.target.value } })} /></Field>
        <Field label="Receipt footer"><Input value={f.branding.receiptFooter ?? ''} onChange={(e) => setF({ ...f, branding: { ...f.branding, receiptFooter: e.target.value } })} /></Field>
        <Field label="Brand colour"><Input type="color" value={f.branding.primaryColor ?? '#07963C'} onChange={(e) => setF({ ...f, branding: { ...f.branding, primaryColor: e.target.value } })} /></Field>
        <Field label="Discount approval threshold (%)"><Input inputMode="decimal" value={s.discountApprovalThresholdBps / 100} onChange={(e) => setF({ ...f, settings: { ...s, discountApprovalThresholdBps: Math.round(Number(e.target.value) * 100) } })} /></Field>
        <Field label="Loyalty points per KSh 100"><Input inputMode="decimal" value={s.loyaltyPointsPer100} onChange={(e) => setF({ ...f, settings: { ...s, loyaltyPointsPer100: e.target.value } })} /></Field>
        <Field label="Inventory costing"><Select value={s.costingPolicy} onChange={(e) => setF({ ...f, settings: { ...s, costingPolicy: e.target.value } })}><option value="fifo">FIFO</option><option value="weighted_average">Weighted average</option></Select></Field>
        <Field label="M-Pesa prompt timeout (s)"><Input inputMode="numeric" value={s.mpesaTimeoutSeconds} onChange={(e) => setF({ ...f, settings: { ...s, mpesaTimeoutSeconds: e.target.value } })} /></Field>
        <Field label="Alert emails (comma separated)"><Input value={(s.alertEmails ?? []).join(', ')} onChange={(e) => setF({ ...f, settings: { ...s, alertEmails: e.target.value.split(',').map((x: string) => x.trim()).filter(Boolean) } })} /></Field>
        <div className="rounded-2xl border border-line bg-page p-4 md:col-span-3">
          <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_220px]">
            <Field label="Daily PDF report email" hint="The grouped sales report is sent here as a formatted PDF, including every item sold."><Input type="email" value={s.dailyReportPdfEmail ?? ''} placeholder="manager@example.com" onChange={(e) => setF({ ...f, settings: { ...s, dailyReportPdfEmail: e.target.value } })} /></Field>
            <Field label="Send time" hint={`Business timezone: ${s.timezone ?? 'Africa/Nairobi'}`}><Input type="time" value={s.dailyReportPdfTime ?? '20:00'} onChange={(e) => setF({ ...f, settings: { ...s, dailyReportPdfTime: e.target.value } })} /></Field>
          </div>
          <div className="mt-3 space-y-2">
            <Toggle checked={!!s.dailyReportPdfEnabled} onChange={(v) => setF({ ...f, settings: { ...s, dailyReportPdfEnabled: v } })} label="Automatically email the daily sales report as a PDF" />
            <p className="text-xs text-ink-soft">Uses the business timezone and all active branches. Device-only offline sales appear after they sync. Make sure an email / SMTP integration is enabled under Integrations.</p>
          </div>
        </div>
        <div className="flex flex-col gap-2 md:col-span-3">
          <Toggle checked={!!s.barEnabled} onChange={(v) => setF({ ...f, settings: { ...s, barEnabled: v } })} label="Enable bar" />
          <Toggle checked={!!s.accommodationEnabled} onChange={(v) => setF({ ...f, settings: { ...s, accommodationEnabled: v } })} label="Enable accommodation bookings" />
          <Toggle checked={!!s.allowNegativeStock} onChange={(v) => setF({ ...f, settings: { ...s, allowNegativeStock: v } })} label="Allow negative stock without manager override" />
          <Toggle checked={!!s.dailySummary} onChange={(v) => setF({ ...f, settings: { ...s, dailySummary: v } })} label="Send daily sales summary to alert contacts" />
          <Toggle checked={s.lowStockAlerts !== false} onChange={(v) => setF({ ...f, settings: { ...s, lowStockAlerts: v } })} label="Send low-stock alerts" />
          <p className="label mt-2">Allowed offline actions</p>
          <div className="flex flex-wrap gap-3">{(['browse', 'create_order', 'cash_payment', 'card_payment', 'mpesa_payment', 'print'] as const).map((a) => <Toggle key={a} checked={s.offlineAllowedActions?.includes(a)} onChange={(v) => setF({ ...f, settings: { ...s, offlineAllowedActions: v ? [...s.offlineAllowedActions, a] : s.offlineAllowedActions.filter((x: string) => x !== a) } })} label={({ browse: 'Browse menu', create_order: 'Take orders', cash_payment: 'Cash payments', card_payment: 'Card payments', mpesa_payment: 'M-Pesa (code) payments', print: 'Print receipts' } as const)[a]} />)}</div>
        </div>
      </div>
    </Card>
  );
}

function SystemStatus() {
  const { data } = useQuery<{ backup: { at: string | null; ok: boolean; error?: string; sizeBytes?: number }; failedNotifications: number; version: string }>({ queryKey: ['system'], queryFn: () => get('/admin/system') });
  if (!data) return null;
  return (
    <div className="mb-5 flex flex-wrap gap-4 rounded-2xl border border-line p-4 text-sm">
      <span>Last backup: {data.backup.at ? <><b>{dateTime(data.backup.at)}</b> <Pill color={data.backup.ok ? 'green' : 'red'}>{data.backup.ok ? 'OK' : 'failed'}</Pill></> : <Pill color="red">No backup recorded</Pill>}</span>
      <span>Undelivered messages: <b>{data.failedNotifications}</b></span>
      <span className="text-ink-soft">Version {data.version}</span>
    </div>
  );
}

type LiveStatus =
  | { role: 'live'; sourceName?: string; linkedAt?: string; lastPushAt?: string; docsReceived?: number }
  | { role: 'local'; linked: false }
  | { role: 'local'; linked: true; url: string; liveName?: string; linkedAt: string; linkedBy?: string; lastAttemptAt?: string; lastSuccessAt?: string; lastError?: string | null; docsSent: number; pending: number; syncing: boolean };

const ago = (iso?: string | null) => {
  if (!iso) return 'never';
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  return s < 10 ? 'just now' : s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : dateTime(iso);
};

/** Link this (restaurant) server to a live server on the internet, which receives a view-only copy of everything. */
function LiveServer() {
  const { handleError, toast, confirm } = useFeedback();
  const qc = useQueryClient();
  const { data: st, refetch } = useQuery<LiveStatus>({
    queryKey: ['live-status'],
    queryFn: () => get('/live/status'),
    refetchInterval: (q) => ((q.state.data as { syncing?: boolean } | undefined)?.syncing ? 2_000 : 10_000),
  });
  const [f, setF] = useState({ url: '', setupToken: '' });
  const [busy, setBusy] = useState(false);

  async function connect(replaceEmpty = false) {
    setBusy(true);
    try {
      const r = await post<{ url: string; name: string }>('/live/connect', { ...f, replaceEmpty });
      toast(`Linked to ${r.url} — sending data now`);
      setF({ url: '', setupToken: '' });
      qc.invalidateQueries({ queryKey: ['live-status'] });
    } catch (e) {
      const d = e instanceof ApiError ? (e.details as { canReplace?: boolean; name?: string } | undefined) : undefined;
      if (e instanceof ApiError && e.code === 'LIVE_HAS_OTHER_BUSINESS' && d?.canReplace && !replaceEmpty) {
        const ok = await confirm({ title: 'Replace the live server\'s business?', message: <>The live server was set up on its own as <b>{d.name}</b> and has no sales yet. Replace it with this restaurant's menu, staff and sales? Sign in there with your accounts from this server afterwards.</>, confirmLabel: 'Replace and link', danger: true });
        if (ok.ok) return connect(true);
      } else handleError(e);
    } finally {
      setBusy(false);
    }
  }

  if (!st) return <Card title="Live server"><p className="text-sm text-ink-soft">Loading…</p></Card>;

  if (st.role === 'live') {
    return (
      <Card title="This is the live copy">
        <div className="space-y-3 text-sm">
          <p>This server receives a view-only copy of <b>{st.sourceName ?? 'the restaurant server'}</b>. Sales, reports and the dashboard here follow the restaurant; menu, staff and settings are changed on the restaurant's own server.</p>
          <div className="flex flex-wrap gap-4 rounded-2xl border border-line p-4">
            <span>Last update: <b>{ago(st.lastPushAt)}</b></span>
            <span>Linked: <b>{st.linkedAt ? dateTime(st.linkedAt) : '—'}</b></span>
            <span>Records received: <b>{(st.docsReceived ?? 0).toLocaleString('en-KE')}</b></span>
          </div>
        </div>
      </Card>
    );
  }

  if (!st.linked) {
    return (
      <Card title="Live server">
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="space-y-3 text-sm text-ink-soft">
            <p className="text-ink">Send a copy of everything on this server — sales, orders, payments, stock, menu and staff — to your live server on the internet, so you can follow the restaurant from anywhere.</p>
            <ul className="list-disc space-y-1 pl-5">
              <li>The tills keep using this server: selling never depends on the internet.</li>
              <li>Changes are sent every few seconds. When the internet is down they wait here and go out when it returns.</li>
              <li>The live server is <b>view only</b>; make changes here.</li>
            </ul>
            <p>The live server is set up with <code className="rounded bg-page px-1">scripts/linux/install.sh</code>; its setup token is shown at the end of the install (and is in <code className="rounded bg-page px-1">/etc/chili-pos/chili.env</code>).</p>
          </div>
          <div className="space-y-3">
            <Field label="Live server address"><Input value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} placeholder="https://pos.myrestaurant.co.ke" inputMode="url" autoComplete="off" /></Field>
            <Field label="Live server setup token"><Input type="password" value={f.setupToken} onChange={(e) => setF({ ...f, setupToken: e.target.value })} autoComplete="off" /></Field>
            <Button icon={<Globe className="h-4 w-4" />} loading={busy} disabled={!f.url.trim() || !f.setupToken.trim()} onClick={() => connect()}>Connect and start syncing</Button>
          </div>
        </div>
      </Card>
    );
  }

  const waiting = !!st.lastError;
  return (
    <Card
      title="Live server"
      actions={<>
        <Button size="sm" variant="secondary" className="whitespace-nowrap" icon={<RefreshCw className={cx('h-4 w-4', st.syncing && 'animate-spin')} />} disabled={st.syncing} onClick={() => post('/live/sync').then(() => { toast('Syncing with the live server'); setTimeout(() => refetch(), 500); }).catch(handleError)}>Sync now</Button>
        <Button size="sm" variant="secondary" className="whitespace-nowrap" icon={<Unplug className="h-4 w-4" />} onClick={async () => { const ok = await confirm({ title: 'Stop syncing?', message: 'The live server keeps the data it already has but stops receiving new sales. You can link again later with its setup token.', confirmLabel: 'Stop syncing', danger: true }); if (ok.ok) api('/live/connect', { method: 'DELETE' }).then(() => { qc.invalidateQueries({ queryKey: ['live-status'] }); toast('Live sync stopped'); }).catch(handleError); }}>Disconnect</Button>
      </>}
    >
      <div className="space-y-4 text-sm">
        <div className={cx('flex items-start gap-3 rounded-2xl p-4', waiting ? 'bg-warn-pale text-warn-ink' : 'bg-brand-pale text-brand-dark')}>
          {waiting ? <CloudOff className="mt-0.5 h-5 w-5 shrink-0" /> : <Globe className="mt-0.5 h-5 w-5 shrink-0" />}
          <div>
            <p className="font-semibold">{waiting ? 'Waiting for the internet — nothing is lost' : st.syncing ? 'Syncing…' : 'Connected and in sync'}</p>
            <p>{waiting ? `${st.lastError}. Changes are kept here and sent automatically when the live server can be reached.` : <>Sending to <a className="font-semibold underline" href={st.url} target="_blank" rel="noreferrer">{st.url} <ExternalLink className="inline h-3.5 w-3.5" /></a></>}</p>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-2xl border border-line p-3"><p className="text-xs text-ink-soft">Last successful sync</p><p className="font-bold">{ago(st.lastSuccessAt)}</p></div>
          <div className="rounded-2xl border border-line p-3"><p className="text-xs text-ink-soft">Changes waiting</p><p className="font-bold tabular-nums">{st.pending.toLocaleString('en-KE')}</p></div>
          <div className="rounded-2xl border border-line p-3"><p className="text-xs text-ink-soft">Records sent</p><p className="font-bold tabular-nums">{st.docsSent.toLocaleString('en-KE')}</p></div>
          <div className="rounded-2xl border border-line p-3"><p className="text-xs text-ink-soft">Linked</p><p className="font-bold">{dateTime(st.linkedAt)}</p>{st.linkedBy && <p className="text-xs text-ink-soft">by {st.linkedBy}</p>}</div>
        </div>
        <p className="text-ink-soft">On the live server, sign in with the same email and password as here. It shows sales, reports and the dashboard; changes are made on this server.</p>
      </div>
    </Card>
  );
}

function Branches() {
  const { handleError, toast } = useFeedback();
  const qc = useQueryClient();
  const { refreshSession } = useAuth();
  const { data, isLoading } = useQuery<Array<{ _id: string; name: string; code: string; address?: string; active: boolean; settings: Record<string, any> }>>({ queryKey: ['branches'], queryFn: () => get('/admin/branches') });
  const [f, setF] = useState<any>(null);
  const save = () => (f._id ? patch(`/admin/branches/${f._id}`, { name: f.name, address: f.address, settings: { serviceChargeBps: Math.round(Number(f.sc) * 100), takeawayContainerPrice: toCents(f.takeawayContainerPrice ?? 20), kitchenDelayMinutes: Number(f.settings?.kitchenDelayMinutes ?? 15), enabledModes: f.settings?.enabledModes, deliveryFee: toCents(f.deliveryFee || 0), cashDrawerMode: f.settings?.cashDrawerMode ?? 'per_user' } }) : post('/admin/branches', { name: f.name, code: f.code, address: f.address })).then(async () => { await refreshSession(); qc.invalidateQueries({ queryKey: ['branches'] }); qc.invalidateQueries({ queryKey: ['cash-mode'] }); setF(null); toast('Branch saved'); }).catch(handleError);
  return (
    <Card title="Branches" actions={<Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setF({ name: '', code: '', address: '' })}>Branch</Button>}>
      <DataTable rows={data} loading={isLoading} rowKey={(r) => r._id} onRowClick={(r) => setF({ ...r, sc: (r.settings?.serviceChargeBps ?? 0) / 100, deliveryFee: fromCents(r.settings?.deliveryFee ?? 0), takeawayContainerPrice: fromCents(r.settings?.takeawayContainerPrice ?? 2_000) })} columns={[{ key: 'n', header: 'Branch', render: (r) => <b>{r.name}</b> }, { key: 'c', header: 'Code', render: (r) => r.code }, { key: 'a', header: 'Address', render: (r) => r.address }, { key: 's', header: 'Service charge', render: (r) => `${(r.settings?.serviceChargeBps ?? 0) / 100}%` }, { key: 'm', header: 'Modes', render: (r) => <span className="text-xs">{(r.settings?.enabledModes ?? []).join(', ')}</span> }, { key: 'p', header: 'Container price', render: (r) => `KSh ${fromCents(r.settings?.takeawayContainerPrice ?? 2_000)}` }, { key: 'd', header: 'Cash drawer', render: (r) => (r.settings?.cashDrawerMode === 'shared' ? <Pill color="blue">Shared</Pill> : <Pill>Per user</Pill>) }]} />
      {f && <Modal open onClose={() => setF(null)} title={f._id ? 'Edit branch' : 'New branch'} footer={<Button onClick={save}>Save</Button>}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Code"><Input disabled={!!f._id} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} /></Field>
          <Field label="Address" className="sm:col-span-2"><Input value={f.address ?? ''} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
          {f._id && <>
            <Field label="Service charge %"><Input inputMode="decimal" value={f.sc} onChange={(e) => setF({ ...f, sc: e.target.value })} /></Field>
            <Field label="Delivery fee (KSh)"><Input inputMode="decimal" value={f.deliveryFee} onChange={(e) => setF({ ...f, deliveryFee: e.target.value })} /></Field>
            <Field label="Takeaway container price (KSh)" hint="Charged only when staff add containers to a takeaway order."><Input inputMode="decimal" value={f.takeawayContainerPrice} onChange={(e) => setF({ ...f, takeawayContainerPrice: e.target.value })} /></Field>
            <Field label="Cash drawer" className="sm:col-span-2" hint={f.settings?.cashDrawerMode === 'shared' ? 'One drawer for the branch: one person opens it, every cash payment from any waiter or cashier goes into it, and it is counted and closed once.' : 'Each cashier or waiter opens, counts and closes their own drawer, so shortages are traced to one person.'}>
              <Select value={f.settings?.cashDrawerMode ?? 'per_user'} onChange={(e) => setF({ ...f, settings: { ...f.settings, cashDrawerMode: e.target.value } })}>
                <option value="per_user">Separate drawer for each user</option>
                <option value="shared">One shared drawer for everyone</option>
              </Select>
            </Field>
            <div className="sm:col-span-2"><p className="label">Dining modes</p><div className="flex flex-wrap gap-3">{['dine_in', 'takeaway', 'delivery', 'bar_counter', 'room_service', 'online'].map((m) => <Toggle key={m} checked={f.settings?.enabledModes?.includes(m)} onChange={(v) => setF({ ...f, settings: { ...f.settings, enabledModes: v ? [...(f.settings?.enabledModes ?? []), m] : f.settings.enabledModes.filter((x: string) => x !== m) } })} label={titleCase(m)} />)}</div></div>
          </>}
        </div>
      </Modal>}
    </Card>
  );
}

function Users() {
  const { session } = useAuth();
  const { handleError, toast } = useFeedback();
  const qc = useQueryClient();
  const users = useQuery<Array<{ id: string; name: string; email: string; roleId: string; branchIds: string[]; active: boolean; lastLoginAt?: string; mfaEnabled: boolean; lockedUntil?: string }>>({ queryKey: ['users'], queryFn: () => get('/admin/users') });
  const roles = useQuery<{ roles: Array<{ _id: string; name: string; key: string }> }>({ queryKey: ['roles'], queryFn: () => get('/admin/roles') });
  const [f, setF] = useState<any>(null);
  const rname = (id: string) => roles.data?.roles.find((r) => r._id === id)?.name ?? '—';
  const save = () => (f.id ? patch(`/admin/users/${f.id}`, { name: f.name, roleId: f.roleId, branchIds: f.branchIds, active: f.active, password: f.password || undefined, pin: f.pin || undefined }) : post('/admin/users', { name: f.name, email: f.email, roleId: f.roleId, branchIds: f.branchIds, password: f.password, pin: f.pin || undefined })).then(() => { qc.invalidateQueries({ queryKey: ['users'] }); setF(null); toast('User saved'); }).catch(handleError);
  return (
    <Card title="Users" actions={<Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setF({ name: '', email: '', roleId: roles.data?.roles.find((r) => r.key === 'cashier')?._id, branchIds: [session?.branches[0]?.id], password: '', pin: '', active: true })}>User</Button>}>
      <DataTable rows={users.data} loading={users.isLoading} rowKey={(r) => r.id} onRowClick={(r) => setF({ ...r, password: '', pin: '' })} columns={[{ key: 'n', header: 'Name', render: (r) => <div><p className="font-semibold">{r.name}</p><p className="text-xs text-ink-soft">{r.email}</p></div> }, { key: 'r', header: 'Role', render: (r) => rname(r.roleId) }, { key: 'b', header: 'Branches', render: (r) => r.branchIds.map((b) => session?.branches.find((x) => x.id === b)?.code ?? '').join(', ') }, { key: 'l', header: 'Last login', render: (r) => dateTime(r.lastLoginAt) }, { key: 'm', header: 'MFA', render: (r) => (r.mfaEnabled ? <Pill color="green">On</Pill> : <Pill>Off</Pill>) }, { key: 's', header: 'Status', render: (r) => (r.lockedUntil && new Date(r.lockedUntil) > new Date() ? <Pill color="red">Locked</Pill> : <StatusPill status={r.active ? 'active' : 'suspended'} />) }]} />
      {f && <Modal open onClose={() => setF(null)} title={f.id ? 'Edit user' : 'New user'} footer={<Button onClick={save}>Save</Button>}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Email"><Input disabled={!!f.id} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <Field label="Role"><Select value={f.roleId} onChange={(e) => setF({ ...f, roleId: e.target.value })}>{roles.data?.roles.map((r) => <option key={r._id} value={r._id}>{r.name}</option>)}</Select></Field>
          <Field label={f.id ? 'Reset password' : 'Password'} hint="10+ chars, upper/lower case and a number"><Input type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
          <Field label={f.id ? 'Reset PIN (4–6 digits)' : 'PIN (4–6 digits)'} hint="Unique per staff account; used for sign-in and approvals"><Input type="password" inputMode="numeric" maxLength={6} value={f.pin} onChange={(e) => setF({ ...f, pin: e.target.value.replace(/\D/g, '').slice(0, 6) })} /></Field>
          <div><p className="label">Branches</p>{session?.branches.map((b) => <label key={b.id} className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-brand" checked={f.branchIds.includes(b.id)} onChange={(e) => setF({ ...f, branchIds: e.target.checked ? [...f.branchIds, b.id] : f.branchIds.filter((x: string) => x !== b.id) })} />{b.name}</label>)}</div>
          {f.id && <Toggle checked={f.active} onChange={(v) => setF({ ...f, active: v })} label="Active" />}
        </div>
      </Modal>}
    </Card>
  );
}

function Roles() {
  const { handleError, toast } = useFeedback();
  const qc = useQueryClient();
  const { data } = useQuery<{ roles: Array<{ _id: string; key: string; name: string; description?: string; permissions: string[]; branchScoped: boolean; system: boolean }>; permissions: string[] }>({ queryKey: ['roles'], queryFn: () => get('/admin/roles') });
  const [f, setF] = useState<any>(null);
  const groups = (data?.permissions ?? []).reduce((a: Record<string, string[]>, p) => ({ ...a, [p.split('.')[0]]: [...(a[p.split('.')[0]] ?? []), p] }), {});
  return (
    <Card title="Roles & permissions" actions={<Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setF({ key: '', name: '', permissions: [], branchScoped: true })}>Custom role</Button>}>
      <DataTable rows={data?.roles} rowKey={(r) => r._id} onRowClick={(r) => r.key !== 'owner' && setF(r)} columns={[{ key: 'n', header: 'Role', render: (r) => <div><p className="font-semibold">{r.name}</p><p className="text-xs text-ink-soft">{r.description}</p></div> }, { key: 'p', header: 'Permissions', render: (r) => r.permissions.length }, { key: 'b', header: 'Scope', render: (r) => (r.branchScoped ? 'Assigned branches' : 'All branches') }, { key: 's', header: '', render: (r) => (r.system ? <Pill>system</Pill> : <Pill color="blue">custom</Pill>) }]} />
      {f && <Modal open onClose={() => setF(null)} title={f._id ? `Edit ${f.name}` : 'New role'} size="xl" footer={<Button onClick={() => put(`/admin/roles/${f.key}`, { key: f.key, name: f.name, description: f.description, permissions: f.permissions, branchScoped: f.branchScoped }).then(() => { qc.invalidateQueries({ queryKey: ['roles'] }); setF(null); toast('Role saved'); }).catch(handleError)}>Save</Button>}>
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-3"><Field label="Key"><Input disabled={!!f._id} value={f.key} onChange={(e) => setF({ ...f, key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })} /></Field><Field label="Name"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field><div className="flex items-end"><Toggle checked={!f.branchScoped} onChange={(v) => setF({ ...f, branchScoped: !v })} label="All branches" /></div></div>
          <div className="grid gap-3 md:grid-cols-3">{Object.entries(groups).map(([g, ps]) => <div key={g} className="rounded-xl border border-line p-3"><p className="label">{titleCase(g)}</p>{ps.map((p) => <label key={p} className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-brand" checked={f.permissions.includes(p)} onChange={(e) => setF({ ...f, permissions: e.target.checked ? [...f.permissions, p] : f.permissions.filter((x: string) => x !== p) })} />{p.split('.')[1].replace(/_/g, ' ')}</label>)}</div>)}</div>
        </div>
      </Modal>}
    </Card>
  );
}

function Taxes() {
  const { handleError, toast } = useFeedback();
  const qc = useQueryClient();
  const { data } = useQuery<Array<{ _id: string; code: string; name: string; rateBps: number; inclusive: boolean; active: boolean }>>({ queryKey: ['taxes'], queryFn: () => get('/admin/taxes') });
  const [f, setF] = useState<any>(null);
  return (
    <Card title="Tax rates" actions={<Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setF({ code: '', name: '', rate: '16', inclusive: true, active: true })}>Tax</Button>}>
      <p className="mb-3 text-sm text-ink-soft">Configure the taxes that apply to your business (e.g. VAT, Catering Levy) and assign them per product. Confirm current rates with KRA or your tax adviser.</p>
      <DataTable rows={data} rowKey={(r) => r._id} onRowClick={(r) => setF({ ...r, rate: r.rateBps / 100 })} columns={[{ key: 'c', header: 'Code', render: (r) => r.code }, { key: 'n', header: 'Name', render: (r) => r.name }, { key: 'r', header: 'Rate', render: (r) => `${r.rateBps / 100}%` }, { key: 'i', header: 'Pricing', render: (r) => (r.inclusive ? 'Included in price' : 'Added on top') }, { key: 'a', header: 'Status', render: (r) => <StatusPill status={r.active ? 'active' : 'closed'} /> }]} />
      {f && <Modal open onClose={() => setF(null)} title="Tax rate" footer={<Button onClick={() => put(`/admin/taxes/${f.code}`, { name: f.name, rateBps: Math.round(Number(f.rate) * 100), inclusive: f.inclusive, active: f.active }).then(() => { qc.invalidateQueries({ queryKey: ['taxes'] }); setF(null); toast('Saved'); }).catch(handleError)}>Save</Button>}>
        <div className="grid gap-3 sm:grid-cols-2"><Field label="Code"><Input disabled={!!f._id} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} /></Field><Field label="Name"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field><Field label="Rate %"><Input inputMode="decimal" value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value })} /></Field><div className="flex flex-col justify-end gap-2"><Toggle checked={f.inclusive} onChange={(v) => setF({ ...f, inclusive: v })} label="Included in menu price" /><Toggle checked={f.active} onChange={(v) => setF({ ...f, active: v })} label="Active" /></div></div>
      </Modal>}
    </Card>
  );
}

function TablesAdmin() {
  const { handleError, toast , prompt } = useFeedback();
  const qc = useQueryClient();
  const { data } = useQuery<{ areas: Array<{ _id: string; name: string }>; tables: Array<{ _id: string; number: string; capacity: number; areaId?: string; shape: string; status: string }> }>({ queryKey: ['tables'], queryFn: () => get('/tables') });
  const [t, setT] = useState<any>(null);
  return (
    <Card title="Tables & dining areas" actions={<><Button size="sm" variant="secondary" icon={<Plus className="h-4 w-4" />} onClick={async () => { const name = await prompt({ title: 'New dining area', label: 'Area name', placeholder: 'e.g. Terrace, VIP lounge', confirmLabel: 'Add area', minLength: 2 }); if (name) post('/tables/areas', { name }).then(() => { qc.invalidateQueries({ queryKey: ['tables'] }); toast(`Area “${name}” added`); }).catch(handleError); }}>Area</Button><Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setT({ number: '', capacity: 4, areaId: data?.areas[0]?._id, shape: 'square' })}>Table</Button></>}>
      <DataTable rows={data?.tables} rowKey={(r) => r._id} onRowClick={(r) => setT(r)} columns={[{ key: 'n', header: 'Table', render: (r) => <b>T-{r.number}</b> }, { key: 'a', header: 'Area', render: (r) => data?.areas.find((a) => a._id === r.areaId)?.name ?? '—' }, { key: 'c', header: 'Seats', render: (r) => r.capacity }, { key: 's', header: 'Shape', render: (r) => r.shape }, { key: 'st', header: 'Status', render: (r) => <StatusPill status={r.status} /> }]} />
      {t && <Modal open onClose={() => setT(null)} title={t._id ? `Table ${t.number}` : 'New table'} footer={<Button onClick={() => (t._id ? patch(`/tables/${t._id}`, { number: t.number, capacity: Number(t.capacity), areaId: t.areaId, shape: t.shape }) : post('/tables', { number: t.number, capacity: Number(t.capacity), areaId: t.areaId, shape: t.shape })).then(() => { qc.invalidateQueries({ queryKey: ['tables'] }); setT(null); toast('Saved'); }).catch(handleError)}>Save</Button>}>
        <div className="grid gap-3 sm:grid-cols-2"><Field label="Number"><Input value={t.number} onChange={(e) => setT({ ...t, number: e.target.value })} /></Field><Field label="Seats"><Input type="number" value={t.capacity} onChange={(e) => setT({ ...t, capacity: e.target.value })} /></Field><Field label="Area"><Select value={t.areaId} onChange={(e) => setT({ ...t, areaId: e.target.value })}>{data?.areas.map((a) => <option key={a._id} value={a._id}>{a.name}</option>)}</Select></Field><Field label="Shape"><Select value={t.shape} onChange={(e) => setT({ ...t, shape: e.target.value })}><option value="square">Square</option><option value="round">Round</option><option value="rect">Rectangle</option></Select></Field></div>
      </Modal>}
    </Card>
  );
}

function Audit() {
  const [action, setAction] = useState('');
  const { data, isLoading } = useQuery<Array<{ _id: string; createdAt: string; actorName?: string; action: string; entity?: string; reason?: string; approvedBy?: string; meta?: unknown }>>({ queryKey: ['audit', action], queryFn: () => get('/admin/audit', { action: action || undefined }) });
  return (
    <Card title="Audit trail" actions={<Input placeholder="Filter by action, e.g. order." className="w-64" value={action} onChange={(e) => setAction(e.target.value)} />}>
      <DataTable rows={data} loading={isLoading} rowKey={(r) => r._id} columns={[{ key: 'd', header: 'When', render: (r) => dateTime(r.createdAt) }, { key: 'u', header: 'User', render: (r) => r.actorName ?? 'system' }, { key: 'a', header: 'Action', render: (r) => <code className="text-xs">{r.action}</code> }, { key: 'r', header: 'Reason', render: (r) => r.reason }, { key: 'x', header: 'Approved', render: (r) => (r.approvedBy ? <Pill color="green">approved</Pill> : null) }, { key: 'm', header: 'Details', render: (r) => <span className="line-clamp-2 max-w-xs text-xs text-ink-soft">{r.meta ? JSON.stringify(r.meta) : ''}</span> }]} />
    </Card>
  );
}

function Account() {
  const { session } = useAuth();
  const { handleError, toast } = useFeedback();
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '' });
  const [pinOpen, setPinOpen] = useState(false);
  const [mfa, setMfa] = useState<null | { secret: string; otpauthUrl: string }>(null);
  const [code, setCode] = useState('');
  return (
    <div className="grid gap-4 xl:grid-cols-3">
      <Card title="Change password"><div className="space-y-3"><Field label="Current password"><Input type="password" value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} /></Field><Field label="New password"><Input type="password" value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} /></Field><Button onClick={() => post('/auth/change-password', pw).then(() => { toast('Password changed. Other sessions were signed out.'); setPw({ currentPassword: '', newPassword: '' }); }).catch(handleError)}>Update</Button></div></Card>
      <Card title="My PIN"><div className="space-y-3"><p className="text-sm text-ink-soft">Your PIN (4–6 digits) signs you in on POS terminals and approves voids, discounts and refunds.</p><Button onClick={() => setPinOpen(true)}>Change PIN</Button></div>{pinOpen && <AccountMenu onClose={() => setPinOpen(false)} />}</Card>
      <Card title="Two-factor authentication">
        {session?.user.mfaEnabled ? <p className="text-sm"><Pill color="green">Enabled</Pill> Your account requires an authenticator code at sign-in.</p> : mfa ? (
          <div className="space-y-3 text-sm"><p>Add this key to Google Authenticator, Authy or Microsoft Authenticator:</p><code className="block break-all rounded-xl bg-page p-3">{mfa.secret}</code><Field label="6-digit code"><Input inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} /></Field><Button onClick={() => post('/auth/mfa/enable', { code }).then(() => toast('MFA enabled')).catch(handleError)}>Verify & enable</Button></div>
        ) : <div className="space-y-3"><p className="text-sm text-ink-soft">Recommended for owners, managers and accountants.</p><Button onClick={() => post<{ secret: string; otpauthUrl: string }>('/auth/mfa/setup').then(setMfa).catch(handleError)}>Set up</Button></div>}
      </Card>
    </div>
  );
}

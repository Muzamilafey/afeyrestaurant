import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { TrendingUp, Receipt, Wallet, Percent, Download, Package, AlertTriangle, FileSpreadsheet, FileDown, Printer, ClipboardList } from 'lucide-react';
import { download, get } from '@/lib/api';
import { money, titleCase } from '@/lib/format';
import { Button, Card, DataTable, Input, Modal, PageHeader, Pill, Select, Skeleton, Stat, Tabs, ErrorBox } from '@/components/ui';
import { useAuth } from '@/auth/AuthContext';
import { localOrders as readLocalOrders, type LocalOfflineOrder } from '@/lib/offline';
import { EndOfDay } from './EndOfDay';

const PALETTE = ['#07963C', '#2B5FA8', '#F4B942', '#DC4545', '#7A5AF8', '#0EA5A4', '#9CA3AF'];
const k = (c: number) => `${Math.round(c / 100).toLocaleString()}`;

function shiftDateKey(dateKey: string, days: number) {
  const date = new Date(`${dateKey}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Convert a wall-clock time in the business timezone to its UTC instant. */
function zonedTimeToUtc(dateKey: string, hour: number, minute: number, second: number, millisecond: number, timezone: string) {
  const [year, month, day] = dateKey.split('-').map(Number);
  const wanted = Date.UTC(year, month - 1, day, hour, minute, second, millisecond);
  let instant = wanted;
  const formatter = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  for (let i = 0; i < 4; i++) {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(instant)).map((p) => [p.type, p.value]));
    const observed = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
    const adjustment = wanted - observed;
    if (!adjustment) break;
    instant += adjustment;
  }
  return new Date(instant);
}

function dayStart(dateKey: string, timezone: string) {
  return zonedTimeToUtc(dateKey, 0, 0, 0, 0, timezone);
}

function dayEnd(dateKey: string, timezone: string) {
  return new Date(dayStart(shiftDateKey(dateKey, 1), timezone).getTime() - 1);
}

function useRange(timezone: string) {
  const [preset, setPreset] = useState('today');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [todayKey, setTodayKey] = useState(() => dateKeyAt(new Date(), timezone));
  useEffect(() => {
    const currentKey = dateKeyAt(new Date(), timezone);
    if (currentKey !== todayKey) {
      setTodayKey(currentKey);
      return;
    }
    const tomorrow = shiftDateKey(todayKey, 1);
    const untilTomorrow = dayStart(tomorrow, timezone).getTime() - Date.now() + 100;
    const timer = window.setTimeout(() => setTodayKey(dateKeyAt(new Date(), timezone)), Math.max(100, untilTomorrow));
    return () => window.clearTimeout(timer);
  }, [todayKey, timezone]);

  const yesterday = shiftDateKey(todayKey, -1);
  const ranges: Record<string, [Date, Date]> = {
    today: [dayStart(todayKey, timezone), dayEnd(todayKey, timezone)],
    yesterday: [dayStart(yesterday, timezone), dayEnd(yesterday, timezone)],
    '7d': [dayStart(shiftDateKey(todayKey, -6), timezone), dayEnd(todayKey, timezone)],
    '30d': [dayStart(shiftDateKey(todayKey, -29), timezone), dayEnd(todayKey, timezone)],
    custom: [dayStart(from || todayKey, timezone), dayEnd(to || from || todayKey, timezone)],
  };
  const [f, t] = ranges[preset];
  return { preset, setPreset, from, setFrom, to, setTo, query: { from: f.toISOString(), to: t.toISOString() } };
}

export default function ReportsPage() {
  const { can, session } = useAuth();
  const [tab, setTab] = useState<'sales' | 'grouped' | 'inventory' | 'kitchen' | 'eod'>(can('reports.sales') ? 'sales' : 'inventory');
  const timezone = session?.business?.settings?.timezone ?? 'Africa/Nairobi';
  const r = useRange(timezone);
  const [branch, setBranch] = useState('');
  const [outlet, setOutlet] = useState('');
  const [source, setSource] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [periodicOpen, setPeriodicOpen] = useState(false);
  const [reportFrom, setReportFrom] = useState(() => dateKeyAt(new Date(), timezone));
  const [reportTo, setReportTo] = useState(() => dateKeyAt(new Date(), timezone));
  const [reportOutlet, setReportOutlet] = useState('');
  const [reportSource, setReportSource] = useState('');
  const [reportCategory, setReportCategory] = useState('');
  const [reportSort, setReportSort] = useState<'name' | 'qty' | 'revenue'>('name');
  const [reportExport, setReportExport] = useState(false);
  const [paperSize, setPaperSize] = useState<'A4' | 'B5'>('A4');
  const [pdfOnReady, setPdfOnReady] = useState(false);
  const q = { ...r.query, branchId: branch || undefined, outlet: outlet || undefined, source: source || undefined, categoryId: categoryId || undefined };
  const periodicQuery = {
    from: dayStart(reportFrom, timezone).toISOString(), to: dayEnd(reportTo, timezone).toISOString(),
    branchId: branch || undefined, outlet: reportOutlet || undefined, source: reportSource || undefined, categoryId: reportCategory || undefined,
  };
  const periodicData = useQuery<SalesResp>({ queryKey: ['report-sales', periodicQuery], queryFn: () => get('/reports/sales', periodicQuery), enabled: periodicOpen });
  const periodicCategoryQuery = { ...periodicQuery, categoryId: undefined };
  const periodicCategoryOptions = useQuery<SalesResp>({ queryKey: ['report-sales', periodicCategoryQuery], queryFn: () => get('/reports/sales', periodicCategoryQuery), enabled: periodicOpen });
  const applyPeriodicFilters = (nextTab: 'sales' | 'grouped') => {
    setOutlet(reportOutlet);
    setSource(reportSource);
    setCategoryId(reportCategory);
    r.setPreset('custom');
    r.setFrom(reportFrom);
    r.setTo(reportTo);
    setTab(nextTab);
    setPeriodicOpen(false);
  };
  const openPeriodicPdf = () => {
    setPdfOnReady(true);
    applyPeriodicFilters('grouped');
  };
  const exportPeriodicBills = () => download('/reports/sales/export', periodicQuery, 'periodic-bill-sales.csv');
  return (
    <div>
      <PageHeader title="Reports & analytics" subtitle="Branch reports with device-only offline sales shown separately" actions={
        <>
          <Select value={r.preset} onChange={(e) => r.setPreset(e.target.value)} className="w-36"><option value="today">Today</option><option value="yesterday">Yesterday</option><option value="7d">7 days</option><option value="30d">30 days</option><option value="custom">Date filter</option></Select>
          {r.preset === 'custom' && <><Input type="date" className="w-40" value={r.from} onChange={(e) => r.setFrom(e.target.value)} /><Input type="date" className="w-40" value={r.to} onChange={(e) => r.setTo(e.target.value)} /></>}
          <Select value={outlet} onChange={(e) => setOutlet(e.target.value)} className="w-40" aria-label="Outlet"><option value="">Restaurant + bar</option><option value="restaurant">Restaurant POS</option><option value="bar">Bar POS</option></Select>
          {(session?.branches.length ?? 0) > 1 && <Select value={branch} onChange={(e) => setBranch(e.target.value)} className="w-44"><option value="">Active branch</option>{session?.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}<option value="all">All branches</option></Select>}
          {can('reports.sales') && <Button variant="secondary" icon={<ClipboardList className="h-4 w-4" />} onClick={() => { setReportOutlet(outlet); setReportSource(source); setPeriodicOpen(true); }}>Periodic report</Button>}
        </>
      } />
      <Tabs tabs={[{ id: 'sales', label: 'Sales', hidden: !can('reports.sales') }, { id: 'grouped', label: 'Grouped sales', hidden: !can('reports.sales') }, { id: 'inventory', label: 'Inventory & costs', hidden: !can('reports.inventory') }, { id: 'kitchen', label: 'Kitchen & tables', hidden: !can('reports.sales') }, { id: 'eod', label: 'End of day', hidden: !can('reports.sales', 'cash.session_view_all') }]} value={tab} onChange={setTab} />
      {tab === 'sales' && <Sales q={q} />}
      {tab === 'grouped' && <GroupedSales q={q} sort={reportSort} paperSize={paperSize} timezone={timezone} businessName={session?.business?.name ?? 'Sales report'} pdfOnReady={pdfOnReady} onPdfOpened={() => setPdfOnReady(false)} />}
      {tab === 'inventory' && <Inventory q={q} />}
      {tab === 'kitchen' && <KitchenTables q={q} />}
      {tab === 'eod' && <EndOfDay branchId={branch || undefined} />}
      <Modal open={periodicOpen} onClose={() => setPeriodicOpen(false)} title="Periodic departmental sales" size="lg" footer={<Button variant="secondary" onClick={() => setPeriodicOpen(false)}>Close</Button>}>
        <div className="periodic-report-form space-y-4">
          <div className="text-center"><h2 className="text-lg font-bold">{session?.business?.name ?? 'Sales report'}</h2><p className="text-xs uppercase tracking-wide text-ink-soft">Choose a period and report format</p></div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm font-semibold">Sales from<Input type="date" className="mt-1" max={reportTo} value={reportFrom} onChange={(e) => setReportFrom(e.target.value)} /></label>
            <label className="text-sm font-semibold">Sales to<Input type="date" className="mt-1" min={reportFrom} value={reportTo} onChange={(e) => setReportTo(e.target.value)} /></label>
          </div>
          <div className="grid gap-4 rounded-xl border border-line p-3 sm:grid-cols-2">
            <fieldset><legend className="mb-2 text-xs font-bold uppercase tracking-wide text-ink-soft">Group sales by</legend><div className="space-y-2 text-sm">
              {([{ id: 'name', label: 'Item name' }, { id: 'qty', label: 'Quantity sold' }, { id: 'revenue', label: 'Total sales' }] as const).map((option) => <label key={option.id} className="flex items-center gap-2"><input type="radio" name="periodic-sort" checked={reportSort === option.id} onChange={() => setReportSort(option.id)} />{option.label}</label>)}
            </div></fieldset>
            <div className="space-y-3">
              <label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={reportExport} onChange={(e) => setReportExport(e.target.checked)} /> Export grouped report to Excel (CSV)</label>
              <fieldset><legend className="mb-2 text-xs font-bold uppercase tracking-wide text-ink-soft">Paper size</legend><div className="flex gap-4 rounded-lg bg-warn-pale px-3 py-2 text-sm">
                {(['A4', 'B5'] as const).map((size) => <label key={size} className="flex items-center gap-2"><input type="radio" name="paper-size" checked={paperSize === size} onChange={() => setPaperSize(size)} />{size} size</label>)}
              </div></fieldset>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm font-semibold">Sale point<Select className="mt-1" value={reportOutlet} onChange={(e) => setReportOutlet(e.target.value)}><option value="">All sale points</option><option value="restaurant">Restaurant POS</option><option value="bar">Bar POS</option></Select></label>
            <label className="text-sm font-semibold">Item source<Select className="mt-1" value={reportSource} onChange={(e) => setReportSource(e.target.value)}><option value="">All sources</option><option value="pos">POS</option><option value="offline">Offline POS</option><option value="online">Online</option><option value="api">API</option><option value="qr">QR order</option></Select></label>
            <label className="text-sm font-semibold">Item category / department<Select className="mt-1" value={reportCategory} onChange={(e) => setReportCategory(e.target.value)}><option value="">All departments</option>{[...new Map((periodicCategoryOptions.data?.allItems ?? []).filter((item) => item.categoryId).map((item) => [item.categoryId!, item.category ?? 'Uncategorised'])).entries()].map(([id, name]) => <option key={id} value={id}>{name}</option>)}</Select></label>
          </div>
          <p className="text-xs text-ink-soft">CSV files open in Excel. The PDF option opens the print window; choose Save as PDF and use the selected A4 or B5 page size.</p>
          <div className="grid gap-2 sm:grid-cols-3">
            <Button variant="secondary" icon={<ClipboardList className="h-4 w-4" />} onClick={() => applyPeriodicFilters('sales')}>Sale point sales report</Button>
            <Button icon={<FileSpreadsheet className="h-4 w-4" />} disabled={periodicData.isLoading} onClick={() => {
              if (reportExport) exportGroupedCsv(periodicData.data?.allItems ?? [], reportSort, reportFrom, reportCategory);
              else applyPeriodicFilters('grouped');
              if (reportExport) setPeriodicOpen(false);
            }}>Periodic grouped sales report</Button>
            <Button variant="secondary" icon={<Download className="h-4 w-4" />} onClick={exportPeriodicBills}>Periodic bill sales report</Button>
          </div>
          <div className="flex items-center justify-between border-t border-line pt-3 text-xs text-ink-soft"><span>PDF page size: {paperSize}</span><Button size="sm" variant="ghost" icon={<FileDown className="h-4 w-4" />} onClick={openPeriodicPdf}>Save grouped report as PDF</Button></div>
        </div>
      </Modal>
    </div>
  );
}

interface SalesItem { name: string; qty: number; revenue: number; category?: string; categoryId?: string }
interface SalesResp { summary: { revenue: number; orders: number; averageOrderValue: number; discounts: number; serviceCharge: number; tax: number; refunded: number; netSales: number; voids: { count: number; value: number } }; trend: Array<{ _id: string; revenue: number; orders: number }>; hourly: Array<{ _id: number; revenue: number }>; payments: Array<{ _id: string; amount: number; count: number; manual: number }>; topItems: SalesItem[]; popularItems: SalesItem[]; allItems: SalesItem[]; categories: Array<{ category: string; revenue: number; qty: number }>; byCashier: Array<{ _id: string; name?: string; revenue: number; orders: number }>; byWaiter: Array<{ _id: string; name?: string; revenue: number; orders: number }>; byType: Array<{ _id: string; revenue: number; orders: number }>; byOutlet?: Array<{ outlet: string; revenue: number; orders: number }>; tips?: { total: number; byStaff: Array<{ userId: string; name: string; cash: number; mpesa: number; total: number; count: number }> }; refunds: Array<{ _id: string; amount: number; count: number }> }

function orderedItems(items: SalesItem[], sort: 'name' | 'qty' | 'revenue') {
  return [...items].sort(sort === 'name' ? (a, b) => a.name.localeCompare(b.name) : (a, b) => sort === 'qty' ? b.qty - a.qty : b.revenue - a.revenue);
}

function exportGroupedCsv(items: SalesItem[], sort: 'name' | 'qty' | 'revenue', date: string, categoryId?: string) {
  const rows = orderedItems(items.filter((item) => !categoryId || item.categoryId === categoryId), sort);
  const quote = (value: string | number) => `"${String(value).replaceAll('"', '""')}"`;
  const csv = [['Item', 'Category', 'Quantity sold', 'Total sales'], ...rows.map((item) => [item.name, item.category ?? '', item.qty, (item.revenue / 100).toFixed(2)])].map((row) => row.map(quote).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `grouped-sales-${date}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

function printWithPaper(size: 'A4' | 'B5') {
  const style = document.createElement('style');
  style.textContent = `@page { size: ${size} portrait; margin: 14mm 12mm; }`;
  document.head.appendChild(style);
  document.body.classList.add('print-periodic-report');
  const cleanup = () => { document.body.classList.remove('print-periodic-report'); style.remove(); };
  window.addEventListener('afterprint', cleanup, { once: true });
  window.print();
  window.setTimeout(cleanup, 1500);
}

function formatPeriodDate(value: string | undefined, timezone: string) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: timezone, dateStyle: 'medium' }).format(new Date(value ?? new Date()));
}

function dateKeyAt(value: string | Date, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(value));
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function Sales({ q }: { q: Record<string, string | undefined> }) {
  const { session } = useAuth();
  const [localOrders, setLocalOrders] = useState<LocalOfflineOrder[]>([]);
  const branchId = q.branchId === 'all' ? undefined : q.branchId ?? session?.activeBranchId ?? undefined;
  useEffect(() => {
    const refresh = () => readLocalOrders(branchId).then(setLocalOrders).catch(() => setLocalOrders([]));
    refresh();
    window.addEventListener('chili:local-orders', refresh);
    return () => window.removeEventListener('chili:local-orders', refresh);
  }, [branchId]);
  const { data, isLoading, error, refetch } = useQuery<SalesResp>({ queryKey: ['report-sales', q], queryFn: () => get('/reports/sales', q), refetchInterval: 60_000 });
  const timezone = session?.business?.settings?.timezone ?? 'Africa/Nairobi';
  const fromKey = q.from ? dateKeyAt(q.from, timezone) : dateKeyAt(new Date(), timezone);
  const toKey = q.to ? dateKeyAt(q.to, timezone) : dateKeyAt(new Date(), timezone);
  const dailyRows = useMemo(() => {
    const rows = new Map<string, { date: string; serverSales: number; serverOrders: number; devicePaid: number; devicePaidOrders: number; deviceUnpaid: number; deviceUnpaidOrders: number }>();
    const rowFor = (date: string) => {
      let row = rows.get(date);
      if (!row) { row = { date, serverSales: 0, serverOrders: 0, devicePaid: 0, devicePaidOrders: 0, deviceUnpaid: 0, deviceUnpaidOrders: 0 }; rows.set(date, row); }
      return row;
    };
    const day = new Date(`${fromKey}T00:00:00.000Z`);
    const lastDay = new Date(`${toKey}T00:00:00.000Z`);
    for (; day <= lastDay; day.setUTCDate(day.getUTCDate() + 1)) rowFor(day.toISOString().slice(0, 10));
    for (const trend of data?.trend ?? []) {
      const date = trend._id.slice(0, 10);
      const row = rowFor(date);
      row.serverSales += trend.revenue;
      row.serverOrders += trend.orders;
    }
    for (const order of localOrders) {
      if (q.source && q.source !== 'offline') continue;
      if (q.outlet && order.outlet !== q.outlet) continue;
      const date = dateKeyAt(order.paymentStatus === 'paid' ? order.paidAt ?? order.createdAt : order.createdAt, timezone);
      if (date < fromKey || date > toKey) continue;
      const row = rowFor(date);
      if (order.paymentStatus === 'paid') { row.devicePaid += order.total; row.devicePaidOrders++; }
      else { row.deviceUnpaid += order.total; row.deviceUnpaidOrders++; }
    }
    return [...rows.values()].sort((a, b) => b.date.localeCompare(a.date));
  }, [data?.trend, localOrders, timezone, fromKey, toKey, q.outlet]);
  const dailySales = <Card title="Daily sales by date"><p className="mb-3 text-xs text-ink-soft">Sales are grouped by payment date in the business timezone and do not depend on a cash drawer session. Device-only amounts are local estimates and are not sent to the server.</p><DataTable rows={dailyRows} empty="No sales or device orders in this date range" rowKey={(r) => r.date} columns={[
    { key: 'd', header: 'Date', render: (r) => r.date },
    { key: 's', header: 'Server sales', render: (r) => <span>{money(r.serverSales)} <small>({r.serverOrders})</small></span> },
    { key: 'p', header: 'Device paid (est.)', render: (r) => <span>{money(r.devicePaid)} <small>({r.devicePaidOrders})</small></span> },
    { key: 'u', header: 'Device unpaid (est.)', render: (r) => <span>{money(r.deviceUnpaid)} <small>({r.deviceUnpaidOrders})</small></span> },
    { key: 't', header: 'Total paid', render: (r) => <b>{money(r.serverSales + r.devicePaid)}</b> },
  ]} /></Card>;
  if (error) return <div className="space-y-4"><ErrorBox error={error} onRetry={() => refetch()} />{dailySales}</div>;
  if (isLoading || !data) return <div className="space-y-4"><div className="grid gap-3 md:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24" />)}<Skeleton className="h-72 md:col-span-4" /></div>{localOrders.length > 0 && dailySales}</div>;
  const s = data.summary;
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Revenue" value={money(s.revenue)} hint={`Net of tax & service: ${money(s.netSales)}`} icon={<TrendingUp className="h-5 w-5" />} />
        <Stat label="Orders" value={s.orders} hint={`Avg ${money(s.averageOrderValue)}`} icon={<Receipt className="h-5 w-5" />} />
        <Stat label="Discounts" value={money(s.discounts)} hint={`Voids: ${s.voids.count} (${money(s.voids.value)})`} icon={<Percent className="h-5 w-5" />} tone="yellow" />
        <Stat label="Refunds" value={money(s.refunded)} hint={`Tax collected ${money(s.tax)}`} icon={<Wallet className="h-5 w-5" />} tone={s.refunded ? 'red' : 'default'} />
      </div>
      {dailySales}
      <div className="grid gap-4 xl:grid-cols-3">
        <Card title="Sales trend" className="xl:col-span-2" actions={<Button size="sm" variant="secondary" icon={<Download className="h-4 w-4" />} onClick={() => download('/reports/sales/export', q, 'sales.csv')}>CSV</Button>}>
          <div className="h-64"><ResponsiveContainer><AreaChart data={data.trend}><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#07963C" stopOpacity={0.35} /><stop offset="100%" stopColor="#07963C" stopOpacity={0} /></linearGradient></defs><CartesianGrid stroke="#E4E8E5" vertical={false} /><XAxis dataKey="_id" tick={{ fontSize: 11 }} /><YAxis tickFormatter={k} tick={{ fontSize: 11 }} width={60} /><Tooltip formatter={(v: number) => money(v)} /><Area dataKey="revenue" stroke="#07963C" fill="url(#g)" strokeWidth={2} /></AreaChart></ResponsiveContainer></div>
        </Card>
        <Card title="Payment methods">
          <div className="h-48"><ResponsiveContainer><PieChart><Pie data={data.payments} dataKey="amount" nameKey="_id" innerRadius={45} outerRadius={75} paddingAngle={2}>{data.payments.map((_, i) => <Cell key={i} fill={PALETTE[i % PALETTE.length]} />)}</Pie><Tooltip formatter={(v: number) => money(v)} /></PieChart></ResponsiveContainer></div>
          <ul className="space-y-1 text-sm">{data.payments.map((p, i) => <li key={p._id} className="flex justify-between"><span className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full" style={{ background: PALETTE[i % PALETTE.length] }} />{p._id === 'mpesa' ? 'M-Pesa' : titleCase(p._id)} ({p.count}){p.manual ? <Pill color="yellow">{p.manual} manual</Pill> : null}</span><b>{money(p.amount)}</b></li>)}</ul>
        </Card>
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Hourly sales"><div className="h-56"><ResponsiveContainer><BarChart data={data.hourly}><CartesianGrid stroke="#E4E8E5" vertical={false} /><XAxis dataKey="_id" tickFormatter={(h) => `${h}:00`} tick={{ fontSize: 11 }} /><YAxis tickFormatter={k} tick={{ fontSize: 11 }} width={60} /><Tooltip formatter={(v: number) => money(v)} labelFormatter={(h) => `${h}:00`} /><Bar dataKey="revenue" fill="#07963C" radius={[6, 6, 0, 0]} /></BarChart></ResponsiveContainer></div></Card>
        <Card title="Revenue by category"><div className="h-56"><ResponsiveContainer><BarChart data={data.categories} layout="vertical"><XAxis type="number" tickFormatter={k} tick={{ fontSize: 11 }} /><YAxis type="category" dataKey="category" width={100} tick={{ fontSize: 11 }} /><Tooltip formatter={(v: number) => money(v)} /><Bar dataKey="revenue" fill="#2B5FA8" radius={[0, 6, 6, 0]} /></BarChart></ResponsiveContainer></div></Card>
      </div>
      <div className="grid gap-4 xl:grid-cols-3">
        <Card title="Foods & drinks most ordered" className="xl:col-span-1"><DataTable rows={data.popularItems} rowKey={(r) => r.name} columns={[{ key: 'n', header: 'Item', render: (r) => r.name }, { key: 'q', header: 'Qty', render: (r) => r.qty }, { key: 'r', header: 'Revenue', render: (r) => money(r.revenue) }]} /></Card>
        <Card title="Top revenue items" className="xl:col-span-1"><DataTable rows={data.topItems} rowKey={(r) => r.name} columns={[{ key: 'n', header: 'Item', render: (r) => r.name }, { key: 'q', header: 'Qty', render: (r) => r.qty }, { key: 'r', header: 'Revenue', render: (r) => money(r.revenue) }]} /></Card>
        <Card title="By cashier"><DataTable rows={data.byCashier} rowKey={(r) => String(r._id)} columns={[{ key: 'n', header: 'Cashier', render: (r) => r.name ?? '—' }, { key: 'o', header: 'Orders', render: (r) => r.orders }, { key: 'r', header: 'Revenue', render: (r) => money(r.revenue) }]} /></Card>
        <Card title={`Tips · ${money(data.tips?.total ?? 0)}`}><DataTable rows={data.tips?.byStaff ?? []} rowKey={(r) => r.userId} empty="No tips in this period" columns={[{ key: 'n', header: 'Staff', render: (r) => r.name }, { key: 'c', header: 'Cash', render: (r) => money(r.cash) }, { key: 'm', header: 'M-Pesa', render: (r) => money(r.mpesa) }, { key: 't', header: 'Total', render: (r) => <b>{money(r.total)}</b> }]} /></Card>
        <Card title="By outlet"><DataTable rows={data.byOutlet ?? []} rowKey={(r) => r.outlet} columns={[{ key: 'n', header: 'Outlet', render: (r) => (r.outlet === 'bar' ? 'Bar POS' : 'Restaurant POS') }, { key: 'o', header: 'Orders', render: (r) => r.orders }, { key: 'r', header: 'Revenue', render: (r) => money(r.revenue) }]} /></Card>
        <Card title="By waiter"><DataTable rows={data.byWaiter} rowKey={(r) => String(r._id)} columns={[{ key: 'n', header: 'Waiter', render: (r) => r.name ?? '—' }, { key: 'o', header: 'Orders', render: (r) => r.orders }, { key: 'r', header: 'Revenue', render: (r) => money(r.revenue) }]} /></Card>
      </div>
    </div>
  );
}

function GroupedSales({ q, sort, paperSize, timezone, businessName, pdfOnReady, onPdfOpened }: { q: Record<string, string | undefined>; sort: 'name' | 'qty' | 'revenue'; paperSize: 'A4' | 'B5'; timezone: string; businessName: string; pdfOnReady: boolean; onPdfOpened: () => void }) {
  const { data, isLoading, error, refetch } = useQuery<SalesResp>({ queryKey: ['report-sales', q], queryFn: () => get('/reports/sales', q) });
  useEffect(() => {
    if (!pdfOnReady) return;
    if (error) { onPdfOpened(); return; }
    if (isLoading || !data) return;
    const timer = window.setTimeout(() => { printWithPaper(paperSize); onPdfOpened(); }, 100);
    return () => window.clearTimeout(timer);
  }, [pdfOnReady, isLoading, data, error, paperSize, onPdfOpened]);
  if (error) return <ErrorBox error={error} onRetry={() => refetch()} />;
  if (isLoading || !data) return <Skeleton className="h-72" />;
  const items = orderedItems((data.allItems ?? []).filter((item) => !q.categoryId || item.categoryId === q.categoryId), sort);
  return (
    <div className="periodic-print-area space-y-4">
      <header className="periodic-print-heading">
        <p className="periodic-print-business">{businessName}</p>
        <h1>Periodic grouped sales report</h1>
        <p>{formatPeriodDate(q.from, timezone)} - {formatPeriodDate(q.to, timezone)}</p>
        <p className="periodic-print-filters">{q.outlet ? titleCase(q.outlet) : 'All sale points'} | {q.source ? titleCase(q.source) : 'All sources'} | {items.find((item) => item.categoryId === q.categoryId)?.category ?? (q.categoryId ? 'Selected department' : 'All departments')}</p>
        <p className="periodic-print-generated">Generated {new Intl.DateTimeFormat('en-GB', { timeZone: timezone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date())}</p>
      </header>
      <div className="periodic-print-summary grid gap-3 sm:grid-cols-3">
        <div><span>Items</span><strong>{items.length}</strong></div>
        <div><span>Quantity sold</span><strong>{items.reduce((sum, item) => sum + item.qty, 0).toLocaleString()}</strong></div>
        <div><span>Total sales</span><strong>{money(items.reduce((sum, item) => sum + item.revenue, 0))}</strong></div>
      </div>
      <Card title="Sales by item" actions={<><Button size="sm" variant="secondary" icon={<Download className="h-4 w-4" />} onClick={() => exportGroupedCsv(items, sort, dateKeyAt(q.to ?? new Date(), timezone), q.categoryId)}>CSV</Button><Button size="sm" variant="secondary" icon={<FileDown className="h-4 w-4" />} onClick={() => printWithPaper(paperSize)}>Save / print PDF</Button></>}>
        <p className="mb-3 text-xs text-ink-soft">Grouped by item, sorted by {sort === 'name' ? 'name' : sort === 'qty' ? 'quantity sold' : 'total sales'}.</p>
        <DataTable rows={items} empty="No item sales in this period" rowKey={(item) => item.name + (item.categoryId ?? '')} columns={[
          { key: 'n', header: 'Item', render: (item) => item.name },
          { key: 'c', header: 'Category / department', render: (item) => item.category ?? 'Uncategorised' },
          { key: 'q', header: 'Qty sold', render: (item) => item.qty },
          { key: 'r', header: 'Total sales', render: (item) => <b>{money(item.revenue)}</b> },
        ]} />
      </Card>
    </div>
  );
}

function Inventory({ q }: { q: Record<string, string | undefined> }) {
  const { data, isLoading, error } = useQuery<{ valuation: { total: number; items: Array<{ ingredient: string; qty: number; unit: string; value: number }> }; cogs: number; wastageCost: number; complimentaryCost: number; consumption: Array<{ ingredient: string; unit: string; type: string; qty: number; cost: number }>; wastage: Array<{ ingredient: string; unit: string; type: string; qty: number; cost: number }>; barVariance: Array<{ ingredient: string; unit: string; theoreticalUsage: number; countVariance: number; variancePct: number | null }>; lowStock: Array<{ name: string; qty: number; unit: string; min: number }> }>({ queryKey: ['report-inv', q], queryFn: () => get('/reports/inventory', q) });
  if (error) return <ErrorBox error={error} />;
  if (isLoading || !data) return <Skeleton className="h-72" />;
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Stock value" value={money(Math.round(data.valuation.total))} icon={<Package className="h-5 w-5" />} />
        <Stat label="Cost of goods sold" value={money(Math.round(data.cogs))} icon={<TrendingUp className="h-5 w-5" />} />
        <Stat label="Wastage cost" value={money(Math.round(data.wastageCost))} icon={<AlertTriangle className="h-5 w-5" />} tone="red" />
        <Stat label="Low stock items" value={data.lowStock.length} icon={<AlertTriangle className="h-5 w-5" />} tone={data.lowStock.length ? 'yellow' : 'default'} />
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Ingredient consumption"><DataTable rows={data.consumption} rowKey={(r) => r.ingredient + r.type} columns={[{ key: 'i', header: 'Ingredient', render: (r) => r.ingredient }, { key: 't', header: 'Type', render: (r) => titleCase(r.type) }, { key: 'q', header: 'Qty', render: (r) => `${Math.round(r.qty)} ${r.unit}` }, { key: 'c', header: 'Cost', render: (r) => money(Math.round(r.cost)) }]} /></Card>
        <Card title="Bar consumption vs count variance"><DataTable rows={data.barVariance} rowKey={(r) => r.ingredient} columns={[{ key: 'i', header: 'Item', render: (r) => r.ingredient }, { key: 'u', header: 'Theoretical usage', render: (r) => `${Math.round(r.theoreticalUsage)} ${r.unit}` }, { key: 'v', header: 'Count variance', render: (r) => `${Math.round(r.countVariance)} ${r.unit}` }, { key: 'p', header: '%', render: (r) => (r.variancePct === null ? '—' : <Pill color={Math.abs(r.variancePct) > 5 ? 'red' : 'green'}>{r.variancePct}%</Pill>) }]} /></Card>
        <Card title="Wastage"><DataTable rows={data.wastage} rowKey={(r) => r.ingredient + r.type} columns={[{ key: 'i', header: 'Ingredient', render: (r) => r.ingredient }, { key: 't', header: 'Type', render: (r) => titleCase(r.type) }, { key: 'q', header: 'Qty', render: (r) => `${Math.round(r.qty)} ${r.unit}` }, { key: 'c', header: 'Cost', render: (r) => money(Math.round(r.cost)) }]} /></Card>
        <Card title="Low stock"><DataTable rows={data.lowStock} rowKey={(r) => r.name} columns={[{ key: 'n', header: 'Item', render: (r) => r.name }, { key: 'q', header: 'On hand', render: (r) => `${Math.round(r.qty)} ${r.unit}` }, { key: 'm', header: 'Min', render: (r) => r.min }]} /></Card>
      </div>
      <Card title="Stock valuation"><DataTable rows={data.valuation.items} rowKey={(r) => r.ingredient} columns={[{ key: 'i', header: 'Ingredient', render: (r) => r.ingredient }, { key: 'q', header: 'Qty', render: (r) => `${Math.round(r.qty * 100) / 100} ${r.unit}` }, { key: 'v', header: 'Value', render: (r) => money(Math.round(r.value)) }]} /></Card>
    </div>
  );
}

function KitchenTables({ q }: { q: Record<string, string | undefined> }) {
  const kitchen = useQuery<Array<{ _id: string; tickets: number; avgMinutes: number; maxMinutes: number; over15: number }>>({ queryKey: ['report-kitchen', q], queryFn: () => get('/reports/kitchen', q) });
  const tables = useQuery<{ tables: number; rows: Array<{ _id: string; table: string; turns: number; revenue: number; guests: number; avgMinutes: number }> }>({ queryKey: ['report-tables', q], queryFn: () => get('/reports/tables', q) });
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card title="Preparation times"><DataTable rows={kitchen.data} loading={kitchen.isLoading} rowKey={(r) => r._id} columns={[{ key: 's', header: 'Station', render: (r) => titleCase(r._id) }, { key: 't', header: 'Tickets', render: (r) => r.tickets }, { key: 'a', header: 'Average', render: (r) => `${Math.round(r.avgMinutes)} min` }, { key: 'm', header: 'Slowest', render: (r) => `${Math.round(r.maxMinutes)} min` }, { key: 'o', header: '> 15 min', render: (r) => r.over15 }]} /></Card>
      <Card title={`Table turnover (${tables.data?.tables ?? 0} tables)`}><DataTable rows={tables.data?.rows} loading={tables.isLoading} rowKey={(r) => String(r._id)} columns={[{ key: 't', header: 'Table', render: (r) => r.table }, { key: 'n', header: 'Turns', render: (r) => r.turns }, { key: 'g', header: 'Guests', render: (r) => r.guests }, { key: 'd', header: 'Avg stay', render: (r) => `${Math.round(r.avgMinutes)} min` }, { key: 'r', header: 'Revenue', render: (r) => money(r.revenue) }]} /></Card>
    </div>
  );
}

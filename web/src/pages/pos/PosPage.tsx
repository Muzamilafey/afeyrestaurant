import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { Utensils, Beef, Salad, Sandwich, CupSoda, Beer, Martini as MartiniIcon, Wine, Pizza, Coffee, IceCream, Fish, Soup, Cake, Croissant, Drumstick, Egg, Apple, Citrus, GlassWater, LayoutGrid, Users, type LucideIcon, Search, ScanBarcode, Trash2, Minus, Plus, Send, PauseCircle, PlayCircle, ArrowRightLeft, Merge, Split, Printer, Percent, Ban, UtensilsCrossed, ShoppingBag, Bike, Martini, ChefHat, StickyNote, UserRound, CloudOff, QrCode, History, X, CheckCircle2 } from 'lucide-react';
import { useAuth } from '@/auth/AuthContext';
import { useFeedback } from '@/components/feedback';
import { Button, Input, Modal, Pill, Select, Skeleton, StatusPill, cx, Empty, Field } from '@/components/ui';
import { ApiError, get, post, patch } from '@/lib/api';
import { money, uuid, toCents, TAKEAWAY_CONTAINER_PRICE_CENTS, orderNumber } from '@/lib/format';
import { cacheCatalog, cachedCatalog, cacheTables, cachedTables, localOrders as getLocalOrders, queueOfflineOrder, saveLocalOrder, terminalId, type LocalOfflineOrder } from '@/lib/offline';
import { printReceipt, type ReceiptDoc } from '@/lib/printing';
import { pickReceiptPrinter } from '@/lib/till';
import { useOnline } from '@/lib/connectivity';
import { OfflinePayDialog, type OfflinePayment } from './OfflinePayDialog';
import { AssignRiderDialog, type DeliveryDetails } from './AssignRiderDialog';
import { SoldOutDialog } from '@/components/SoldOutDialog';
import { publishDisplay } from '@/lib/customerDisplay';
import { ProductCard, ProductImage } from './ProductCard';
import { ModifierDialog } from './ModifierDialog';
import { PaymentDialog, ReceiptPanel } from './PaymentDialog';
import type { Catalog, DraftLine, Order, Product } from './types';

const KIND_FILTERS = [
  { id: 'all', label: 'All' }, { id: 'food', label: 'Food' }, { id: 'soft_drink', label: 'Soft drinks' }, { id: 'alcohol', label: 'Alcoholic' },
  { id: 'cocktail', label: 'Cocktails' }, { id: 'beer', label: 'Beer' }, { id: 'wine', label: 'Wine' }, { id: 'spirit', label: 'Spirits' }, { id: 'other', label: 'Other' },
];
const ALCOHOL = ['alcohol', 'cocktail', 'beer', 'wine', 'spirit'];
const QUICK_CATEGORIES = [
  { id: 'quick:breakfast', name: 'Breakfast', icon: 'croissant', tone: 'bg-amber-50 text-amber-700' },
  { id: 'quick:lunch', name: 'Lunch', icon: 'utensils', tone: 'bg-orange-50 text-orange-700' },
  { id: 'quick:drinks', name: 'Drinks', icon: 'cup-soda', tone: 'bg-sky-50 text-sky-700' },
  { id: 'quick:snacks', name: 'Snacks', icon: 'sandwich', tone: 'bg-violet-50 text-violet-700' },
] as const;
const MODES = [
  { id: 'dine_in', label: 'Dine-in', icon: UtensilsCrossed },
  { id: 'takeaway', label: 'Takeaway', icon: ShoppingBag },
  { id: 'delivery', label: 'Delivery', icon: Bike },
  { id: 'bar_counter', label: 'Bar', icon: Martini },
] as const;

/** Curated category icons (importing the whole icon set would bloat the POS bundle). */
const CATEGORY_ICONS: Record<string, LucideIcon> = {
  utensils: Utensils, beef: Beef, salad: Salad, sandwich: Sandwich, 'cup-soda': CupSoda, beer: Beer, martini: MartiniIcon, wine: Wine, pizza: Pizza, coffee: Coffee,
  'ice-cream': IceCream, fish: Fish, soup: Soup, cake: Cake, croissant: Croissant, drumstick: Drumstick, egg: Egg, apple: Apple, citrus: Citrus, 'glass-water': GlassWater, 'layout-grid': LayoutGrid,
};
export const CATEGORY_ICON_NAMES = Object.keys(CATEGORY_ICONS);
function CategoryIcon({ name, className }: { name: string; className?: string }) {
  const I = CATEGORY_ICONS[name] ?? Utensils;
  return <I className={className} />;
}
function productCategoryIds(product: Product) {
  return product.categoryIds?.length ? product.categoryIds : [product.categoryId];
}
function isQuickCategory(id: string, product: Product, categories: Array<{ name: string; kind: string }> = []) {
  const categoryName = categories.map((category) => category.name.toLowerCase()).join(' ');
  const productName = product.name.toLowerCase();
  const kinds = categories.map((category) => category.kind);
  const breakfast = /breakfast|morning/.test(categoryName) || /\b(egg|omelet|omelette|pancake|waffle|toast|porridge|oatmeal|mandazi|croissant|sausage)\b/.test(productName);
  const snack = /snack|starter|side|dessert|pastry|bakery/.test(categoryName) || /\b(chips|fries|samosa|nuggets|cake|cookie|crisps|popcorn|mandazi|spring roll)\b/.test(productName);
  if (id === 'quick:breakfast') return breakfast;
  if (id === 'quick:lunch') return /lunch|mains?|grill|pizza|burger|main course/.test(categoryName) || (kinds.includes('food') && !breakfast && !snack);
  if (id === 'quick:drinks') return kinds.some((kind) => kind === 'soft_drink' || ALCOHOL.includes(kind)) || /drink|beverage|bar|coffee|tea|juice|soda|water/.test(categoryName) || /\b(tea|coffee|juice|soda|water|cola|lemonade)\b/.test(productName);
  if (id === 'quick:snacks') return snack;
  return false;
}

export type Outlet = 'restaurant' | 'bar';
/** Service modes offered on each POS (further limited by the branch's enabled modes). The first one is the default. */
const OUTLET_MODES: Record<Outlet, string[]> = { restaurant: ['dine_in', 'takeaway', 'delivery'], bar: ['bar_counter', 'dine_in', 'takeaway'] };

interface TablesResp { tables: Array<{ _id: string; number: string; status: string; capacity: number; orders: Array<{ id: string; number: string; outlet?: Outlet; waiterName?: string; total: number; itemCount: number; qr?: boolean; qrPending?: boolean }>; itemCount: number; progress: number }>; takeaway: Array<{ id: string; number: string; type: string; outlet?: Outlet; status: string; waiterName?: string; total: number; itemCount: number; progress: number }> }

/**
 * Point of sale. The restaurant and the bar each have their own POS (/pos and /bar-pos): its own part of the menu,
 * service modes and open orders. Orders remember which POS took them, for the open-order lists and sales reports.
 */
export default function PosPage({ outlet = 'restaurant' }: { outlet?: Outlet }) {
  const { branch, session, can, logout, terminalToken } = useAuth();
  const { toast, handleError, withApproval, confirm , prompt } = useFeedback();
  const qc = useQueryClient();
  const online = useOnline();
  const [params, setParams] = useSearchParams();
  const branchId = branch?.id ?? '';

  // ── Catalogue with offline fallback ──
  const [offlineCatalog, setOfflineCatalog] = useState<{ savedAt: string; data: Catalog } | null>(null);
  const catalogQ = useQuery<Catalog>({
    queryKey: ['catalog', branchId],
    queryFn: async () => {
      const c = await get<Catalog>('/menu/catalog');
      cacheCatalog(branchId, c).catch(() => undefined);
      return c;
    },
    enabled: !!branchId,
    refetchInterval: 60_000,
    retry: 1,
  });
  useEffect(() => {
    if (catalogQ.isError && branchId) cachedCatalog<Catalog>(branchId).then(setOfflineCatalog);
  }, [catalogQ.isError, branchId]);
  const catalog = catalogQ.data ?? offlineCatalog?.data;
  const usingCache = !catalogQ.data && !!offlineCatalog;

  const [offlineTables, setOfflineTables] = useState<{ savedAt: string; data: TablesResp } | null>(null);
  const tablesQ = useQuery<TablesResp>({
    queryKey: ['tables', branchId],
    queryFn: async () => {
      const data = await get<TablesResp>('/tables');
      cacheTables(branchId, data).catch(() => undefined);
      return data;
    },
    enabled: !!branchId && online,
    refetchInterval: 20_000,
  });
  useEffect(() => {
    setOfflineTables(null);
    if (branchId) cachedTables<TablesResp>(branchId).then(setOfflineTables).catch(() => setOfflineTables(null));
  }, [branchId]);
  const [deviceOrders, setDeviceOrders] = useState<LocalOfflineOrder[]>([]);
  useEffect(() => {
    if (!branchId) { setDeviceOrders([]); return; }
    const refresh = () => getLocalOrders(branchId).then(setDeviceOrders).catch(() => setDeviceOrders([]));
    refresh();
    window.addEventListener('chili:local-orders', refresh);
    return () => window.removeEventListener('chili:local-orders', refresh);
  }, [branchId]);

  // ── Current order: either a local draft or a server order ──
  const orderId = params.get('order');
  const orderQ = useQuery<{ order: Order }>({ queryKey: ['order', orderId], queryFn: () => get(`/orders/${orderId}`), enabled: !!orderId });
  const order = orderQ.data?.order ?? null;
  const modes = useMemo(() => {
    const enabled = (branch?.settings?.enabledModes as string[] | undefined) ?? ['dine_in', 'takeaway', 'delivery', 'bar_counter'];
    const list = OUTLET_MODES[outlet].filter((m) => enabled.includes(m));
    return list.length ? list : ['takeaway'];
  }, [branch, outlet]);
  const [mode, setMode] = useState<string>(() => session?.user.role?.key === 'waiter' && outlet === 'restaurant' ? 'dine_in' : modes[0]);
  // Switching between the restaurant and bar POS (same page component): reset to that POS's default mode.
  useEffect(() => { setMode(session?.user.role?.key === 'waiter' && outlet === 'restaurant' ? 'dine_in' : modes[0]); }, [outlet, session?.user.role?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Off: only this POS's part of the menu (bar = categories prepared at the bar). On: the whole menu. */
  const [fullMenu, setFullMenu] = useState(false);
  const [soldOutOpen, setSoldOutOpen] = useState(false);
  useEffect(() => { setFullMenu(false); setCategory('all'); setKind('all'); }, [outlet]);
  const [tableId, setTableId] = useState<string>(params.get('table') ?? '');
  const [takeawayContainers, setTakeawayContainers] = useState(0);
  useEffect(() => setTakeawayContainers(order?.takeawayContainers ?? 0), [order?._id, order?.takeawayContainers]);
  const [draft, setDraft] = useState<DraftLine[]>([]);
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [category, setCategory] = useState<string>('all');
  const [kind, setKind] = useState('all');
  const [q, setQ] = useState('');
  const [quickQty, setQuickQty] = useState('');
  const [modFor, setModFor] = useState<Product | null>(null);
  const [paying, setPaying] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [dialog, setDialog] = useState<null | 'transfer' | 'merge' | 'split' | 'held' | 'customer' | 'recent'>(null);
  /** New dine-in orders choose a table before the product workspace. */
  const [pickTableFor, setPickTableFor] = useState<null | 'new' | 'send' | 'pay'>(() => session?.user.role?.key === 'waiter' && !params.get('order') && !params.get('table') ? 'new' : null);
  /** Delivery: confirm the address and assign a rider before the order is placed. */
  const [pickRiderFor, setPickRiderFor] = useState<null | 'send' | 'pay'>(null);
  const [offlineReceipt, setOfflineReceipt] = useState<Order | null>(null);
  const [offlineOrderSaved, setOfflineOrderSaved] = useState<LocalOfflineOrder | null>(null);
  const [sentConfirmation, setSentConfirmation] = useState<{ number: string; message: string } | null>(null);
  const ordersToLockAfterBill = useRef(new Set<string>());
  const [showDeviceOrders, setShowDeviceOrders] = useState(false);
  // Narrow screens open the order panel as a bottom sheet.
  const [showCart, setShowCart] = useState(false);
  const cartTriggerRef = useRef<HTMLButtonElement>(null);
  const cartBackRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const waiter = session?.user.role?.key === 'waiter';
  const closeCart = useCallback(() => {
    setShowCart(false);
    window.requestAnimationFrame(() => cartTriggerRef.current?.focus());
  }, []);

  useEffect(() => {
    if (!showCart) return;
    const focusCloseButton = window.requestAnimationFrame(() => cartBackRef.current?.focus());
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') closeCart(); };
    window.addEventListener('keydown', closeOnEscape);
    return () => { window.cancelAnimationFrame(focusCloseButton); window.removeEventListener('keydown', closeOnEscape); };
  }, [closeCart, showCart]);

  useEffect(() => {
    if (!sentConfirmation) return;
    const timeout = window.setTimeout(() => setSentConfirmation(null), 4400);
    return () => window.clearTimeout(timeout);
  }, [sentConfirmation]);

  useEffect(() => {
    if (params.get('pay') === '1' && order && ['open', 'held'].includes(order.status)) {
      if (can('payments.receive')) setPaying(true);
      const next = new URLSearchParams(params);
      next.delete('pay');
      setParams(next, { replace: true });
    }
  }, [params, order, can, setParams]);

  useEffect(() => {
    const t = params.get('table');
    if (t && !orderId) {
      setTableId(t);
      setMode('dine_in');
    }
  }, [params, orderId]);

  useEffect(() => {
    if (params.get('start') !== 'table') return;
    const next = new URLSearchParams(params);
    next.delete('start');
    next.delete('order');
    next.delete('table');
    setParams(next, { replace: true });
    setTableId('');
    setMode('dine_in');
    setDraft([]);
    setPickTableFor('new');
  }, [params, setParams]);

  useEffect(() => {
    if (!offlineOrderSaved && !orderId && !order && !params.get('table') && mode === 'dine_in' && !tableId && (waiter || tablesQ.isSuccess || (!online && !!offlineTables)) && !pickTableFor) {
      setPickTableFor('new');
    }
  }, [offlineOrderSaved, orderId, order, params, mode, tableId, online, offlineTables, tablesQ.isSuccess, pickTableFor, waiter]);

  const categoriesById = useMemo(() => new Map(catalog?.categories.map((c) => [c._id, c]) ?? []), [catalog]);
  const productsById = useMemo(() => new Map(catalog?.products.map((product) => [product._id, product]) ?? []), [catalog]);
  // The primary category controls prep station and outlet; extra categories only add menu placements.
  const inOutlet = (categoryId: string) => (categoriesById.get(categoryId)?.station === 'bar') === (outlet === 'bar');
  const outletProducts = useMemo(() => (catalog?.products ?? []).filter((p) => fullMenu || inOutlet(p.categoryId)), [catalog, fullMenu, outlet, categoriesById]); // eslint-disable-line react-hooks/exhaustive-deps
  const outletCategories = useMemo(() => (catalog?.categories ?? []).filter((c) => outletProducts.some((p) => productCategoryIds(p).includes(c._id))), [catalog, outletProducts]);
  const soldOutCount = (catalog?.products ?? []).filter((p) => p.status === 'sold_out').length;
  const kindFilters = KIND_FILTERS.filter((k) => k.id === 'all' || outletProducts.some((p) => { const ck = categoriesById.get(p.categoryId)?.kind ?? ''; return k.id === 'alcohol' ? ALCOHOL.includes(ck) : ck === k.id; }));
  const products = useMemo(() => {
    if (!catalog) return [];
    const term = q.trim().toLowerCase();
    return outletProducts.filter((p) => {
      const c = categoriesById.get(p.categoryId);
      const productCategories = productCategoryIds(p).map((id) => categoriesById.get(id)).filter((item): item is NonNullable<typeof item> => !!item);
      if (category !== 'all' && (category.startsWith('quick:') ? !isQuickCategory(category, p, productCategories) : !productCategoryIds(p).includes(category))) return false;
      if (kind !== 'all' && !(kind === 'alcohol' ? ALCOHOL.includes(c?.kind ?? '') : c?.kind === kind)) return false;
      if (term && !(p.name.toLowerCase().includes(term) || p.sku?.toLowerCase() === term || p.barcode === term || p.plu === term)) return false;
      return true;
    });
  }, [outletProducts, category, kind, q, categoriesById]);

  const setOrder = (id: string | null) => {
    const next = new URLSearchParams(params);
    if (id) next.set('order', id);
    else next.delete('order');
    next.delete('table');
    setParams(next, { replace: true });
  };
  const resetDraft = () => {
    setDraft([]);
    setCustomerName('');
    setCustomerPhone('');
    setDeliveryAddress('');
    setTableId('');
    setTakeawayContainers(0);
  };

  const stationFor = (p: Product) => categoriesById.get(p.categoryId)?.station ?? 'kitchen';
  const containerUnitPrice = (branch?.settings?.takeawayContainerPrice as number | undefined) ?? TAKEAWAY_CONTAINER_PRICE_CENTS;
  async function updateTakeawayContainers(value: number) {
    const qty = Math.max(0, Math.min(100, Math.trunc(Number.isFinite(value) ? value : 0)));
    setTakeawayContainers(qty);
    if (!order) return;
    try {
      const updated = await patch<Order>(`/orders/${order._id}`, { takeawayContainers: qty });
      qc.setQueryData(['order', order._id], { order: updated });
    } catch (e) {
      setTakeawayContainers(order.takeawayContainers ?? 0);
      handleError(e);
    }
  }
  const qtyInCart = (pid: string) => (order ? order.items.filter((i) => i.productId === pid && !i.voided && i.status === 'new').reduce((s, i) => s + i.qty, 0) : draft.filter((d) => d.productId === pid).reduce((s, d) => s + d.qty, 0));

  async function addLine(line: DraftLine) {
    if (!order) {
      setDraft((d) => {
        const same = d.find((x) => x.productId === line.productId && !x.modifiers.length && !line.modifiers.length && !x.notes && !line.notes && x.variant === line.variant);
        return same ? d.map((x) => (x === same ? { ...x, qty: x.qty + line.qty } : x)) : [...d, line];
      });
      return;
    }
    try {
      await withApproval((approval) => post(`/orders/${order._id}/items`, { items: [{ productId: line.productId, qty: line.qty, variant: line.variant, modifiers: line.modifiers.map(({ groupId, optionId }) => ({ groupId, optionId })), notes: line.notes, lineId: line.lineId, ageCheckConfirmed: line.ageCheckConfirmed }], approval }));
      qc.invalidateQueries({ queryKey: ['order', order._id] });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'INSUFFICIENT_STOCK') {
        const shortages = (e.details as { shortages: Array<{ name: string }> }).shortages.map((s) => s.name).join(', ');
        const c = await confirm({ title: 'Insufficient stock', message: `Not enough ${shortages}. Sell anyway with manager override?`, reason: true, confirmLabel: 'Override' });
        if (c.ok) {
          try {
            await withApproval((approval) => post(`/orders/${order._id}/items`, { items: [{ productId: line.productId, qty: line.qty, variant: line.variant, modifiers: line.modifiers.map(({ groupId, optionId }) => ({ groupId, optionId })), notes: line.notes, lineId: line.lineId, ageCheckConfirmed: line.ageCheckConfirmed }], overrideStockReason: c.reason, approval }));
            qc.invalidateQueries({ queryKey: ['order', order._id] });
          } catch (err) {
            handleError(err);
          }
        }
      } else handleError(e);
    }
  }

  function quickAdd(p: Product) {
    if (p.modifierGroupIds.length || p.variants.length || p.ageRestricted) return setModFor(p);
    addLine({ lineId: uuid(), productId: p._id, name: p.name, qty: Math.max(1, Number(quickQty) || 1), unitPrice: p.currentPrice, modifiers: [], station: stationFor(p) });
    setQuickQty('');
  }
  async function dec(p: Product) {
    if (!order) {
      setDraft((d) => {
        const idx = [...d].reverse().findIndex((x) => x.productId === p._id);
        if (idx < 0) return d;
        const i = d.length - 1 - idx;
        return d[i].qty > 1 ? d.map((x, j) => (j === i ? { ...x, qty: x.qty - 1 } : x)) : d.filter((_, j) => j !== i);
      });
      return;
    }
    const line = [...order.items].reverse().find((i) => i.productId === p._id && i.status === 'new' && !i.voided);
    if (line) await changeQty(line.lineId, line.qty - 1);
  }
  async function changeQty(lineId: string, qty: number) {
    if (!order) {
      setDraft((d) => (qty <= 0 ? d.filter((x) => x.lineId !== lineId) : d.map((x) => (x.lineId === lineId ? { ...x, qty } : x))));
      return;
    }
    try {
      if (qty <= 0) await post(`/orders/${order._id}/items/${lineId}/void`, { reason: 'Removed before sending' });
      else await patch(`/orders/${order._id}/items/${lineId}`, { qty });
      qc.invalidateQueries({ queryKey: ['order', order._id] });
    } catch (e) {
      handleError(e);
    }
  }
  async function voidLine(lineId: string, name: string) {
    if (!order) return changeQty(lineId, 0);
    const c = await confirm({ title: `Void ${name.toLocaleUpperCase()}?`, message: 'Voids are recorded with your name and reason. Items already sent to the kitchen/bar need manager approval.', reason: true, danger: true, confirmLabel: 'Void item' });
    if (!c.ok) return;
    try {
      await withApproval((approval) => post(`/orders/${order._id}/items/${lineId}/void`, { reason: c.reason, approval }));
      qc.invalidateQueries({ queryKey: ['order', order._id] });
      toast('Item voided');
    } catch (e) {
      handleError(e);
    }
  }

  /** Create the order on the server from the draft (idempotent by clientId). */
  const draftClientId = useRef(uuid());
  async function createFromDraft(send: boolean, table = tableId, delivery?: DeliveryDetails): Promise<Order | null> {
    if (mode === 'dine_in' && !table) {
      toast('Select a table for dine-in orders', 'error');
      return null;
    }
    const items = draft.map((d) => ({ productId: d.productId, qty: d.qty, variant: d.variant, modifiers: d.modifiers.map(({ groupId, optionId }) => ({ groupId, optionId })), notes: d.notes, lineId: d.lineId, ageCheckConfirmed: d.ageCheckConfirmed }));
    const name = delivery?.customerName ?? customerName;
    const phone = delivery?.customerPhone ?? customerPhone;
    const body = { clientId: draftClientId.current, type: mode, outlet, tableId: mode === 'dine_in' ? table : undefined, takeawayContainers: mode === 'takeaway' ? takeawayContainers : 0, customerName: name || undefined, customerPhone: phone || undefined, delivery: mode === 'delivery' ? { address: delivery?.address ?? deliveryAddress, riderId: delivery?.riderId } : undefined, items, sendToStations: send };
    const o = await withApproval((approval) => post<Order>('/orders', { ...body, approval }));
    draftClientId.current = uuid();
    resetDraft();
    setOrder(o._id);
    qc.setQueryData(['order', o._id], { order: o });
    qc.invalidateQueries({ queryKey: ['tables'] });
    return o;
  }

  const needsTable = () => !order && online && mode === 'dine_in' && !tableId;
  const needsRider = (delivery?: DeliveryDetails) => !order && online && mode === 'delivery' && !delivery;

  async function placeOrder(table = tableId, delivery?: DeliveryDetails) {
    if (!online) {
      if (order) return toast('This order is on the server. Reconnect before sending changes.', 'error');
      if (!offlineActions.includes('create_order')) return toast('Offline ordering is switched off in Settings → Business', 'error');
      if (!draft.length) return toast('Add products before placing the order', 'error');
      if (mode === 'dine_in' && !table) return setPickTableFor('new');
      setBusy('send');
      try {
        await saveDeviceOrder(table, delivery);
      } catch (e) {
        handleError(e);
      } finally {
        setBusy(null);
      }
      return;
    }
    if (table === tableId && needsTable()) return setPickTableFor('send');
    if (needsRider(delivery)) return setPickRiderFor('send');
    setBusy('send');
    try {
      let sentMessage: string | null = null;
      let sentNumber: string | null = null;
      if (!order) {
        const o = await createFromDraft(true, table, delivery);
        if (o) {
          sentNumber = o.number;
          sentMessage = `Sent to preparation${o.delivery?.riderName ? ` · rider ${o.delivery.riderName}` : ''}`;
          if (waiter && terminalToken) ordersToLockAfterBill.current.add(o._id);
          await printOrderBill(o._id).catch(handleError);
        }
      } else {
        const r = await post<{ order: Order; tickets: unknown[] }>(`/orders/${order._id}/send`, { submissionKey: uuid() });
        qc.setQueryData(['order', order._id], (old: { order: Order } | undefined) => ({ ...(old ?? {}), order: r.order }));
        if (r.tickets.length) {
          sentNumber = r.order.number;
          sentMessage = 'Sent to kitchen/bar';
          if (waiter && terminalToken) ordersToLockAfterBill.current.add(order._id);
          await printOrderBill(order._id).catch(handleError);
        }
        else toast('Nothing new to send');
      }
      // Sent: start a fresh order straight away. The sent one stays open in the strip below (tap it to add or pay).
      if (sentMessage) {
        setOrder(null);
        resetDraft();
        setShowCart(false);
        if ((order?.type ?? mode) === 'dine_in') {
          setMode('dine_in');
          setPickTableFor('new');
        }
        qc.invalidateQueries({ queryKey: ['tables'] });
        setSentConfirmation({ number: orderNumber(sentNumber ?? order?.number ?? '—'), message: `${sentMessage} · new order started` });
      }
    } catch (e) {
      handleError(e);
    } finally {
      setBusy(null);
    }
  }

  async function startPayment(table = tableId, delivery?: DeliveryDetails) {
    if (!can('payments.receive')) return;
    if (!online) return payOffline();
    if (table === tableId && needsTable()) return setPickTableFor('pay');
    if (needsRider(delivery)) return setPickRiderFor('pay');
    if (!order) {
      setBusy('pay');
      try {
        const o = await createFromDraft(true, table, delivery);
        if (o) setPaying(true);
      } catch (e) {
        // The connection dropped before the till noticed: carry on as an offline sale instead of failing.
        if (e instanceof ApiError && e.code === 'NETWORK') void payOffline();
        else handleError(e);
      } finally {
        setBusy(null);
      }
      return;
    }
    setPaying(true);
  }

  /** Offline: open the offline payment window (cash, card or M-Pesa code); the sale syncs when the connection returns. */
  const offlineActions: string[] = session?.business?.settings?.offlineAllowedActions ?? ['create_order', 'cash_payment', 'card_payment', 'mpesa_payment'];
  const offlineAllowed = { cash: offlineActions.includes('cash_payment'), card: offlineActions.includes('card_payment'), mpesa: offlineActions.includes('mpesa_payment') };
  const [offlinePay, setOfflinePay] = useState(false);

  async function saveDeviceOrder(table: string, delivery?: DeliveryDetails) {
    const createdAt = new Date().toISOString();
    const id = uuid();
    const type = mode as LocalOfflineOrder['type'];
    const tableNumber = tables.find((t) => t._id === table)?.number;
    const customer = delivery?.customerName ?? customerName;
    const phone = delivery?.customerPhone ?? customerPhone;
    const address = delivery?.address ?? deliveryAddress;
    const items = draft.map((d) => ({
      lineId: d.lineId, productId: d.productId, name: d.name, qty: d.qty, unitPrice: d.unitPrice,
      variant: d.variant, modifiers: d.modifiers.map((m) => m.name), notes: d.notes, station: d.station,
    }));
    const subtotal = draft.reduce((s, d) => s + d.unitPrice * d.qty, 0);
    const serviceCharge = mode === 'dine_in' && (branch?.settings?.serviceChargeModes as string[] | undefined ?? ['dine_in']).includes('dine_in')
      ? Math.round((subtotal * svcBps) / 10000)
      : 0;
    const containers = mode === 'takeaway' ? takeawayContainers : 0;
    const takeawayFee = containers * containerUnitPrice;
    const saved: LocalOfflineOrder = {
      id, branchId, number: `LOCAL-${id.slice(0, 6).toUpperCase()}`, createdAt, outlet, type,
      tableId: mode === 'dine_in' ? table || undefined : undefined,
      tableNumber: mode === 'dine_in' ? tableNumber : undefined,
      customerName: customer || undefined, customerPhone: phone || undefined, createdBy: session?.user.name,
      deliveryAddress: mode === 'delivery' ? address || undefined : undefined,
      items, subtotal, serviceCharge, takeawayFee, takeawayContainers: containers, total: subtotal + serviceCharge + takeawayFee, paymentStatus: 'unpaid',
    };
    await saveLocalOrder(saved);
    setOfflineOrderSaved(saved);
    setDraft([]);
    setCustomerName('');
    setCustomerPhone('');
    setDeliveryAddress('');
    setTableId('');
    setTakeawayContainers(0);
    setShowCart(false);
    draftClientId.current = uuid();

    const when = new Date(createdAt).toLocaleString('en-KE', { dateStyle: 'medium', timeStyle: 'short' });
    const service = type === 'dine_in' ? `Dine in${tableNumber ? ` · Table ${tableNumber}` : ''}` : type === 'bar_counter' ? 'Bar' : type === 'delivery' ? 'Delivery' : 'Takeaway';
    const branding = session?.business?.branding;
    const bill: ReceiptDoc = {
      kind: 'bill', copy: 'original',
      lines: [
        ...(branding?.logoUrl ? [{ k: 'logo' as const, url: branding.logoUrl }] : []),
        { k: 'title', t: (session?.business?.name ?? 'Chili POS').toUpperCase() },
        ...(branch?.name ? [{ k: 'center' as const, t: branch.name, bold: true }] : []),
        { k: 'rule', heavy: true }, { k: 'banner', t: 'BILL · LOCAL OFFLINE ORDER' },
        { k: 'row', l: 'Order No.', r: saved.number, bold: true, big: true }, { k: 'row', l: 'Date', r: when }, { k: 'row', l: 'Service', r: service },
        ...(customer ? [{ k: 'row' as const, l: 'Customer', r: customer }] : []),
        ...(address ? [{ k: 'row' as const, l: 'Address', r: address }] : []),
        { k: 'rule' },
        ...items.map((item) => ({ k: 'item' as const, qty: item.qty, name: item.name, total: money(item.unitPrice * item.qty), each: item.qty > 1 ? money(item.unitPrice) : undefined, mods: [...item.modifiers, ...(item.variant ? [item.variant] : []), ...(item.notes ? [`Note: ${item.notes}`] : [])] })),
        { k: 'rule', heavy: true }, { k: 'row', l: 'Subtotal', r: money(subtotal) },
        ...(serviceCharge ? [{ k: 'row' as const, l: 'Service charge (estimated)', r: money(serviceCharge) }] : []),
        ...(takeawayFee ? [{ k: 'row' as const, l: `Takeaway containers × ${containers}`, r: money(takeawayFee) }] : []),
        { k: 'row', l: 'ESTIMATED TOTAL', r: money(saved.total), bold: true, big: true },
        { k: 'rule' }, { k: 'center', t: 'Saved on this device only. Not sent to the server.', muted: true },
        ...(branding?.receiptFooter ? [{ k: 'center' as const, t: branding.receiptFooter }] : []),
        ...(branding?.receiptHeader ? [{ k: 'space' as const }, { k: 'title' as const, t: branding.receiptHeader }] : []),
      ],
    };
    const tickets: ReceiptDoc[] = (['kitchen', 'bar'] as const)
      .map((station) => ({ station, stationItems: items.filter((item) => item.station === station) }))
      .filter((group) => group.stationItems.length)
      .map((group) => ({
        kind: 'bill', copy: 'original', lines: [
          { k: 'title', t: group.station.toUpperCase() }, { k: 'banner', t: 'LOCAL OFFLINE ORDER' },
          { k: 'row', l: 'Order No.', r: saved.number, bold: true, big: true }, { k: 'row', l: 'Service', r: service }, { k: 'row', l: 'Time', r: when },
          ...(customer ? [{ k: 'row' as const, l: 'Customer', r: customer }] : []), { k: 'rule', heavy: true },
          ...group.stationItems.map((item) => ({ k: 'item' as const, qty: item.qty, name: item.name, total: '', mods: [...item.modifiers, ...(item.variant ? [item.variant] : []), ...(item.notes ? [`NOTE: ${item.notes}`] : [])] })),
          { k: 'rule' },
        ],
      }));
    const docs = [bill, ...tickets];
    if (docs.length) {
      try { printReceipt(docs, 'Offline order'); } catch { /* printing is optional */ }
    }
    toast('Order saved on this device only. It will not sync to the server.');
  }

  async function payOffline() {
    if (order) return toast('This order lives on the server. Reconnect to take payment.', 'error');
    if (!offlineActions.includes('create_order') || !(offlineAllowed.cash || offlineAllowed.card || offlineAllowed.mpesa)) return toast('Offline sales are switched off in Settings → Business', 'error');
    setOfflinePay(true);
  }
  async function recordOfflineSale(p: OfflinePayment) {
    setOfflinePay(false);
    const clientId = uuid();
    const createdAt = new Date().toISOString();
    const type = mode === 'bar_counter' ? 'bar_counter' : mode === 'dine_in' && tableId ? 'dine_in' : 'takeaway';
    const containers = type === 'takeaway' ? takeawayContainers : 0;
    const takeawayFee = containers * containerUnitPrice;
    const total = draft.reduce((s, d) => s + d.unitPrice * d.qty, 0) + takeawayFee;
    const tableNo = tables.find((t) => t._id === tableId)?.number;
    await queueOfflineOrder(branchId, {
      clientId, terminalId: terminalId(), createdAt, type, outlet, tableId: mode === 'dine_in' ? tableId || undefined : undefined, takeawayContainers: containers, customerName: customerName || undefined,
      items: draft.map((d) => ({ lineId: d.lineId, productId: d.productId, qty: d.qty, variant: d.variant, modifiers: d.modifiers.map(({ groupId, optionId }) => ({ groupId, optionId })), notes: d.notes, unitPrice: d.unitPrice, name: d.name })),
      payments: [{ clientPaymentId: uuid(), method: p.method, amount: total, tendered: p.tendered, reference: p.reference, phone: p.phone }],
    });
    const amt = (c: number) => (c / 100).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const ref = clientId.slice(0, 8).toUpperCase();
    const when = new Date().toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const service = `${type === 'dine_in' ? 'Dine in' : type === 'bar_counter' ? 'Bar' : 'Takeaway'}${tableNo ? ` - Table ${tableNo}` : ''}`;
    const payRows: ReceiptDoc['lines'] =
      p.method === 'cash'
        ? [{ k: 'row', l: 'Cash', r: amt(total), bold: true }, ...((p.tendered ?? total) > total ? [{ k: 'row' as const, l: '  Cash given', r: amt(p.tendered!), muted: true }, { k: 'row' as const, l: '  Change', r: amt(p.tendered! - total), muted: true }] : [])]
        : p.method === 'card'
          ? [{ k: 'row', l: `Card${p.reference ? ` ${p.reference}` : ''}`, r: amt(total), bold: true }]
          : [{ k: 'row', l: `M-Pesa ${p.reference}`, r: amt(total), bold: true }, { k: 'row', l: '  (being confirmed with M-Pesa)', r: '', muted: true }];
    const receipt: ReceiptDoc = {
      kind: 'receipt',
      copy: 'original',
      lines: [
        ...(session?.business?.branding?.logoUrl ? [{ k: 'logo' as const, url: session.business.branding.logoUrl }] : []),
        { k: 'title', t: (session?.business?.name ?? 'Chili POS').toUpperCase() },
        ...(branch?.name ? [{ k: 'center' as const, t: branch.name, bold: true }] : []),
        { k: 'rule', heavy: true },
        { k: 'banner', t: 'OFFLINE SALE - PENDING SYNC' },
        { k: 'row', l: 'Order No.', r: ref, bold: true, big: true },
        { k: 'row', l: 'Date', r: when },
        { k: 'row', l: 'Service', r: service },
        { k: 'rule' },
        ...draft.map((d) => ({ k: 'item' as const, qty: d.qty, name: d.name, total: amt(d.unitPrice * d.qty), each: d.qty > 1 ? amt(d.unitPrice) : undefined, mods: d.modifiers.map((m) => m.name) })),
        ...(takeawayFee ? [{ k: 'row' as const, l: `Takeaway containers × ${containers}`, r: amt(takeawayFee) }] : []),
        { k: 'rule', heavy: true },
        { k: 'row', l: 'TOTAL', r: `KSh ${amt(total)}`, bold: true, big: true },
        ...payRows,
        { k: 'rule' },
        { k: 'center', t: 'Official receipt number issued once the sale syncs.', muted: true },
        { k: 'center', t: 'Powered by Chili POS', muted: true },
        ...(session?.business?.branding?.receiptHeader ? [{ k: 'space' as const }, { k: 'title' as const, t: session.business.branding.receiptHeader }] : []),
      ],
    };
    // The kitchen/bar screens can't receive the order while offline, so print their tickets on this till.
    const tickets: ReceiptDoc[] = p.printTickets
      ? (['kitchen', 'bar'] as const)
          .map((station) => ({ station, items: draft.filter((d) => d.station === station) }))
          .filter((g) => g.items.length)
          .map((g) => ({
            kind: 'receipt' as const,
            copy: 'original' as const,
            lines: [
              { k: 'title' as const, t: g.station === 'kitchen' ? 'KITCHEN' : 'BAR' },
              { k: 'banner' as const, t: 'OFFLINE ORDER' },
              { k: 'row' as const, l: service, r: when.split(', ').pop() ?? '' },
              { k: 'row' as const, l: 'Ref', r: ref },
              ...(customerName ? [{ k: 'row' as const, l: 'Customer', r: customerName }] : []),
              { k: 'rule' as const, heavy: true },
              ...g.items.map((d) => ({ k: 'item' as const, qty: d.qty, name: d.name, total: '', mods: [...d.modifiers.map((m) => m.name), ...(d.notes ? [`NOTE: ${d.notes}`] : [])] })),
              { k: 'rule' as const },
            ],
          }))
      : [];
    setOfflineReceipt({ _id: clientId, number: ref, totals: { total } } as Order);
    resetDraft();
    try {
      printReceipt([receipt, ...tickets], 'Offline sale');
    } catch {
      /* printing is optional */
    }
    toast(p.method === 'mpesa' ? 'Offline M-Pesa sale saved — the code is confirmed when the connection returns' : 'Offline sale saved — it uploads automatically when the connection returns');
  }


  async function action(name: string, fn: () => Promise<unknown>, success?: string) {
    setBusy(name);
    try {
      await fn();
      if (success) toast(success);
      qc.invalidateQueries({ queryKey: ['order'] });
      qc.invalidateQueries({ queryKey: ['tables'] });
    } catch (e) {
      handleError(e);
    } finally {
      setBusy(null);
    }
  }

  async function discount() {
    if (!order) return toast('Place the order first, then apply a discount', 'info');
    const pct = await prompt({ title: 'Discount', label: 'Discount % or coupon code', defaultValue: '10', hint: 'Enter 0 to remove the discount.', confirmLabel: 'Apply' });
    if (pct === null) return;
    const isCoupon = /[a-z]/i.test(pct);
    const c = isCoupon ? { ok: true, reason: undefined } : Number(pct) === 0 ? { ok: true, reason: undefined } : await confirm({ title: `Apply ${pct}% discount`, message: 'Discounts above the threshold need manager approval.', reason: true });
    if (!c.ok) return;
    await action('discount', () => withApproval((approval) => post(`/orders/${order._id}/discount`, isCoupon ? { type: 'none', value: 0, couponCode: pct, approval } : { type: Number(pct) ? 'percent' : 'none', value: Number(pct), reason: c.reason, approval })), 'Discount updated');
  }

  async function printBill() {
    if (!order) return;
    const r = await get<{ doc: ReceiptDoc }>(`/orders/${order._id}/receipt`).catch(handleError);
    if (r) {
      printReceipt(r.doc, 'Bill');
      lockAfterOrderBill(order._id);
    }
  }

  function lockAfterOrderBill(orderId: string) {
    if (!terminalToken || !ordersToLockAfterBill.current.delete(orderId)) return;
    toast('Bill printed. Locking terminal.', 'info');
    window.setTimeout(() => { void logout(); }, 0);
  }

  /** Waiters print the open bill when they send an order; the server receipt document includes the admin header/footer. */
  async function printOrderBill(orderId: string) {
    const r = await get<{ text: string; doc: ReceiptDoc }>(`/orders/${orderId}/receipt`);
    const printers = await get<Array<{ _id: string; role: string; connection: string; active: boolean; name: string }>>('/integrations/printers').catch(() => []);
    const printer = pickReceiptPrinter(printers);
    if (printer) {
      await post(`/integrations/printers/${printer._id}/jobs`, { kind: 'bill', refId: orderId, copy: 'original', payload: { text: r.text, doc: r.doc }, dedupeKey: `bill:${orderId}:send:${uuid()}` });
      toast(`Bill sent to ${printer.name}`);
    } else {
      printReceipt(r.doc, 'Bill');
    }
    lockAfterOrderBill(orderId);
  }

  // Barcode scanners type the code and press Enter.
  function onSearchEnter() {
    const term = q.trim();
    if (!term || !catalog) return;
    const hit = catalog.products.find((p) => p.barcode === term || p.sku?.toLowerCase() === term.toLowerCase() || p.plu === term);
    if (hit) {
      if (hit.available) quickAdd(hit);
      else toast(`${hit.name.toLocaleUpperCase()} is unavailable`, 'error');
      setQ('');
    }
  }

  const lines = order ? order.items.filter((i) => !i.voided) : draft;
  const draftTotal = draft.reduce((s, d) => s + d.unitPrice * d.qty, 0);
  const takeawayMode = order ? order.type === 'takeaway' : mode === 'takeaway';
  const currentContainerCount = takeawayContainers;
  const estTakeaway = mode === 'takeaway' ? takeawayContainers * containerUnitPrice : 0;
  const svcBps = (branch?.settings?.serviceChargeBps as number) ?? 0;
  // Customer-facing display: show the order being rung up (the payment window takes over while paying).
  useEffect(() => {
    if (paying) return;
    const live = order ? order.items.filter((i) => !i.voided) : [];
    const lines = order
      ? live.filter((i) => !i.parentLineId).map((i) => ({ name: i.name, qty: i.qty, total: i.lineTotal, parts: live.filter((x) => x.parentLineId === i.lineId).map((x) => x.name) }))
      : draft.map((d) => ({ name: d.name, qty: d.qty, total: d.unitPrice * d.qty }));
    const total = order ? order.totals.total : draftTotal + estTakeaway;
    const paid = order?.totals.paid ?? 0;
    publishDisplay({ stage: lines.length ? 'order' : 'idle', orderNumber: orderNumber(order?.number), lines, subtotal: order?.totals.subtotal ?? draftTotal, total, paid, balance: total - paid });
  }, [order, draft, paying, mode, estTakeaway]);
  const estService = mode === 'dine_in' && (branch?.settings?.serviceChargeModes as string[] | undefined ?? ['dine_in']).includes('dine_in') ? Math.round((draftTotal * svcBps) / 10000) : 0;
  const offlineTakeawayFee = mode === 'takeaway' ? takeawayContainers * containerUnitPrice : 0;
  const hasNew = order ? order.items.some((i) => i.status === 'new' && !i.voided) : draft.length > 0;
  const tableData = tablesQ.data ?? offlineTables?.data;
  const tables = tableData?.tables ?? [];
  // Only this POS's open orders (the restaurant and the bar each see their own).
  const activeChips = [...tables.filter((t) => t.orders.length).flatMap((t) => t.orders.map((o) => ({ ...o, table: t.number, progress: t.progress }))), ...(tableData?.takeaway ?? []).map((o) => ({ ...o, table: o.type === 'delivery' ? 'DLV' : o.type === 'bar_counter' ? 'BAR' : 'TA' }))]
    .filter((o) => (o.outlet ?? 'restaurant') === outlet);
  const locked = order && !['open', 'held'].includes(order.status);
  const cartQuantity = lines.reduce((sum, line) => sum + line.qty, 0);
  const cartBalance = order ? order.totals.total - order.totals.paid : draftTotal + estService + estTakeaway;

  if (pickTableFor === 'new') {
    return (
      <TableSelectionPage
        tables={tables}
        loading={!tableData && online && tablesQ.isLoading}
        onPick={(id) => { setTableId(id); setPickTableFor(null); }}
        onTakeaway={() => { setPickTableFor(null); setMode('takeaway'); toast('Takeaway selected'); }}
      />
    );
  }

  return (
    <div className="pos-screen flex h-full flex-col">
      <div className="pos-main-row flex min-h-0 flex-1">
        {/* ── Product workspace ── */}
        <section className="pos-product-workspace flex min-w-0 flex-1 flex-col">
          <div className="pos-menu-header flex flex-wrap items-center gap-2 border-b border-line bg-card px-4 py-3">
            <div className="relative min-w-[180px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft" />
              <Input ref={searchRef} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && onSearchEnter()} placeholder="Search menu, SKU, PLU or scan barcode…" className="pl-9 pr-10" aria-label="Search products" />
              <ScanBarcode className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft" />
            </div>
            <div className="scroll-thin flex min-w-0 max-w-full gap-1 overflow-x-auto">
              <span className={cx('inline-flex items-center gap-1 whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-bold', outlet === 'bar' ? 'bg-info-pale text-info' : 'bg-brand-pale text-brand-dark')}>
                {outlet === 'bar' ? <Martini className="h-3.5 w-3.5" /> : <UtensilsCrossed className="h-3.5 w-3.5" />} {outlet === 'bar' ? 'Bar POS' : 'Restaurant POS'}
              </span>
              {kindFilters.map((k) => (
                <button key={k.id} onClick={() => setKind(k.id)} className={cx('whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-semibold', kind === k.id ? 'bg-ink text-card' : 'bg-page text-ink-soft hover:text-ink')}>{k.label}</button>
              ))}
              {can('menu.manage', 'kitchen.update', 'bar.update', 'orders.update') && (
                <button onClick={() => setSoldOutOpen(true)} title="Mark items sold out / back on sale" className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-line px-3 py-1.5 text-xs font-semibold text-ink-soft hover:text-ink">
                  <Ban className="h-3.5 w-3.5" /> Sold out{soldOutCount ? ` · ${soldOutCount}` : ''}
                </button>
              )}
              <button onClick={() => { setFullMenu(!fullMenu); setCategory('all'); setKind('all'); }} aria-pressed={fullMenu} title={outlet === 'bar' ? 'Also show food and other items' : 'Also show drinks made at the bar'} className={cx('whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-semibold', fullMenu ? 'border-ink bg-ink text-card' : 'border-line text-ink-soft hover:text-ink')}>
                {fullMenu ? 'Full menu ✓' : 'Full menu'}
              </button>
            </div>
          </div>
          {sentConfirmation && (
            <div className="pos-order-confirmation" role="status" aria-live="polite">
              <span className="pos-order-confirmation-icon"><CheckCircle2 className="h-6 w-6" /></span>
              <span className="pos-order-confirmation-copy"><strong>Order {sentConfirmation.number} placed</strong><small>{sentConfirmation.message}</small></span>
              <button type="button" onClick={() => setSentConfirmation(null)} aria-label="Dismiss order confirmation"><X className="h-4 w-4" /></button>
            </div>
          )}
          {usingCache && (
            <div className="flex items-center gap-2 bg-warn-pale px-4 py-2 text-xs text-warn-ink"><CloudOff className="h-4 w-4" /> Showing the menu cached at {new Date(offlineCatalog!.savedAt).toLocaleString()}. Prices and stock may have changed.</div>
          )}
          <div className="pos-family-tabs scroll-thin flex shrink-0 gap-2 overflow-x-auto px-3 py-2">
            {QUICK_CATEGORIES.map((c) => <button key={c.id} aria-pressed={category === c.id} className={cx(category === c.id && 'is-active')} onClick={() => setCategory(c.id)}><span className={cx('pos-family-icon', c.tone)}><CategoryIcon name={c.icon} className="h-4 w-4" /></span>{c.name}</button>)}
            <button aria-pressed={category === 'all'} className={cx(category === 'all' && 'is-active')} onClick={() => setCategory('all')}><span className="pos-family-icon bg-white text-ink-soft"><LayoutGrid className="h-4 w-4" /></span>All items</button>
          </div>
          <div className="pos-catalog-body flex min-h-0 flex-1">
            <aside className="pos-category-rail scroll-thin flex w-[150px] shrink-0 flex-col gap-1.5 overflow-y-auto border-r border-line p-2">
              <CategoryCard active={category === 'all'} onClick={() => setCategory('all')} icon="layout-grid" name="All items" count={outletProducts.length} />
              {outletCategories.map((c) => <CategoryCard key={c._id} active={category === c._id} onClick={() => setCategory(c._id)} icon={c.icon} name={c.name} count={outletProducts.filter((p) => productCategoryIds(p).includes(c._id)).length} />)}
            </aside>
            <div className="flex min-w-0 flex-1 flex-col">
              <div className="pos-touch-tools flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
                <div className="pos-number-pad grid grid-cols-5 gap-1">
                  {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => <button key={n} onClick={() => setQuickQty((v) => `${v}${n}`.slice(0, 2))}>{n}</button>)}
                  <button aria-label="Increase quantity" onClick={() => setQuickQty((v) => String(Math.min(99, (Number(v) || 0) + 1)))}>+</button>
                </div>
                <button className="pos-new-bill" onClick={() => { setOrder(null); resetDraft(); setQuickQty(''); }}>New bill</button>
                <button className={cx('pos-mode-shortcut', mode === 'takeaway' && 'is-active')} onClick={() => { const next = mode === 'takeaway' ? modes[0] : 'takeaway'; setMode(next); if (next !== 'takeaway') setTakeawayContainers(0); }}><span className="pos-checkbox" /> Take away</button>
                <label className="pos-qty-entry">QTY: <input aria-label="Quantity to add" inputMode="numeric" placeholder="1" value={quickQty} onChange={(e) => setQuickQty(e.target.value.replace(/\D/g, '').slice(0, 2))} /></label>
                <button className="pos-clear-qty" onClick={() => setQuickQty('')}>CLR</button>
              </div>
              <div className="pos-product-list scroll-thin min-h-0 flex-1 overflow-y-auto p-3">
            {!catalog ? (
              catalogQ.isError ? <Empty title="Menu unavailable" hint="The server is unreachable and no cached menu exists on this terminal yet." /> : (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">{Array.from({ length: 10 }).map((_, i) => <Skeleton key={i} className="h-56" />)}</div>
              )
            ) : products.length === 0 ? (
              <Empty title="No products match" hint="Try another category or search term." />
            ) : (
              <div className="pos-touch-grid grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
                {products.map((p, index) => <ProductCard key={p._id} index={index} compact product={p} kind={categoriesById.get(p.categoryId)?.kind ?? 'other'} qtyInCart={qtyInCart(p._id)} onAdd={() => quickAdd(p)} onDec={() => dec(p)} />)}
              </div>
            )}
              </div>
            </div>
          </div>
        </section>

        {showCart && <button type="button" className="pos-cart-backdrop" onClick={closeCart} aria-label="Close the current order" />}
        {/* ── Order & checkout panel ── */}
        <aside role={showCart ? 'dialog' : undefined} aria-modal={showCart || undefined} aria-label={showCart ? 'Current order' : undefined} className={cx('pos-checkout-panel flex-col border-l border-line bg-card', showCart ? 'is-open' : 'is-closed')}>
          <button ref={cartBackRef} className="pos-cart-back" onClick={closeCart}><X className="h-4 w-4" /> Back to menu</button>
          <div className="border-b border-line p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="pos-order-kicker">My order</p>
                <p className="pos-order-reference">{order ? orderNumber(order.number) : 'Your selection'}</p>
              </div>
              <div className="flex items-center gap-2">
                {order && <StatusPill status={order.status} />}
                {order && <StatusPill status={order.paymentStatus} />}
                {(order || draft.length > 0) && (
                  <button
                    onClick={() => { setOrder(null); resetDraft(); }}
                    title="Start a new order (this one stays open)"
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border-2 border-brand bg-brand-pale px-3 py-1.5 text-sm font-bold text-brand-dark shadow-soft transition hover:bg-brand hover:text-white dark:text-brand dark:hover:text-white"
                  >
                    <Plus className="h-4 w-4" /> New order
                  </button>
                )}
              </div>
            </div>
            {!order ? (
              <div className="mt-3 space-y-2">
                <div className="grid grid-cols-4 gap-1 rounded-xl bg-page p-1">
                  {modes.map((id) => MODES.find((m) => m.id === id)!).map((m) => (
                    <button key={m.id} onClick={() => { setMode(m.id); if (m.id !== 'takeaway') setTakeawayContainers(0); }} aria-pressed={mode === m.id} className={cx('pos-service-mode flex flex-col items-center gap-0.5 rounded-lg py-1.5 text-[11px] font-semibold', mode === m.id && 'is-active')}>
                      <m.icon className="h-4 w-4" /> {m.label}
                    </button>
                  ))}
                </div>
                {mode === 'dine_in' && (
                  <Select value={tableId} onChange={(e) => setTableId(e.target.value)} aria-label="Table">
                    <option value="">Select table…</option>
                    {tables.map((t) => <option key={t._id} value={t._id}>Table {t.number} · {t.capacity} seats · {t.status}</option>)}
                  </Select>
                )}
                {mode !== 'dine_in' && (
                  <div className="grid grid-cols-2 gap-2">
                    <Input placeholder="Customer name" value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
                    <Input placeholder="Phone (for SMS)" inputMode="tel" value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} />
                  </div>
                )}
                {mode === 'delivery' && <Input placeholder="Delivery address" value={deliveryAddress} onChange={(e) => setDeliveryAddress(e.target.value)} />}
              </div>
            ) : (
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-soft">
                <span>{order.type.replace('_', ' ')}{order.tableNumber ? ` · Table ${order.tableNumber}` : ''}</span>
                <span>Waiter: {order.waiterName}</span>
                {order.customerName && <span>Customer: {order.customerName}</span>}
                {order.source === 'offline' && <Pill color="yellow">offline sale</Pill>}
                {order.source === 'qr' && <Pill color="blue">ordered by QR</Pill>}
              </div>
            )}
            {takeawayMode && !locked && (!order || can('orders.update')) && <div className="pos-container-tools">
              <Button
                type="button"
                variant={currentContainerCount > 0 ? 'primary' : 'secondary'}
                aria-pressed={currentContainerCount > 0}
                icon={<ShoppingBag className="h-4 w-4" />}
                onClick={() => void updateTakeawayContainers(currentContainerCount > 0 ? 0 : 1)}
              >Takeaway container · {money(containerUnitPrice)} each</Button>
              {currentContainerCount > 0 && <div className="pos-container-quantity">
                <span>Takeaway container quantity</span>
                <button type="button" onClick={() => void updateTakeawayContainers(currentContainerCount - 1)} aria-label="Remove one takeaway container">−</button>
                <Input type="number" inputMode="numeric" min={1} max={100} value={currentContainerCount} aria-label="Takeaway container quantity" onChange={(e) => void updateTakeawayContainers(Number(e.target.value))} />
                <button type="button" onClick={() => void updateTakeawayContainers(currentContainerCount + 1)} aria-label="Add one takeaway container">+</button>
              </div>}
            </div>}
            {order?.qrPending && (
              <div className="mt-3 flex items-center gap-3 rounded-xl bg-warn-pale p-3 text-sm text-warn-ink">
                <QrCode className="h-5 w-5 shrink-0" />
                <span className="flex-1">The guest ordered from the table QR code. Check the items, then accept to send them to the kitchen/bar.</span>
                <Button size="sm" onClick={() => action('accept', () => post(`/qr/orders/${order._id}/accept`), `${order.number} accepted and sent`)}>Accept</Button>
              </div>
            )}
          </div>

          <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-4 py-2">
            {orderId && orderQ.isLoading ? (
              <div className="space-y-2 py-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-14" />)}</div>
            ) : lines.length === 0 ? (
              <Empty title="No items yet" hint="Tap a product to add it to the order." icon={<ShoppingBag className="h-6 w-6" />} />
            ) : (
              <ul className="divide-y divide-line">
                {lines.map((l) => {
                  const isNew = !order || (l as { status?: string }).status === 'new';
                  const status = (l as { status?: string }).status;
                  // Combo parts: shown under their combo with their kitchen/bar status; changed through the combo.
                  if ((l as { parentLineId?: string }).parentLineId) return (
                    <li key={l.lineId} className="-mt-1 flex items-center gap-2 border-l-2 border-brand/30 py-1 pl-3 text-xs text-ink-soft">
                      <span className="flex-1">{l.qty} × <span className="uppercase">{l.name}</span></span>
                      {order && status && status !== 'new' && <StatusPill status={status} />}
                      {(l as { station?: string }).station === 'bar' ? <Martini className="h-3.5 w-3.5" /> : <ChefHat className="h-3.5 w-3.5" />}
                    </li>
                  );
                  const menuProduct = productsById.get(l.productId);
                  return (
                    <li key={l.lineId} className="pos-order-line py-3">
                      <div className="flex items-start gap-3">
                        <div className="pos-order-line-image">{menuProduct ? <ProductImage product={menuProduct} kind={categoriesById.get(menuProduct.categoryId)?.kind ?? 'other'} /> : <ShoppingBag className="h-5 w-5" />}</div>
                        <div className="min-w-0 flex-1">
                          <p className="pos-order-line-name">{l.name}</p>
                          {l.modifiers.length > 0 && <p className="text-xs text-ink-soft">{l.modifiers.map((m) => m.name).join(', ')}</p>}
                          {l.notes && <p className="text-xs italic text-warn-ink">“{l.notes}”</p>}
                          <div className="mt-1 flex items-center gap-1.5">
                            {order && status && status !== 'new' && <StatusPill status={status} />}
                            {(l as { complimentary?: boolean }).complimentary && <Pill color="blue">complimentary</Pill>}
                            {(l as { station?: string }).station === 'bar' ? <Martini className="h-3.5 w-3.5 text-ink-soft" /> : <ChefHat className="h-3.5 w-3.5 text-ink-soft" />}
                          </div>
                        </div>
                        <p className="text-sm font-bold">{money(order ? (l as { lineTotal: number }).lineTotal : l.unitPrice * l.qty)}</p>
                      </div>
                      <div className="mt-2 flex items-center justify-between">
                        {isNew && !locked ? (
                          <div className="flex items-center gap-1 rounded-xl bg-page p-1">
                            <button className="grid h-8 w-8 place-items-center rounded-lg bg-card" onClick={() => changeQty(l.lineId, l.qty - 1)} aria-label="Decrease"><Minus className="h-4 w-4" /></button>
                            <span className="w-7 text-center text-sm font-bold">{l.qty}</span>
                            <button className="grid h-8 w-8 place-items-center rounded-lg bg-card" onClick={() => changeQty(l.lineId, l.qty + 1)} aria-label="Increase"><Plus className="h-4 w-4" /></button>
                          </div>
                        ) : (
                          <span className="text-xs text-ink-soft">Qty {l.qty} × {money(l.unitPrice)}</span>
                        )}
                        {!locked && <button className="rounded-lg p-2 text-ink-soft hover:bg-danger-pale hover:text-danger" onClick={() => voidLine(l.lineId, l.name)} aria-label="Remove item"><Trash2 className="h-4 w-4" /></button>}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="pos-order-footer border-t border-line p-4">
            <dl className="pos-checkout-totals space-y-1 text-sm">
              {order ? (
                <>
                  <Row label="Subtotal" value={money(order.totals.subtotal)} />
                  {order.totals.discount > 0 && <Row label={`Discount${order.discount?.reason ? ` (${order.discount.reason})` : ''}`} value={`− ${money(order.totals.discount)}`} />}
                  {order.totals.serviceCharge > 0 && <Row label="Service charge" value={money(order.totals.serviceCharge)} />}
                  {order.totals.deliveryFee > 0 && <Row label="Delivery fee" value={money(order.totals.deliveryFee)} />}
                  {(order.totals.takeawayFee ?? 0) > 0 && <Row label={`Takeaway containers × ${order.takeawayContainers ?? 0}`} value={money(order.totals.takeawayFee)} />}
                  {(order.taxBreakdown ?? []).map((t) => <Row key={t.code} label={`${t.code} ${t.rateBps / 100}%${t.inclusive ? ' (incl.)' : ''}`} value={money(t.amount)} muted />)}
                  {order.totals.paid > 0 && <Row label="Paid" value={money(order.totals.paid)} />}
                <div className="pos-grand-total flex items-center justify-between pt-1 text-base font-bold"><dt>{order.totals.paid > 0 ? 'Balance' : 'Total'}</dt><dd>{money(order.totals.total - order.totals.paid)}</dd></div>
                </>
              ) : (
                <>
                  <Row label="Subtotal" value={money(draftTotal)} />
                  {estService > 0 && <Row label="Service charge (est.)" value={money(estService)} />}
                  {estTakeaway > 0 && <Row label={`Takeaway containers × ${takeawayContainers}`} value={money(estTakeaway)} />}
                  <div className="pos-grand-total flex items-center justify-between pt-1 text-base font-bold"><dt>Total (est.)</dt><dd>{money(draftTotal + estService + estTakeaway)}</dd></div>
                  <p className="text-[11px] text-ink-soft">Taxes and final total are calculated by the server when the order is placed.</p>
                </>
              )}
            </dl>
            {!locked && (
              <div className="pos-order-tools mt-3 grid grid-cols-4 gap-1.5">
                <IconBtn icon={Percent} label="Discount" onClick={discount} disabled={!order || !can('orders.discount')} />
                <IconBtn icon={order?.status === 'held' ? PlayCircle : PauseCircle} label={order?.status === 'held' ? 'Resume' : 'Hold'} onClick={() => (order ? action('hold', () => post(`/orders/${order._id}/${order.status === 'held' ? 'resume' : 'hold'}`), order.status === 'held' ? 'Order resumed' : 'Order held') : createFromDraft(false).then((o) => o && post(`/orders/${o._id}/hold`).then(() => { setOrder(null); toast('Order held'); })).catch(handleError))} disabled={!order && !draft.length} />
                <IconBtn icon={ArrowRightLeft} label="Transfer" onClick={() => setDialog('transfer')} disabled={!order || !can('orders.transfer')} />
                <IconBtn icon={Printer} label="Bill" onClick={printBill} disabled={!order} />
                <IconBtn icon={Merge} label="Merge" onClick={() => setDialog('merge')} disabled={!order || !can('orders.merge')} />
                <IconBtn icon={Split} label="Split" onClick={() => setDialog('split')} disabled={!order || order.totals.paid > 0} />
                <IconBtn icon={UserRound} label="Customer" onClick={() => setDialog('customer')} disabled={!order} />
                <IconBtn icon={StickyNote} label="Held" onClick={() => setDialog('held')} />
              </div>
            )}
            {order && !locked && can('orders.void') && order.totals.paid === 0 && (
              <button className="mt-2 flex w-full items-center justify-center gap-1 text-xs font-semibold text-danger" onClick={async () => {
                const c = await confirm({ title: `Void order ${order.number}?`, message: 'This cancels all items and kitchen tickets.', reason: true, danger: true, confirmLabel: 'Void order' });
                if (c.ok) action('void', () => withApproval((approval) => post(`/orders/${order._id}/void`, { reason: c.reason, approval })).then(() => setOrder(null)), 'Order voided');
              }}><Ban className="h-3.5 w-3.5" /> Void order</button>
            )}
            <div className={cx('mt-3 grid gap-2', can('payments.receive') ? 'grid-cols-2' : 'grid-cols-1')}>
              <Button variant="secondary" size="lg" className="pos-place-order" icon={<Send className="h-4 w-4" />} disabled={!hasNew || !!locked || (!!order && !online) || (!online && !offlineActions.includes('create_order'))} loading={busy === 'send'} onClick={() => placeOrder()}>{online ? 'Place order' : 'Save offline order'}</Button>
              {can('payments.receive') && (locked ? (
                <Button size="lg" className="pos-checkout-action" onClick={() => setPaying(true)} disabled={order?.status !== 'paid'}>Receipt</Button>
              ) : <Button size="lg" className="pos-checkout-action" disabled={lines.length === 0 || (order ? order.totals.total - order.totals.paid <= 0 : false)} loading={busy === 'pay'} onClick={() => startPayment()}>{online ? 'Pay' : 'Pay offline'}</Button>)}
            </div>
          </div>
        </aside>
      </div>

      {!showCart && (lines.length > 0 || order) && (
        <button ref={cartTriggerRef} className="pos-cart-fab" onClick={() => setShowCart(true)} aria-label={`View order, ${cartQuantity} items, ${money(cartBalance)}`}>
          <span className="pos-cart-fab-copy"><strong>View order</strong><small><span key={cartQuantity} className="pos-cart-fab-count">{cartQuantity} {cartQuantity === 1 ? 'item' : 'items'}</span></small></span>
          <strong className="pos-cart-fab-total">{money(cartBalance)}</strong>
        </button>
      )}
      {/* Keep the POS workspace clear; open orders are available from this button. */}
      <div className="pos-open-orders-footer flex shrink-0 items-center justify-between gap-3 border-t border-line bg-card px-4 py-2.5">
        <p className="min-w-0 truncate text-sm text-ink-soft">{online ? `${activeChips.length} open ${activeChips.length === 1 ? 'order' : 'orders'}` : 'Offline · orders stay on this device.'}</p>
        <div className="flex shrink-0 gap-2">
          <Button variant="secondary" size="sm" icon={<History className="h-4 w-4" />} disabled={!online} onClick={() => setDialog('recent')}>
            Recent orders{activeChips.length ? ` (${activeChips.length})` : ''}
          </Button>
          <Button variant="secondary" size="sm" icon={<CloudOff className="h-4 w-4" />} disabled={!deviceOrders.length} onClick={() => setShowDeviceOrders(true)}>
            Device orders{deviceOrders.length ? ` (${deviceOrders.length})` : ''}
          </Button>
        </div>
      </div>

      {modFor && catalog && <ModifierDialog product={modFor} kind={categoriesById.get(modFor.categoryId)?.kind ?? 'food'} groups={catalog.modifierGroups} station={stationFor(modFor)} onClose={() => setModFor(null)} onConfirm={(l) => { setModFor(null); addLine({ ...l, qty: l.qty * Math.max(1, Number(quickQty) || 1) }); setQuickQty(''); }} />}
      {paying && order && <PaymentDialog order={order} onClose={() => { setPaying(false); if (order.status === 'paid' || qc.getQueryData<{ order: Order }>(['order', order._id])?.order.status === 'paid') setOrder(null); }} onPaid={(o) => { qc.setQueryData(['order', o._id], { order: o }); qc.invalidateQueries({ queryKey: ['tables'] }); qc.invalidateQueries({ queryKey: ['catalog'] }); }} />}
      {offlineReceipt && <Modal open onClose={() => setOfflineReceipt(null)} title="Offline sale recorded" footer={<Button onClick={() => setOfflineReceipt(null)}>New order</Button>}><p className="text-sm">Cash sale of <b>{money(offlineReceipt.totals.total)}</b> saved on this terminal (ref {offlineReceipt.number.toUpperCase()}). It is <b>pending synchronisation</b> and will be verified by the server when the connection returns.</p></Modal>}
      {offlineOrderSaved && <Modal open onClose={() => setOfflineOrderSaved(null)} title="Order saved on this device" footer={<Button onClick={() => setOfflineOrderSaved(null)}>New order</Button>}><p className="text-sm"><b>{offlineOrderSaved.number}</b> · {offlineOrderSaved.items.reduce((sum, item) => sum + item.qty, 0)} items · estimated total <b>{money(offlineOrderSaved.total)}</b>.</p><p className="mt-2 text-sm text-ink-soft">This order is stored only on this device and will not sync to the server.</p></Modal>}
      {showDeviceOrders && <LocalOrdersDialog orders={deviceOrders} onClose={() => setShowDeviceOrders(false)} />}
      {pickTableFor && (
        <TablePicker
          title="Choose a table"
          subtitle={`Pick the table for this dine-in order, then it will be ${pickTableFor === 'pay' ? 'sent and opened for payment' : 'sent to the kitchen and bar'}.`}
          tables={tables}
          onClose={() => setPickTableFor(null)}
          onPick={(id) => {
            const action = pickTableFor;
            setPickTableFor(null);
            setTableId(id);
            if (action === 'pay') startPayment(id);
            else if (action === 'send') placeOrder(id);
          }}
          onTakeaway={() => {
            setPickTableFor(null);
            setMode('takeaway');
            toast('Switched to takeaway — press the button again to continue', 'info');
          }}
        />
      )}
      {soldOutOpen && <SoldOutDialog onClose={() => setSoldOutOpen(false)} />}
      {pickRiderFor && (
        <AssignRiderDialog
          action={pickRiderFor}
          initial={{ address: deliveryAddress, customerName, customerPhone }}
          onClose={() => setPickRiderFor(null)}
          onConfirm={(d) => {
            const action = pickRiderFor;
            setPickRiderFor(null);
            setDeliveryAddress(d.address);
            setCustomerName(d.customerName);
            setCustomerPhone(d.customerPhone);
            if (action === 'pay') void startPayment(tableId, d);
            else void placeOrder(tableId, d);
          }}
        />
      )}
      {offlinePay && <OfflinePayDialog total={draftTotal + offlineTakeawayFee} allowed={offlineAllowed} hasTickets={draft.some((d) => d.station === 'kitchen' || d.station === 'bar')} onClose={() => setOfflinePay(false)} onConfirm={(p) => void recordOfflineSale(p)} />}
      {dialog === 'transfer' && order && <TablePicker title="Transfer to table" tables={tables.filter((t) => t._id !== order.tableId)} onClose={() => setDialog(null)} onPick={(id) => action('transfer', () => post(`/orders/${order._id}/transfer`, { tableId: id }), 'Order transferred').then(() => setDialog(null))} />}
      {dialog === 'merge' && order && <OrderPicker title="Merge another order into this one" orders={activeChips.filter((c) => c.id !== order._id)} onClose={() => setDialog(null)} onPick={(id) => action('merge', () => post(`/orders/${order._id}/merge`, { sourceOrderId: id }), 'Orders merged').then(() => setDialog(null))} />}
      {dialog === 'held' && <HeldOrders onClose={() => setDialog(null)} onPick={(id) => { setOrder(id); setDialog(null); }} />}
      {dialog === 'recent' && <RecentOrdersDialog orders={activeChips} onClose={() => setDialog(null)} onPick={(id) => { setOrder(id); setDialog(null); }} />}
      {dialog === 'split' && order && <SplitDialog order={order} onClose={() => setDialog(null)} onDone={(newId) => { setDialog(null); toast('Bill split — new bill opened'); setOrder(newId); }} />}
      {dialog === 'customer' && order && <CustomerDialog order={order} onClose={() => setDialog(null)} />}
    </div>
  );
}

function Row({ label, value, muted }: { label: string; value: string; muted?: boolean }) {
  return <div className={cx('flex items-center justify-between', muted ? 'text-xs text-ink-soft' : 'text-ink-soft')}><dt>{label}</dt><dd className={muted ? '' : 'font-semibold text-ink'}>{value}</dd></div>;
}
function IconBtn({ icon: I, label, onClick, disabled }: { icon: LucideIcon; label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button onClick={onClick} disabled={disabled} className="flex flex-col items-center gap-1 rounded-xl border border-line py-2 text-[11px] font-semibold text-ink-soft hover:border-brand/40 hover:text-ink disabled:opacity-40">
      <I className="h-4 w-4" /> {label}
    </button>
  );
}
function CategoryCard({ active, onClick, icon, name, count, tone }: { active: boolean; onClick: () => void; icon: string; name: string; count: number; tone?: string }) {
  return (
    <button onClick={onClick} aria-pressed={active} className={cx('pos-category-button flex min-h-[62px] w-full items-center gap-2 rounded-lg border bg-card px-2 py-2 text-left shadow-soft transition', active && 'is-active')}>
      <span className={cx('pos-category-icon grid h-9 w-9 shrink-0 place-items-center rounded-md', active ? 'bg-white/70 text-ink' : tone ?? 'bg-page text-ink-soft')}><CategoryIcon name={icon} className="h-5 w-5" /></span>
      <span className="min-w-0 flex-1"><span className="block text-xs font-bold leading-tight">{name}</span><span className="mt-0.5 block text-[10px] text-ink-soft">{count} items</span></span>
    </button>
  );
}

const TABLE_ORDER: Record<string, number> = { available: 0, occupied: 1, reserved: 2, cleaning: 3 };
function sortedTables(tables: TablesResp['tables']) {
  return [...tables].sort((a, b) => (TABLE_ORDER[a.status] ?? 9) - (TABLE_ORDER[b.status] ?? 9) || a.number.localeCompare(b.number, undefined, { numeric: true }));
}
function TableChoices({ tables, onPick }: { tables: TablesResp['tables']; onPick: (id: string) => void }) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
      {sortedTables(tables).map((t, i) => {
        const busy = t.orders.length > 0;
        return (
          <button
            key={t._id}
            autoFocus={i === 0}
            onClick={() => onPick(t._id)}
            className={cx(
              'pos-table-card group flex flex-col gap-2 rounded-2xl border-2 p-3 text-left transition hover:-translate-y-0.5 hover:shadow-soft focus-visible:outline-none',
              t.status === 'available' && 'is-available',
            )}
          >
            <div className="flex items-start justify-between gap-2">
              <span className="text-xl font-bold leading-none">{t.number}</span>
              <StatusPill status={t.status} />
            </div>
            <span className="flex items-center gap-1 text-xs text-ink-soft"><Users className="h-3.5 w-3.5" /> {t.capacity} seats</span>
            {busy ? (
              <span className="text-xs font-medium text-ink-soft">{t.orders.length} open order{t.orders.length > 1 ? 's' : ''} · {money(t.orders.reduce((a, o) => a + o.total, 0))}</span>
            ) : (
              <span className="text-xs font-medium text-brand">Free</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
function TableSelectionPage({ tables, loading, onPick, onTakeaway }: { tables: TablesResp['tables']; loading: boolean; onPick: (id: string) => void; onTakeaway: () => void }) {
  return (
    <div className="pos-screen pos-table-selection flex h-full flex-col">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-line bg-card px-4 py-4 sm:px-6">
        <div>
          <p className="text-xs font-bold uppercase tracking-wide text-brand-dark">New dine-in order</p>
          <h1 className="mt-1 text-2xl font-bold">Choose a table</h1>
          <p className="mt-1 text-sm text-ink-soft">Select a table first, then choose products for the order.</p>
        </div>
        <Button variant="secondary" icon={<ShoppingBag className="h-4 w-4" />} onClick={onTakeaway}>Make it takeaway</Button>
      </header>
      <main className="scroll-thin min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
        {loading ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">{[0, 1, 2, 3, 4, 5, 6, 7].map((i) => <Skeleton key={i} className="h-28" />)}</div>
        ) : tables.length ? (
          <TableChoices tables={tables} onPick={onPick} />
        ) : (
          <Empty
            title="No tables set up"
            hint="Add tables in Settings → Tables, or switch this order to takeaway."
            action={<Button variant="secondary" icon={<ShoppingBag className="h-4 w-4" />} onClick={onTakeaway}>Make it takeaway</Button>}
          />
        )}
      </main>
    </div>
  );
}
function TablePicker({ title, subtitle, tables, onClose, onPick, onTakeaway }: { title: string; subtitle?: string; tables: TablesResp['tables']; onClose: () => void; onPick: (id: string) => void; onTakeaway?: () => void }) {
  return (
    <Modal open onClose={onClose} title={title} size="lg" footer={onTakeaway && <Button variant="secondary" onClick={onTakeaway}>Make it takeaway instead</Button>}>
      {subtitle && <p className="mb-4 text-sm text-ink-soft">{subtitle}</p>}
      {tables.length === 0 ? (
        <Empty title="No tables set up" hint="Add tables in Settings → Tables, or make this a takeaway order." />
      ) : (
        <TableChoices tables={tables} onPick={onPick} />
      )}
    </Modal>
  );
}
function OrderPicker({ title, orders, onClose, onPick }: { title: string; orders: Array<{ id: string; number: string; table: string; total: number }>; onClose: () => void; onPick: (id: string) => void }) {
  return (
    <Modal open onClose={onClose} title={title}>
      {orders.length === 0 ? <Empty title="No other open orders" /> : (
        <div className="space-y-2">{orders.map((o) => <button key={o.id} onClick={() => onPick(o.id)} className="flex w-full items-center justify-between rounded-xl border border-line px-4 py-3 hover:border-brand"><span className="font-semibold">{o.number} · {o.table}</span><span>{money(o.total)}</span></button>)}</div>
      )}
    </Modal>
  );
}
function RecentOrdersDialog({ orders, onClose, onPick }: { orders: Array<{ id: string; number: string; table: string; total: number; itemCount: number; waiterName?: string; progress?: number; qr?: boolean; qrPending?: boolean }>; onClose: () => void; onPick: (id: string) => void }) {
  return (
    <Modal open onClose={onClose} title="Recent orders" size="lg">
      {orders.length === 0 ? <Empty title="No open orders" hint="Orders sent from this POS will appear here." /> : (
        <div className="space-y-2">
          {orders.map((o) => (
            <button key={o.id} onClick={() => onPick(o.id)} className="w-full rounded-xl border border-line p-3 text-left transition hover:border-brand/50 hover:bg-page">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold tabular-nums">{o.number}</span>
                    {o.qrPending ? <span className="rounded-md bg-warn-pale px-1.5 py-0.5 text-[10px] font-bold text-warn-ink">QR · accept</span> : o.qr ? <span className="rounded-md bg-info-pale px-1.5 py-0.5 text-[10px] font-bold text-info">QR</span> : null}
                  </div>
                  <p className="mt-1 truncate text-xs text-ink-soft">{o.table.length <= 3 ? `Table ${o.table}` : o.table} · {o.itemCount} {o.itemCount === 1 ? 'item' : 'items'} · {o.waiterName ?? '—'}</p>
                </div>
                <span className="shrink-0 text-sm font-semibold">{money(o.total)}</span>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-page"><div className="h-full rounded-full bg-brand" style={{ width: `${Math.round((o.progress ?? 0) * 100)}%` }} /></div>
            </button>
          ))}
        </div>
      )}
    </Modal>
  );
}
function LocalOrdersDialog({ orders, onClose }: { orders: LocalOfflineOrder[]; onClose: () => void }) {
  return (
    <Modal open onClose={onClose} title="Orders on this device" size="lg">
      <div className="mb-4 rounded-xl bg-warn-pale p-3 text-sm text-warn-ink">These orders are stored on this device only. They are not sent to the server.</div>
      {!orders.length ? <Empty title="No device orders" /> : (
        <div className="max-h-[65vh] space-y-3 overflow-y-auto">
          {orders.map((order) => (
            <article key={order.id} className="rounded-xl border border-line p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div><p className="font-bold">{order.number}</p><p className="mt-1 text-xs text-ink-soft">{new Date(order.createdAt).toLocaleString('en-KE', { dateStyle: 'medium', timeStyle: 'short' })} · {order.type === 'dine_in' ? `Table ${order.tableNumber ?? '—'}` : order.type.replace('_', ' ')}</p></div>
                <p className="font-semibold">{money(order.total)} <span className="text-xs font-normal text-ink-soft">estimated</span></p>
              </div>
              {order.customerName && <p className="mt-2 text-xs text-ink-soft">Customer: {order.customerName}{order.customerPhone ? ` · ${order.customerPhone}` : ''}</p>}
              <div className="mt-3 space-y-1 border-t border-line pt-2">
                {order.items.map((item) => <div key={item.lineId} className="flex justify-between gap-3 text-sm"><span>{item.qty} × <span className="uppercase">{item.name}</span>{item.variant ? ` · ${item.variant}` : ''}{item.modifiers.length ? ` · ${item.modifiers.join(', ')}` : ''}</span><span className="shrink-0">{money(item.qty * item.unitPrice)}</span></div>)}
              </div>
              {order.deliveryAddress && <p className="mt-2 text-xs text-ink-soft">Delivery: {order.deliveryAddress}</p>}
            </article>
          ))}
        </div>
      )}
    </Modal>
  );
}
function HeldOrders({ onClose, onPick }: { onClose: () => void; onPick: (id: string) => void }) {
  const { data, isLoading } = useQuery<Order[]>({ queryKey: ['orders', 'held'], queryFn: () => get('/orders', { status: 'held', mine: '1' }) });
  return (
    <Modal open onClose={onClose} title="Held orders">
      {isLoading ? <Skeleton className="h-20" /> : !data?.length ? <Empty title="No held orders" /> : (
        <div className="space-y-2">{data.map((o) => <button key={o._id} onClick={() => onPick(o._id)} className="flex w-full items-center justify-between rounded-xl border border-line px-4 py-3 hover:border-brand"><span><b>{o.number}</b> <span className="text-xs text-ink-soft">{o.customerName ?? o.tableNumber ?? o.type}</span></span><span>{money(o.totals.total)}</span></button>)}</div>
      )}
    </Modal>
  );
}
function SplitDialog({ order, onClose, onDone }: { order: Order; onClose: () => void; onDone: (id: string) => void }) {
  const { handleError } = useFeedback();
  const [sel, setSel] = useState<Record<string, number>>({});
  const lines = order.items.filter((i) => !i.voided && !i.parentLineId);
  return (
    <Modal open onClose={onClose} title="Split bill by item" footer={<Button disabled={!Object.values(sel).some((v) => v > 0)} onClick={() => post<{ created: Order }>(`/orders/${order._id}/split`, { lines: Object.entries(sel).filter(([, q]) => q > 0).map(([lineId, qty]) => ({ lineId, qty })) }).then((r) => onDone(r.created._id)).catch(handleError)}>Move to new bill</Button>}>
      <p className="mb-3 text-sm text-ink-soft">Choose items (and quantities) to move to a separate bill. To split by amount, take partial payments instead.</p>
      <div className="space-y-2">
        {lines.map((l) => (
          <div key={l.lineId} className="flex items-center justify-between gap-3 rounded-xl border border-line px-3 py-2">
            <span className="text-sm"><span className="uppercase">{l.name}</span> <span className="text-ink-soft">× {l.qty}</span></span>
            <Input type="number" min={0} max={l.qty} step={1} className="w-20" value={sel[l.lineId] ?? 0} onChange={(e) => setSel({ ...sel, [l.lineId]: Math.min(l.qty, Math.max(0, Number(e.target.value))) })} />
          </div>
        ))}
      </div>
    </Modal>
  );
}
function CustomerDialog({ order, onClose }: { order: Order; onClose: () => void }) {
  const { handleError, toast } = useFeedback();
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const { data } = useQuery<Array<{ _id: string; name: string; phone?: string }>>({ queryKey: ['customers', q], queryFn: () => get('/crm/customers', { q }), enabled: q.length >= 2 });
  const attach = (id: string) => patch(`/orders/${order._id}`, { customerId: id }).then(() => { qc.invalidateQueries({ queryKey: ['order', order._id] }); toast('Customer attached — loyalty points will be awarded'); onClose(); }).catch(handleError);
  return (
    <Modal open onClose={onClose} title="Attach customer">
      <Field label="Search by name or phone"><Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} /></Field>
      <div className="mt-3 space-y-2">{data?.map((c) => <button key={c._id} onClick={() => attach(c._id)} className="flex w-full justify-between rounded-xl border border-line px-4 py-3 hover:border-brand"><span className="font-semibold">{c.name}</span><span className="text-sm text-ink-soft">{c.phone}</span></button>)}</div>
    </Modal>
  );
}

export { ReceiptPanel, toCents };

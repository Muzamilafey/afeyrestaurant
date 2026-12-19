import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Banknote, Smartphone, CheckCircle2, MessageCircle, Loader2, Printer, MessageSquare, Mail, XCircle, FlaskConical, ShoppingBag, ArrowRight } from 'lucide-react';
import { Button, Field, Input, Modal, Pill, Select, cx } from '@/components/ui';
import { useFeedback } from '@/components/feedback';
import { api, get, post } from '@/lib/api';
import { money, toCents, uuid, fromCents, orderNumber } from '@/lib/format';
import { printReceipt, type ReceiptDoc } from '@/lib/printing';
import { ReceiptPaper } from '@/components/ReceiptPaper';
import { pickReceiptPrinter } from '@/lib/till';
import { useAuth } from '@/auth/AuthContext';
import type { Order } from './types';
import { publishDisplay } from '@/lib/customerDisplay';

type Method = 'cash' | 'mpesa' | 'card' | 'account' | 'mpesa_manual';
interface Attempt { _id: string; status: string; resultDesc?: string; mpesaReceipt?: string; provider: string; error?: string }

export function PaymentDialog({ order, onClose, onPaid, initialMethod = 'cash' }: { order: Order; onClose: () => void; onPaid: (o: Order) => void; initialMethod?: Method }) {
  const { can } = useAuth();
  const { toast, handleError, withApproval } = useFeedback();
  const qc = useQueryClient();
  const balance = order.totals.total - order.totals.paid;
  const [method, setMethod] = useState<Method>(initialMethod);
  const [amount, setAmount] = useState(fromCents(balance));
  const [tendered, setTendered] = useState('');
  const [reference, setReference] = useState('');
  const [phone, setPhone] = useState(order.customerPhone ? `0${order.customerPhone.slice(3)}` : '');
  const [customerId, setCustomerId] = useState(order.customerId ?? '');
  const [busy, setBusy] = useState(false);
  const [attemptId, setAttemptId] = useState<string | null>(null);
  const [paidOrder, setPaidOrder] = useState<Order | null>(order.status === 'paid' ? order : null);
  const [idemKey, setIdemKey] = useState(uuid());

  useEffect(() => setAmount(fromCents(balance)), [balance]);
  const cents = toCents(amount || 0);
  // Tip on top of the bill (cash and M-Pesa). Kept out of sales and credited to the order's waiter.
  const [tipText, setTipText] = useState('');
  const tipCents = method === 'cash' || method === 'mpesa' || method === 'mpesa_manual' ? toCents(tipText || 0) : 0;
  const tenderedCents = tendered ? toCents(tendered) : cents + tipCents;

  const { data: attempt } = useQuery<Attempt>({
    queryKey: ['attempt', attemptId],
    queryFn: () => get(`/orders/${order._id}/mpesa/${attemptId}`),
    enabled: !!attemptId,
    refetchInterval: (q) => (['pending', 'initiated'].includes(q.state.data?.status ?? 'pending') ? 2000 : false),
  });
  const { data: customers } = useQuery<Array<{ _id: string; name: string; phone?: string; credit?: { approved: boolean; limit: number; balance: number } }>>({ queryKey: ['credit-customers'], queryFn: () => get('/crm/customers'), enabled: method === 'account' });

  useEffect(() => {
    if (!attempt) return;
    if (attempt.status === 'succeeded') {
      get<{ order: Order }>(`/orders/${order._id}`).then((r) => {
        qc.invalidateQueries({ queryKey: ['order', order._id] });
        if (r.order.status === 'paid') {
          setPaidOrder(r.order);
          onPaid(r.order);
        } else {
          toast(`M-Pesa ${attempt.mpesaReceipt} received. Balance remaining ${money(r.order.totals.total - r.order.totals.paid)}`);
          setAttemptId(null);
        }
      });
    }
  }, [attempt?.status]);

  const quick = useMemo(() => {
    const b = Math.ceil(balance / 100);
    return [...new Set([b, Math.ceil(b / 100) * 100, Math.ceil(b / 500) * 500, Math.ceil(b / 1000) * 1000])].filter((v) => v >= b).slice(0, 4);
  }, [balance]);

  async function pay() {
    setBusy(true);
    try {
      if (method === 'mpesa') {
        const a = await post<Attempt>(`/orders/${order._id}/mpesa`, { phone, amount: Math.round(cents / 100) * 100, tip: Math.round(tipCents / 100) * 100 || undefined, idempotencyKey: idemKey });
        setAttemptId(a._id);
        setIdemKey(uuid());
        return;
      }
      const body: Record<string, unknown> = { method, amount: cents, idempotencyKey: idemKey };
      if (method === 'cash') body.tendered = tenderedCents;
      if (tipCents > 0) body.tip = tipCents;
      if (method === 'card') body.reference = reference.trim();
      if (method === 'account') body.customerId = customerId;
      const r = await withApproval((approval) => post<{ order: Order; payment: { change: number } }>(`/orders/${order._id}/payments`, { ...body, approval }));
      setIdemKey(uuid());
      if (method === 'cash' && r.payment.change > 0) toast(`Change due: ${money(r.payment.change)}`, 'info');
      qc.invalidateQueries({ queryKey: ['order', order._id] });
      if (r.order.status === 'paid') {
        setPaidOrder(r.order);
        onPaid(r.order);
      } else toast(`Payment recorded. Balance ${money(r.order.totals.total - r.order.totals.paid)}`);
    } catch (e) {
      handleError(e);
    } finally {
      setBusy(false);
    }
  }

  // Customer-facing display: amount to pay, the M-Pesa prompt, then "thank you".
  useEffect(() => {
    const o = paidOrder ?? order;
    const live = o.items.filter((i) => !i.voided);
    const lines = live.filter((i) => !i.parentLineId).map((i) => ({ name: i.name, qty: i.qty, total: i.lineTotal, parts: live.filter((x) => x.parentLineId === i.lineId).map((x) => x.name) }));
    const base = { orderNumber: orderNumber(o.number), lines, subtotal: o.totals.subtotal, total: o.totals.total, paid: o.totals.paid, balance: o.totals.total - o.totals.paid };
    if (paidOrder) publishDisplay({ ...base, stage: 'paid', tip: paidOrder.totals.tips || undefined, receiptNumber: paidOrder.receiptNumber });
    else if (method === 'mpesa' && attempt && ['pending', 'initiated'].includes(attempt.status)) publishDisplay({ ...base, stage: 'mpesa', tip: tipCents || undefined, message: `Enter your M-Pesa PIN on ${phone.replace(/^(\d{4})\d+(\d{3})$/, '$1 *** $2')} to pay ${money(Math.round((cents + tipCents) / 100) * 100)}` });
    else publishDisplay({ ...base, stage: 'pay', tip: tipCents || undefined, message: method === 'mpesa_manual' ? 'Pay to our Till / Paybill by M-Pesa' : method === 'cash' ? 'Paying by cash' : undefined });
  }, [paidOrder, order, method, attempt?.status, tipCents, cents, phone]);

  if (paidOrder) return <ReceiptPanel order={paidOrder} onClose={onClose} />;

  const methods: Array<{ id: Method; label: string; icon: typeof Banknote; show: boolean }> = [
    { id: 'cash', label: 'Cash', icon: Banknote, show: true },
    { id: 'mpesa', label: 'M-Pesa', icon: Smartphone, show: true },
    { id: 'mpesa_manual', label: 'Manual M-Pesa', icon: CheckCircle2, show: true },
  ];
  const waiting = attempt && ['pending', 'initiated'].includes(attempt.status);
  const checkoutLines = order.items.filter((item) => !item.voided && !item.parentLineId);
  const submitLabel = waiting ? 'Waiting for payment confirmation' : method === 'mpesa' ? (attempt ? 'Send STK Push again' : 'Send STK Push') : method === 'mpesa_manual' ? `Mark paid · ${money(cents + tipCents)}` : method === 'cash' && cents === balance ? `Pay · ${money(cents + tipCents)}` : method === 'cash' ? `Receive payment · ${money(cents + tipCents)}` : `Pay · ${money(cents + tipCents)}`;
  const submitDisabled = cents <= 0 || cents > balance || !!waiting || (method === 'cash' && tenderedCents < cents + tipCents) || (method === 'card' && !reference) || (method === 'account' && !customerId);

  return (
    <Modal
      open
      onClose={onClose}
      title={`Pay · ${orderNumber(order.number)}`}
      size="lg"
      className="pos-flow-modal"
      overlayClassName="pos-flow-backdrop"
      footer={(
        <div className="pos-payment-footer">
          <div className="pos-payment-collect" aria-live="polite"><span>Amount now</span><strong>{money(cents + tipCents)}</strong></div>
          <Button className="pos-payment-submit" size="lg" loading={busy || !!waiting} disabled={submitDisabled} onClick={pay}>{submitLabel}</Button>
        </div>
      )}
    >
      <div className="pos-payment-layout">
        <section className="pos-payment-summary">
          <div className="pos-payment-summary-heading">
            <span className="pos-payment-summary-icon"><ShoppingBag className="h-5 w-5" /></span>
            <div><p>My order</p><span>{order.type.replace('_', ' ')}{order.tableNumber ? ` · Table ${order.tableNumber}` : ''}</span></div>
          </div>
          <p className="pos-payment-due-label">Balance due</p>
          <p className="pos-payment-due">{money(balance)}</p>
          {order.totals.paid > 0 && <p className="pos-payment-paid">Paid so far {money(order.totals.paid)} of {money(order.totals.total)}</p>}
          <div className="pos-payment-ticket">
            <div className="pos-payment-ticket-heading"><span>Order {orderNumber(order.number)}</span><span>{checkoutLines.reduce((sum, item) => sum + item.qty, 0)} items</span></div>
            <ul>
              {checkoutLines.slice(0, 4).map((item) => <li key={item.lineId}><span>{item.qty} × {item.name}</span><strong>{money(item.lineTotal)}</strong></li>)}
              {checkoutLines.length > 4 && <li className="pos-payment-more">+{checkoutLines.length - 4} more items</li>}
            </ul>
          </div>
          <p className="pos-split-payment-hint">Split payments are supported. Enter a partial amount, then take the balance with another method.</p>
        </section>
        <section className="pos-payment-form">
          <p className="pos-payment-instruction">Choose how you’d like to pay</p>
          <div className="pos-payment-methods">
            {methods.filter((m) => m.show).map((m) => (
              <button key={m.id} type="button" aria-pressed={method === m.id} onClick={() => { setMethod(m.id); setAttemptId(null); }} className={cx('pos-payment-method', method === m.id && 'is-active')}>
                <span className="pos-payment-method-icon"><m.icon className="h-5 w-5" /></span>
                <span>{m.label}</span>
              </button>
            ))}
          </div>
          <div className="pos-payment-fields">
            <Field label="Amount to pay (KSh)">
              <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} className="h-12 text-lg font-bold" />
            </Field>
          {method === 'cash' && (
            <>
              <Field label="Cash tendered (KSh)">
                <Input inputMode="decimal" value={tendered} placeholder={amount} onChange={(e) => setTendered(e.target.value.replace(/[^\d.]/g, ''))} className="h-12 text-lg" />
              </Field>
              <div className="pos-payment-quick-amounts">{quick.map((q) => <button key={q} onClick={() => setTendered(String(q))} className="rounded-xl border border-line px-3 py-2 text-sm font-semibold hover:bg-page">{q.toLocaleString()}</button>)}</div>
              {tenderedCents > cents + tipCents && <p className="pos-payment-change rounded-xl bg-page px-3 py-2 text-sm">Change: <b>{money(tenderedCents - cents - tipCents)}</b></p>}
            </>
          )}
          {method === 'mpesa' && (
            <>
              <Field label="Customer M-Pesa number" hint="Safaricom number, e.g. 0712 345 678. Amount is rounded to whole shillings.">
                <Input inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} className="h-12 text-lg" />
              </Field>
              {attempt && (
                <div className={cx('pos-payment-attempt rounded-xl border p-3 text-sm', attempt.status === 'succeeded' ? 'border-brand bg-brand-pale' : waiting ? 'border-warn bg-warn-pale' : 'border-danger/40 bg-danger-pale')}>
                  <div className="flex items-center gap-2 font-semibold">
                    {waiting ? <Loader2 className="h-4 w-4 animate-spin" /> : attempt.status === 'succeeded' ? <CheckCircle2 className="h-4 w-4 text-brand" /> : <XCircle className="h-4 w-4 text-danger" />}
                    {waiting ? 'Waiting for the customer to enter their M-Pesa PIN…' : attempt.status === 'succeeded' ? `Paid — ${attempt.mpesaReceipt}` : attempt.resultDesc ?? attempt.error ?? attempt.status}
                  </div>
                  {waiting && <p className="mt-1 text-xs">The order is marked paid only after Safaricom confirms the payment.</p>}
                  {attempt.provider === 'mock' && waiting && (
                    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-warn/40 pt-2">
                      <Pill color="yellow"><FlaskConical className="h-3 w-3" /> SIMULATED provider</Pill>
                      <Button size="sm" variant="secondary" onClick={() => post(`/mpesa/simulate/${attempt._id}`, { resultCode: 0 }).then(() => qc.invalidateQueries({ queryKey: ['attempt', attemptId] })).catch(handleError)}>Simulate success</Button>
                      <Button size="sm" variant="secondary" onClick={() => post(`/mpesa/simulate/${attempt._id}`, { resultCode: 1032 }).then(() => qc.invalidateQueries({ queryKey: ['attempt', attemptId] })).catch(handleError)}>Simulate cancel</Button>
                    </div>
                  )}
                  {waiting && <Button size="sm" variant="ghost" className="mt-2" onClick={() => post(`/orders/${order._id}/mpesa/${attempt._id}/cancel`).then(() => setAttemptId(null)).catch(handleError)}>Stop waiting</Button>}
                </div>
              )}
            </>
          )}
          {method === 'card' && <Field label="Terminal approval / reference code" hint="Card details are never entered here — use the bank terminal."><Input value={reference} onChange={(e) => setReference(e.target.value)} /></Field>}
          {method === 'account' && (
            <Field label="Customer credit account">
              <Select value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
                <option value="">Select customer…</option>
                {customers?.filter((c) => c.credit?.approved).map((c) => <option key={c._id} value={c._id}>{c.name} — available {money((c.credit!.limit ?? 0) - (c.credit!.balance ?? 0))}</option>)}
              </Select>
            </Field>
          )}
          {method === 'mpesa_manual' && (
            <p className="rounded-xl bg-brand-pale px-3 py-2 text-sm text-brand-dark">The customer paid to your Till / Paybill number and you have seen the M-Pesa message. Completing the sale records it as M-Pesa under your name.</p>
          )}
          {(method === 'cash' || method === 'mpesa' || method === 'mpesa_manual') && (
            <div className="pos-payment-tip">
              <p className="label mb-1.5">Tip (optional)</p>
              <div className="pos-payment-tip-options">
                {[0, 5, 10].map((pct) => {
                  const v = pct ? Math.round((cents * pct) / 100 / 100) * 100 : 0;
                  const on = pct ? tipCents === v && v > 0 : !tipCents;
                  return <button key={pct} type="button" onClick={() => setTipText(v ? String(v / 100) : '')} className={cx('rounded-xl border-2 px-3 py-1.5 text-sm font-semibold', on ? 'border-brand bg-brand-50 text-brand-dark' : 'border-line hover:bg-page')}>{pct ? `${pct}% · ${money(v)}` : 'No tip'}</button>;
                })}
                <Input inputMode="decimal" value={tipText} onChange={(e) => setTipText(e.target.value.replace(/[^\d.]/g, ''))} placeholder="Other" className="w-24" aria-label="Tip amount" />
              </div>
              {tipCents > 0 && <p className="mt-1 text-xs text-ink-soft">Customer pays <b>{money(cents + tipCents)}</b> · tip {money(tipCents)} goes to {order.waiterName ?? 'the waiter'}</p>}
            </div>
          )}
          </div>
        </section>
      </div>
    </Modal>
  );
}

export function ReceiptPanel({ order, onClose }: { order: Order; onClose: () => void }) {
  const { toast, handleError, confirm } = useFeedback();
  const { can } = useAuth();
  const [to, setTo] = useState(order.customerPhone ? `0${order.customerPhone.slice(3)}` : '');
  // The M-Pesa payer's registered name comes from Safaricom a few seconds after the payment: keep checking for a while.
  const [openedAt] = useState(() => Date.now());
  const { data, refetch } = useQuery<{ text: string; doc: ReceiptDoc; printCount: number }>({
    queryKey: ['receipt', order._id],
    queryFn: () => get(`/orders/${order._id}/receipt`),
    refetchInterval: (q) => {
      const lines = q.state.data?.doc.lines ?? [];
      const mpesa = lines.some((l) => l.k === 'row' && /^M-Pesa/.test(l.l));
      const named = lines.some((l) => l.k === 'row' && /^\s*Paid by /.test(l.l));
      return mpesa && !named && Date.now() - openedAt < 45_000 ? 2500 : false;
    },
  });
  const payerName = data?.doc.lines.map((l) => (l.k === 'row' ? /^\s*Paid by (.+)$/.exec(l.l)?.[1] : undefined)).find(Boolean);
  async function print() {
    try {
      let reason: string | undefined;
      if ((data?.printCount ?? 0) > 0) {
        const c = await confirm({ title: 'Reprint receipt', message: 'This prints a DUPLICATE COPY and is recorded in the audit log.', reason: true, confirmLabel: 'Print duplicate' });
        if (!c.ok) return;
        reason = c.reason;
      }
      // This till's receipt printer (account menu → This till), else the branch's receipt printer, else the browser.
      const printers = await get<Array<{ _id: string; role: string; connection: string; active: boolean; name: string }>>('/integrations/printers').catch(() => []);
      const receiptPrinter = pickReceiptPrinter(printers);
      const r = await post<{ text: string; doc: ReceiptDoc; copy: 'original' | 'duplicate' }>(`/orders/${order._id}/receipt/print`, { reason, printer: receiptPrinter?.name ?? 'browser' });
      if (receiptPrinter) {
        await post(`/integrations/printers/${receiptPrinter._id}/jobs`, { kind: 'receipt', refId: order._id, copy: r.copy, payload: { text: r.text, doc: r.doc }, dedupeKey: `receipt:${order._id}:${r.copy}:${Date.now()}` });
        toast(`Sent to ${receiptPrinter.name}`);
      } else {
        try {
          printReceipt(r.doc);
        } catch (e) {
          await post(`/orders/${order._id}/receipt/print`, { status: 'failed', error: (e as Error).message, printer: 'browser' });
          throw e;
        }
      }
      refetch();
    } catch (e) {
      handleError(e);
    }
  }
  async function send(channel: 'sms' | 'email' | 'whatsapp') {
    try {
      const job = await post<{ status: string; lastError?: string }>(`/orders/${order._id}/receipt/send`, { channel, to });
      toast(job.status === 'skipped' ? `Not sent: ${job.lastError}` : `Receipt queued for ${channel === 'whatsapp' ? 'WhatsApp' : channel.toUpperCase()}`, job.status === 'skipped' ? 'error' : 'success');
    } catch (e) {
      handleError(e);
    }
  }
  return (
    <Modal
      open
      onClose={onClose}
      title="Payment complete"
      size="md"
      className="pos-flow-modal pos-receipt-modal"
      overlayClassName="pos-flow-backdrop"
      footer={<Button className="pos-next-order" size="lg" icon={<ArrowRight className="h-4 w-4" />} onClick={onClose}>Start next order</Button>}
    >
      <div className="pos-receipt-content">
        <div className="pos-receipt-success" role="status" aria-live="polite">
          <span className="pos-receipt-check"><CheckCircle2 className="h-8 w-8" /></span>
          <div>
            <p className="pos-receipt-success-eyebrow">Order {orderNumber(order.number)} complete</p>
            <p className="pos-receipt-success-total">{money(order.totals.total)} received</p>
            <p className="pos-receipt-success-reference">Receipt {order.receiptNumber}{order.source === 'offline' ? ' · pending cloud verification' : ''}</p>
            {payerName && <p className="mt-1 text-sm font-semibold">Paid by {payerName}</p>}
          </div>
        </div>
        <ReceiptPaper doc={data?.doc} animate />
        <div className="flex flex-wrap gap-2">
          <Button className="pos-receipt-print" variant="secondary" icon={<Printer className="h-4 w-4" />} onClick={print} disabled={(data?.printCount ?? 0) > 0 && !can('receipts.reprint')}>
            {(data?.printCount ?? 0) > 0 ? 'Reprint (duplicate)' : 'Print receipt'}
          </Button>
        </div>
        <div className="pos-receipt-delivery">
          <Input placeholder="Phone or email for receipt" value={to} onChange={(e) => setTo(e.target.value)} />
          <div className="pos-receipt-delivery-actions">
            <Button variant="secondary" icon={<MessageSquare className="h-4 w-4" />} onClick={() => send('sms')} disabled={!to || to.includes('@')}>SMS</Button>
            <Button variant="secondary" icon={<MessageCircle className="h-4 w-4" />} onClick={() => send('whatsapp')} disabled={!to || to.includes('@')}>WhatsApp</Button>
            <Button variant="secondary" icon={<Mail className="h-4 w-4" />} onClick={() => send('email')} disabled={!to.includes('@')}>Email</Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

export { api };

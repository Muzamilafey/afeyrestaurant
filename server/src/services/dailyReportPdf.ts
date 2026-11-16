import PDFDocument from 'pdfkit';
import type { ZReport } from './zReport';

export interface DailyReportItem {
  name: string;
  category: string;
  qty: number;
  revenue: number;
}

const GREEN = '#078A3B';
const INK = '#202A24';
const MUTED = '#68736C';
const LINE = '#DDE5DF';
const PALE = '#F3F7F4';
const money = (cents: number) => `KSh ${(cents / 100).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Branded A4 business-day report with totals, payments and every sold item. */
export function createDailySalesReportPdf(report: ZReport, items: DailyReportItem[]) {
  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margins: { top: 42, right: 42, bottom: 48, left: 42 }, bufferPages: true, info: { Title: `Daily sales report ${report.date}`, Author: report.business || 'Chili POS', Subject: 'Daily grouped sales report' } });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('error', reject);
    doc.on('end', () => resolve(Buffer.concat(chunks)));

    const left = 42;
    const right = 553;
    const width = right - left;
    let y = 42;

    const line = (at: number, color = LINE) => doc.moveTo(left, at).lineTo(right, at).lineWidth(0.7).strokeColor(color).stroke();
    const nextPage = () => {
      doc.addPage();
      y = 42;
      doc.font('Helvetica-Bold').fontSize(9).fillColor(GREEN).text(report.business || 'CHILI POS', left, y, { characterSpacing: 0.5 });
      doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(`DAILY SALES REPORT  ·  ${report.date}`, left, y + 14);
      y += 36;
      line(y);
      y += 15;
    };
    const ensure = (height: number) => { if (y + height > doc.page.height - 56) nextPage(); };
    const section = (title: string) => {
      ensure(36);
      doc.font('Helvetica-Bold').fontSize(11).fillColor(INK).text(title, left, y);
      y += 20;
      line(y);
      y += 9;
    };
    const row = (label: string, value: string, opts: { bold?: boolean; fill?: string; indent?: number } = {}) => {
      const h = 20;
      ensure(h);
      if (opts.fill) doc.rect(left, y - 2, width, h).fill(opts.fill);
      const font = opts.bold ? 'Helvetica-Bold' : 'Helvetica';
      doc.font(font).fontSize(9).fillColor(INK).text(label, left + (opts.indent ?? 0) + 8, y + 2, { width: width * 0.66, ellipsis: true });
      doc.font(font).fontSize(9).fillColor(INK).text(value, left + width * 0.68, y + 2, { width: width * 0.30 - 8, align: 'right' });
      y += h;
    };
    const tableHeader = (labels: Array<{ label: string; x: number; w: number; align?: 'left' | 'right' }>) => {
      ensure(24);
      doc.rect(left, y - 2, width, 22).fill(PALE);
      labels.forEach((c) => doc.font('Helvetica-Bold').fontSize(8).fillColor(MUTED).text(c.label.toUpperCase(), c.x, y + 4, { width: c.w, align: c.align ?? 'left', ellipsis: true }));
      y += 23;
    };
    const branchLabel = report.branches.length ? report.branches.join(', ') : 'All branches';
    const generated = new Intl.DateTimeFormat('en-KE', { timeZone: report.timezone, dateStyle: 'medium', timeStyle: 'short' }).format(report.generatedAt);

    doc.roundedRect(left, y, width, 91, 12).fill(GREEN);
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#C9EBD5').text(report.business.toUpperCase() || 'CHILI POS', left + 20, y + 15, { characterSpacing: 0.8 });
    doc.font('Helvetica-Bold').fontSize(22).fillColor('#FFFFFF').text('DAILY SALES REPORT', left + 20, y + 33);
    doc.font('Helvetica').fontSize(9).fillColor('#E8F7EC').text(`${report.date}   ·   ${branchLabel}`, left + 20, y + 65, { width: width - 40, ellipsis: true });
    y += 105;

    const cardGap = 9;
    const cardW = (width - cardGap * 3) / 4;
    const cards = [
      ['GROSS SALES', money(report.sales.gross)],
      ['NET SALES', money(report.sales.net)],
      ['ORDERS', String(report.sales.orders)],
      ['AVG. ORDER', money(report.sales.average)],
    ];
    cards.forEach(([label, value], i) => {
      const x = left + i * (cardW + cardGap);
      doc.roundedRect(x, y, cardW, 57, 8).lineWidth(0.8).strokeColor(LINE).fillAndStroke('#FFFFFF', LINE);
      doc.font('Helvetica-Bold').fontSize(7).fillColor(MUTED).text(label, x + 9, y + 10, { width: cardW - 18, ellipsis: true });
      doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text(value, x + 9, y + 27, { width: cardW - 18, ellipsis: true });
    });
    y += 76;

    section('Sales by item');
    if (!items.length) {
      doc.font('Helvetica').fontSize(9).fillColor(MUTED).text('No paid items were recorded for this business day.', left, y);
      y += 20;
    } else {
      const itemColumns = [
        { label: 'Item', x: left + 8, w: 215 },
        { label: 'Category / department', x: left + 228, w: 145 },
        { label: 'Qty sold', x: left + 378, w: 54, align: 'right' },
        { label: 'Total sales', x: left + 438, w: 65, align: 'right' },
      ] as const;
      tableHeader([...itemColumns]);
      items.forEach((item, i) => {
        if (y + 20 > doc.page.height - 56) { nextPage(); tableHeader([...itemColumns]); }
        if (i % 2 === 0) doc.rect(left, y - 2, width, 20).fill('#FAFCFA');
        doc.font('Helvetica').fontSize(8.5).fillColor(INK).text(item.name, left + 8, y + 2, { width: 212, ellipsis: true });
        doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text(item.category, left + 228, y + 2, { width: 145, ellipsis: true });
        doc.font('Helvetica').fontSize(8.5).fillColor(INK).text(String(item.qty), left + 378, y + 2, { width: 54, align: 'right' });
        doc.font('Helvetica-Bold').fontSize(8.5).fillColor(INK).text(money(item.revenue), left + 438, y + 2, { width: 65, align: 'right' });
        y += 20;
      });
      if (y + 23 > doc.page.height - 56) { nextPage(); tableHeader([...itemColumns]); }
      doc.roundedRect(left, y - 1, width, 22, 4).fill('#E6F4EA');
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor(INK).text(`${items.length} items total`, left + 8, y + 5, { width: 360 });
      doc.text(String(items.reduce((sum, item) => sum + item.qty, 0)), left + 378, y + 5, { width: 54, align: 'right' });
      doc.text(money(items.reduce((sum, item) => sum + item.revenue, 0)), left + 438, y + 5, { width: 65, align: 'right' });
      y += 28;
    }

    section('Payments received');
    if (report.payments.length) {
      const paymentColumns = [
        { label: 'Method', x: left + 8, w: 320 },
        { label: 'Transactions', x: left + 338, w: 74, align: 'right' },
        { label: 'Amount', x: left + 422, w: 81, align: 'right' },
      ] as const;
      tableHeader([...paymentColumns]);
      report.payments.forEach((p, i) => {
        if (y + 20 > doc.page.height - 56) { nextPage(); tableHeader([...paymentColumns]); }
        if (i % 2 === 0) doc.rect(left, y - 2, width, 20).fill('#FAFCFA');
        doc.font('Helvetica').fontSize(9).fillColor(INK).text(p.label, left + 8, y + 2, { width: 320, ellipsis: true });
        doc.font('Helvetica').fontSize(9).fillColor(INK).text(String(p.count), left + 338, y + 2, { width: 74, align: 'right' });
        doc.font('Helvetica-Bold').fontSize(9).fillColor(INK).text(money(p.amount), left + 422, y + 2, { width: 81, align: 'right' });
        y += 20;
      });
    } else row('No payments recorded', money(0));

    section('Daily adjustments');
    row('Discounts', money(report.sales.discounts), { fill: '#FAFCFA' });
    row('Service charge', money(report.sales.serviceCharge));
    row('Tax', money(report.sales.tax), { fill: '#FAFCFA' });
    row(`Refunds (${report.sales.refundCount})`, money(report.sales.refunds));
    if (report.tips.total) row('Tips (not included in sales)', money(report.tips.total), { fill: '#FAFCFA' });

    if (report.attention.openOrders || report.attention.unconfirmedMpesa || report.attention.manualMpesa || report.drawers.some((d) => d.status === 'open')) {
      section('Items to review');
      if (report.attention.openOrders) row(`${report.attention.openOrders} open order(s)`, money(report.attention.openValue));
      if (report.attention.unconfirmedMpesa) row('Unconfirmed M-Pesa payment(s)', String(report.attention.unconfirmedMpesa), { fill: '#FAFCFA' });
      if (report.attention.manualMpesa) row('Manual M-Pesa payment(s)', String(report.attention.manualMpesa));
      if (report.drawers.some((d) => d.status === 'open')) row('Cash drawers still open', String(report.drawers.filter((d) => d.status === 'open').length), { fill: '#FAFCFA' });
    }

    const pages = doc.bufferedPageRange();
    for (let i = pages.start; i < pages.start + pages.count; i++) {
      doc.switchToPage(i);
      const footerY = doc.page.height - 34;
      line(footerY - 8);
      doc.font('Helvetica').fontSize(7.5).fillColor(MUTED).text(`Generated ${generated}  ·  Chili POS`, left, footerY, { width: width * 0.75 });
      doc.text(`Page ${i + 1} of ${pages.count}`, left + width * 0.75, footerY, { width: width * 0.25, align: 'right' });
    }
    doc.end();
  });
}

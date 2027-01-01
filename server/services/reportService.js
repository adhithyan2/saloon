const { dayRangeForDateKey, istDateKey } = require('../utils/helpers');
const { PAYMENT_METHODS } = require('./billingService');

/**
 * Phase 6 reports. All money integer paise; IST day/month boundaries.
 *
 * SALES BASIS (documented choice — audit report is silent):
 *  - Headline "sales collected" = verified bill payments received in the
 *    period MINUS refunds paid out in the period (same definition as the
 *    Phase 4 day-end). Verified advances received are shown separately as
 *    cash-in, not sales, until they adjust into a bill — so an advance is
 *    never double-counted.
 *  - "Billed" = totals of non-void bills created in the period, shown
 *    separately. By-service / by-barber breakdowns attribute bill ITEM
 *    amounts (pre-tax/discount) of non-void bills created in the period,
 *    so they sum exactly to the period subtotal.
 *  - Commission is on COLLECTED attributed revenue: each service item's
 *    amount prorated by its bill's collected fraction
 *    (advanceAdjusted + amountPaidNet) / total, rounded per item.
 */

const inRange = (date, start, end) => {
  const t = new Date(date).getTime();
  return t >= start.getTime() && t <= end.getTime();
};

/** Parse ?from=&to= (YYYY-MM-DD, IST) or ?date= single day. Default today. */
function parseRange(query = {}) {
  const key = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null);
  const fromKey = key(query.from) || key(query.date) || istDateKey();
  const toKey = key(query.to) || key(query.date) || fromKey;
  const [a, b] = fromKey <= toKey ? [fromKey, toKey] : [toKey, fromKey];
  return {
    from: a,
    to: b,
    start: dayRangeForDateKey(a).start,
    end: dayRangeForDateKey(b).end,
  };
}

/** IST month range for ?month=YYYY-MM (default current IST month). */
function parseMonth(query = {}) {
  const m = /^(\d{4})-(\d{2})$/.exec(query.month || '');
  const nowKey = istDateKey();
  const year = m ? Number(m[1]) : Number(nowKey.slice(0, 4));
  const month = m ? Number(m[2]) : Number(nowKey.slice(5, 7));
  const pad = (n) => String(n).padStart(2, '0');
  const first = `${year}-${pad(month)}-01`;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const last = `${year}-${pad(month)}-${pad(lastDay)}`;
  return {
    month: `${year}-${pad(month)}`,
    from: first,
    to: last,
    start: dayRangeForDateKey(first).start,
    end: dayRangeForDateKey(last).end,
  };
}

const collectedOnBillPaise = (bill) =>
  (bill.advanceAdjustedPaise || 0) + (bill.amountPaidPaise || 0);

/**
 * Sales report over a period. `payments`/`bills` may contain extra rows;
 * filtering to the period happens here so the function is pure/testable.
 * Dues collected = bill payments in period against bills created BEFORE
 * the period (needs those bills passed in `bills` too — controller does).
 */
function salesReport({ payments = [], bills = [], start, end }) {
  const periodPayments = payments.filter((p) => inRange(p.createdAt, start, end));
  const periodBills = bills.filter((b) => inRange(b.createdAt, start, end));
  const liveBills = periodBills.filter((b) => b.status !== 'void');
  const billById = new Map(bills.map((b) => [String(b._id), b]));

  const byMethod = {};
  for (const method of PAYMENT_METHODS) {
    byMethod[method] = { billPaymentsPaise: 0, advancesPaise: 0, refundsPaise: 0, netPaise: 0 };
  }
  let billPaymentsPaise = 0;
  let advancesReceivedPaise = 0;
  let pendingAdvancesPaise = 0;
  let refundsPaise = 0;
  let duesCollectedPaise = 0;
  for (const p of periodPayments) {
    const bucket = byMethod[p.method] || byMethod.other;
    if (p.kind === 'bill' && p.status === 'verified') {
      bucket.billPaymentsPaise += p.amountPaise || 0;
      billPaymentsPaise += p.amountPaise || 0;
      const bill = p.bill ? billById.get(String(p.bill)) : null;
      if (bill && new Date(bill.createdAt).getTime() < start.getTime()) {
        duesCollectedPaise += p.amountPaise || 0;
      }
    } else if (p.kind === 'advance' && p.status === 'verified') {
      bucket.advancesPaise += p.amountPaise || 0;
      advancesReceivedPaise += p.amountPaise || 0;
    } else if (p.kind === 'advance' && p.status === 'pending') {
      pendingAdvancesPaise += p.amountPaise || 0;
    } else if (p.kind === 'refund' && p.status === 'refunded') {
      bucket.refundsPaise += p.amountPaise || 0;
      refundsPaise += p.amountPaise || 0;
    }
  }
  for (const method of PAYMENT_METHODS) {
    const b = byMethod[method];
    b.netPaise = b.billPaymentsPaise + b.advancesPaise - b.refundsPaise;
  }

  // Item attribution (billed basis) by service/product and by barber.
  const byService = new Map();
  const byBarber = new Map();
  for (const bill of liveBills) {
    for (const item of bill.items || []) {
      const sKey = `${item.kind}:${String(item.name || '').trim().toLowerCase()}`;
      const svc = byService.get(sKey) || {
        name: item.name, kind: item.kind, qty: 0, amountPaise: 0,
      };
      svc.qty += item.qty || 0;
      svc.amountPaise += item.amountPaise || 0;
      byService.set(sKey, svc);

      const barberId = item.barberId || bill.barberId || null;
      const bKey = barberId ? String(barberId) : 'unassigned';
      const bar = byBarber.get(bKey) || {
        barberId: barberId ? String(barberId) : null,
        barberName: item.barberName || bill.barberName || 'Unassigned',
        items: 0, amountPaise: 0,
      };
      if (!bar.barberName || bar.barberName === 'Unassigned') {
        bar.barberName = item.barberName || bill.barberName || bar.barberName;
      }
      bar.items += item.qty || 0;
      bar.amountPaise += item.amountPaise || 0;
      byBarber.set(bKey, bar);
    }
  }

  return {
    salesCollectedPaise: billPaymentsPaise - refundsPaise,
    billPaymentsPaise,
    advancesReceivedPaise,
    pendingAdvancesPaise,
    refundsPaise,
    duesCollectedPaise,
    totalCollectedPaise: billPaymentsPaise + advancesReceivedPaise - refundsPaise,
    billedPaise: liveBills.reduce((s, b) => s + (b.totalPaise || 0), 0),
    subtotalPaise: liveBills.reduce((s, b) => s + (b.subtotalPaise || 0), 0),
    discountPaise: liveBills.reduce((s, b) => s + (b.discountPaise || 0), 0),
    taxPaise: liveBills.reduce((s, b) => s + (b.taxAmountPaise || 0), 0),
    billsCount: liveBills.length,
    voidBillsCount: periodBills.length - liveBills.length,
    duesOutstandingPaise: liveBills.reduce((s, b) => s + (b.balanceDuePaise || 0), 0),
    byMethod,
    byService: [...byService.values()].sort((a, b) => b.amountPaise - a.amountPaise),
    byBarber: [...byBarber.values()].sort((a, b) => b.amountPaise - a.amountPaise),
  };
}

/** Monthly P&L: sales collected (basis above) − expenses = profit. */
function monthlyPL({ payments = [], bills = [], expenses = [], start, end }) {
  const sales = salesReport({ payments, bills, start, end });
  const periodExpenses = expenses.filter((e) => inRange(e.date, start, end));
  const byCategory = {};
  let expensesPaise = 0;
  for (const e of periodExpenses) {
    byCategory[e.category || 'other'] = (byCategory[e.category || 'other'] || 0) + (e.amountPaise || 0);
    expensesPaise += e.amountPaise || 0;
  }
  return {
    salesCollectedPaise: sales.salesCollectedPaise,
    advancesReceivedPaise: sales.advancesReceivedPaise,
    billedPaise: sales.billedPaise,
    billsCount: sales.billsCount,
    expensesPaise,
    expensesByCategory: byCategory,
    profitPaise: sales.salesCollectedPaise - expensesPaise,
    // Cash view: advances are cash in the drawer even before they are sales.
    cashProfitPaise: sales.totalCollectedPaise - expensesPaise,
  };
}

/**
 * Barber performance + commission. Revenue attributed from bill service
 * items; commission on the collected fraction (see header). Per-barber
 * commissionPercent override (staff subdocument) wins over business setting.
 */
function barberPerformance({ business, bills = [], queueEntries = [], start, end }) {
  const defaultPct = Number(business?.settings?.commissionPercent) || 0;
  const staffById = new Map((business?.staff || []).map((s) => [String(s._id), s]));
  const rows = new Map();
  const rowFor = (barberId, barberName) => {
    const key = barberId ? String(barberId) : 'unassigned';
    if (!rows.has(key)) {
      const member = barberId ? staffById.get(String(barberId)) : null;
      rows.set(key, {
        barberId: barberId ? String(barberId) : null,
        barberName: member?.name || barberName || 'Unassigned',
        servicesCompleted: 0,
        serviceItems: 0,
        revenuePaise: 0,
        collectedRevenuePaise: 0,
        commissionPercent: member?.commissionPercent != null
          ? Number(member.commissionPercent)
          : defaultPct,
        commissionPaise: 0,
      });
    }
    return rows.get(key);
  };

  for (const q of queueEntries) {
    if (q.status !== 'completed') continue;
    const when = q.completedAt || q.createdAt;
    if (!inRange(when, start, end)) continue;
    rowFor(q.staffId || null, q.staffName).servicesCompleted += 1;
  }

  for (const bill of bills) {
    if (bill.status === 'void' || !inRange(bill.createdAt, start, end)) continue;
    const fraction = bill.totalPaise > 0
      ? Math.min(1, collectedOnBillPaise(bill) / bill.totalPaise)
      : 0;
    for (const item of bill.items || []) {
      if (item.kind !== 'service') continue;
      const row = rowFor(item.barberId || bill.barberId || null, item.barberName || bill.barberName);
      row.serviceItems += item.qty || 0;
      row.revenuePaise += item.amountPaise || 0;
      row.collectedRevenuePaise += Math.round((item.amountPaise || 0) * fraction);
    }
  }

  const list = [...rows.values()]
    .filter((r) => r.servicesCompleted > 0 || r.serviceItems > 0)
    .map((r) => ({
      ...r,
      commissionPaise: Math.round((r.collectedRevenuePaise * r.commissionPercent) / 100),
    }))
    .sort((a, b) => b.collectedRevenuePaise - a.collectedRevenuePaise);
  return {
    barbers: list,
    totals: {
      servicesCompleted: list.reduce((s, r) => s + r.servicesCompleted, 0),
      revenuePaise: list.reduce((s, r) => s + r.revenuePaise, 0),
      collectedRevenuePaise: list.reduce((s, r) => s + r.collectedRevenuePaise, 0),
      commissionPaise: list.reduce((s, r) => s + r.commissionPaise, 0),
    },
  };
}

// --- CSV -------------------------------------------------------------------
const csvCell = (value) => {
  const text = value == null ? '' : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
const toCsv = (rows) => `${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
const rupees = (paise) => (Number(paise || 0) / 100).toFixed(2);

function salesCsv(report, { from, to }) {
  const rows = [
    ['QueueBook sales report', `${from} to ${to}`],
    ['Sales collected (bill payments - refunds) INR', rupees(report.salesCollectedPaise)],
    ['Bill payments INR', rupees(report.billPaymentsPaise)],
    ['Advances received INR', rupees(report.advancesReceivedPaise)],
    ['Refunds INR', rupees(report.refundsPaise)],
    ['Dues collected INR', rupees(report.duesCollectedPaise)],
    ['Billed (non-void bills) INR', rupees(report.billedPaise)],
    ['Bills count', report.billsCount],
    [],
    ['Payment method', 'Bill payments INR', 'Advances INR', 'Refunds INR', 'Net INR'],
    ...PAYMENT_METHODS.map((m) => [
      m,
      rupees(report.byMethod[m].billPaymentsPaise),
      rupees(report.byMethod[m].advancesPaise),
      rupees(report.byMethod[m].refundsPaise),
      rupees(report.byMethod[m].netPaise),
    ]),
    [],
    ['Service/product', 'Kind', 'Qty', 'Amount INR'],
    ...report.byService.map((s) => [s.name, s.kind, s.qty, rupees(s.amountPaise)]),
    [],
    ['Barber', 'Items', 'Amount INR'],
    ...report.byBarber.map((b) => [b.barberName, b.items, rupees(b.amountPaise)]),
  ];
  return toCsv(rows);
}

function expensesCsv(expenses = []) {
  const rows = [
    ['Date', 'Category', 'Amount INR', 'Note'],
    ...expenses.map((e) => [
      istDateKey(e.date), e.category, rupees(e.amountPaise), e.note || '',
    ]),
    ['Total', '', rupees(expenses.reduce((s, e) => s + (e.amountPaise || 0), 0)), ''],
  ];
  return toCsv(rows);
}

function plCsv(pl, { month }) {
  const rows = [
    ['QueueBook monthly P&L', month],
    ['Sales collected INR', rupees(pl.salesCollectedPaise)],
    ['Advances received INR', rupees(pl.advancesReceivedPaise)],
    ['Billed INR', rupees(pl.billedPaise)],
    ['Bills count', pl.billsCount],
    [],
    ['Expense category', 'Amount INR'],
    ...Object.entries(pl.expensesByCategory).map(([c, v]) => [c, rupees(v)]),
    ['Total expenses INR', rupees(pl.expensesPaise)],
    [],
    ['Profit (sales - expenses) INR', rupees(pl.profitPaise)],
    ['Cash profit (incl. advances) INR', rupees(pl.cashProfitPaise)],
  ];
  return toCsv(rows);
}

module.exports = {
  parseRange,
  parseMonth,
  salesReport,
  monthlyPL,
  barberPerformance,
  collectedOnBillPaise,
  csvCell,
  toCsv,
  salesCsv,
  expensesCsv,
  plCsv,
};

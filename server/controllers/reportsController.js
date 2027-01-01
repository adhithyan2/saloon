const Bill = require('../models/Bill');
const Payment = require('../models/Payment');
const Queue = require('../models/Queue');
const Expense = require('../models/Expense');
const { dayRangeForDateKey, istDateKey } = require('../utils/helpers');
const { rupeesToPaise, isValidPaise } = require('../utils/money');
const {
  parseRange, parseMonth, salesReport, monthlyPL, barberPerformance,
  salesCsv, expensesCsv, plCsv,
} = require('../services/reportService');

/**
 * Phase 6 reports + expenses. Owner-only except barber performance, where
 * a barber sees only their own row. Sales basis: see reportService header
 * (collected net of refunds headline, billed shown separately).
 */

const EXPENSE_CATEGORIES = ['rent', 'salary', 'utilities', 'supplies', 'marketing', 'maintenance', 'other'];

async function fetchRangeData(businessId, start, end) {
  const range = { $gte: start, $lte: end };
  const payments = (await Payment.find({ business: businessId, createdAt: range })) || [];
  const bills = (await Bill.find({ business: businessId, createdAt: range })) || [];
  // Bills referenced by period payments but created earlier (dues collected).
  const known = new Set(bills.map((b) => String(b._id)));
  const extraIds = [...new Set(payments.map((p) => p.bill).filter(Boolean).map(String))]
    .filter((id) => !known.has(id));
  if (extraIds.length) {
    const extra = (await Bill.find({ business: businessId, _id: { $in: extraIds } })) || [];
    bills.push(...extra);
  }
  return { payments, bills };
}

function sendCsv(res, filename, csv) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  return res.send(csv);
}

/** GET /business/reports/sales?from=&to= (or ?date=) */
exports.getSalesReport = async (req, res, next) => {
  try {
    const range = parseRange(req.query);
    const { payments, bills } = await fetchRangeData(req.business._id, range.start, range.end);
    const report = salesReport({ payments, bills, start: range.start, end: range.end });
    if (req.query.format === 'csv') {
      return sendCsv(res, `sales-${range.from}-to-${range.to}.csv`, salesCsv(report, range));
    }
    return res.json({ from: range.from, to: range.to, report });
  } catch (err) {
    return next(err);
  }
};

/** GET /business/reports/pl?month=YYYY-MM */
exports.getMonthlyPL = async (req, res, next) => {
  try {
    const month = parseMonth(req.query);
    const { payments, bills } = await fetchRangeData(req.business._id, month.start, month.end);
    const expenses = (await Expense.find({
      business: req.business._id,
      date: { $gte: month.start, $lte: month.end },
    })) || [];
    const pl = monthlyPL({
      payments, bills, expenses, start: month.start, end: month.end,
    });
    if (req.query.format === 'csv') {
      return sendCsv(res, `pl-${month.month}.csv`, plCsv(pl, month));
    }
    return res.json({ month: month.month, pl });
  } catch (err) {
    return next(err);
  }
};

/** GET /business/reports/barbers?from=&to= — barber sees own row only. */
exports.getBarberPerformance = async (req, res, next) => {
  try {
    const range = parseRange(req.query);
    const bills = (await Bill.find({
      business: req.business._id,
      createdAt: { $gte: range.start, $lte: range.end },
    })) || [];
    const queueEntries = (await Queue.find({
      business: req.business._id,
      status: 'completed',
      completedAt: { $gte: range.start, $lte: range.end },
    })) || [];
    const result = barberPerformance({
      business: req.business, bills, queueEntries, start: range.start, end: range.end,
    });
    if (req.user.role === 'staff') {
      const own = result.barbers.filter(
        (b) => String(b.barberId || '') === String(req.user.staffId || '')
      );
      return res.json({
        from: range.from,
        to: range.to,
        barbers: own,
        totals: {
          servicesCompleted: own.reduce((s, r) => s + r.servicesCompleted, 0),
          revenuePaise: own.reduce((s, r) => s + r.revenuePaise, 0),
          collectedRevenuePaise: own.reduce((s, r) => s + r.collectedRevenuePaise, 0),
          commissionPaise: own.reduce((s, r) => s + r.commissionPaise, 0),
        },
      });
    }
    return res.json({ from: range.from, to: range.to, ...result });
  } catch (err) {
    return next(err);
  }
};

// --- Expenses CRUD (owner-only) --------------------------------------------
function parseExpenseBody(body = {}, { partial = false } = {}) {
  const out = {};
  if (!partial || body.amountPaise !== undefined || body.amount !== undefined) {
    const amountPaise = body.amountPaise != null
      ? Number(body.amountPaise)
      : rupeesToPaise(body.amount);
    if (!isValidPaise(amountPaise) || amountPaise === 0) {
      return { error: 'Expense amount must be greater than zero' };
    }
    out.amountPaise = amountPaise;
  }
  if (!partial || body.category !== undefined) {
    const category = String(body.category || 'other').trim().toLowerCase();
    if (!EXPENSE_CATEGORIES.includes(category)) {
      return { error: `Category must be one of: ${EXPENSE_CATEGORIES.join(', ')}` };
    }
    out.category = category;
  }
  if (!partial || body.date !== undefined) {
    const key = String(body.date || istDateKey()).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key) || Number.isNaN(Date.parse(`${key}T00:00:00Z`))) {
      return { error: 'Expense date must be YYYY-MM-DD' };
    }
    // Midday IST so the expense always lands inside its calendar day/month.
    out.date = new Date(dayRangeForDateKey(key).start.getTime() + 12 * 60 * 60 * 1000);
  }
  if (body.note !== undefined) out.note = String(body.note || '').slice(0, 300);
  if (body.attachmentUrl !== undefined) out.attachmentUrl = String(body.attachmentUrl || '').slice(0, 500);
  return { value: out };
}

async function loadExpense(req, res) {
  const expense = await Expense.findById(req.params.id);
  if (!expense) {
    res.status(404).json({ message: 'Expense not found' });
    return null;
  }
  if (String(expense.business) !== String(req.business._id)) {
    res.status(403).json({ message: 'Not authorized for this expense' });
    return null;
  }
  return expense;
}

/** GET /business/expenses?month=YYYY-MM&category=&format=csv */
exports.listExpenses = async (req, res, next) => {
  try {
    const month = parseMonth(req.query);
    const filter = {
      business: req.business._id,
      date: { $gte: month.start, $lte: month.end },
    };
    if (req.query.category) filter.category = String(req.query.category).toLowerCase();
    let query = Expense.find(filter);
    if (typeof query?.sort === 'function') query = query.sort({ date: -1 });
    const expenses = (await query) || [];
    if (req.query.format === 'csv') {
      return sendCsv(res, `expenses-${month.month}.csv`, expensesCsv(expenses));
    }
    return res.json({
      month: month.month,
      expenses,
      totalPaise: expenses.reduce((s, e) => s + (e.amountPaise || 0), 0),
    });
  } catch (err) {
    return next(err);
  }
};

exports.createExpense = async (req, res, next) => {
  try {
    const { value, error } = parseExpenseBody(req.body || {});
    if (error) return res.status(400).json({ message: error });
    const expense = await Expense.create({
      business: req.business._id,
      createdBy: req.user._id,
      ...value,
    });
    return res.status(201).json({ expense });
  } catch (err) {
    return next(err);
  }
};

exports.updateExpense = async (req, res, next) => {
  try {
    const expense = await loadExpense(req, res);
    if (!expense) return undefined;
    const { value, error } = parseExpenseBody(req.body || {}, { partial: true });
    if (error) return res.status(400).json({ message: error });
    Object.assign(expense, value);
    await expense.save();
    return res.json({ expense });
  } catch (err) {
    return next(err);
  }
};

exports.deleteExpense = async (req, res, next) => {
  try {
    const expense = await loadExpense(req, res);
    if (!expense) return undefined;
    if (typeof expense.deleteOne === 'function') await expense.deleteOne();
    else await Expense.findByIdAndDelete(expense._id);
    return res.json({ message: 'Expense deleted' });
  } catch (err) {
    return next(err);
  }
};

exports.__test = { parseExpenseBody, EXPENSE_CATEGORIES };

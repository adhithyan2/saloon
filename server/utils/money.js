/**
 * Money convention (Phase 1).
 *
 * The audit report (§10.2) lists money fields but does not fix a unit.
 * Existing QueueBook fields (Business.services[].price, Appointment.amount /
 * advanceAmount / priceSnapshot, Business.payments.advanceAmount) are RUPEES
 * as plain Numbers and stay that way for backward compatibility.
 *
 * Every NEW Phase 1 money field is an INTEGER number of PAISE and is named
 * with a `Paise` suffix (e.g. Bill.totalPaise, Payment.amountPaise), so the
 * unit is unambiguous at every read/write site and float rounding can never
 * creep into bills, payments, expenses, or stock valuation.
 * Convert only at the boundary with the helpers below.
 */
function rupeesToPaise(rupees) {
  const n = Number(rupees);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}
function paiseToRupees(paise) {
  const n = Number(paise);
  if (!Number.isFinite(n)) return 0;
  return n / 100;
}
const isValidPaise = (v) => Number.isInteger(v) && v >= 0;
// Mongoose field factory for a paise amount.
const paiseField = (extra = {}) => ({
  type: Number,
  default: 0,
  validate: { validator: isValidPaise, message: 'Amount must be a non-negative integer (paise)' },
  ...extra,
});
module.exports = { rupeesToPaise, paiseToRupees, isValidPaise, paiseField };

const mongoose = require('mongoose');
const { paiseField } = require('../utils/money');

/** Business expense (Phase 1 foundation; reports/P&L are Phase 6). */
const expenseSchema = new mongoose.Schema({
  business: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', required: true },
  date: { type: Date, required: true, default: Date.now },
  category: {
    type: String,
    enum: ['rent', 'salary', 'utilities', 'supplies', 'marketing', 'maintenance', 'other'],
    default: 'other',
  },
  amountPaise: paiseField({ required: true }),
  note: { type: String, default: '' },
  attachmentUrl: { type: String, default: '' },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
}, { timestamps: true });

expenseSchema.index({ business: 1, date: -1 });
expenseSchema.index({ business: 1, category: 1, date: -1 });

module.exports = mongoose.model('Expense', expenseSchema);

import mongoose from 'mongoose';
import AutoIncrementFactory from 'mongoose-sequence';

const AutoIncrement = AutoIncrementFactory(mongoose);

const voucherCategoriesSchema = new mongoose.Schema({
  voucher_id: {
    type: Number,
  },
  // such as food, fashion
  vouchers_type: {
    type: String,
    required: true,
    unique: true,
  },
  description: {
    type: String,
    required: true,
  },
  quantity_left: {
    type: Number,
    required: true,
    default: 10,
  },
});

voucherCategoriesSchema.plugin(AutoIncrement, {
  inc_field: 'voucher_id',
  start_seq: 1000,
});

const VoucherCategory = mongoose.model('VoucherCategory', voucherCategoriesSchema);

export default VoucherCategory;

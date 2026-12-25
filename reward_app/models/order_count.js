import mongoose from 'mongoose';

const orderCounterSchema = new mongoose.Schema({
  count: {
    type: Number,
    default: 0
  },
  date: {
    type: String,
    required: true,
    unique: true
  }
});

const OrderCounter = mongoose.model('OrderCounter', orderCounterSchema);

export default OrderCounter;

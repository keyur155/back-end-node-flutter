import mongoose from 'mongoose';
import User from './user_model.js';

const OrderGeneratedSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    product_id: {
      type: Number,
      require: true,
    },
    order_id: {
      type: String,
      required: true,
      unique: true,
    },
    PhoneNumber: {
      type: Number,
      required: true,
    },
    purchase_order_name: {
      type: String,
      required: true,
    },
    product_price: {
      type: Number,
      required: true,
    },
    address: {
      type: String,
      required: true,
    },
    transaction_id: {
      type: String,
      required: true,
      unique: true,
    },
    imagePath: {
      type: String,
      require: true,
    },
    productName: {
      type: String,
      required: true,
    },
    size: {
      type: String,
    },
    selectedColor: {
      type: String,
    },
    quantity: {
      type: String,
    },
    orderStatus: { type: String, default: 'pending', required: true },
    Date: { type: Date, required: true },
  },
  { timestamps: true }
);

const OrderGenerated = mongoose.model('OrderGenerated', OrderGeneratedSchema);

export default OrderGenerated;

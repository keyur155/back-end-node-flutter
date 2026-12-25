import mongoose from 'mongoose';
import User from './user_model.js';

const paymentSchema = new mongoose.Schema({
    userId: { type: String, required: true },
    amount: { type: Number, required: true },
    phoneNumber : { type : String , required: true},
    timestamp: { type: Date, default: Date.now },
    upi :{type : String , required :true},
    orderId:{type:String ,required:true},
    paymentStatus: { type: String, default: 'pending', required: true }
  });
  
  const Payment = mongoose.model('Payment', paymentSchema);
  export default Payment;
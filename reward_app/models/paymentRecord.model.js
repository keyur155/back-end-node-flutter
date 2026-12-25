import mongoose from 'mongoose';

const PaymentRecord = mongoose.Schema({
    user:{
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true
    },
    
})
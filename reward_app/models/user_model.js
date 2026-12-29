import mongoose from 'mongoose';

const userSchema = new mongoose.Schema({
  phoneNumber: { type: String, required: true, unique: true },
  countryCode :{type:String},
  email: { type: String, unique: true, sparse: true },
  otp: { type: String },
  otpExpiry: { type: Date },
  otpBackend: { type: String, enum: ['redis', 'mongodb', null], default: null },
  otpAttempts: { type: Number, default: 0 },
  otpCooldownUntil: { type: Date },
  otpResendLockUntil: { type: Date },
  echoCoins: {type: Number ,default: 0 },
  isGhost: { type: Boolean, default: true }
//  status : {type: Boolean, require: true}
//  password: { type: String, required: true }
});

const User = mongoose.model('User', userSchema);

export default User;



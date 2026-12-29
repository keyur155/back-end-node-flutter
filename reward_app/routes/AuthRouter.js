import express from 'express';
import AuthController from '../controllers/AuthController.js';
import authMiddleware from '../middlewares/authMiddleware.js';
import {
  otpSendRateLimiter,
  otpVerifyRateLimiter,
} from '../middlewares/otpRateLimiter.js';

const router = express.Router();

router.post('/login', otpSendRateLimiter, AuthController.login);
router.post('/index', authMiddleware, AuthController.index);
router.post('/verifyOTP', otpVerifyRateLimiter, AuthController.verifyOTP);
router.post('/resendOTP', otpSendRateLimiter, AuthController.resendOTP);

export default router;

import express from 'express';
import coinshistory from '../controllers/coin.controller.js';
import authMiddleware from '../middlewares/authMiddleware.js';
const router = express.Router();

router.get('/coins-debit-records',authMiddleware, coinshistory.getDebitHistory );
router.get('/coins-credit-records',authMiddleware,coinshistory.getCreditHistory);
router.get('/payment-records',authMiddleware,coinshistory.getPaymentRecord);
router.post('/redeem-qr',authMiddleware,coinshistory.redeemQr);
export default router;

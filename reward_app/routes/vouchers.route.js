import { Router } from 'express';
import upload from '../middlewares/multer.js';
import authMiddleware from '../middlewares/authMiddleware.js';
import voucherController from '../controllers/voucher.controller.js';

const router = Router();

router.get('/get-vouchers-categories', authMiddleware, voucherController.getVouchersCategories);
router.get('/get-product-info', authMiddleware, voucherController.getProductInfo);
router.get('/getVouchers',authMiddleware,voucherController.getVouchers)
router.post('/checkoutVoucher' , authMiddleware , voucherController.checkOutVoucher)

export default router;
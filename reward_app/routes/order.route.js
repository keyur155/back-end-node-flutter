import { Router } from 'express';
import authMiddleware from '../middlewares/authMiddleware.js';
import orderController from '../controllers/order.controller.js';

const router = Router();

router.get('/order_record', authMiddleware, orderController.getOrders);
router.post('/orderGenerated',authMiddleware, orderController.orderGenerated );
// router.get('/get-product-info', authMiddleware, voucherController.getProductInfo);
// router.get('/getVouchers',authMiddleware,voucherController.getVouchers)


export default router;
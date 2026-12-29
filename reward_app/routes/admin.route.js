import express from 'express';
import upload from '../middlewares/multer.js';
import requireAdmin from '../middlewares/requireAdmin.js';
import { adminLoginRateLimiter } from '../middlewares/otpRateLimiter.js';
import adminController from '../controllers/admin.controller.js';

const router = express.Router();

// Public admin login (rate-limited; authenticates against local Admin collection with bcrypt)
router.post('/login', adminLoginRateLimiter, adminController.adminLogin);

// Protected admin routes (strictly require signed admin JWT with role='admin'|'super admin')
router.get('/get-order-admin', requireAdmin, adminController.getOrderAdmin);
router.post('/upload', requireAdmin, upload, adminController.uploadMedia);
router.get('/get-categories', requireAdmin, adminController.getCategories);
router.post('/category', requireAdmin, adminController.addCategory);
router.delete('/delete-category', requireAdmin, adminController.deleteCategory);
router.put('/update-category', requireAdmin, adminController.updateCategory);
router.get('/get-product-info', requireAdmin, adminController.getProductinfo);
router.post('/edit-product', requireAdmin, adminController.editProduct);
router.post('/delete-product', requireAdmin, adminController.deleteProduct);
router.post('/products', requireAdmin, adminController.product);
router.get('/app-counter', requireAdmin, adminController.getAppCounter);
router.get('/get-machine-data', requireAdmin, adminController.getMachineData);
router.get('/get-machine-images', requireAdmin, adminController.getMachineImages);
router.get('/get-filtered-data', requireAdmin, adminController.getFilteredData);
router.get('/get-total-counter', requireAdmin, adminController.getTotalCounter);

export default router;

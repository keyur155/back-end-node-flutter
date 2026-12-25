import express from 'express';
import upload from '../middlewares/multer.js';
import authMiddleware from '../middlewares/authMiddleware.js';
import adminController from '../controllers/admin.controller.js';

const router = express.Router();

router.get('/get-order-admin', authMiddleware, adminController.getOrderAdmin);
router.post('/upload', authMiddleware, upload, adminController.uploadMedia);
router.get('/get-categories', authMiddleware, adminController.getCategories);
router.post('/category', authMiddleware, adminController.addCategory);
router.delete('/delete-category', authMiddleware, adminController.deleteCategory);
router.put('/update-category', authMiddleware, adminController.updateCategory);
router.get('/get-product-info', authMiddleware, adminController.getProductinfo);
router.post('/edit-product', authMiddleware, adminController.editProduct);
router.post('/delete-product', authMiddleware, adminController.deleteProduct);
router.post('/products', authMiddleware, adminController.product);
router.get('/app-counter', authMiddleware, adminController.getAppCounter);
router.get('/get-machine-data', authMiddleware, adminController.getMachineData);
router.get('/get-machine-images', authMiddleware, adminController.getMachineImages);
router.get('/get-filtered-data', authMiddleware, adminController.getFilteredData);
router.get('/get-total-counter', authMiddleware, adminController.getTotalCounter);

export default router;

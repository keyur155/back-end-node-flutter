import express from 'express';
import authMiddleware from '../middlewares/authMiddleware.js';
import HomeController from '../controllers/home.controller.js';
const router = express.Router();
// import UserController from '../controllers/UserController.js';
// import authMiddleware from '../middlewares/authMiddleware.js';

// router.get('/home', authMiddleware, UserController.getProfile);
// router.put('/', authMiddleware, UserController.updateProfile);
router.get('/esg',authMiddleware, HomeController.getEsgData );
router.get('/coins',authMiddleware,HomeController.getCoins);
export default router;

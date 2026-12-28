import express from 'express';
const router = express.Router();
import AuthController from '../controllers/AuthController.js';
import authMiddleware from '../middlewares/authMiddleware.js';


router.post('/login', AuthController.login);

router.post('/index',authMiddleware ,AuthController.index);

router.post('/verifyOTP' ,AuthController.verifyOTP);

router.post('resendOTP',AuthController.resendOTP);

export default router;

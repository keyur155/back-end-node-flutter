import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import connectDatabase from './reward_app/config/database.js';
import apiRouter from './reward_app/routes/ApiRouter.js';
import authRouter from './reward_app/routes/AuthRouter.js';
import homeRouter from './reward_app/routes/HomeRouter.js';
import adminRouter from './reward_app/routes/admin.route.js';
import voucherRouter from './reward_app/routes/vouchers.route.js';
import coinsRouter from './reward_app/routes/coins.route.js';
import orderRouter from './reward_app/routes/order.route.js';
const app = express();
app.set('trust proxy', true);
app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(cors());
app.use(cors({
  origin: ['http://localhost:8200', 'http://127.0.0.1:8200'],
  credentials: true,
}));
app.use((req, res, next) => {
  console.log(`[${req.method}] ${req.originalUrl}`);
  next();
});

app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
  res.header('Content-Security-Policy-Report-Only', 'default-src: https:');
  if (req.method === 'OPTIONS') {
    res.header('Access-Control-Allow-Methods', 'PUT POST PATCH DELETE, GET');
    return res.status(200).json({});
  }
  next();
});
app.use('/admin', adminRouter);
// app.use('/', apiRouter);
app.use('/api/v1/auth', authRouter);
app.use('/api/v1/', homeRouter);
app.use('/api/v1/coins',coinsRouter);
app.use('/api/v1/vouchers',voucherRouter);
app.use('/api/v1/order',orderRouter);

const start = async () => {
  await connectDatabase();
  const port = process.env.PORT || 3000;
  return app.listen(port, '0.0.0.0', () => {
    console.log(`Server started on port ${port}`);
  });
};

import { fileURLToPath } from 'node:url';

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  start().catch((error) => {
    console.error('Failed to start server:', error);
    process.exitCode = 1;
  });
}

export { app, start };

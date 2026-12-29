import mongoose from 'mongoose';
import OrderCounter from '../models/order_count.js';
import Product from '../models/product_model.js';
import UserPurchase from '../models/purchase_history.js';
import User from '../models/user_model.js';
import OrderGenerated from '../models/user_order.js';
import {
  isValidObjectIdString,
  parsePositiveSafeInt,
  resolveAuthorizedUserId,
} from '../utils/authUser.js';
import { generateNextOrderId } from '../utils/orderCounter.js';
import { runInTransaction } from '../utils/runInTransaction.js';

const MAX_ORDER_QUANTITY = 100;

class FinancialError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const findProductByIdentifier = async (ProductModel, rawProductId) => {
  if (isValidObjectIdString(rawProductId)) {
    return ProductModel.findById(rawProductId.trim());
  }
  if (typeof rawProductId === 'string' && rawProductId.trim()) {
    return ProductModel.findOne({ productId: rawProductId.trim() });
  }
  if (typeof rawProductId === 'number' && Number.isSafeInteger(rawProductId) && rawProductId > 0) {
    return ProductModel.findOne({ productId: String(rawProductId) });
  }
  return null;
};

const createOrderController = (overrides = {}) => {
  const OrderCounterModel = overrides.OrderCounter ?? OrderCounter;
  const ProductModel = overrides.Product ?? Product;
  const UserPurchaseModel = overrides.UserPurchase ?? UserPurchase;
  const UserModel = overrides.User ?? User;
  const OrderGeneratedModel = overrides.OrderGenerated ?? OrderGenerated;
  const withTransaction = overrides.runInTransaction ?? runInTransaction;

  return {
    getOrders: async (req, res) => {
      const auth = resolveAuthorizedUserId(req);
      if (!auth.ok) {
        return res.status(auth.status).json({ message: auth.message, success: 'false' });
      }
      const userId = auth.userId;

      try {
        const orders = await OrderGeneratedModel.find({ user: userId });

        if (!orders || orders.length === 0) {
          return res.status(404).json({ message: 'No order records found for the user' });
        }

        return res
          .status(200)
          .json({ message: 'Order records retrieved successfully', success: 'true', orders });
      } catch (error) {
        console.error('Error fetching order records:', error?.name || 'Error');
        return res.status(500).json({ message: 'Internal server error' });
      }
    },

    orderGenerated: async (req, res) => {
      const auth = resolveAuthorizedUserId(req);
      if (!auth.ok) {
        return res.status(auth.status).json({ message: auth.message, success: 'false' });
      }
      const userId = auth.userId;

      try {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const {
          product_id,
          PhoneNumber,
          purchase_order_name,
          address,
          imagePath,
          quantity,
          size,
          selectedColor,
        } = body;

        if (
          product_id === undefined ||
          product_id === null ||
          product_id === '' ||
          !PhoneNumber ||
          !purchase_order_name ||
          !address
        ) {
          return res.status(400).json({ message: 'All fields are required' });
        }

        const parsedQuantity =
          quantity === undefined || quantity === null || quantity === ''
            ? 1
            : parsePositiveSafeInt(quantity);
        if (!parsedQuantity || parsedQuantity > MAX_ORDER_QUANTITY) {
          return res.status(400).json({
            message: `Quantity must be an integer between 1 and ${MAX_ORDER_QUANTITY}`,
          });
        }

        // Authoritative server-side product & price lookup (ignores client product_price).
        const product = await findProductByIdentifier(ProductModel, product_id);
        if (!product) {
          return res.status(404).json({ message: 'Product not found' });
        }

        const unitPrice = Number(product.price);
        if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
          return res.status(400).json({ message: 'Invalid product price configuration' });
        }

        const totalPrice = unitPrice * parsedQuantity;
        if (!Number.isFinite(totalPrice) || totalPrice <= 0) {
          return res.status(400).json({ message: 'Invalid order total' });
        }

        const result = await withTransaction(async (session) => {
          const updatedUser = await UserModel.findOneAndUpdate(
            { _id: userId, echoCoins: { $gte: totalPrice } },
            { $inc: { echoCoins: -totalPrice } },
            { new: true, session }
          );

          if (!updatedUser) {
            const existsQuery = UserModel.findById(userId);
            const exists = existsQuery?.session
              ? await existsQuery.session(session)
              : await existsQuery;
            if (!exists) {
              throw new FinancialError(404, 'User not found');
            }
            throw new FinancialError(400, 'Insufficient echoCoins');
          }

          const orderId = await generateNextOrderId(OrderCounterModel, { session });
          const transaction_id = new mongoose.Types.ObjectId().toString();
          const orderDate = new Date().toISOString();

          const order = new OrderGeneratedModel({
            user: userId,
            product_id,
            order_id: orderId,
            PhoneNumber,
            imagePath: product.imageUrl || imagePath,
            purchase_order_name,
            address,
            transaction_id,
            product_price: totalPrice,
            productName: product.name,
            selectedColor,
            size,
            quantity: String(parsedQuantity),
            Date: orderDate,
          });

          const savedOrder = await order.save({ session });

          const userPurchase = new UserPurchaseModel({
            user: userId,
            ecoCoins: totalPrice.toString(),
            productName: product.name,
            transaction_id,
            createdAt: new Date(),
          });

          await userPurchase.save({ session });

          return { savedOrder, coins: updatedUser.echoCoins };
        });

        return res.status(201).json({
          message: 'Order generated successfully',
          success: 'true',
          order: result.savedOrder,
          coins: result.coins,
        });
      } catch (error) {
        if (error instanceof FinancialError) {
          return res.status(error.status).json({ message: error.message });
        }
        console.error('Error generating order:', error?.name || 'Error');
        return res.status(500).json({ message: 'Internal server error' });
      }
    },
  };
};

const orderController = createOrderController();

export { createOrderController, findProductByIdentifier };
export default orderController;

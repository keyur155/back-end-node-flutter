import mongoose from "mongoose";
import Category from "../models/category_model.js";
import OrderCounter from "../models/order_count.js";
import product_info from "../models/product_model.js";
import UserPurchase from "../models/purchase_history.js";
import User from "../models/user_model.js";
import VoucherCredited from "../models/user_vouchers.js";
import redisService from "../Services/redisService.js";
import {
  buildUserScopedRequest,
  isValidObjectIdString,
  resolveAuthorizedUserId,
} from "../utils/authUser.js";
import { generateNextOrderId } from "../utils/orderCounter.js";
import { runInTransaction } from "../utils/runInTransaction.js";

const { generateKey, safeGet, safeSet } = redisService;

class FinancialError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const findCatalogItemById = async (CatalogModel, rawId) => {
  if (isValidObjectIdString(rawId)) {
    return CatalogModel.findById(rawId.trim());
  }
  if (typeof rawId === "string" && rawId.trim()) {
    return CatalogModel.findOne({ productId: rawId.trim() });
  }
  if (typeof rawId === "number" && Number.isSafeInteger(rawId) && rawId > 0) {
    return CatalogModel.findOne({ productId: String(rawId) });
  }
  return null;
};

const createVoucherController = (overrides = {}) => {
  const CategoryModel = overrides.Category ?? Category;
  const OrderCounterModel = overrides.OrderCounter ?? OrderCounter;
  const CatalogModel = overrides.Catalog ?? product_info;
  const UserPurchaseModel = overrides.UserPurchase ?? UserPurchase;
  const UserModel = overrides.User ?? User;
  const VoucherCreditedModel = overrides.VoucherCredited ?? VoucherCredited;
  const withTransaction = overrides.runInTransaction ?? runInTransaction;

  return {
    getVouchersCategories: async (req, res) => {
      try {
        const key = generateKey(req);
        const catched = await safeGet(key);
        if (catched) {
          const cachedData = JSON.parse(catched);
          return res.status(200).json(cachedData);
        }
        const categories = await CategoryModel.find().select("name");
        await safeSet(key, JSON.stringify(categories));
        return res.status(200).json(categories);
      } catch (error) {
        console.error("Error fetching categories:", error?.name || "Error");
        return res
          .status(500)
          .json({ success: false, message: "Failed to fetch categories" });
      }
    },

    getProductInfo: async (req, res) => {
      try {
        const key = generateKey(req);
        const catched = await safeGet(key);
        if (catched) {
          const cachedData = JSON.parse(catched);
          return res.status(200).json(cachedData);
        }
        const products = await CatalogModel.find();
        await safeSet(key, JSON.stringify(products));
        return res.status(200).json(products);
      } catch (error) {
        console.error("Error fetching products:", error?.name || "Error");
        return res
          .status(500)
          .json({ success: false, message: "Failed to fetch products" });
      }
    },

    getVouchers: async (req, res) => {
      const auth = resolveAuthorizedUserId(req);
      if (!auth.ok) {
        return res.status(auth.status).json({ error: auth.message });
      }
      const userId = auth.userId;

      try {
        const key = generateKey(buildUserScopedRequest(req, userId));
        await safeGet(key);

        const vouchers = await VoucherCreditedModel.find({ user: userId }).exec();
        await safeSet(key, JSON.stringify(vouchers));
        return res.status(200).json(vouchers);
      } catch (error) {
        console.error("Error fetching vouchers:", error?.name || "Error");
        return res.status(500).json({ error: "Internal Server Error" });
      }
    },

    checkOutVoucher: async (req, res) => {
      const auth = resolveAuthorizedUserId(req);
      if (!auth.ok) {
        return res.status(auth.status).json({ error: auth.message });
      }
      const userId = auth.userId;

      const body = req.body && typeof req.body === "object" ? req.body : {};
      const { voucher_id, offer, voucher_code, imagePath, brand, category } = body;

      if (voucher_id === undefined || voucher_id === null || voucher_id === "") {
        return res.status(400).json({ error: "voucher_id is required" });
      }

      try {
        // Authoritative server-side catalog lookup (ignores client product_price).
        const catalogItem = await findCatalogItemById(CatalogModel, voucher_id);
        if (!catalogItem) {
          return res.status(404).json({ error: "Voucher product not found" });
        }

        const unitPrice = Number(catalogItem.price);
        if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
          return res.status(400).json({ error: "Invalid voucher price configuration" });
        }

        const resolvedBrand = catalogItem.name || brand;
        const resolvedCategory = catalogItem.category || category;
        const resolvedImagePath = catalogItem.imageUrl || imagePath;

        const orderId = await withTransaction(async (session) => {
          const updatedUser = await UserModel.findOneAndUpdate(
            { _id: userId, echoCoins: { $gte: unitPrice } },
            { $inc: { echoCoins: -unitPrice } },
            { new: true, session }
          );

          if (!updatedUser) {
            const existsQuery = UserModel.findOne({ _id: userId });
            const exists = existsQuery?.session
              ? await existsQuery.session(session)
              : await existsQuery;
            if (!exists) {
              throw new FinancialError(404, "User not found");
            }
            throw new FinancialError(400, "Insufficient funds");
          }

          const nextOrderId = await generateNextOrderId(OrderCounterModel, { session });

          const valid_from = new Date();
          const valid_until = new Date();
          valid_until.setDate(valid_from.getDate() + 7);
          const transaction_id = new mongoose.Types.ObjectId().toString();

          const voucher = new VoucherCreditedModel({
            user: userId,
            voucher_id,
            brand: resolvedBrand,
            voucher_code,
            category: resolvedCategory,
            order_id: nextOrderId,
            product_price: unitPrice,
            valid_from,
            valid_until,
            offer,
            transaction_id,
            is_active: true,
            is_redeemed: false,
            imagePath: resolvedImagePath,
            Date: new Date(),
          });

          await voucher.save({ session });

          const userPurchase = new UserPurchaseModel({
            user: userId,
            ecoCoins: unitPrice.toString(),
            productName: resolvedBrand,
            transaction_id,
            createdAt: new Date(),
          });

          await userPurchase.save({ session });

          return nextOrderId;
        });

        return res.status(200).json({
          success: true,
          message: "Payment deducted and voucher added successfully",
          orderId,
        });
      } catch (error) {
        if (error instanceof FinancialError) {
          return res.status(error.status).json({ error: error.message });
        }
        console.error("Error processing voucher:", error?.name || "Error");
        return res.status(500).json({ error: "Internal Server Error" });
      }
    },
  };
};

const voucherController = createVoucherController();

export { createVoucherController };
export default voucherController;

import PaymentSuccess from "../models/payout.model.js";
import UserPurchase from "../models/purchase_history.js";
import User_Data from "../models/user_data_model.js";
import User from "../models/user_model.js";
import ESG from "../models/esg_model.js";
import redisService from "../Services/redisService.js";
import {
  buildUserScopedRequest,
  parsePositiveSafeInt,
  resolveAuthorizedUserId,
} from "../utils/authUser.js";
import { runInTransaction } from "../utils/runInTransaction.js";

const { generateKey, safeGet, safeSet, deleteKeysByPattern } = redisService;

class FinancialError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const createCoinController = (overrides = {}) => {
  const PaymentSuccessModel = overrides.PaymentSuccess ?? PaymentSuccess;
  const UserPurchaseModel = overrides.UserPurchase ?? UserPurchase;
  const UserDataModel = overrides.UserData ?? User_Data;
  const UserModel = overrides.User ?? User;
  const EsgModel = overrides.ESG ?? ESG;
  const withTransaction = overrides.runInTransaction ?? runInTransaction;
  const deletePattern = overrides.deleteKeysByPattern ?? deleteKeysByPattern;

  return {
    getDebitHistory: async (req, res) => {
      const auth = resolveAuthorizedUserId(req);
      if (!auth.ok) {
        return res.status(auth.status).json({ message: auth.message, success: "false" });
      }
      const userId = auth.userId;

      try {
        const key = generateKey(buildUserScopedRequest(req, userId));
        await safeGet(key);

        const userData = await UserDataModel.find({ user: userId });
        return res.status(200).json({
          message: "Coins ",
          success: "true",
          user: userData,
          type: "Credit",
        });
      } catch (error) {
        console.error("Error fetching debit history:", error?.name || "Error");
        return res.status(500).json({
          message: "Internal server error",
          success: "false",
        });
      }
    },

    getCreditHistory: async (req, res) => {
      const auth = resolveAuthorizedUserId(req);
      if (!auth.ok) {
        return res.status(auth.status).json({ message: auth.message, success: "false" });
      }
      const userId = auth.userId;

      try {
        const userPurchase = await UserPurchaseModel.find({ user: userId }).exec();
        return res.status(200).json({
          message: "Coins ",
          success: "true",
          userPurchase,
          type: "Debit",
        });
      } catch (error) {
        console.error("Error fetching purchase history:", error?.name || "Error");
        return res.status(500).json({ error: "Internal Server Error" });
      }
    },

    redeemQr: async (req, res) => {
      const auth = resolveAuthorizedUserId(req);
      if (!auth.ok) {
        return res.status(auth.status).json({ message: auth.message, success: false });
      }
      const userId = auth.userId;

      const body = req.body && typeof req.body === "object" ? req.body : {};
      const transactionId =
        typeof body.transaction_id === "string" ? body.transaction_id.trim() : "";
      const phoneNo =
        typeof body.Phone_no === "string"
          ? body.Phone_no.trim()
          : typeof body.Phone_no === "number" && Number.isSafeInteger(body.Phone_no)
            ? String(body.Phone_no)
            : "";
      const coinsEarned = parsePositiveSafeInt(body.Coin_Earned);
      const recycledItems = parsePositiveSafeInt(body.Recycled_items);
      const location = typeof body.Location === "string" ? body.Location.trim() : "";
      const rewardDate = body.Date ? new Date(body.Date) : new Date();

      if (!transactionId) {
        return res.status(400).json({ message: "Valid transaction_id is required" });
      }
      if (!phoneNo) {
        return res.status(400).json({ message: "Valid Phone_no is required" });
      }
      if (!coinsEarned) {
        return res.status(400).json({ message: "Coin_Earned must be a positive integer" });
      }
      if (!recycledItems) {
        return res.status(400).json({ message: "Recycled_items must be a positive integer" });
      }
      if (Number.isNaN(rewardDate.getTime())) {
        return res.status(400).json({ message: "Invalid Date" });
      }

      try {
        await withTransaction(async (session) => {
          const existingQuery = UserDataModel.findOne({ transaction_id: transactionId });
          const existingData = existingQuery?.session
            ? await existingQuery.session(session)
            : await existingQuery;
          if (existingData) {
            throw new FinancialError(202, "Reward already claimed");
          }

          const userQuery = UserModel.findOne({ _id: userId });
          const user = userQuery?.session
            ? await userQuery.session(session)
            : await userQuery;
          if (!user) {
            throw new FinancialError(404, "User not found");
          }

          if (String(user.phoneNumber) !== phoneNo) {
            throw new FinancialError(402, "Phone number mismatch");
          }

          const userData = new UserDataModel({
            user: userId,
            phoneNumber: phoneNo,
            echoCoins: coinsEarned,
            Recycled_items: recycledItems,
            Location: location,
            Date: rewardDate,
            transaction_id: transactionId,
          });
          await userData.save({ session });

          await UserModel.findOneAndUpdate(
            { _id: userId },
            { $inc: { echoCoins: coinsEarned } },
            { new: true, session }
          );

          const recycledWeight = recycledItems * 0.02;
          const reductionCO2 = recycledItems * 0.05;
          const reductionLandfill = recycledItems * 0.00002;
          const reductionWater = recycledItems * 0.1;
          const noOfItemsThat = recycledItems * 0.00036;

          await EsgModel.findOneAndUpdate(
            { user: userId },
            {
              $inc: {
                No_of_Recycled_items: recycledItems,
                Recycled_weight: recycledWeight,
                Reduction_CO2_emission: reductionCO2,
                Reduction_landfill: reductionLandfill,
                Reduction_water_consumption: reductionWater,
                No_of_items_that: noOfItemsThat,
              },
            },
            { new: true, upsert: true, session }
          );
        });

        const invalidation = await deletePattern(`esg:userid=${userId}*`);
        if (!invalidation?.success) {
          console.warn("ESG cache invalidation did not complete during QR redemption");
        }

        return res.status(200).json({ message: "Coins Credited", success: true });
      } catch (error) {
        if (error instanceof FinancialError) {
          return res.status(error.status).json({ message: error.message });
        }
        if (error?.code === 11000) {
          return res.status(202).json({ message: "Reward already claimed" });
        }
        console.error("Error redeeming QR reward:", error?.name || "Error");
        return res.status(500).json({ message: "Internal server error" });
      }
    },

    getPaymentRecord: async (req, res) => {
      const auth = resolveAuthorizedUserId(req);
      if (!auth.ok) {
        return res.status(auth.status).json({ success: false, message: auth.message });
      }
      const userId = auth.userId;

      try {
        const key = generateKey(buildUserScopedRequest(req, userId));
        await safeGet(key);

        const payments = await PaymentSuccessModel.find({ user: userId }).sort({
          createdAt: -1,
        });
        await safeSet(key, JSON.stringify(payments));
        return res.json({ success: true, payments });
      } catch (error) {
        console.error("Error fetching payment records:", error?.name || "Error");
        return res.status(500).json({ success: false, message: "Internal server error" });
      }
    },
  };
};

const coinshistory = createCoinController();

export { createCoinController };
export default coinshistory;

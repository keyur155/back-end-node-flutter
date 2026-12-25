import mongoose from "mongoose";
import Category from "../models/category_model.js";
import OrderCounter from "../models/order_count.js";
import product_info from "../models/product_model.js";
import UserPurchase from "../models/purchase_history.js";
import User from "../models/user_model.js";
import VoucherCredited from "../models/user_vouchers.js";
import redisService from "../Services/redisService.js";
const { generateKey, redisClient } = redisService;

const voucherController = {
  getVouchersCategories: async (req, res) => {
    try {
      console.log("in get voucher sections");
      const key = generateKey(req);
      const catched = await redisClient.get(key);
      console.log("catched order admin data", catched);
      if (catched) {
        const cachedData = JSON.parse(catched);
        console.log("in if block", cachedData);

        return res.status(200).json(cachedData);
      }
      const categories = await Category.find().select("name"); // Adjust fields as needed
      await redisClient.set(key, JSON.stringify(categories));
      res.status(200).json(categories);
    } catch (error) {
      console.error("Error fetching categories:", error);
      res
        .status(500)
        .json({ success: false, message: "Failed to fetch categories" });
    }
  },

  getProductInfo: async (req, res) => {
    console.log("request received product info");
    try {
      const key = generateKey(req);
      const catched = await redisClient.get(key);
      console.log("catched product-info data", catched);
      if (catched) {
        const cachedData = JSON.parse(catched);
        console.log("in if block", cachedData);

        return res.status(200).json(cachedData);
      }
      const products = await product_info.find(); // Adjust fields as needed
      await redisClient.set(key, JSON.stringify(products));
      res.status(200).json(products);
    } catch (error) {
      console.error("Error fetching products:", error);
      res
        .status(500)
        .json({ success: false, message: "Failed to fetch products" });
    }
  },

  getVouchers: async (req, res) => {
    try {
      const key = generateKey(req);
      const catched = await redisClient.get(key);
      console.log("catched vouchers data", catched);
      // if(catched){
      //   const cachedData = JSON.parse(catched);
      //   console.log("in if block", cachedData);

      //   return res.status(200).json(cachedData)
      // }

      const userId = req.query.userid; // Correctly scoped and declared
      console.log(userId);
      const vouchers = await VoucherCredited.find({ user: userId }).exec();
      await redisClient.set(key, JSON.stringify(vouchers));
      // console.log(vouchers);
      res.status(200).json(vouchers);
    } catch (error) {
      console.error("Error fetching vouchers:", error);
      res.status(500).json({ error: "Internal Server Error" });
    }
  },

  checkOutVoucher:async(req, res) =>{
    console.log("request received and user id is", req.query.userid);
  const userId = req.query.userid;
  const {
    product_price,
    voucher_id,
    category,
    brand,
    offer,
    voucher_code,
    imagePath
  } = req.body;

  try {
    const user = await User.findOne({ _id: userId });

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    const current_coins = user.echoCoins;

    if (current_coins < product_price) {
      return res.status(400).json({ error: 'Insufficient funds' });
    }

    const available_coins = current_coins - product_price;

    // Update user's echoCoins 
    user.echoCoins = available_coins;
    await user.save();

    // Generate order ID
    const today = new Date();
    const dateString = `${today.getDate()}/${today.getMonth() + 1}/${today.getFullYear()}`;

    let orderCounter = await OrderCounter.findOne({ date: dateString });

    if (!orderCounter) {
      orderCounter = new OrderCounter({ date: dateString, count: 0 });
    }

    orderCounter.count += 1;
    await orderCounter.save();

    // Construct order ID
    const orderIdPrefix = `${today.getDate()}${today.getMonth() + 1}${today.getFullYear()}`;
    const orderId = `${orderIdPrefix}${String(orderCounter.count).padStart(3, '0')}`;

    // Set voucher validity dates
    const valid_from = new Date();
    const valid_until = new Date();
    valid_until.setDate(valid_from.getDate() + 7);

    // Create a new VoucherCredited entry
    const voucher = new VoucherCredited({
      user: userId,
      voucher_id,
      brand,
      voucher_code,
      category,
      order_id: orderId,
      product_price,
      valid_from,
      valid_until,
      offer,
      transaction_id: new mongoose.Types.ObjectId().toString(),
      is_active: true,
      is_redeemed: false,
      imagePath,
      Date: new Date()
    });

    await voucher.save();

    // Record user purchase
    const userPurchase = new UserPurchase({
      user: userId,
      ecoCoins: product_price.toString(),
      productName: brand,
      transaction_id: voucher.transaction_id,
      createdAt: new Date()
    });

    await userPurchase.save();

    res.status(200).json({ success: true, message: 'Payment deducted and voucher added successfully', orderId :orderId });

  } catch (error) {
    console.error('Error processing voucher:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
  }
};

export default voucherController;

import PaymentSuccess from "../models/payout.model.js";
import UserPurchase from "../models/purchase_history.js";
import User_Data from "../models/user_data_model.js";
import redisService from "../Services/redisService.js";
const { generateKey, redisClient } = redisService;

const coinshistory = {
  getDebitHistory: async (req, res) => {
    console.log("request received for coinshistory userid", req.query.userid);
    try {
      const key = generateKey(req);
      const catchedesg = await redisClient.get(key);
      // console.log("catched esg data",catchedesg)
      // if(catchedesg){
      //   const cachedData = JSON.parse(catchedesg);
      //   console.log("in if block", cachedData);

      //   return res.status(200).json({message : 'Coins ' ,success :'true' ,user: cachedData ,type :'Credit' })
      // }
      const userData = await User_Data.find({ user: req.query.userid });
      // console.log("user coins data", userData);
      return res.status(200).json({
        message: "Coins ",
        success: "true",
        user: userData,
        type: "Credit",
      });
    } catch (error) {
      console.log(error);
    }
  },

  getCreditHistory: async (req, res) => {
    console.log("request received for purchase history");
    try {
      const userId = req.query.userid; // Correctly scoped and declared
      console.log(userId);
      const userPurchase = await UserPurchase.find({ user: userId }).exec();
      console.log("User purchase ", userPurchase);
      return res.status(200).json({
        message: "Coins ",
        success: "true",
        userPurchase: userPurchase,
        type: "Debit",
      });
      // res.status(200).json({type:'Debit',userPurchase:userPurchase});
    } catch (error) {
      console.error("Error fetching purchase history:", error);
      res.status(500).json({ error: "Internal Server Error" });
    }
  },

  redeemQr: async (req, res) => {
    console.log("request received QRdata userid", req.query.userid);
    // console.log("request received QRdata", req);
    try {
      // Check if the transaction_id is already registered
      const existingData = await User_Data.findOne({
        transaction_id: req.body.transaction_id,
      });
      if (existingData) {
        return res.status(202).json({ message: "Reward already claimed" });
      }

      const user = await User.findOne({ _id: req.query.userid });
      // Check if the user exists
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }

      // Verify if the phone number matches
      if (user.phoneNumber !== req.body.Phone_no) {
        return res.status(402).json({ message: "Phone number mismatch" });
      }

      // await deleteKeysByPattern(`coins:userid=${req.query.userid}*`);
      await deleteKeysByPattern(`esg:userid=${req.query.userid}*`);
      // await deleteKeysByPattern(`coinshistory:userid=${req.query.userid}*`);

      const userData = new User_Data({
        user: req.query.userid,
        phoneNumber: req.body.Phone_no,
        echoCoins: req.body.Coin_Earned,
        Recycled_items: req.body.Recycled_items,
        Location: req.body.Location,
        Date: req.body.Date,
        transaction_id: req.body.transaction_id,
      });

      const savedData = await userData.save();
      console.log("Saved data:", savedData);

      console.log("Before addition:", user.echoCoins);
      user.echoCoins += parseInt(req.body.Coin_Earned, 10);
      console.log("After addition:", user.echoCoins);

      // Save the updated user data
      const updatedUser = await user.save();
      console.log("Updated user data:", updatedUser);

      // Calculate ESG data
      const recycledItems = parseInt(req.body.Recycled_items, 10);
      const recycledWeight = recycledItems * 0.02; // Example weight per item
      const reductionCO2 = recycledItems * 0.05; // Example CO2 reduction per item
      const reductionLandfill = recycledItems * 0.00002; // Example landfill reduction per item
      const reductionWater = recycledItems * 0.1; // Example water reduction per item
      const noOfItemsThat = recycledItems * 0.00036; // Assuming each item is considered for this

      // Find existing ESG record or create a new one
      let esgData = await ESG.findOne({ user: req.query.userid });
      if (esgData) {
        // Update existing ESG data
        esgData.No_of_Recycled_items += recycledItems;
        esgData.Recycled_weight += recycledWeight;
        esgData.Reduction_CO2_emission += reductionCO2;
        esgData.Reduction_landfill += reductionLandfill;
        esgData.Reduction_water_consumption += reductionWater;
        esgData.No_of_items_that += noOfItemsThat;
      } else {
        // Create new ESG data if it doesn't exist
        esgData = new ESG({
          user: req.query.userid,
          No_of_Recycled_items: recycledItems,
          Recycled_weight: recycledWeight,
          Reduction_CO2_emission: reductionCO2,
          Reduction_landfill: reductionLandfill,
          Reduction_water_consumption: reductionWater,
          No_of_items_that: noOfItemsThat,
        });
      }
      const savedEsgData = await esgData.save();
      console.log("Saved ESG data:", savedEsgData);

      return res.status(200).json({ message: "Coins Credited", success: true });
    } catch (error) {
      console.log(error);
      return res.status(500).json({ message: "Internal server error" });
    }
  },

  getPaymentRecord: async (req, res) => {
    console.log("request received for payment-history", req.query.userid);
    const userId = req.query.userid; // Correctly scoped and declared
    console.log(userId);
    try {
      const key = generateKey(req);
      const catched = await redisClient.get(key);
      console.log("catched paymet-hostory data", catched);
      // if(catched){
      //   const cachedData = JSON.parse(catched);
      //   console.log("in if block", cachedData);

      //   return res.status(200).json({ success: true,payments: cachedData })
      // }
      const payments = await PaymentSuccess.find({ user: userId }).sort({
        timestamp: -1,
      });
      // Fetch payments for the user, sorted by time
      await redisClient.set(key, JSON.stringify(payments));
      console.log("payment log", payments);
      res.json({ success: true, payments: payments });
    } catch (error) {
      console.log("error is ", error);
      res.status(500).json({ success: false, error: error.message });
    }
  },
};

export default coinshistory;

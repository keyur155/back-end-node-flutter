
import OrderCounter from '../models/order_count.js';
import UserPurchase from '../models/purchase_history.js';
import User from '../models/user_model.js';
import OrderGenerated from '../models/user_order.js';
import redisService from '../Services/redisService.js';
const { generateKey, redisClient } = redisService;

const orderController = {

    getOrders : async(req, res) => {
 console.log("request received for Order record", req.query.userid);
     try {
        // const userId = req.user._id;
        // console.log(userId);
        // const orders = await OrderGenerated.findById(userId);
      //   const key = generateKey(req);
      // const catchedesg = await redisClient.get(key);
      // console.log("catched order data",catchedesg)
      //   if(catchedesg){
      //     const cachedData = JSON.parse(catchedesg);
      //     console.log("in if block", cachedData);
      //     if (Array.isArray(cachedData) && cachedData.length === 0) {
      //       return res.status(404).json({ message: 'No order records found', success: 'true', cachedData });
      //   }
      //     return res.status(200).json({message: 'Order records retrieved successfully', success: 'true', cachedData})
      //   }
        const orders = await OrderGenerated.find({ user: req.query.userid });
        // await redisClient.set(key ,JSON.stringify(orders))
        console.log("orders are ",orders);

        if (!orders || orders.length === 0) {
          return res.status(404).json({ message: 'No order records found for the user' });
        }

        return res.status(200).json({ message: 'Order records retrieved successfully', success: 'true', orders });
      } catch (error) {
        console.log(error);
        return res.status(500).json({ message: 'Internal server error' });
      }
    },

    orderGenerated : async(req, res)=>{
 console.log("request received for Order", req.body);

  try {
    // Extract necessary fields from the request body
    const {
      product_id,
      PhoneNumber,
      purchase_order_name,
      product_price,
      address,
      imagePath,
      productName,
      quantity,
      size,
      selectedColor
    } = req.body;

    // Ensure all required fields are provided
    if (!product_id || !PhoneNumber || !product_price || !purchase_order_name || !address ||!imagePath || !productName) {
      return res.status(400).json({ message: 'All fields are required' });
    }
    console.log("image path is",imagePath);

    const userId = req.query.userid;
    const user = await User.findById(userId);

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    if (user.echoCoins < product_price) {
      return res.status(400).json({ message: 'Insufficient echoCoins' });
    }

    // Use MongoDB's atomic update operators to update user balance
    const updatedUser = await User.findOneAndUpdate(
      { _id: userId, echoCoins: { $gte: product_price } },
      { $inc: { echoCoins: -product_price } },
      { new: true }
    );

    if (!updatedUser) {
      return res.status(400).json({ message: 'Failed to update user balance' });
    }

    // Generate order ID
    const today = new Date();
    const dateString = `${today.getDate()}/${today.getMonth() + 1}/${today.getFullYear()}`;

    let orderCounter = await OrderCounter.findOne({ date: dateString });

    if (!orderCounter) {
      orderCounter = new OrderCounter({ date: dateString, count: 0 });
    }

    orderCounter.count += 1;
    await OrderCounter.save();

    // Construct order ID
    const orderIdPrefix = `${today.getDate()}${today.getMonth() + 1}${today.getFullYear()}`;
    const orderId = `${orderIdPrefix}${String(orderCounter.count).padStart(3, '0')}`;

    // Set voucher validity dates
    const valid_from = new Date();
    const valid_until = new Date();
    valid_until.setDate(valid_from.getDate() + 7);
    const order_id =  orderId;
    const transaction_id = new mongoose.Types.ObjectId().toString();
    const orderDate = new Date().toISOString();


    // const today = new Date();
    // const dateString = `${today.getDate()}/${today.getMonth() + 1}/${today.getFullYear()}`;
    
    // let orderCounter = await OrderCounter.findOne({ date: dateString });

    // if (!orderCounter) {
    //   orderCounter = new OrderCounter({ date: dateString, count: 0 });
    // }



    // orderCounter.count += 1;
    // await orderCounter.save();

    // // const orderId = `${today.getDate()}/${today.getMonth() + 1}/${today.getFullYear()}/${String(orderCounter.count).padStart(3, '0')}`;


    // const orderId = `${orderIdPrefix}${String(orderCounter.count).padStart(3, '0')}`;

    // // Generating IDs by default
    // const order_id =  orderId;
    // const transaction_id = new mongoose.Types.ObjectId().toString();
    // const orderDate = new Date().toISOString();

    // Create a new order
    const order = new OrderGenerated({
      user: userId,
      product_id,
      order_id,
      PhoneNumber,
      imagePath,
      purchase_order_name,
      address,
      transaction_id,
      product_price,
      productName,
      selectedColor,
      size,
      quantity,
      Date: orderDate,
    });

    // Save the order to the database
    const savedOrder = await order.save();

        

    const userPurchase = new UserPurchase({
      user: userId,
      ecoCoins: product_price.toString(),
      productName: productName,
      transaction_id: transaction_id,
      createdAt: new Date()
    });

    await userPurchase.save();
    console.log("Saved order:", savedOrder);
    console.log("updated coins is ",updatedUser.echoCoins);
    return res.status(201).json({ message: 'Order generated successfully', success: 'true', order: savedOrder ,coins:updatedUser.echoCoins });
  } catch (error) {
    console.log(error);
    return res.status(500).json({ message: 'Internal server error' });
  }
    }
}


export default orderController;


import redisService from '../Services/redisService.js';
const { generateKey, redisClient } = redisService;
import OrderGenerated from '../models/user_order.js';
import Category from '../models/category_model.js';
import Product from '../models/product_model.js';
import payment from '../models/payment_model.js';
import UserPurchase from '../models/purchase_history.js';
import cloudinary from '../config/cloudinary.js';
import axios from 'axios';

const getOrderAdmin =async(req, res)=>{
   console.log("get order request received");
     try {
       const key = generateKey(req);
       const catched = await redisClient.get(key);
       console.log("catched order admin data",catched)
           // if(catched){
           //   const cachedData = JSON.parse(catched);
           //   console.log("in if block", cachedData);
             
           //   return res.status(200).json(cachedData)
           // }
       
       const orders = await OrderGenerated.find(); // Fetch all payment requests
       await redisClient.set(key,JSON.stringify(orders));
       res.status(200).json(orders);
     } catch (error) {
       console.error('Error fetching payments:', error);
       res.status(500).json({ error: 'Internal server error' });
     }
}

const uploadMedia = async(req, res)=>{
    console.log("request received for upload image");
      try {
          if (!req.file) {
              return res.status(400).send("No file uploaded");
          }
    
          // If using memory storage, upload directly from buffer
          if (req.file.buffer) {
              // Upload to Cloudinary from buffer
              cloudinary.uploader.upload_stream({ resource_type: 'image' }, (err, result) => {
                  if (err) {
                      console.log(err);
                      return res.status(500).json({
                          success: false,
                          message: "Error uploading to Cloudinary"
                      });
                  }
    
                  const imageUrl = result.secure_url;
                  console.log("Image URL is", imageUrl);
                  res.status(200).json({
                      success: true,
                      message: "Success",
                      imageUrl: imageUrl
                  });
              }).end(req.file.buffer); // Send the buffer to Cloudinary
          } else {
              // If using disk storage, upload from file path
              cloudinary.uploader.upload(req.file.path, (err, result) => {
                  if (err) {
                      console.log(err);
                      return res.status(500).json({
                          success: false,
                          message: "Error uploading to Cloudinary"
                      });
                  }
    
                  const imageUrl = result.secure_url;
                  console.log("Image URL is", imageUrl);
                  res.status(200).json({
                      success: true,
                      message: "Success",
                      imageUrl: imageUrl
                  });
              });
          }
      } catch (error) {
          console.error('Error uploading image:', error);
          res.status(500).json({ error: 'Upload failed' });
      }
}

const getCategories =async(req, res) =>{
    try {
        const key = generateKey(req);
        const catched = await redisClient.get(key);
        console.log("catched order admin data",catched)
            if(catched){
              const cachedData = JSON.parse(catched);
              console.log("in if block", cachedData);
              
              return res.status(200).json(cachedData)
            }
        const categories = await Category.find().select('name'); // Adjust fields as needed
        await redisClient.set(key,JSON.stringify(categories));
        res.status(200).json(categories);
      } catch (error) {
        console.error('Error fetching categories:', error);
        res.status(500).json({ success: false, message: 'Failed to fetch categories' });
      }
}

const addCategory =async(req, res)=>{
     console.log("request received for category",req.body);
try{
  const category = req.body;
  const newcategory = new Category(category);
  await newcategory.save();
  res.status(200).json({ success: true, message: 'Category uploaded successfully'});
}
catch(error){
  console.log(error);
  if (error.code === 11000) { // Duplicate key error
    res.status(400).json({ message: 'Category already exists' });
  } else {
    res.status(500).json({ message: 'Server error', error });
  }
}
}


const updateCategory =async(req, res)=>{
    try {
    
    const {oldName, newName } = req.body; // Assuming you're sending the new name in the request body
    if (!oldName || !newName) {
      return res.status(400).json({ message: 'Both oldName and newName are required' });
    }
    const updatedCategory = await Category.findOneAndUpdate(
      { name: oldName }, // Find the category with the old name
      { name: newName }, // Update to the new name
      { new: true } // Return the updated document
    );
    if (!updatedCategory) {
      return res.status(404).json({ message: 'Category not found' });
    }
    res.status(200).json(updatedCategory);
  } catch (error) {
    res.status(500).json({ message: 'Error updating category', error });
  }
}


const deleteCategory =async(req, res)=>{
     try {
    const { name } = req.body; ;
    const result = await Category.findOneAndDelete(name);
    if (!result) {
      return res.status(404).json({ message: 'Category not found' });
    }
    res.status(200).json({ message: 'Category deleted successfully' });
  } catch (error) {
    res.status(500).json({ message: 'Error deleting category', error });
  }
}


const getProductinfo =async(req, res)=>{
     console.log("request received product info");
  try {
    const key = generateKey(req);
    const catched = await redisClient.get(key);
    console.log("catched product-info data",catched)
        if(catched){
          const cachedData = JSON.parse(catched);
          console.log("in if block", cachedData);
          
          return res.status(200).json(cachedData)
        }
    const products = await Product.find(); // Adjust fields as needed
    await redisClient.set(key,JSON.stringify(products));
    res.status(200).json(products);
  } catch (error) {
    console.error('Error fetching products:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch products' });
  }
}


const editProduct =async(req, res)=>{
    const {
    productId, 
    name, 
    description, 
    price, 
    category, 
    size, 
    color, 
    stock, 
    imageUrl
  } = req.body;

  try {
    const updatedProduct = await Product.findByIdAndUpdate(
      productId, 
      {
        name,
        description,
        price,
        category,
        size,
        color,
        stock,
        imageUrl,
      }, 
      { new: true }
    );

    if (!updatedProduct) {
      return res.status(404).json({ message: 'Product not found' });
    }

    res.status(200).json({ message: 'Product updated successfully', product: updatedProduct });
  } catch (error) {
    console.error('Error updating product:', error);
    res.status(500).json({ message: 'Server error', error });
  }
}


const deleteProduct =async(req, res)=>{
      const { productId } = req.body;
  // const productId = req.params.productId;
   console.log("request received for deleting ",productId);
  try {
    const deletedProduct = await Product.findOneAndDelete({ productId: productId });

    if (!deletedProduct) {
      return res.status(404).json({ message: 'Product not found' });
    }

    res.status(200).json({ message: 'Product deleted successfully' });
  } catch (error) {
    console.error('Error deleting product:', error);
    res.status(500).json({ message: 'Server error', error });
  }
}


const product =async(req, res)=>{
     try {
    
    const productData = req.body;
    console.log("received product data",productData);
    // Create a new product in the database
    const newProduct = new Product(productData);
    await newProduct.save().then(product => {
      console.log('Product created:', product);
    })
    .catch(error => {
      console.error('Error creating product:', error);
    });

    res.status(200).json({ success: true, message: 'Product uploaded successfully', product: newProduct });
  } catch (error) {
    console.error('Error uploading product:', error);
    res.status(500).json({ success: false, message: 'Failed to upload product' });
  }
}




const getAppCounter =async(req, res)=>{
    console.log("request received for app counter");
try {

  // const key = generateKey(req);
  //   const catched = await redisClient.get(key);
  //   console.log("catched purchase data",catched)
  //       if(catched){
  //         const cachedData = JSON.parse(catched);
  //         console.log("in if block", cachedData);
          
  //         return res.status(200).json()
  //       }
  // Count the number of payments with 'pending' status
  const pendingCount = await payment.countDocuments({ paymentStatus: 'pending' });
  
  // Count the number of payments with 'success' status
  const successCount = await payment.countDocuments({ paymentStatus: 'success' });

  const totalOrderReceived = pendingCount +  successCount;
  const result = await UserPurchase.aggregate([
    {
        $group: {
            _id: null, // Grouping by null to get a single result
            ecoCoins: { $sum: { $toDouble: "$ecoCoins" } } // Convert to double if it's a string
        }
    }
]);
// Extract the total from the result
const totalEcoCoinsPrice = result.length > 0 ? result[0].ecoCoins: 0;

const successAmountResult = await payment.aggregate([
  {
      $match: { paymentStatus: 'success' } // Filter for successful payments
  },
  {
      $group: {
          _id: null, // Grouping by null to get a single result
          totalSuccessAmount: { $sum: { $toDouble: "$amount" } } // Convert to double if it's a string
      }
  }
]);
const totalSuccessAmount = successAmountResult.length > 0 ? successAmountResult[0].totalSuccessAmount : 0;
  // Send the counts in the response
  res.json({
      pendingCount,
      successCount,
      totalEcoCoinsPrice,
      totalOrderReceived,
      totalSuccessAmount
  });
} catch (error) {
  console.error("Error fetching payment counts:", error);
  res.status(500).json({ error: 'Internal server error' });
}
}


const getMachineImages =async(req, res)=>{
      const { mcid,date,phoneNumber } = req.query;
       console.log("request received for images", req.query);
      try{
        const phpApiUrl = 'https://www.reatmos.com';
          const response = await axios.get(`${phpApiUrl}/adminApis/getMCIDiMAGES.php`, {
              params: {
                mcid,
                date,
                phoneNumber
              }
          }).then(response => {
            // Check if the response is defined and has a status
            if (response && response.status) {
              if (response.status === 200) {
                // Handle successful response
                // console.log('Images:', response.data);
                return res.status(200).json(response.data );
              } else if (response.status === 201) {
                // Handle case where resource was created (if applicable)
                console.log('Resource created, but no images returned.');
                return res.status(201).json("Unexpected response status:",response.status)
              } else {
                // Handle unexpected status codes
                console.error('Unexpected response status:', response.status);
              }
            } else {
              console.error('Response is undefined or does not have a status.');
            }
          }).catch(error => {
            if (error.response) {
              // The request was made and the server responded with a status code
              console.error('Error status:', error.response.status);
              console.error('Error data:', error.response.data);
            } else {
              // The request was made but no response was received
              console.error('Error message:', error.message);
            }
          });
          // console.log("Received data from PHP API:", response.data);
          // res.json(response.data);
    
      }
      catch (error){
        console.log("error", error);
        res.status(500).json({ message: 'Error fetching data' });
      }
}


const getMachineData =async(req, res)=>{

      console.log("request recived for get-machine-data");
      const { page = 1, limit = 10 } = req.query;
      try {
        const phpApiUrl = 'https://www.reatmos.com';
        // Make a GET request to the PHP API
        // const response = await axios.get(`${phpApiUrl}/adminApis/FetchMachineData.php`); // Adjust the endpoint as needed
    
        const response = await axios.get(`${phpApiUrl}/adminApis/FetchMachineData.php`, {
          params: {
              page,
              limit
          }
      });
        // console.log("received data are", response)
        // Send the data received from the PHP API back to the client
        res.json(response.data);
    } catch (error) {
        console.error('Error fetching data from PHP API:', error);
        res.status(500).json({ message: 'Error fetching data' });
    }
}


const getFilteredData =async(req, res)=>{
     console.log("Request received for get-FILTERD-data");
     const { startDate, endDate, mcid, city, page, limit } = req.query;
     console.log("Received request parameters:", { startDate, endDate, mcid, city, page, limit });
   
     try {
         const phpApiUrl = 'https://www.reatmos.com';
         const response = await axios.get(`${phpApiUrl}/adminApis/getFilteredData.php`, {
             params: {
                 startDate,
                 endDate,
                 mcid,
                 city,
                 page,
                 limit
             }
         });
   
         console.log("Received data from PHP API:", response.data);
         res.json(response.data);
     } catch (error) {
         console.error('Error fetching data from PHP API:', error);
         res.status(500).json({ message: 'Error fetching data' });
     }
}

const getTotalCounter =async(req, res)=>{
    try {
       console.log("request received for total counter");
        const phpApiUrl = 'https://www.reatmos.com';
        // Make a GET request to the PHP API
        // const response = await axios.get(`${phpApiUrl}/adminApis/FetchMachineData.php`); // Adjust the endpoint as needed
    
        const response = await axios.get(`${phpApiUrl}/adminApis/totalcounter.php`);
        // console.log("received data are", response)
        // Send the data received from the PHP API back to the client
        res.json(response.data);
    } catch (error) {
        console.error('Error fetching data from PHP API:', error);
        res.status(500).json({ message: 'Error fetching data' });
    }
}

export default { getOrderAdmin, getCategories, getTotalCounter, getFilteredData, getMachineImages, getMachineData, getAppCounter, product, deleteProduct, editProduct, getProductinfo, updateCategory, deleteCategory, addCategory, uploadMedia };



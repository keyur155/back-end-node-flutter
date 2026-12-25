import ESG from "../models/esg_model.js";
import User from "../models/user_model.js";
import redisService from '../Services/redisService.js';
const { generateKey, redisClient } = redisService;
const HomeController = {
  //  for retriving esg data
  getEsgData: async (req, res) => {
    console.log("request received for esg userid", req.query.userid);
    try {
      const key = generateKey(req);
      const catchedesg = await redisClient.get(key);
      console.log("catched esg data", catchedesg);
      if (catchedesg) {
        const cachedData = JSON.parse(catchedesg);
        console.log("in if block", cachedData);

        return res
          .status(200)
          .json({ message: "ESG", success: "true", ESG: cachedData });
      }
      const ESG_DATA = await ESG.find({ user: req.query.userid });
      await redisClient.set(key, JSON.stringify(ESG_DATA), { EX: 600 });
      console.log("user coins data", ESG_DATA);
      return res
        .status(200)
        .json({ message: "ESG", success: "true", ESG: ESG_DATA });
    } catch (error) {
      console.log(error);
    }
  },

  getCoins: async (req, res) => {
    console.log("request received for coins userid", req.query.userid);

    try {
      const key = generateKey(req);
      const catchedesg = await redisClient.get(key);
      console.log("catched esg data", catchedesg);
      // if(catchedesg){
      //   const cachedData = JSON.parse(catchedesg);
      //   console.log("in if block", cachedData);

      //   return res.status(200).json({ message : 'Coins ' ,success :'true', ecoCoins: cachedData})
      // }

      const user = await User.findOne({ _id: req.query.userid });
      console.log("user coins are", user.echoCoins);
    //   await redisClient.set(key, JSON.stringify(user.echoCoins));
      return res
        .status(200)
        .json({ message: "Coins ", success: "true", ecoCoins: user.echoCoins });
    } catch (error) {
      console.log(error);
    }
  },
};

export default HomeController;

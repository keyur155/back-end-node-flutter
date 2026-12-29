import ESG from "../models/esg_model.js";
import User from "../models/user_model.js";
import redisService from "../Services/redisService.js";
import { buildUserScopedRequest, resolveAuthorizedUserId } from "../utils/authUser.js";

const { generateKey, safeGet, safeSet } = redisService;

const HomeController = {
  getEsgData: async (req, res) => {
    const auth = resolveAuthorizedUserId(req);
    if (!auth.ok) {
      return res.status(auth.status).json({ message: auth.message, success: "false" });
    }
    const userId = auth.userId;

    try {
      const key = generateKey(buildUserScopedRequest(req, userId));
      const catchedesg = await safeGet(key);
      if (catchedesg) {
        const cachedData = JSON.parse(catchedesg);
        return res
          .status(200)
          .json({ message: "ESG", success: "true", ESG: cachedData });
      }
      const ESG_DATA = await ESG.find({ user: userId });
      await safeSet(key, JSON.stringify(ESG_DATA), { EX: 600 });
      return res
        .status(200)
        .json({ message: "ESG", success: "true", ESG: ESG_DATA });
    } catch (error) {
      console.error("Error fetching ESG data:", error?.name || "Error");
      return res
        .status(500)
        .json({ message: "Internal server error", success: "false" });
    }
  },

  getCoins: async (req, res) => {
    const auth = resolveAuthorizedUserId(req);
    if (!auth.ok) {
      return res.status(auth.status).json({ message: auth.message, success: "false" });
    }
    const userId = auth.userId;

    try {
      const key = generateKey(buildUserScopedRequest(req, userId));
      await safeGet(key);

      const user = await User.findOne({ _id: userId });
      if (!user) {
        return res
          .status(404)
          .json({ message: "User not found", success: "false" });
      }
      return res
        .status(200)
        .json({ message: "Coins ", success: "true", ecoCoins: user.echoCoins });
    } catch (error) {
      console.error("Error fetching coins:", error?.name || "Error");
      return res
        .status(500)
        .json({ message: "Internal server error", success: "false" });
    }
  },
};

export default HomeController;

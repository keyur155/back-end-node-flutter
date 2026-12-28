// Import necessary modules
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import User from '../models/user_model.js';
import sendOtp from '../Services/otpService.js';
import verifyOTP from '../Services/verifyotp.js';
// Controller methods
const AuthController = {

login : async(req, res) =>{
   try {

    const { phoneNumber, countryCode, email } = req.body;

    if (!phoneNumber && !email) {
      return res.status(400).json({
        message: "Phone Number or Email Missing"
      });
    }

    // ⭐ ATOMIC USER CREATE / FIND
    let user = await User.findOneAndUpdate(
      { phoneNumber },        // search by phone only
      {
        $setOnInsert: {
          phoneNumber,
          countryCode,
          isGhost: true
        },
        ...(email && { $set: { email } }) // add email if provided
      },
      {
        new: true,
        upsert: true
      }
    );

    // Determine OTP target
    let target, type;

    if (countryCode === "+91") {
      target = phoneNumber;
      type = "phone";
    } else {
      target = email;
      type = "email";
    }

    // Send OTP
    const otpResponse = await sendOtp(target, type);

    if (!otpResponse?.otp) {
      return res.status(500).json({
        message: "Failed to generate OTP"
      });
    }

    // Save OTP
    user.otp = otpResponse.otp;
    user.otpExpiry = new Date(Date.now() + 10 * 60 * 1000);

    await user.save();

    return res.status(200).json({
      message: "OTP sent successfully",
      success: true
    });

  } catch (error) {
    console.error(error);
    return res.status(500).json({
      message: "Internal server error"
    });
  }
},

verifyOTP: async(req, res) =>{
   try {
      const { phoneNumber,countryCode, email, otp } = req.body;
      console.log(req.body);
      if (!phoneNumber && !email) {
          return res.status(400).json({ message: 'Phone number or email is required' });
      }

      if (!otp) {
          return res.status(400).json({ message: 'OTP is required' });
      }

	 
       // ==========================
      // 🔥 GOOGLE REVIEW BYPASS 🔥
      // ==========================
      if (phoneNumber === "9999999999" && otp === "0000") {

          let demoUser = await User.findOne({ phoneNumber });

          // ➤ If user doesn't exist, auto-create one
          if (!demoUser) {
              demoUser = new User({
                  phoneNumber: "9999999999",
                  email: email || "review@demo.com",
                  countryCode: "+91",
                  echoCoins: 0,
                  createdFor: "google_review"
              });
              await demoUser.save();
              console.log("✔ Demo User Created:", demoUser._id);
          } else {
              console.log("✔ Demo User Found:", demoUser._id);
          }

          const token = jwt.sign(
              { userId: demoUser._id, phoneNumber },
              process.env.JWT_SECRET,
              { expiresIn: "24h" }
          );

          return res.status(200).json({
              message: "OTP Verified (Google Review Bypass)",
              success: 'true',
              userId: demoUser._id,   // returns REAL ObjectId now
              phoneNumber,
              countryCode,
              email: demoUser.email,
              echoCoins: demoUser.echoCoins,
              token
          });
      }


      let user;
      if (email) {
          user = await User.findOne({ email });
      } else {
          user = await User.findOne({ phoneNumber });
      }

      if (!user) {
          return res.status(400).json({ message: 'User not found' });
      }

      if (user.otp !== otp) {
          return res.status(400).json({ message: 'Invalid OTP' });
      }

      if (new Date() > user.otpExpiry) {
          return res.status(400).json({ message: 'OTP has expired' });
      }
      console.log("user saved otp",user.otp);
      // OTP is valid
      user.otp = undefined;
      user.otpExpiry = undefined;

	if (user.isGhost) {
    user.isGhost = false;
    console.log("👻 Ghost account converted:", user._id);
}
      await user.save();

      // Generating JSON token
      const token = jwt.sign(
          { userId: user._id, phoneNumber: user.phoneNumber },
          process.env.JWT_SECRET,
          { expiresIn: '24h' } // Set token expiration time as needed
      );


      return res.status(200).json({
          message: 'OTP verified successfully.',
          success: 'true',
          userId: user._id,
          phoneNumber: user.phoneNumber,
          email:user.email,
          echoCoins: user.echoCoins || 0,
          countryCode: user.countryCode || "+91",
          token
      });

  } catch (error) {
      console.error(error);
      return res.status(500).json({ message: 'Internal server error' });
  }
},

resendOTP: async(req, res)=>{
// console.log("request received", req.body);
    try {
      // Find user by username
      const { phoneNumber} = req.body ;
      if (!req.body || !req.body.phoneNumber) {
              throw new Error('Phone number is missing in request body');
            }

      const user = await User.findOne({phoneNumber});
      if (!user) {
        return res.status(400).json({msg :"user not found"} );
      }
      console.log({phoneNumber});

     await sendOtp(req.body.phoneNumber);
      return res.status(200).json({ message : 'OTP sent successfully.' ,
      success :'true'
      });
    } catch (error) {
      console.error(error);
      return res.status(500).json({ message : 'Internal server error' });
    }
},

index : async(req,res) => {
 
res.status(200).json({ message: 'Token is valid', success: true });
}


}

export default  AuthController;
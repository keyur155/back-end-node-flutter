import { createHmac, timingSafeEqual } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { getEnv } from '../../config/env.js';
import User from '../models/user_model.js';
import sendOtp from '../Services/otpService.js';
import {
  acquireOtpIssueSlot,
  releaseOtpIssueSlot,
  storeIssuedOtp,
  verifyAndConsumeOtp,
} from '../Services/otpStore.js';

const timingSafeEqualString = (left, right, hmacKey) => {
  if (typeof left !== 'string' || typeof right !== 'string' || !left || !right || !hmacKey) {
    return false;
  }
  const leftDigest = createHmac('sha256', hmacKey).update(left).digest();
  const rightDigest = createHmac('sha256', hmacKey).update(right).digest();
  return timingSafeEqual(leftDigest, rightDigest);
};

const isGooglePlayReviewerMatch = (reviewConfig, phoneNumber, otp, hmacKey) => {
  if (!reviewConfig?.enabled || !reviewConfig.phone || !reviewConfig.otp || !hmacKey) {
    return false;
  }
  const phoneMatches = timingSafeEqualString(phoneNumber, reviewConfig.phone, hmacKey);
  const otpMatches = timingSafeEqualString(otp, reviewConfig.otp, hmacKey);
  return phoneMatches && otpMatches;
};

const normalizeOptionalString = (value) => (typeof value === 'string' ? value.trim() : '');

const normalizeEmail = (value) =>
  typeof value === 'string' ? value.trim().toLowerCase() : '';

const getOtpIdentifier = (user) => {
  if (user?.phoneNumber && typeof user.phoneNumber === 'string' && user.phoneNumber.trim()) {
    return user.phoneNumber.trim();
  }
  if (user?.email && typeof user.email === 'string' && user.email.trim()) {
    return user.email.trim().toLowerCase();
  }
  return '';
};

const signUserToken = (user, jwtSecret) =>
  jwt.sign(
    {
      userId: user._id,
      phoneNumber: user.phoneNumber,
      tokenType: 'user',
      role: 'user',
    },
    jwtSecret,
    { algorithm: 'HS256', expiresIn: '24h' }
  );

const mapIssueSlotError = (res, status) => {
  if (status === 'COOLDOWN') {
    return res.status(429).json({
      message: 'Please wait 60 seconds before requesting another OTP',
      success: false,
    });
  }
  if (status === 'LOCKED_IN_FLIGHT') {
    return res.status(429).json({
      message: 'An OTP request is already in progress. Please wait.',
      success: false,
    });
  }
  return res.status(503).json({
    message: 'OTP service temporarily unavailable',
    success: false,
  });
};

const mapVerifyFailure = (res, status) => {
  switch (status) {
    case 'EXPIRED':
      return res.status(400).json({ message: 'OTP has expired' });
    case 'LOCKED':
      return res.status(429).json({ message: 'Maximum OTP verification attempts exceeded' });
    case 'UNAVAILABLE':
      return res.status(503).json({ message: 'OTP verification service temporarily unavailable' });
    case 'NOT_FOUND':
    case 'INVALID':
    default:
      return res.status(400).json({ message: 'Invalid OTP' });
  }
};

const createAuthController = (overrides = {}) => {
  const userModel = overrides.userModel ?? User;
  const sendOtpFn = overrides.sendOtp ?? sendOtp;
  const loadConfig = overrides.getEnv ?? getEnv;
  const storeDeps = overrides.storeDeps;

  return {
    login: async (req, res) => {
      try {
        console.log("req receievd");
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const phoneNumber = normalizeOptionalString(body.phoneNumber);
        const countryCode = normalizeOptionalString(body.countryCode);
        const email = normalizeEmail(body.email);

        if (!phoneNumber && !email) {
          return res.status(400).json({
            message: 'Phone Number or Email Missing',
          });
        }

        const env = loadConfig();
        const hmacSecret = env?.otp?.hmacSecret;
        if (!hmacSecret) {
          return res.status(503).json({
            message: 'OTP service is not configured',
          });
        }

        let user;

if (phoneNumber && email) {
  // Both identifiers provided: they MUST match the same account.
  user = await userModel.findOne({
    phoneNumber,
    email,
  });

  if (!user) {
    const phoneUser = await userModel.findOne({ phoneNumber });
    const emailUser = await userModel.findOne({ email });

    if (phoneUser || emailUser) {
      return res.status(409).json({
        message: 'Phone number and email do not match the same account.',
      });
    }

    // Neither identifier exists: create a new account.
    user = await userModel.create({
      phoneNumber,
      email,
      countryCode,
      isGhost: true,
    });
  }
} else if (phoneNumber) {
  // Phone-only login.
  user = await userModel.findOne({ phoneNumber });

  if (!user) {
    user = await userModel.create({
      phoneNumber,
      countryCode,
      isGhost: true,
    });
  }
} else if (email) {
  // Email-only login.
  user = await userModel.findOne({ email });

  if (!user) {
    return res.status(400).json({
      message: 'Phone number is required to register a new account.',
    });
  }
}

        // Determine OTP delivery target & type.
        let target;
        let type;
        if (countryCode === '+91' && phoneNumber) {
          target = phoneNumber;
          type = 'phone';
        } else if (email || user.email) {
          target = email || user.email;
          type = 'email';
        } else {
          target = phoneNumber || user.phoneNumber;
          type = 'phone';
        }

        if (!target) {
          return res.status(400).json({
            message: 'Phone Number or Email Missing',
          });
        }

        const identifier = getOtpIdentifier(user);
        const slot = await acquireOtpIssueSlot({
          user,
          userModel,
          identifier,
          hmacSecret,
          deps: storeDeps,
        });
        if (!slot.ok) {
          return mapIssueSlotError(res, slot.status);
        }

        let otpResponse;
        try {
          otpResponse = await sendOtpFn(target, type);
          if (!otpResponse?.otp) {
            throw new Error('OTP provider returned no code');
          }
        } catch {
          await releaseOtpIssueSlot({
            user,
            userModel,
            slot,
            invalidateActiveOtp: true,
            deps: storeDeps,
          });
          return res.status(502).json({
            message: 'Failed to send OTP',
          });
        }

        const stored = await storeIssuedOtp({
          user,
          userModel,
          identifier,
          otp: otpResponse.otp,
          hmacSecret,
          slot,
          deps: storeDeps,
        });
        if (!stored.ok) {
          return res.status(503).json({
            message: 'OTP service temporarily unavailable',
          });
        }

        return res.status(200).json({
          message: 'OTP sent successfully',
          success: true,
        });
      } catch (error) {
        console.error('Login error:', error?.name || 'Error');
        return res.status(500).json({
          message: 'Internal server error',
        });
      }
    },

    verifyOTP: async (req, res) => {
      try {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const providedPhone = normalizeOptionalString(body.phoneNumber);
        const countryCode = normalizeOptionalString(body.countryCode);
        const providedEmail = normalizeEmail(body.email);
        const otp = body.otp;

        if (!providedPhone && !providedEmail) {
          return res.status(400).json({ message: 'Phone number or email is required' });
        }

        if (otp === undefined || otp === null || otp === '') {
          return res.status(400).json({ message: 'OTP is required' });
        }

        const providedOtp =
          typeof otp === 'string'
            ? otp.trim()
            : typeof otp === 'number' && Number.isSafeInteger(otp)
              ? String(otp)
              : '';

        if (!providedOtp) {
          return res.status(400).json({ message: 'Invalid OTP' });
        }

        const env = loadConfig();
        const jwtSecret = env.jwt.secret;
        const hmacSecret = env?.otp?.hmacSecret;

        // Env-gated Google Play reviewer login (disabled unless explicitly configured)
        if (
          hmacSecret &&
          isGooglePlayReviewerMatch(env.googlePlayReview, providedPhone, providedOtp, hmacSecret)
        ) {
          let demoUser = await userModel.findOne({ phoneNumber: env.googlePlayReview.phone });

          if (!demoUser) {
            demoUser = new userModel({
              phoneNumber: env.googlePlayReview.phone,
              email: providedEmail || 'review@demo.com',
              countryCode: '+91',
              echoCoins: 0,
              createdFor: 'google_review',
            });
            await demoUser.save();
          }

          const token = signUserToken(demoUser, jwtSecret);

          return res.status(200).json({
            message: 'OTP Verified (Google Review Bypass)',
            success: 'true',
            userId: demoUser._id,
            phoneNumber: demoUser.phoneNumber,
            countryCode: countryCode || undefined,
            email: demoUser.email,
            echoCoins: demoUser.echoCoins,
            token,
          });
        }

        if (!hmacSecret) {
          return res.status(503).json({
            message: 'OTP verification service is not configured',
          });
        }

        const user = providedEmail
          ? await userModel.findOne({ email: providedEmail })
          : await userModel.findOne({ phoneNumber: providedPhone });

        if (!user) {
          return res.status(400).json({ message: 'User not found' });
        }

        const identifier = getOtpIdentifier(user);
        const verification = await verifyAndConsumeOtp({
          user,
          userModel,
          identifier,
          otp: providedOtp,
          hmacSecret,
          deps: storeDeps,
        });

        if (!verification.ok) {
          return mapVerifyFailure(res, verification.status);
        }

        const token = signUserToken(user, jwtSecret);

        return res.status(200).json({
          message: 'OTP verified successfully.',
          success: 'true',
          userId: user._id,
          phoneNumber: user.phoneNumber,
          email: user.email,
          echoCoins: user.echoCoins || 0,
          countryCode: user.countryCode || '+91',
          token,
        });
      } catch (error) {
        console.error('verifyOTP error:', error?.name || 'Error');
        return res.status(500).json({ message: 'Internal server error' });
      }
    },

    resendOTP: async (req, res) => {
      try {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const phoneNumber = normalizeOptionalString(body.phoneNumber);

        if (!phoneNumber) {
          return res.status(400).json({ message: 'Phone number is required' });
        }

        const env = loadConfig();
        const hmacSecret = env?.otp?.hmacSecret;
        if (!hmacSecret) {
          return res.status(503).json({
            message: 'OTP service is not configured',
          });
        }

        const user = await userModel.findOne({ phoneNumber });
        if (!user) {
          return res.status(400).json({ msg: 'user not found' });
        }

        const identifier = getOtpIdentifier(user);
        const slot = await acquireOtpIssueSlot({
          user,
          userModel,
          identifier,
          hmacSecret,
          deps: storeDeps,
        });
        if (!slot.ok) {
          return mapIssueSlotError(res, slot.status);
        }

        let otpResponse;
        try {
          otpResponse = await sendOtpFn(phoneNumber, 'phone');
          if (!otpResponse?.otp) {
            throw new Error('OTP provider returned no code');
          }
        } catch {
          await releaseOtpIssueSlot({
            user,
            userModel,
            slot,
            invalidateActiveOtp: true,
            deps: storeDeps,
          });
          return res.status(502).json({
            message: 'Failed to send OTP',
          });
        }

        const stored = await storeIssuedOtp({
          user,
          userModel,
          identifier,
          otp: otpResponse.otp,
          hmacSecret,
          slot,
          deps: storeDeps,
        });
        if (!stored.ok) {
          return res.status(503).json({
            message: 'OTP service temporarily unavailable',
          });
        }

        return res.status(200).json({
          message: 'OTP sent successfully.',
          success: 'true',
        });
      } catch (error) {
        console.error('resendOTP error:', error?.name || 'Error');
        return res.status(500).json({ message: 'Internal server error' });
      }
    },

    index: async (_req, res) => {
      res.status(200).json({ message: 'Token is valid', success: true });
    },
  };
};

const AuthController = createAuthController();

export {
  createAuthController,
  getOtpIdentifier,
  isGooglePlayReviewerMatch,
  signUserToken,
  timingSafeEqualString,
};
export default AuthController;

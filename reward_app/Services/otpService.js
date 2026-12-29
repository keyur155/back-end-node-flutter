import { randomInt } from 'node:crypto';
import nodemailer from 'nodemailer';
import { getEnv } from '../../config/env.js';

const OTP_REQUEST_TIMEOUT_MS = 10000;

function generateOTP() {
  // Cryptographically secure 4-digit OTP (1000..9999 inclusive)
  return randomInt(1000, 10000);
}

async function sendOtp(target, type) {
  try {
    const otp = generateOTP();
    const env = getEnv();

    if (type === 'phone') {
      const { authKey: apiKey, senderId: templateId, url } = env.msg91;
      if (!apiKey || !templateId || !url) {
        throw new Error('MSG91 configuration is incomplete');
      }

      const data = new URLSearchParams();
      data.append('mobile', target);
      data.append('authkey', apiKey);
      data.append('otp', String(otp));
      data.append('template_id', templateId);

      const msg91Response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: data,
        signal: AbortSignal.timeout(OTP_REQUEST_TIMEOUT_MS),
      });

      const responseData = await msg91Response.json();
      if (responseData.type !== 'success') {
        throw new Error('Failed to send OTP via phone');
      }
    } else if (type === 'email') {
      const { user: emailUser, password: emailPassword } = env.email;
      if (!emailUser || !emailPassword) {
        throw new Error('Email configuration is incomplete');
      }

      const transporter = nodemailer.createTransport({
        service: 'Gmail',
        auth: {
          user: emailUser,
          pass: emailPassword,
        },
      });

      const mailOptions = {
        from: emailUser,
        to: target,
        subject: 'Your OTP Verification code',
        text: `Your OTP code is ${otp}`,
      };

      await transporter.sendMail(mailOptions);
    } else {
      throw new Error('Invalid type specified');
    }

    return { type: 'success', otp };
  } catch (error) {
    console.error('OTP send failed:', error?.name || 'Error');
    throw new Error('Failed to send OTP');
  }
}

export { generateOTP };
export default sendOtp;

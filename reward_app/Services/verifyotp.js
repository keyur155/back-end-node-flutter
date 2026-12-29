import { getEnv } from '../../config/env.js';

const VERIFY_REQUEST_TIMEOUT_MS = 10000;

async function verifyOtp(phoneNumber, enteredOTP) {
  try {
    const { authKey: apiKey, senderId: templateId } = getEnv().msg91;
    if (!apiKey) {
      throw new Error('MSG91 configuration is incomplete');
    }

    const data = new URLSearchParams();
    data.append('mobile', phoneNumber);
    data.append('otp', enteredOTP);
    if (templateId) {
      data.append('template_id', templateId);
    }

    const msg91Response = await fetch('https://control.msg91.com/api/v5/otp/verify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        authkey: apiKey,
      },
      body: data,
      signal: AbortSignal.timeout(VERIFY_REQUEST_TIMEOUT_MS),
    });

    const responseData = await msg91Response.json();
    return responseData;
  } catch (error) {
    console.error('OTP verification request failed:', error?.name || 'Error');
    throw new Error('Failed to verify OTP');
  }
}

export default verifyOtp;

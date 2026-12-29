import { v2 as cloudinary } from 'cloudinary';
import { getEnv } from '../../config/env.js';

let configuredSignature = null;

const isCloudinaryConfigured = (config = null) => {
  const target = config ?? getEnv().cloudinary;
  return Boolean(target?.cloudName && target?.apiKey && target?.apiSecret);
};

const configureCloudinary = (config = null) => {
  const target = config ?? getEnv().cloudinary;
  if (!isCloudinaryConfigured(target)) {
    throw new Error('Cloudinary is not configured');
  }

  const nextSignature = `${target.cloudName}:${target.apiKey}:${target.apiSecret}`;
  if (configuredSignature !== nextSignature) {
    cloudinary.config({
      cloud_name: target.cloudName,
      api_key: target.apiKey,
      api_secret: target.apiSecret,
      secure: true,
    });
    configuredSignature = nextSignature;
  }

  return cloudinary;
};

const getCloudinary = (config = null) => configureCloudinary(config);

const resetCloudinaryForTest = () => {
  configuredSignature = null;
};

export {
  configureCloudinary,
  getCloudinary,
  isCloudinaryConfigured,
  resetCloudinaryForTest,
};
export default cloudinary;

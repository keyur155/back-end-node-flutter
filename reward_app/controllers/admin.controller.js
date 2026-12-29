import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { getEnv } from '../../config/env.js';
import Admin from '../models/admin.model.js';
import redisService from '../Services/redisService.js';
import OrderGenerated from '../models/user_order.js';
import Category from '../models/category_model.js';
import Product from '../models/product_model.js';
import payment from '../models/payment_model.js';
import UserPurchase from '../models/purchase_history.js';
import { getCloudinary } from '../config/cloudinary.js';
import { cleanupUploadedFile } from '../middlewares/multer.js';
import { isValidObjectIdString, parsePositiveSafeInt } from '../utils/authUser.js';

const { generateKey, safeGet, safeSet } = redisService;

const BCRYPT_HASH_REGEX = /^\$2[aby]\$\d{2}\$.{53}$/;
const ALLOWED_ADMIN_ROLES = new Set(['admin', 'super admin']);
const ALLOWED_PRODUCT_SIZES = new Set(['S', 'M', 'L', 'XL', 'XXL']);
const PHP_API_TIMEOUT_MS = 10000;
const MAX_PAGINATION_LIMIT = 100;
const MAX_CATEGORY_NAME_LEN = 100;
const MAX_PRODUCT_NAME_LEN = 200;
const MAX_PRODUCT_DESC_LEN = 5000;
const MAX_QUERY_STRING_LEN = 100;

const ALLOWED_CATEGORY_CREATE_FIELDS = new Set(['name']);
const ALLOWED_CATEGORY_UPDATE_FIELDS = new Set(['oldName', 'newName']);
const ALLOWED_CATEGORY_DELETE_FIELDS = new Set(['name']);
const ALLOWED_PRODUCT_CREATE_FIELDS = new Set([
  'name',
  'description',
  'price',
  'category',
  'size',
  'color',
  'stock',
  'specifications',
  'imageUrl',
]);
const ALLOWED_PRODUCT_EDIT_FIELDS = new Set([
  'productId',
  ...ALLOWED_PRODUCT_CREATE_FIELDS,
]);
const ALLOWED_PRODUCT_DELETE_FIELDS = new Set(['productId']);
const ALLOWED_STOCK_ITEM_FIELDS = new Set(['quantity']);
const PROTECTED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const isPlainObject = (value) => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

const findDisallowedKeys = (obj, allowedSet) => {
  const disallowed = [];
  for (const key of Object.keys(obj)) {
    if (PROTECTED_KEYS.has(key) || !allowedSet.has(key)) {
      disallowed.push(key);
    }
  }
  return disallowed;
};

const validateNonEmptyString = (value, fieldName, maxLen) => {
  if (typeof value !== 'string') {
    return { ok: false, message: `${fieldName} must be a non-empty string` };
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLen) {
    return { ok: false, message: `${fieldName} must be between 1 and ${maxLen} characters` };
  }
  return { ok: true, value: trimmed };
};

const isValidHttpUrl = (value) => {
  if (typeof value !== 'string') {
    return false;
  }
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
};

const validateProductFields = (body, { isCreate }) => {
  if (!isPlainObject(body)) {
    return { ok: false, message: 'Request body must be a JSON object' };
  }

  const allowedSet = isCreate ? ALLOWED_PRODUCT_CREATE_FIELDS : ALLOWED_PRODUCT_EDIT_FIELDS;
  const disallowed = findDisallowedKeys(body, allowedSet);
  if (disallowed.length > 0) {
    return { ok: false, message: `Unsupported or protected field(s): ${disallowed.join(', ')}` };
  }

  const data = {};

  if (isCreate || Object.hasOwn(body, 'name')) {
    const check = validateNonEmptyString(body.name, 'name', MAX_PRODUCT_NAME_LEN);
    if (!check.ok) return check;
    data.name = check.value;
  }

  if (isCreate || Object.hasOwn(body, 'description')) {
    const check = validateNonEmptyString(body.description, 'description', MAX_PRODUCT_DESC_LEN);
    if (!check.ok) return check;
    data.description = check.value;
  }

  if (isCreate || Object.hasOwn(body, 'price')) {
    if (typeof body.price !== 'number' || !Number.isFinite(body.price) || body.price <= 0) {
      return { ok: false, message: 'price must be a positive finite number' };
    }
    data.price = body.price;
  }

  if (isCreate || Object.hasOwn(body, 'category')) {
    const check = validateNonEmptyString(body.category, 'category', MAX_CATEGORY_NAME_LEN);
    if (!check.ok) return check;
    data.category = check.value;
  }

  if (Object.hasOwn(body, 'size')) {
    if (!Array.isArray(body.size)) {
      return { ok: false, message: 'size must be an array of valid sizes' };
    }
    const normalizedSizes = [];
    for (const entry of body.size) {
      if (typeof entry !== 'string' || !ALLOWED_PRODUCT_SIZES.has(entry)) {
        return { ok: false, message: 'size values must be one of: S, M, L, XL, XXL' };
      }
      normalizedSizes.push(entry);
    }
    data.size = normalizedSizes;
  }

  if (Object.hasOwn(body, 'color')) {
    if (!Array.isArray(body.color)) {
      return { ok: false, message: 'color must be an array of non-empty strings' };
    }
    const normalizedColors = [];
    for (const entry of body.color) {
      const check = validateNonEmptyString(entry, 'color entry', 50);
      if (!check.ok) return check;
      normalizedColors.push(check.value);
    }
    data.color = normalizedColors;
  }

  if (Object.hasOwn(body, 'stock')) {
    if (!Array.isArray(body.stock)) {
      return { ok: false, message: 'stock must be an array of objects with quantity' };
    }
    const normalizedStock = [];
    for (const entry of body.stock) {
      if (!isPlainObject(entry)) {
        return { ok: false, message: 'Each stock entry must be an object' };
      }
      const badKeys = findDisallowedKeys(entry, ALLOWED_STOCK_ITEM_FIELDS);
      if (badKeys.length > 0) {
        return { ok: false, message: `Unsupported field(s) in stock entry: ${badKeys.join(', ')}` };
      }
      if (
        typeof entry.quantity !== 'number' ||
        !Number.isSafeInteger(entry.quantity) ||
        entry.quantity < 0
      ) {
        return { ok: false, message: 'stock quantity must be a non-negative integer' };
      }
      normalizedStock.push({ quantity: entry.quantity });
    }
    data.stock = normalizedStock;
  }

  if (Object.hasOwn(body, 'specifications')) {
    if (!isPlainObject(body.specifications)) {
      return { ok: false, message: 'specifications must be a plain object with string values' };
    }
    const normalizedSpecs = {};
    for (const [key, value] of Object.entries(body.specifications)) {
      if (PROTECTED_KEYS.has(key) || key.startsWith('$') || key.includes('.')) {
        return { ok: false, message: 'specifications contains an invalid key' };
      }
      if (typeof value !== 'string') {
        return { ok: false, message: 'specifications values must be strings' };
      }
      normalizedSpecs[key] = value.trim();
    }
    data.specifications = normalizedSpecs;
  }

  if (Object.hasOwn(body, 'imageUrl')) {
    if (!isValidHttpUrl(body.imageUrl)) {
      return { ok: false, message: 'imageUrl must be a valid http or https URL' };
    }
    data.imageUrl = body.imageUrl.trim();
  }

  return { ok: true, value: data };
};

const validateProductIdentifier = (rawProductId) => {
  if (typeof rawProductId !== 'string') {
    return { ok: false, message: 'productId must be a non-empty string' };
  }
  const trimmed = rawProductId.trim();
  if (!trimmed || trimmed.length > 100) {
    return { ok: false, message: 'productId must be a non-empty string' };
  }
  return {
    ok: true,
    value: trimmed,
    isObjectId: isValidObjectIdString(trimmed),
  };
};

const getPhpApiBaseUrl = () => {
  try {
    return getEnv().phpApi.baseUrl || '';
  } catch {
    return '';
  }
};

const validateOptionalQueryString = (value, fieldName) => {
  if (value === undefined || value === null || value === '') {
    return { ok: true, value: undefined };
  }
  if (typeof value !== 'string') {
    return { ok: false, message: `${fieldName} must be a string` };
  }
  const trimmed = value.trim();
  if (trimmed.length > MAX_QUERY_STRING_LEN) {
    return { ok: false, message: `${fieldName} exceeds maximum length` };
  }
  return { ok: true, value: trimmed };
};

const validatePaginationParams = (query) => {
  let page = 1;
  if (query.page !== undefined && query.page !== null && query.page !== '') {
    const parsedPage = parsePositiveSafeInt(query.page);
    if (!parsedPage) {
      return { ok: false, message: 'page must be a positive integer' };
    }
    page = parsedPage;
  }

  let limit = 10;
  if (query.limit !== undefined && query.limit !== null && query.limit !== '') {
    const parsedLimit = parsePositiveSafeInt(query.limit);
    if (!parsedLimit || parsedLimit > MAX_PAGINATION_LIMIT) {
      return { ok: false, message: `limit must be an integer between 1 and ${MAX_PAGINATION_LIMIT}` };
    }
    limit = parsedLimit;
  }

  return { ok: true, page, limit };
};

const fetchUpstreamJson = async (urlString, { params = {}, timeoutMs = PHP_API_TIMEOUT_MS } = {}) => {
  const url = new URL(urlString);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      url.searchParams.set(key, String(value));
    }
  }

  const response = await globalThis.fetch(url.toString(), {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    const err = new Error(`Upstream HTTP ${response.status}`);
    err.upstreamStatus = response.status;
    throw err;
  }

  const data = await response.json();
  return { status: response.status, data };
};

const handleUpstreamError = (res, error, context) => {
  console.error(`${context}:`, error?.code || error?.name || 'Error');
  if (
    error?.code === 'ECONNABORTED' ||
    error?.name === 'TimeoutError' ||
    error?.name === 'AbortError'
  ) {
    return res.status(504).json({ message: 'Upstream service timed out' });
  }
  if (error?.upstreamStatus || error?.response) {
    return res.status(502).json({ message: 'Error fetching data from upstream service' });
  }
  return res.status(500).json({ message: 'Error fetching data' });
};

const adminLogin = async (req, res) => {
  try {
    const body = isPlainObject(req.body) ? req.body : {};
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if ((!username && !email) || !password) {
      return res.status(400).json({
        success: false,
        message: 'Username or email and password are required',
      });
    }

    const query = username ? { username } : { email };
    const admin = await Admin.findOne(query);

    if (!admin || typeof admin.password !== 'string') {
      return res.status(401).json({
        success: false,
        message: 'Invalid credentials',
      });
    }

    if (!BCRYPT_HASH_REGEX.test(admin.password)) {
      console.warn('Admin login rejected: stored password is not a bcrypt hash and requires migration');
      return res.status(401).json({
        success: false,
        message: 'Invalid credentials',
      });
    }

    const passwordMatches = await bcrypt.compare(password, admin.password);
    if (!passwordMatches) {
      return res.status(401).json({
        success: false,
        message: 'Invalid credentials',
      });
    }

    const role = ALLOWED_ADMIN_ROLES.has(admin.role) ? admin.role : null;
    if (!role) {
      return res.status(403).json({
        success: false,
        message: 'Admin role is not permitted',
      });
    }

    const jwtSecret = getEnv().jwt.secret;
    const token = jwt.sign(
      {
        adminId: admin._id,
        username: admin.username,
        role,
        tokenType: 'admin',
      },
      jwtSecret,
      { algorithm: 'HS256', expiresIn: '8h' }
    );

    return res.status(200).json({
      success: true,
      message: 'Login successful',
      token,
      role,
      adminId: admin._id,
      username: admin.username,
    });
  } catch (error) {
    console.error('Admin login error:', error?.name || 'Error');
    return res.status(500).json({
      success: false,
      message: 'Internal server error',
    });
  }
};

const getOrderAdmin = async (req, res) => {
  try {
    const key = generateKey(req);
    await safeGet(key);

    const orders = await OrderGenerated.find();
    await safeSet(key, JSON.stringify(orders));
    return res.status(200).json(orders);
  } catch (error) {
    console.error('Error fetching orders:', error?.name || 'Error');
    return res.status(500).json({ error: 'Internal server error' });
  }
};

const uploadMedia = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).send('No file uploaded');
    }

    let cloudinaryClient;
    try {
      cloudinaryClient = getCloudinary();
    } catch {
      cleanupUploadedFile(req.file);
      return res.status(503).json({
        success: false,
        message: 'Media upload service is not configured',
      });
    }

    if (req.file.buffer) {
      cloudinaryClient.uploader.upload_stream({ resource_type: 'image' }, (err, result) => {
        if (err) {
          console.error('Cloudinary upload failed');
          return res.status(500).json({
            success: false,
            message: 'Error uploading to Cloudinary',
          });
        }

        return res.status(200).json({
          success: true,
          message: 'Success',
          imageUrl: result.secure_url,
        });
      }).end(req.file.buffer);
    } else {
      cloudinaryClient.uploader.upload(req.file.path, (err, result) => {
        cleanupUploadedFile(req.file);
        if (err) {
          console.error('Cloudinary upload failed');
          return res.status(500).json({
            success: false,
            message: 'Error uploading to Cloudinary',
          });
        }

        return res.status(200).json({
          success: true,
          message: 'Success',
          imageUrl: result.secure_url,
        });
      });
    }
  } catch (error) {
    cleanupUploadedFile(req.file);
    console.error('Error uploading image:', error?.name || 'Error');
    return res.status(500).json({ error: 'Upload failed' });
  }
};

const getCategories = async (req, res) => {
  try {
    const key = generateKey(req);
    const catched = await safeGet(key);
    if (catched) {
      const cachedData = JSON.parse(catched);
      return res.status(200).json(cachedData);
    }
    const categories = await Category.find().select('name');
    await safeSet(key, JSON.stringify(categories));
    return res.status(200).json(categories);
  } catch (error) {
    console.error('Error fetching categories:', error?.name || 'Error');
    return res.status(500).json({ success: false, message: 'Failed to fetch categories' });
  }
};

const addCategory = async (req, res) => {
  if (!isPlainObject(req.body)) {
    return res.status(400).json({ message: 'Request body must be a JSON object' });
  }
  const disallowed = findDisallowedKeys(req.body, ALLOWED_CATEGORY_CREATE_FIELDS);
  if (disallowed.length > 0) {
    return res.status(400).json({ message: `Unsupported field(s): ${disallowed.join(', ')}` });
  }
  const nameCheck = validateNonEmptyString(req.body.name, 'name', MAX_CATEGORY_NAME_LEN);
  if (!nameCheck.ok) {
    return res.status(400).json({ message: nameCheck.message });
  }

  try {
    const newCategory = new Category({ name: nameCheck.value });
    await newCategory.save();
    return res.status(200).json({ success: true, message: 'Category uploaded successfully' });
  } catch (error) {
    console.error('Error adding category:', error?.name || 'Error');
    if (error?.code === 11000) {
      return res.status(400).json({ message: 'Category already exists' });
    }
    return res.status(500).json({ message: 'Server error' });
  }
};

const updateCategory = async (req, res) => {
  if (!isPlainObject(req.body)) {
    return res.status(400).json({ message: 'Request body must be a JSON object' });
  }
  const disallowed = findDisallowedKeys(req.body, ALLOWED_CATEGORY_UPDATE_FIELDS);
  if (disallowed.length > 0) {
    return res.status(400).json({ message: `Unsupported field(s): ${disallowed.join(', ')}` });
  }
  const oldCheck = validateNonEmptyString(req.body.oldName, 'oldName', MAX_CATEGORY_NAME_LEN);
  if (!oldCheck.ok) {
    return res.status(400).json({ message: 'Both oldName and newName are required' });
  }
  const newCheck = validateNonEmptyString(req.body.newName, 'newName', MAX_CATEGORY_NAME_LEN);
  if (!newCheck.ok) {
    return res.status(400).json({ message: 'Both oldName and newName are required' });
  }

  try {
    const updatedCategory = await Category.findOneAndUpdate(
      { name: oldCheck.value },
      { name: newCheck.value },
      { new: true }
    );
    if (!updatedCategory) {
      return res.status(404).json({ message: 'Category not found' });
    }
    return res.status(200).json(updatedCategory);
  } catch (error) {
    console.error('Error updating category:', error?.name || 'Error');
    if (error?.code === 11000) {
      return res.status(400).json({ message: 'Category already exists' });
    }
    return res.status(500).json({ message: 'Error updating category' });
  }
};

const deleteCategory = async (req, res) => {
  if (!isPlainObject(req.body)) {
    return res.status(400).json({ message: 'Request body must be a JSON object' });
  }
  const disallowed = findDisallowedKeys(req.body, ALLOWED_CATEGORY_DELETE_FIELDS);
  if (disallowed.length > 0) {
    return res.status(400).json({ message: `Unsupported field(s): ${disallowed.join(', ')}` });
  }
  const nameCheck = validateNonEmptyString(req.body.name, 'name', MAX_CATEGORY_NAME_LEN);
  if (!nameCheck.ok) {
    return res.status(400).json({ message: 'Category name is required' });
  }

  try {
    const result = await Category.findOneAndDelete({ name: nameCheck.value });
    if (!result) {
      return res.status(404).json({ message: 'Category not found' });
    }
    return res.status(200).json({ message: 'Category deleted successfully' });
  } catch (error) {
    console.error('Error deleting category:', error?.name || 'Error');
    return res.status(500).json({ message: 'Error deleting category' });
  }
};

const getProductinfo = async (req, res) => {
  try {
    const key = generateKey(req);
    const catched = await safeGet(key);
    if (catched) {
      const cachedData = JSON.parse(catched);
      return res.status(200).json(cachedData);
    }
    const products = await Product.find();
    await safeSet(key, JSON.stringify(products));
    return res.status(200).json(products);
  } catch (error) {
    console.error('Error fetching products:', error?.name || 'Error');
    return res.status(500).json({ success: false, message: 'Failed to fetch products' });
  }
};

const editProduct = async (req, res) => {
  const validation = validateProductFields(req.body, { isCreate: false });
  if (!validation.ok) {
    return res.status(400).json({ message: validation.message });
  }

  const idCheck = validateProductIdentifier(req.body.productId);
  if (!idCheck.ok) {
    return res.status(400).json({ message: idCheck.message });
  }

  const updates = validation.value;
  if (Object.keys(updates).length === 0) {
    return res.status(400).json({ message: 'At least one updatable field is required' });
  }

  try {
    const updatedProduct = idCheck.isObjectId
      ? await Product.findByIdAndUpdate(idCheck.value, { $set: updates }, { new: true, runValidators: true })
      : await Product.findOneAndUpdate({ productId: idCheck.value }, { $set: updates }, { new: true, runValidators: true });

    if (!updatedProduct) {
      return res.status(404).json({ message: 'Product not found' });
    }

    return res.status(200).json({ message: 'Product updated successfully', product: updatedProduct });
  } catch (error) {
    console.error('Error updating product:', error?.name || 'Error');
    return res.status(500).json({ message: 'Server error' });
  }
};

const deleteProduct = async (req, res) => {
  if (!isPlainObject(req.body)) {
    return res.status(400).json({ message: 'Request body must be a JSON object' });
  }
  const disallowed = findDisallowedKeys(req.body, ALLOWED_PRODUCT_DELETE_FIELDS);
  if (disallowed.length > 0) {
    return res.status(400).json({ message: `Unsupported field(s): ${disallowed.join(', ')}` });
  }
  const idCheck = validateProductIdentifier(req.body.productId);
  if (!idCheck.ok) {
    return res.status(400).json({ message: idCheck.message });
  }

  try {
    const deletedProduct = idCheck.isObjectId
      ? await Product.findByIdAndDelete(idCheck.value)
      : await Product.findOneAndDelete({ productId: idCheck.value });

    if (!deletedProduct) {
      return res.status(404).json({ message: 'Product not found' });
    }

    return res.status(200).json({ message: 'Product deleted successfully' });
  } catch (error) {
    console.error('Error deleting product:', error?.name || 'Error');
    return res.status(500).json({ message: 'Server error' });
  }
};

const product = async (req, res) => {
  const validation = validateProductFields(req.body, { isCreate: true });
  if (!validation.ok) {
    return res.status(400).json({ success: false, message: validation.message });
  }

  try {
    const newProduct = new Product(validation.value);
    await newProduct.save();

    return res.status(200).json({
      success: true,
      message: 'Product uploaded successfully',
      product: newProduct,
    });
  } catch (error) {
    console.error('Error uploading product:', error?.name || 'Error');
    return res.status(500).json({ success: false, message: 'Failed to upload product' });
  }
};

const getAppCounter = async (_req, res) => {
  try {
    const pendingCount = await payment.countDocuments({ paymentStatus: 'pending' });
    const successCount = await payment.countDocuments({ paymentStatus: 'success' });
    const totalOrderReceived = pendingCount + successCount;

    const result = await UserPurchase.aggregate([
      {
        $group: {
          _id: null,
          ecoCoins: { $sum: { $toDouble: '$ecoCoins' } },
        },
      },
    ]);
    const totalEcoCoinsPrice = result.length > 0 ? result[0].ecoCoins : 0;

    const successAmountResult = await payment.aggregate([
      { $match: { paymentStatus: 'success' } },
      {
        $group: {
          _id: null,
          totalSuccessAmount: { $sum: { $toDouble: '$amount' } },
        },
      },
    ]);
    const totalSuccessAmount = successAmountResult.length > 0 ? successAmountResult[0].totalSuccessAmount : 0;

    return res.json({
      pendingCount,
      successCount,
      totalEcoCoinsPrice,
      totalOrderReceived,
      totalSuccessAmount,
    });
  } catch (error) {
    console.error('Error fetching app counter:', error?.name || 'Error');
    return res.status(500).json({ error: 'Internal server error' });
  }
};

const getMachineImages = async (req, res) => {
  const phpApiUrl = getPhpApiBaseUrl();
  if (!phpApiUrl) {
    return res.status(503).json({ message: 'External machine service is not configured' });
  }

  const query = req.query && typeof req.query === 'object' ? req.query : {};
  const mcid = validateOptionalQueryString(query.mcid, 'mcid');
  if (!mcid.ok) return res.status(400).json({ message: mcid.message });
  const date = validateOptionalQueryString(query.date, 'date');
  if (!date.ok) return res.status(400).json({ message: date.message });
  const phoneNumber = validateOptionalQueryString(query.phoneNumber, 'phoneNumber');
  if (!phoneNumber.ok) return res.status(400).json({ message: phoneNumber.message });

  try {
    const response = await fetchUpstreamJson(`${phpApiUrl}/adminApis/getMCIDiMAGES.php`, {
      params: {
        ...(mcid.value !== undefined && { mcid: mcid.value }),
        ...(date.value !== undefined && { date: date.value }),
        ...(phoneNumber.value !== undefined && { phoneNumber: phoneNumber.value }),
      },
      timeoutMs: PHP_API_TIMEOUT_MS,
    });

    if (response && response.status === 200) {
      return res.status(200).json(response.data);
    }
    if (response && response.status === 201) {
      return res.status(201).json({ message: 'Unexpected response status', status: response.status });
    }
    return res.status(502).json({ message: 'Unexpected response from upstream service' });
  } catch (error) {
    return handleUpstreamError(res, error, 'Error fetching machine images');
  }
};

const getMachineData = async (req, res) => {
  const phpApiUrl = getPhpApiBaseUrl();
  if (!phpApiUrl) {
    return res.status(503).json({ message: 'External machine service is not configured' });
  }

  const query = req.query && typeof req.query === 'object' ? req.query : {};
  const pagination = validatePaginationParams(query);
  if (!pagination.ok) {
    return res.status(400).json({ message: pagination.message });
  }

  try {
    const response = await fetchUpstreamJson(`${phpApiUrl}/adminApis/FetchMachineData.php`, {
      params: {
        page: pagination.page,
        limit: pagination.limit,
      },
      timeoutMs: PHP_API_TIMEOUT_MS,
    });
    return res.json(response.data);
  } catch (error) {
    return handleUpstreamError(res, error, 'Error fetching machine data');
  }
};

const getFilteredData = async (req, res) => {
  const phpApiUrl = getPhpApiBaseUrl();
  if (!phpApiUrl) {
    return res.status(503).json({ message: 'External machine service is not configured' });
  }

  const query = req.query && typeof req.query === 'object' ? req.query : {};
  const startDate = validateOptionalQueryString(query.startDate, 'startDate');
  if (!startDate.ok) return res.status(400).json({ message: startDate.message });
  const endDate = validateOptionalQueryString(query.endDate, 'endDate');
  if (!endDate.ok) return res.status(400).json({ message: endDate.message });
  const mcid = validateOptionalQueryString(query.mcid, 'mcid');
  if (!mcid.ok) return res.status(400).json({ message: mcid.message });
  const city = validateOptionalQueryString(query.city, 'city');
  if (!city.ok) return res.status(400).json({ message: city.message });
  const pagination = validatePaginationParams(query);
  if (!pagination.ok) return res.status(400).json({ message: pagination.message });

  try {
    const response = await fetchUpstreamJson(`${phpApiUrl}/adminApis/getFilteredData.php`, {
      params: {
        ...(startDate.value !== undefined && { startDate: startDate.value }),
        ...(endDate.value !== undefined && { endDate: endDate.value }),
        ...(mcid.value !== undefined && { mcid: mcid.value }),
        ...(city.value !== undefined && { city: city.value }),
        page: pagination.page,
        limit: pagination.limit,
      },
      timeoutMs: PHP_API_TIMEOUT_MS,
    });
    return res.json(response.data);
  } catch (error) {
    return handleUpstreamError(res, error, 'Error fetching filtered machine data');
  }
};

const getTotalCounter = async (_req, res) => {
  const phpApiUrl = getPhpApiBaseUrl();
  if (!phpApiUrl) {
    return res.status(503).json({ message: 'External machine service is not configured' });
  }

  try {
    const response = await fetchUpstreamJson(`${phpApiUrl}/adminApis/totalcounter.php`, {
      timeoutMs: PHP_API_TIMEOUT_MS,
    });
    return res.json(response.data);
  } catch (error) {
    return handleUpstreamError(res, error, 'Error fetching total counter');
  }
};

export {
  PHP_API_TIMEOUT_MS,
  validatePaginationParams,
  validateProductFields,
  validateProductIdentifier,
};

export default {
  adminLogin,
  getOrderAdmin,
  getCategories,
  getTotalCounter,
  getFilteredData,
  getMachineImages,
  getMachineData,
  getAppCounter,
  product,
  deleteProduct,
  editProduct,
  getProductinfo,
  updateCategory,
  deleteCategory,
  addCategory,
  uploadMedia,
};

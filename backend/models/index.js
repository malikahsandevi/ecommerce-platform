// models/index.js
const User = require('./User');
const Product = require('./Product');
const Category = require('./Category');
const Brand = require('./Brand');
const Order = require('./Order');
const Review = require('./Review');
const Coupon = require('./Coupon');
const Media = require('./Media');
const Setting = require('./Setting');
const ActivityLog = require('./ActivityLog');
const RolePermission = require('./RolePermission');
const Credential = require('./Credential');
const AuthThrottle = require('./AuthThrottle');
const BackupSnapshot = require('./BackupSnapshot');
const Return = require('./Return');
const ErrorLog = require('./ErrorLog');
const StockReservation = require('./StockReservation');
const NewsletterSubscriber = require('./NewsletterSubscriber');
const Job = require('./Job');
const MediaUploadClaim = require('./MediaUploadClaim');

module.exports = {
  User,
  Product,
  Category,
  Brand,
  Order,
  Review,
  Coupon,
  Media,
  Setting,
  ActivityLog,
  RolePermission,
  Credential,
  AuthThrottle,
  BackupSnapshot,
  Return,
  ErrorLog,
  StockReservation,
  NewsletterSubscriber,
  Job,
  MediaUploadClaim
};
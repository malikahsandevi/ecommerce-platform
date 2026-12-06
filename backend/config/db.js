const mongoose = require('mongoose');
const dns = require('dns');

// Google DNS (8.8.8.8) ya Cloudflare (1.1.1.1) set karne ke liye:
dns.setDefaultResultOrder('ipv4first'); // IPv4 traffic preference
dns.setServers(['8.8.8.8', '1.1.1.1']);

// Serverless (Vercel) par har invocation nayi ho sakti hai, is liye
// connection ko cache karte hain — warm invocations dobara connect
// nahi karti. Local server par bhi yehi ek dafa connect hota hai.
let cachedPromise = null;

const connectDB = () => {
    if (mongoose.connection.readyState >= 1) {
        return Promise.resolve(mongoose.connection);
    }
    if (!cachedPromise) {
        cachedPromise = mongoose
            .connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 8000 })
            .then(async (conn) => {
                console.log(`MongoDB Connected: ${conn.connection.host}`);
                // Build/verify every model's indexes before the first
                // request is served (Phase C, PC6-01): Mongoose builds
                // unique indexes (slug, SKU, email, orderNumber) in the
                // background by default, so on a FRESH database there
                // is a window where duplicates can be written — and a
                // duplicate landing first makes the unique index build
                // fail permanently. init() is a no-op check once the
                // indexes exist, and a single model's failure must
                // never block the connection.
                await Promise.all(
                    Object.values(mongoose.models).map((model) =>
                        model.init().catch((initError) => {
                            // Never block the connection (see above),
                            // but never fail silently either: a failed
                            // index build (e.g. a duplicate landed first)
                            // leaves the unique index missing for good,
                            // and the log line is the only trace.
                            console.error(
                                `Index build failed for model ${model.modelName}: ${initError.message}`
                            );
                        })
                    )
                );
                return conn.connection;
            })
            .catch((error) => {
                cachedPromise = null; // agli request par dobara koshish ho
                console.error(`MongoDB connection error: ${error.message}`);
                throw error;
            });
    }
    return cachedPromise;
};

module.exports = connectDB;

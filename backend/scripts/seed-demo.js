#!/usr/bin/env node
// scripts/seed-demo.js — Phase D demo catalogue seed.
//
// WHAT IT DOES
//   Creates a small demo catalogue (2 main categories with subcategories,
//   2 brands, 6 products with PKR prices) so a new developer can click
//   through the admin and the storefront right after setup.
//
// SAFETY
//   - IDEMPOTENT / SAFE TO RE-RUN: every record is keyed by its slug or
//     SKU and created with an upsert-free "find first, create if absent"
//     check — running it twice changes nothing.
//   - REFUSES TO RUN against a database that already has products it did
//     not create? No — it simply adds only the missing demo records and
//     never edits or deletes anything.
//   - Uses MONGO_URI from backend/.env (or the environment).
//
// USAGE
//   cd backend && node scripts/seed-demo.js
require('dotenv').config();
const mongoose = require('mongoose');
const Category = require('../models/Category');
const Brand = require('../models/Brand');
const Product = require('../models/Product');

const DEMO = {
    categories: [
        { name: 'Grocery', slug: 'grocery', subs: [
            { name: 'Rice & Grains', slug: 'rice-grains' },
            { name: 'Cooking Oil & Ghee', slug: 'cooking-oil-ghee' },
        ] },
        { name: 'Electronics', slug: 'electronics', subs: [
            { name: 'Audio', slug: 'audio' },
            { name: 'Mobile Accessories', slug: 'mobile-accessories' },
        ] },
    ],
    brands: [
        { name: 'Demo Foods', slug: 'demo-foods' },
        { name: 'Demo Tech', slug: 'demo-tech' },
    ],
    // subcategory slug → products
    products: {
        'rice-grains': [
            { name: 'Basmati Rice 5 kg', slug: 'basmati-rice-5-kg', sku: 'DEMO-RICE-5KG', price: 1999, comparePrice: 2499, costPrice: 1500, stock: 40, brand: 'demo-foods' },
            { name: 'Whole Wheat Flour 10 kg', slug: 'whole-wheat-flour-10-kg', sku: 'DEMO-FLOUR-10KG', price: 1650, costPrice: 1250, stock: 55, brand: 'demo-foods' },
        ],
        'cooking-oil-ghee': [
            { name: 'Cooking Oil 1 Litre', slug: 'cooking-oil-1-litre', sku: 'DEMO-OIL-1L', price: 549, comparePrice: 645, costPrice: 420, stock: 120, brand: 'demo-foods' },
        ],
        'audio': [
            { name: 'Wireless Earbuds', slug: 'wireless-earbuds', sku: 'DEMO-EARBUDS', price: 4999, comparePrice: 6500, costPrice: 3600, stock: 28, brand: 'demo-tech' },
            { name: 'Bluetooth Speaker Mini', slug: 'bluetooth-speaker-mini', sku: 'DEMO-SPEAKER', price: 3499, costPrice: 2500, stock: 19, brand: 'demo-tech' },
        ],
        'mobile-accessories': [
            { name: 'USB-C Fast Charger 25W', slug: 'usb-c-fast-charger-25w', sku: 'DEMO-CHARGER', price: 1299, comparePrice: 1599, costPrice: 900, stock: 85, brand: 'demo-tech' },
        ],
    },
};

async function upsertBySlug(Model, doc) {
    const existing = await Model.findOne({ slug: doc.slug });
    if (existing) return { doc: existing, created: false };
    return { doc: await Model.create(doc), created: true };
}

async function main() {
    if (!process.env.MONGO_URI) {
        console.error('MONGO_URI is not set. Copy backend/.env.example to backend/.env and fill it in first.');
        process.exit(1);
    }
    await mongoose.connect(process.env.MONGO_URI);
    let created = 0;

    const subBySlug = {};
    for (const main of DEMO.categories) {
        const { doc: mainDoc, created: c1 } = await upsertBySlug(Category, { name: main.name, slug: main.slug });
        if (c1) created += 1;
        for (const sub of main.subs) {
            const { doc: subDoc, created: c2 } = await upsertBySlug(Category, { name: sub.name, slug: sub.slug, parent: mainDoc._id });
            if (c2) created += 1;
            subBySlug[sub.slug] = subDoc;
        }
    }

    const brandBySlug = {};
    for (const b of DEMO.brands) {
        const { doc, created: c } = await upsertBySlug(Brand, b);
        if (c) created += 1;
        brandBySlug[b.slug] = doc;
    }

    for (const [subSlug, items] of Object.entries(DEMO.products)) {
        for (const item of items) {
            const existing = await Product.findOne({ slug: item.slug });
            if (existing) continue;
            await Product.create({
                name: item.name,
                slug: item.slug,
                sku: item.sku,
                description: `${item.name} — demo product created by scripts/seed-demo.js. Safe to edit or delete.`,
                price: item.price,
                comparePrice: item.comparePrice,
                costPrice: item.costPrice,
                stock: item.stock,
                category: subBySlug[subSlug]._id,
                brand: brandBySlug[item.brand]._id,
                status: 'published',
            });
            created += 1;
        }
    }

    const total = await Product.countDocuments({ slug: { $in: Object.values(DEMO.products).flat().map((p) => p.slug) } });
    console.log(`Seed complete: ${created} record(s) created, ${total} demo products now present. Re-running this script is safe (it only adds what is missing).`);
    await mongoose.disconnect();
}

main().catch((err) => {
    console.error('Seed failed:', err.message);
    process.exit(1);
});

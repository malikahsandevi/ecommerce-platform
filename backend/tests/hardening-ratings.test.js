// Hardening — product rating aggregates under concurrent moderation.
const mongoose = require('mongoose');
const { api, seedIds, bearer, staffLogin } = require('./helpers');

let sa;
beforeAll(async () => { sa = await staffLogin('sa@test.local', seedIds().password); });

const ratingOf = async () => {
    const doc = await mongoose.model('Product').findById(seedIds().p1)
        .select('averageRating reviewCount').lean();
    return { averageRating: doc.averageRating, reviewCount: doc.reviewCount };
};

test('concurrent approvals, rejections and deletes leave exact aggregates', async () => {
    const User = mongoose.model('User');
    const Review = mongoose.model('Review');
    const ratings = [5, 4, 3, 5, 4, 3, 5, 4, 3, 2];
    const users = await User.insertMany(ratings.map((_, i) => ({
        username: `rater${i}`,
        email: `rater${i}@test.local`,
        password: 'not-a-real-login',
        firstName: `Rater${i}`,
        role: 'Customer',
        isVerified: true,
    })));
    const reviews = await Review.insertMany(ratings.map((rating, i) => ({
        title: `Review ${i}`,
        content: `Content ${i}`,
        rating,
        user: users[i]._id,
        product: seedIds().p1,
        status: 'pending',
    })));

    // Approve all ten at once.
    const approvals = await Promise.all(reviews.map((r) =>
        api().put(`/api/reviews/${r._id}`).set(bearer(sa)).send({ status: 'approved' })));
    expect(approvals.every((r) => r.status === 200)).toBe(true);
    const expectedAvg = Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10;
    expect(await ratingOf()).toEqual({ averageRating: expectedAvg, reviewCount: 10 });

    // Delete five and reject two, all at once: 5,4,3 remain approved
    // (indexes 0,1,2 keep; 3-7 deleted; 8,9 rejected).
    const mutations = [
        ...reviews.slice(3, 8).map((r) => api().delete(`/api/reviews/${r._id}`).set(bearer(sa))),
        ...reviews.slice(8).map((r) =>
            api().put(`/api/reviews/${r._id}`).set(bearer(sa)).send({ status: 'rejected' })),
    ];
    const results = await Promise.all(mutations);
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(await ratingOf()).toEqual({ averageRating: 4, reviewCount: 3 });

    // A double-delete of the same review: one winner, aggregates hold.
    const target = reviews[0]._id;
    const deletes = await Promise.all([
        api().delete(`/api/reviews/${target}`).set(bearer(sa)),
        api().delete(`/api/reviews/${target}`).set(bearer(sa)),
    ]);
    expect(deletes.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await ratingOf()).toEqual({ averageRating: 3.5, reviewCount: 2 });
});

const { resolveUploadTarget } = require('./credentials');
const cloudinaryClient = require('./cloudinaryClient');

// Offsite backup copies: a snapshot that lives only in the store's
// own database dies with that database. Every stored snapshot also
// gets a copy uploaded to Cloudinary as an authenticated raw file
// (folder ecommerce-backups) — outside MongoDB, reachable only with
// signed URLs / the account credentials, restorable by downloading
// it and using the normal restore flow. Failure is recorded on the
// snapshot and never fails the backup itself: the in-database copy
// still exists, and the panel shows the offsite state honestly.
const uploadSnapshotOffsite = async (snapshot) => {
    try {
        const entry = await resolveUploadTarget();
        if (!entry || !entry.configured || !entry.cloudName) {
            snapshot.offsite = {
                error: 'No Cloudinary storage is configured for the offsite copy.',
                at: new Date(),
            };
            await snapshot.save();
            return snapshot;
        }
        const creds = {
            cloudName: entry.cloudName,
            apiKey: entry.apiKey,
            apiSecret: entry.apiSecret,
        };
        const dataUrl = `data:application/json;base64,${Buffer.from(
            snapshot.payload,
        ).toString('base64')}`;
        const uploaded = await cloudinaryClient.upload(creds, dataUrl, {
            resource_type: 'raw',
            type: 'authenticated',
            folder: 'ecommerce-backups',
            public_id: `backup-${snapshot._id}`,
            overwrite: 'true',
        });
        snapshot.offsite = {
            publicId: uploaded.public_id,
            cloudName: entry.cloudName,
            entry: entry.slug,
            bytes: uploaded.bytes,
            at: new Date(),
        };
        await snapshot.save();
    } catch (error) {
        try {
            snapshot.offsite = {
                error: String(error.message || 'Offsite upload failed.').slice(0, 300),
                at: new Date(),
            };
            await snapshot.save();
        } catch {
            // The snapshot itself is already stored; offsite state is
            // best-effort bookkeeping.
        }
    }
    return snapshot;
};

/** Removes a pruned snapshot's offsite copy (best effort). */
const destroyOffsiteCopy = async (snapshot) => {
    if (!snapshot?.offsite?.publicId) return;
    try {
        const { getStorageEntryBySlug } = require('./credentials');
        const entry = await getStorageEntryBySlug(snapshot.offsite.entry);
        if (!entry) return;
        await cloudinaryClient.destroy(
            {
                cloudName: entry.cloudName,
                apiKey: entry.apiKey,
                apiSecret: entry.apiSecret,
            },
            snapshot.offsite.publicId,
            { resourceType: 'raw', type: 'authenticated' },
        );
    } catch {
        // Orphaned offsite file is harmless; pruning must not fail.
    }
};

module.exports = { uploadSnapshotOffsite, destroyOffsiteCopy };

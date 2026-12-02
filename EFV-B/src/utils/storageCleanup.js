const fs = require('fs');
const path = require('path');
const azureStorage = require('../services/azureStorageService');

let Storage;
let storage;
try {
    Storage = require('@google-cloud/storage').Storage;
    const hasGCS = process.env.GCS_BUCKET_NAME && process.env.GCS_BUCKET_NAME !== 'efv-assets-bucket';
    if (hasGCS) {
        storage = new Storage({
            projectId: process.env.GCS_PROJECT_ID || 'efvframework'
        });
    }
} catch (e) {
    // Optional GCS fallback
}

/**
 * Safely delete a file from Azure Blob Storage, GCS, or local disk
 * @param {string} filePath - Absolute URL, Azure URL, GCS proxy URL, relative path, or direct storage URL
 */
const deleteFile = async (filePath) => {
    if (!filePath) return;
    try {
        // 1. Try Azure Blob Storage first
        if (azureStorage.isConfigured()) {
            const deleted = await azureStorage.deleteBlob(filePath);
            if (deleted) {
                console.log(`☁️ [Azure Blob] Successfully cleaned up: ${filePath}`);
                return;
            }
        }

        // 2. Try GCS if configured
        if (storage) {
            let bucketName = process.env.GCS_BUCKET_NAME;

            // Proxy path e.g. /api/images/cover/covers/cover-123.jpg
            if (filePath.startsWith('/api/images/') || filePath.includes('/api/images/')) {
                let gcsFileName = '';
                if (filePath.includes('/api/images/cover/')) {
                    gcsFileName = filePath.split('/api/images/cover/')[1];
                    if (process.env.GCS_COVER_BUCKET_NAME) bucketName = process.env.GCS_COVER_BUCKET_NAME;
                } else if (filePath.includes('/api/images/gallery/')) {
                    gcsFileName = filePath.split('/api/images/gallery/')[1];
                    if (process.env.GCS_COVER_BUCKET_NAME) bucketName = process.env.GCS_COVER_BUCKET_NAME;
                } else {
                    gcsFileName = filePath.split('/api/images/')[1];
                }

                if (gcsFileName) {
                    await storage.bucket(bucketName).file(gcsFileName).delete()
                        .then(() => console.log(`☁️ Deleted GCS proxy file: ${gcsFileName} from bucket ${bucketName}`))
                        .catch(e => console.warn(`GCS delete proxy warn: ${e.message}`));
                    return;
                }
            }

            // Direct GCS storage link
            if (filePath.startsWith('http') && filePath.includes('storage.googleapis.com')) {
                const isCoverOrGallery = filePath.includes('/covers/') || filePath.includes('/gallery/');
                if (isCoverOrGallery && process.env.GCS_COVER_BUCKET_NAME) {
                    bucketName = process.env.GCS_COVER_BUCKET_NAME;
                }

                const parts = filePath.split(`${bucketName}/`);
                const gcsFileName = parts.length > 1 ? parts[1] : filePath.split('/').slice(4).join('/');

                if (gcsFileName) {
                    await storage.bucket(bucketName).file(gcsFileName).delete()
                        .then(() => console.log(`☁️ Deleted GCS direct file: ${gcsFileName} from bucket ${bucketName}`))
                        .catch(e => console.warn(`GCS delete direct warn: ${e.message}`));
                    return;
                }
            }
        }

        // 3. Fallback: Local file deletion
        const cleanPath = filePath.replace(/^https?:\/\/[^/]+\/[^/]+\//, '').replace(/^\//, '');
        const searchPaths = [
            path.resolve(__dirname, '../../', cleanPath),
            path.resolve(__dirname, '../../src/uploads/', cleanPath.replace(/^src\/uploads\//, '').replace(/^uploads\//, '')),
            path.resolve(__dirname, '../../uploads/', cleanPath.replace(/^src\/uploads\//, '').replace(/^uploads\//, '')),
            path.join(process.cwd(), cleanPath),
            path.join(process.cwd(), 'src', cleanPath),
            path.join(process.cwd(), 'src/uploads', cleanPath.replace(/^uploads\//, ''))
        ];

        for (const p of searchPaths) {
            if (fs.existsSync(p) && !fs.lstatSync(p).isDirectory()) {
                fs.unlinkSync(p);
                console.log(`🗑️ Deleted local file: ${p}`);
                return;
            }
        }
        console.log(`ℹ️ File not found locally or skipped: ${filePath}`);
    } catch (err) {
        console.error(`❌ Failed to delete storage file "${filePath}":`, err.message);
    }
};

module.exports = { deleteFile };

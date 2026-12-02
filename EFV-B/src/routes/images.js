const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const azureStorage = require('../services/azureStorageService');

// ─── Initialize GCS client (optional, graceful fallback if not available) ───
let storage;
try {
    const { Storage } = require('@google-cloud/storage');
    storage = new Storage();
} catch (e) {
    // GCS optional
}

// Local uploads base directory
const uploadsDir = path.join(__dirname, '..', 'uploads');

/**
 * Try Azure Blob Storage first, then GCS, fall back to local disk.
 * filePath: e.g. "covers/cover-xxx.jpg" or "cover-xxx.jpg" or "gallery/gallery-xxx.jpg"
 */
async function serveImage(bucketName, filePath, subfolder, req, res) {
    const baseName = path.basename(filePath);

    // 1️⃣ Try Azure Blob Storage first
    if (azureStorage.isConfigured()) {
        try {
            const containerClient = azureStorage.getContainerClient('cover');
            
            // Check possible blob names in container:
            // e.g. "covers/cover-xxx.jpg", "cover-xxx.jpg", or original filePath
            const candidateNames = [filePath, baseName, `${subfolder}/${baseName}`];
            for (const candidate of candidateNames) {
                const blobClient = containerClient.getBlobClient(candidate);
                const exists = await blobClient.exists();
                if (exists) {
                    return await azureStorage.streamBlob('cover', candidate, req, res);
                }
            }
        } catch (azureErr) {
            console.warn(`⚠️ Azure Blob error for ${filePath}:`, azureErr.message);
        }
    }

    // 2️⃣ Try GCS fallback
    if (storage && bucketName) {
        try {
            const bucket = storage.bucket(bucketName);
            const file = bucket.file(filePath);
            const [exists] = await file.exists();

            if (exists) {
                const [metadata] = await file.getMetadata();
                res.setHeader('Content-Type', metadata.contentType || 'image/jpeg');
                res.setHeader('Cache-Control', 'public, max-age=3600');
                return file.createReadStream()
                    .on('error', (err) => {
                        if (!res.headersSent) res.status(500).send('Stream error');
                    })
                    .pipe(res);
            }
        } catch (e) {
            console.warn(`⚠️ GCS error for ${filePath}:`, e.message);
        }
    }

    // 3️⃣ Fall back to local disk
    const localPaths = [
        path.join(uploadsDir, filePath),
        path.join(uploadsDir, subfolder, baseName)
    ];

    for (const localPath of localPaths) {
        if (fs.existsSync(localPath)) {
            console.log(`📁 Serving local fallback: ${localPath}`);
            return res.sendFile(localPath);
        }
    }

    return res.status(404).json({ message: 'Image not found in Azure, GCS, or local storage' });
}

// SECURE ROUTE: Serve cover images
router.get('/cover/*', async (req, res) => {
    const filePath = req.params[0]; // e.g. "covers/cover-xxx.jpg"
    const bucketName = process.env.GCS_COVER_BUCKET_NAME || 'efvbookcover';
    await serveImage(bucketName, filePath, 'covers', req, res);
});

// SECURE ROUTE: Serve gallery images
router.get('/gallery/*', async (req, res) => {
    const filePath = req.params[0];
    const bucketName = process.env.GCS_BUCKET_NAME || 'efvbucket';
    await serveImage(bucketName, filePath, 'gallery', req, res);
});

module.exports = router;

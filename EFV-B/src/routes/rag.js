const express = require('express');
const router = express.Router();
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const adminAuth = require('../middleware/adminAuth');
const azureStorage = require('../services/azureStorageService');

let Storage;
let storageClient;
try {
    Storage = require('@google-cloud/storage').Storage;
    storageClient = new Storage();
} catch (e) {
    // Optional GCS
}

// Local storage path
const ragUploadDir = path.join(__dirname, '..', 'uploads', 'rag');
if (!fs.existsSync(ragUploadDir)) {
    fs.mkdirSync(ragUploadDir, { recursive: true });
}

const gcsBucketName = process.env.GCS_RAG_BUCKET_NAME || 'efvrag';

// Multer for local storage (primary write)
const storage = multer.diskStorage({
    destination: function (req, file, cb) {
        cb(null, ragUploadDir);
    },
    filename: function (req, file, cb) {
        cb(null, file.originalname);
    }
});
const upload = multer({ storage: storage, limits: { fileSize: 50 * 1024 * 1024 } });

// GET /api/rag/files - List documents (Merge Local + Azure/GCS)
router.get('/files', adminAuth, async (req, res) => {
    try {
        const localFiles = fs.readdirSync(ragUploadDir);
        const fileList = localFiles.map(filename => {
            const stats = fs.statSync(path.join(ragUploadDir, filename));
            return {
                name: filename,
                size: stats.size,
                updated: stats.mtime,
                source: 'local'
            };
        });

        // Merge with Azure Blob files
        if (azureStorage.isConfigured()) {
            try {
                const containerClient = azureStorage.getContainerClient('rag');
                await containerClient.createIfNotExists();
                for await (const blob of containerClient.listBlobsFlat()) {
                    const localIdx = fileList.findIndex(lf => lf.name === blob.name);
                    if (localIdx === -1) {
                        fileList.push({
                            name: blob.name,
                            size: blob.properties.contentLength,
                            updated: blob.properties.lastModified,
                            source: 'cloud'
                        });
                    } else {
                        fileList[localIdx].source = 'synced';
                    }
                }
            } catch (azureErr) {
                console.warn('Azure RAG List Error:', azureErr.message);
            }
        } else if (storageClient) {
            try {
                const [gcsFiles] = await storageClient.bucket(gcsBucketName).getFiles();
                gcsFiles.forEach(gf => {
                    const localIdx = fileList.findIndex(lf => lf.name === gf.name);
                    if (localIdx === -1) {
                        fileList.push({
                            name: gf.name,
                            size: gf.metadata.size,
                            updated: gf.metadata.updated,
                            source: 'cloud'
                        });
                    } else {
                        fileList[localIdx].source = 'synced';
                    }
                });
            } catch (e) { console.warn('GCS List Error:', e.message); }
        }
        res.json(fileList);
    } catch (error) {
        console.error('RAG List Error:', error);
        res.status(500).json({ error: 'Failed to list RAG documents' });
    }
});

// POST /api/rag/upload - Upload to Local + Cloud Sync
router.post('/upload', adminAuth, upload.single('document'), async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

        const localFilePath = req.file.path;
        let syncedToCloud = false;

        // Push to Azure Blob Storage container 'rag'
        if (azureStorage.isConfigured()) {
            try {
                const containerClient = azureStorage.getContainerClient('rag');
                await containerClient.createIfNotExists();
                const blockBlobClient = containerClient.getBlockBlobClient(req.file.originalname);
                await blockBlobClient.uploadFile(localFilePath, {
                    blobHTTPHeaders: { blobContentType: req.file.mimetype || 'application/octet-stream' }
                });
                syncedToCloud = true;
                console.log(`☁️ [Azure RAG] Synced ${req.file.originalname} to container 'rag'`);
            } catch (azureErr) {
                console.error('⚠️ Sync to Azure RAG container failed:', azureErr.message);
            }
        } else if (storageClient) {
            try {
                const bucket = storageClient.bucket(gcsBucketName);
                await bucket.upload(localFilePath, {
                    destination: req.file.originalname,
                    metadata: { contentType: req.file.mimetype }
                });
                syncedToCloud = true;
            } catch (cloudErr) {
                console.error('⚠️ Sync to Cloud Bucket failed:', cloudErr.message);
            }
        }

        // Invalidate RAG in-memory cache so chatbot picks up the new file immediately
        global.ragCache = { text: "", lastSync: 0 };
        if (global.pdfContentCache) delete global.pdfContentCache[req.file.originalname];

        res.json({ 
            message: syncedToCloud ? 'Document uploaded and synced to cloud 🌩️' : 'Document saved locally (cloud sync pending)', 
            name: req.file.filename,
            cloud: syncedToCloud
        });
    } catch (error) {
        console.error('RAG Upload Error:', error);
        res.status(500).json({ error: 'Upload failed' });
    }
});

// DELETE /api/rag/files/:name - Delete Local + Cloud
router.delete('/files/:name', adminAuth, async (req, res) => {
    try {
        const fileName = req.params.name;
        const localPath = path.join(ragUploadDir, fileName);

        // Remove from Azure Blob
        if (azureStorage.isConfigured()) {
            try {
                const containerClient = azureStorage.getContainerClient('rag');
                const blockBlobClient = containerClient.getBlockBlobClient(fileName);
                await blockBlobClient.deleteIfExists();
                console.log(`☁️ [Azure RAG] Deleted ${fileName} from container 'rag'`);
            } catch (e) {
                console.warn('Could not delete from Azure RAG:', e.message);
            }
        } else if (storageClient) {
            try {
                await storageClient.bucket(gcsBucketName).file(fileName).delete();
            } catch (e) { console.warn('Could not delete from cloud:', e.message); }
        }

        // Remove from local
        if (fs.existsSync(localPath)) {
            fs.unlinkSync(localPath);
        }

        // Invalidate RAG in-memory cache so deleted file is no longer used
        global.ragCache = { text: "", lastSync: 0 };
        if (global.pdfContentCache) delete global.pdfContentCache[fileName];

        res.json({ message: 'Document deleted successfully' });
    } catch (error) {
        console.error('RAG Delete Error:', error);
        res.status(500).json({ error: 'Delete failed' });
    }
});

module.exports = router;

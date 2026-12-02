const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const adminAuth = require('../middleware/adminAuth');
const azureStorage = require('../services/azureStorageService');

// ─────────────────────────────────────────────────────────────────────────────
// ☁️ SMART STORAGE: AZURE BLOB STORAGE & GCS FALLBACK
// Native fallback: Uploads to local disk first, then pushes to Azure / GCS cleanly
// ─────────────────────────────────────────────────────────────────────────────
const useAzure = azureStorage.isConfigured();
const hasGCS = !useAzure && process.env.GCS_BUCKET_NAME && process.env.GCS_BUCKET_NAME !== 'efv-assets-bucket';
let useGCS = false;
let storageClient;

if (useAzure) {
    console.log('☁️ [Upload] Using AZURE BLOB STORAGE (Disk -> Azure Blob Container Mode)');
} else if (hasGCS) {
    console.log('☁️ [Upload] Using NATIVE GOOGLE CLOUD STORAGE (Disk -> Bucket Mode)');
    useGCS = true;
    try {
        const { Storage } = require('@google-cloud/storage');
        storageClient = new Storage({
            projectId: process.env.GCS_PROJECT_ID || 'efvframework'
        });
    } catch (e) {
        console.warn('⚠️ GCS client initialization error:', e.message);
    }
} else {
    console.log('📁 [Upload] Using LOCAL DISK storage (Fallback Mode)');
}

// ALWAYS save to disk first (prevents RAM crashes on large files)
const diskStorage = multer.diskStorage({
    destination: function (req, file, cb) {
        const isCloud = !!process.env.K_SERVICE || !!process.env.CLOUD_RUN_JOB || !!process.env.CONTAINER_APP_NAME;
        
        let dest;
        if (isCloud) {
            dest = path.join('/tmp', 'efv_uploads', file.fieldname === 'cover' ? 'covers' : 
                                                file.fieldname === 'ebook' ? 'ebooks' : 
                                                file.fieldname === 'gallery' ? 'gallery' : 'audios');
        } else {
            const rootDir = path.join(__dirname, '../../');
            dest = path.join(rootDir, 'src/uploads/audios');
            if (file.fieldname === 'cover') dest = path.join(rootDir, 'src/uploads/covers');
            else if (file.fieldname === 'ebook') dest = path.join(rootDir, 'src/uploads/ebooks');
            else if (file.fieldname === 'gallery') dest = path.join(rootDir, 'src/uploads/gallery');
        }

        try {
            if (!fs.existsSync(dest)) fs.mkdirSync(dest, { recursive: true });
        } catch (e) {
            if (e.code !== 'EEXIST') console.error("Error creating directory:", e);
        }
        
        cb(null, dest);
    },
    filename: function (req, file, cb) {
        const safeName = file.originalname.replace(/[^a-z0-9.]/gi, '_').toLowerCase();
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        cb(null, file.fieldname + '-' + uniqueSuffix + '-' + safeName);
    }
});

const upload = multer({ storage: diskStorage, limits: { fileSize: 1000 * 1024 * 1024 } }); // 1GB limit

// Helper to manually upload local file to Cloud Storage (Azure first, then GCS)
const uploadFileToCloud = async (localFilePath, originalname, fieldname) => {
    // 1️⃣ Azure Blob Storage
    if (useAzure) {
        return await azureStorage.uploadFile(localFilePath, originalname, fieldname);
    }

    // 2️⃣ GCS Fallback
    if (useGCS && storageClient) {
        let bucketName = process.env.GCS_BUCKET_NAME;
        const isCoverOrGallery = (fieldname === 'cover' || fieldname === 'gallery');
        if (isCoverOrGallery && process.env.GCS_COVER_BUCKET_NAME) {
            bucketName = process.env.GCS_COVER_BUCKET_NAME;
        }
        
        const bucket = storageClient.bucket(bucketName);
        const safeName = originalname.replace(/[^a-z0-9.]/gi, '_').toLowerCase();
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        
        const folder = fieldname === 'cover' ? 'covers' : 
                       fieldname === 'ebook' ? 'ebooks' : 
                       fieldname === 'gallery' ? 'gallery' : 'audios';
                       
        const gcsFileName = `${folder}/${fieldname}-${uniqueSuffix}-${safeName}`;

        let contentType = 'application/octet-stream';
        if (fieldname === 'ebook') contentType = 'application/pdf';
        else if (fieldname === 'audio' || fieldname.startsWith('chapter_')) contentType = 'audio/mpeg';
        else if (fieldname === 'cover' || fieldname === 'gallery') contentType = 'image/jpeg';

        await bucket.upload(localFilePath, {
            destination: gcsFileName,
            metadata: { contentType: contentType },
            resumable: true
        });

        if (fieldname === 'cover') return `/api/images/cover/${gcsFileName}`;
        if (fieldname === 'gallery') return `/api/images/gallery/${gcsFileName}`;
        return `https://storage.googleapis.com/${bucketName}/${gcsFileName}`;
    }

    throw new Error('No cloud storage configured');
};

// --- CHUNKED UPLOAD ENGINE (Bypasses container size / proxy limits) ---
router.post('/chunked', adminAuth, upload.single('chunk'), async (req, res) => {
    try {
        const { fileId, chunkIndex, totalChunks, fieldname, originalname } = req.body;
        const chunkFile = req.file;

        if (!chunkFile) return res.status(400).json({ message: 'No chunk file provided' });

        const isCloud = !!process.env.K_SERVICE || !!process.env.CLOUD_RUN_JOB || !!process.env.CONTAINER_APP_NAME;
        const os = require('os');
        const baseTempDir = isCloud ? '/tmp/efv_chunks' : path.join(os.tmpdir(), 'efv_chunks');

        const safeFileId = (fileId || Date.now().toString()).replace(/[^a-z0-9]/gi, '_');
        const tempDir = path.join(baseTempDir, safeFileId);
        if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });

        const chunkPath = path.join(tempDir, `chunk_${chunkIndex}`);
        try {
            fs.copyFileSync(chunkFile.path, chunkPath);
            if (fs.existsSync(chunkFile.path)) fs.unlinkSync(chunkFile.path);
        } catch (e) {
            fs.renameSync(chunkFile.path, chunkPath);
        }

        const chunks = fs.readdirSync(tempDir);
        if (chunks.length === parseInt(totalChunks)) {
            // All chunks arrived, assemble
            const safeName = (originalname || 'file').replace(/[^a-z0-9.]/gi, '_').toLowerCase();
            const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
            const finalSafeName = `${fieldname}-${uniqueSuffix}-${safeName}`;
            const finalPath = path.join(tempDir, finalSafeName);
            
            if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
            
            console.log(`🔌 [Chunked] Assembling ${totalChunks} chunks into ${finalPath}...`);
            for (let i = 0; i < parseInt(totalChunks); i++) {
                const cPath = path.join(tempDir, `chunk_${i}`);
                if (fs.existsSync(cPath)) {
                    fs.appendFileSync(finalPath, fs.readFileSync(cPath));
                    try { fs.unlinkSync(cPath); } catch (e) {}
                }
            }

            const stats = fs.statSync(finalPath);
            console.log(`✅ [Chunked] Assembly Complete. Final Size: ${Math.round(stats.size/1024/1024)}MB`);

            let storagePath = '';
            const folderName = fieldname === 'cover' ? 'covers' : fieldname === 'ebook' ? 'ebooks' : fieldname === 'gallery' ? 'gallery' : 'audios';
            
            let localDestDir;
            if (isCloud) {
                localDestDir = path.join('/tmp', 'efv_uploads', folderName);
            } else {
                localDestDir = path.join(__dirname, '../../src/uploads', folderName);
            }

            try {
                if (!fs.existsSync(localDestDir)) fs.mkdirSync(localDestDir, { recursive: true });
            } catch (e) {
                console.error("Error creating destination dir:", e);
            }
            
            const localDestPath = path.join(localDestDir, finalSafeName);
            
            try {
                if (finalPath !== localDestPath) {
                    fs.copyFileSync(finalPath, localDestPath);
                    if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
                }
            } catch (e) {
                console.error("Error moving assembled file:", e);
            }
            
            try {
                if (fs.existsSync(tempDir)) fs.rmSync(tempDir, { recursive: true, force: true });
            } catch (e) {}
            
            const uploadSource = fs.existsSync(localDestPath) ? localDestPath : finalPath;
            const clientPath = `uploads/${folderName}/${finalSafeName}`;

            if (useAzure || useGCS) {
                console.log(`☁️ [Chunked] Uploading Assembled File to Cloud Storage: ${finalSafeName}`);
                try {
                    storagePath = await uploadFileToCloud(uploadSource, originalname, fieldname);
                    if (isCloud && fs.existsSync(uploadSource)) {
                        try { fs.unlinkSync(uploadSource); } catch(e) {}
                    }
                } catch(err) {
                    console.error('❌ Cloud Upload Failed for Chunked File:', err);
                    storagePath = clientPath;
                }
            } else {
                storagePath = clientPath;
            }

            return res.json({ completed: true, storagePath, fieldname });
        }

        res.json({ completed: false, chunkIndex });
    } catch (err) {
        console.error('❌ Chunked Upload Error:', err);
        res.status(500).json({ message: 'Chunk processing failed', error: err.message });
    }
});

// Default Upload route
router.post('/', adminAuth, (req, res, next) => {
    const mode = useAzure ? 'Azure Blob ☁️' : useGCS ? 'GCS Native ☁️' : 'Local 📁';
    res.setHeader('X-Upload-Version', '3.0');
    console.log(`🚀 [v3.0] Upload Request Started (Mode: ${mode})`);

    upload.any()(req, res, (err) => {
        if (err) {
            console.error('❌ Upload Error:', err);
            return res.status(400).json({ message: err.message || 'Upload error' });
        }
        next();
    });
}, async (req, res) => {
    try {
        const files = req.files || [];
        const responseIds = {};
        const chapterPaths = {};

        for (const file of files) {
            let storagePath = '';
            const localName = file.filename;
            
            let localRelativePath = '';
            if (file.fieldname === 'cover') localRelativePath = `uploads/covers/${localName}`;
            else if (file.fieldname === 'ebook') localRelativePath = `uploads/ebooks/${localName}`;
            else if (file.fieldname === 'audio') localRelativePath = `uploads/audios/${localName}`;
            else if (file.fieldname === 'gallery') localRelativePath = `uploads/gallery/${localName}`;
            else if (file.fieldname.startsWith('chapter_')) localRelativePath = `uploads/audios/${localName}`;

            if (useAzure || useGCS) {
                console.log(`  - Uploading Disk -> Cloud: ${file.fieldname} (${file.originalname})`);
                try {
                    storagePath = await uploadFileToCloud(file.path, file.originalname, file.fieldname);
                    console.log(`  ✔ Cloud Upload Success: ${storagePath}`);
                } catch (cloudError) {
                    console.error(`  ❌ Cloud Upload Failed for ${file.originalname}:`, cloudError.message);
                    console.log('  ⚠️ Falling back to local file for this item.');
                    storagePath = localRelativePath;
                }
            } else {
                console.log(`  - Saved Local Only: ${file.fieldname} -> ${localName}`);
                storagePath = localRelativePath;
            }

            if (file.fieldname === 'cover') responseIds.coverPath = storagePath;
            else if (file.fieldname === 'ebook') responseIds.ebookPath = storagePath;
            else if (file.fieldname === 'audio') responseIds.audioPath = storagePath;
            else if (file.fieldname === 'gallery') {
                if (!responseIds.galleryPaths) responseIds.galleryPaths = [];
                responseIds.galleryPaths.push(storagePath);
            } else if (file.fieldname.startsWith('chapter_')) {
                const index = file.fieldname.split('_')[1];
                chapterPaths[index] = storagePath;
            }
        }

        if (Object.keys(chapterPaths).length > 0) responseIds.chapterPaths = chapterPaths;

        console.log('✅ All files processed successfully!');
        res.json({
            message: 'Files uploaded successfully',
            paths: responseIds,
            mode: useAzure ? 'azure' : useGCS ? 'gcs' : 'local'
        });
    } catch (error) {
        console.error('❌ Processing error:', error);
        res.status(500).json({ message: 'File processing failed', error: error.message });
    }
});

module.exports = router;

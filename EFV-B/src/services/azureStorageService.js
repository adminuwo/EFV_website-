const { BlobServiceClient, StorageSharedKeyCredential } = require('@azure/storage-blob');
const path = require('path');
const fs = require('fs');

// Initialize Azure Blob Service Client
const connectionString = process.env.AZURE_STORAGE_CONNECTION_STRING;
const accountName = process.env.AZURE_STORAGE_ACCOUNT || 'efvcovers';

let blobServiceClient = null;
if (connectionString) {
    try {
        blobServiceClient = BlobServiceClient.fromConnectionString(connectionString);
        console.log('☁️ [Azure Blob] Initialized BlobServiceClient successfully');
    } catch (err) {
        console.error('❌ [Azure Blob] Failed to initialize BlobServiceClient:', err.message);
    }
}

// Container name mapping
const CONTAINERS = {
    cover: process.env.AZURE_STORAGE_CONTAINER_COVERS || 'coverimage',
    covers: process.env.AZURE_STORAGE_CONTAINER_COVERS || 'coverimage',
    gallery: process.env.AZURE_STORAGE_CONTAINER_COVERS || 'coverimage',
    ebook: process.env.AZURE_STORAGE_CONTAINER_EBOOKS || 'ebooks',
    ebooks: process.env.AZURE_STORAGE_CONTAINER_EBOOKS || 'ebooks',
    audio: process.env.AZURE_STORAGE_CONTAINER_AUDIO || 'audio',
    audios: process.env.AZURE_STORAGE_CONTAINER_AUDIO || 'audio',
    rag: process.env.AZURE_STORAGE_CONTAINER_RAG || 'rag',
};

const getContainerName = (type) => {
    if (!type) return CONTAINERS.cover;
    const normalized = type.toLowerCase().trim();
    if (CONTAINERS[normalized]) return CONTAINERS[normalized];
    if (normalized.startsWith('chapter_')) return CONTAINERS.audio;
    return CONTAINERS.cover;
};

const getMimeType = (filePath) => {
    const ext = path.extname(filePath.split('?')[0].split('#')[0]).toLowerCase();
    const map = {
        '.pdf': 'application/pdf',
        '.epub': 'application/epub+zip',
        '.mp3': 'audio/mpeg',
        '.mpeg': 'audio/mpeg',
        '.wav': 'audio/wav',
        '.aac': 'audio/aac',
        '.m4a': 'audio/mp4',
        '.mp4': 'audio/mp4',
        '.m4v': 'video/mp4',
        '.ogg': 'audio/ogg',
        '.flac': 'audio/flac',
        '.txt': 'text/plain',
        '.doc': 'application/msword',
        '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        '.html': 'text/html',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.png': 'image/png',
        '.webp': 'image/webp',
        '.gif': 'image/gif',
        '.svg': 'image/svg+xml'
    };
    return map[ext] || 'application/octet-stream';
};

/**
 * Checks whether Azure Blob Storage is configured and ready
 */
const isConfigured = () => {
    return !!blobServiceClient;
};

/**
 * Get container client
 */
const getContainerClient = (typeOrContainerName) => {
    if (!blobServiceClient) throw new Error('Azure Blob Storage is not configured');
    const containerName = getContainerName(typeOrContainerName);
    return blobServiceClient.getContainerClient(containerName);
};

/**
 * Get public URL for a blob (useful for coverimage container)
 */
const getPublicUrl = (containerType, blobName) => {
    const container = getContainerName(containerType);
    return `https://${accountName}.blob.core.windows.net/${container}/${blobName}`;
};

/**
 * Upload local file to Azure Blob Storage
 * @param {string} localFilePath - Path to local file on disk
 * @param {string} originalName - Original filename
 * @param {string} fieldname - Field name (cover, gallery, ebook, audio, rag, chapter_X)
 */
const uploadFile = async (localFilePath, originalName, fieldname) => {
    if (!blobServiceClient) throw new Error('Azure Blob Storage client is not configured');

    const containerName = getContainerName(fieldname);
    const containerClient = blobServiceClient.getContainerClient(containerName);

    // Ensure container exists
    await containerClient.createIfNotExists();

    const safeName = (originalName || path.basename(localFilePath)).replace(/[^a-z0-9.]/gi, '_').toLowerCase();
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    const blobName = `${fieldname}-${uniqueSuffix}-${safeName}`;

    const blockBlobClient = containerClient.getBlockBlobClient(blobName);
    const contentType = getMimeType(originalName || localFilePath);

    console.log(`☁️ [Azure Blob] Uploading ${localFilePath} to ${containerName}/${blobName} (${contentType})...`);

    await blockBlobClient.uploadFile(localFilePath, {
        blobHTTPHeaders: {
            blobContentType: contentType,
            blobCacheControl: containerName === 'coverimage' ? 'public, max-age=86400' : 'no-cache'
        }
    });

    console.log(`✅ [Azure Blob] Upload successful: ${containerName}/${blobName}`);

    // Return the appropriate URL or path
    if (fieldname === 'cover') {
        // Return direct public blob URL since coverimage has anonymous read access
        return getPublicUrl(containerName, blobName);
    }
    if (fieldname === 'gallery') {
        return getPublicUrl(containerName, blobName);
    }

    // For ebooks and audio: store the full azure URL or container reference
    return `https://${accountName}.blob.core.windows.net/${containerName}/${blobName}`;
};

/**
 * Upload buffer directly to Azure Blob Storage
 */
const uploadBuffer = async (buffer, blobName, fieldname, contentType = null) => {
    if (!blobServiceClient) throw new Error('Azure Blob Storage client is not configured');

    const containerName = getContainerName(fieldname);
    const containerClient = blobServiceClient.getContainerClient(containerName);
    await containerClient.createIfNotExists();

    const blockBlobClient = containerClient.getBlockBlobClient(blobName);
    const mime = contentType || getMimeType(blobName);

    await blockBlobClient.uploadData(buffer, {
        blobHTTPHeaders: {
            blobContentType: mime,
            blobCacheControl: containerName === 'coverimage' ? 'public, max-age=86400' : 'no-cache'
        }
    });

    return getPublicUrl(containerName, blobName);
};

/**
 * Stream a blob to Express response with HTTP 206 Range support
 */
const streamBlob = async (containerType, blobName, req, res) => {
    if (!blobServiceClient) throw new Error('Azure Blob Storage is not configured');

    const containerName = getContainerName(containerType);
    const containerClient = blobServiceClient.getContainerClient(containerName);
    const blobClient = containerClient.getBlobClient(blobName);

    const exists = await blobClient.exists();
    if (!exists) {
        throw new Error(`Blob ${blobName} does not exist in container ${containerName}`);
    }

    const properties = await blobClient.getProperties();
    const fileSize = properties.contentLength;
    const mimeType = properties.contentType || getMimeType(blobName);

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'inline');

    const range = req.headers.range;
    if (range) {
        const parts = range.replace(/bytes=/, '').split('-');
        const start = parseInt(parts[0], 10);
        const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
        const chunkSize = (end - start) + 1;

        res.writeHead(206, {
            'Content-Range': `bytes ${start}-${end}/${fileSize}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': chunkSize,
            'Content-Type': mimeType,
        });

        const downloadResponse = await blobClient.download(start, chunkSize);
        downloadResponse.readableStreamBody.pipe(res);
    } else {
        res.writeHead(200, {
            'Content-Length': fileSize,
            'Content-Type': mimeType,
            'Accept-Ranges': 'bytes',
        });

        const downloadResponse = await blobClient.download();
        downloadResponse.readableStreamBody.pipe(res);
    }
};

/**
 * Delete a blob by path or full URL
 */
const deleteBlob = async (filePathOrUrl, defaultContainer = null) => {
    if (!blobServiceClient || !filePathOrUrl) return false;

    try {
        let containerName = defaultContainer ? getContainerName(defaultContainer) : null;
        let blobName = '';

        // If it's a full Azure URL: https://efvcovers.blob.core.windows.net/coverimage/foo.jpg
        if (filePathOrUrl.includes('.blob.core.windows.net/')) {
            const urlParts = filePathOrUrl.split('.blob.core.windows.net/')[1].split('/');
            containerName = urlParts[0];
            blobName = urlParts.slice(1).join('/');
        } else if (filePathOrUrl.startsWith('/api/images/cover/')) {
            containerName = CONTAINERS.cover;
            blobName = filePathOrUrl.replace('/api/images/cover/', '').replace(/^covers\//, '');
        } else if (filePathOrUrl.startsWith('/api/images/gallery/')) {
            containerName = CONTAINERS.gallery;
            blobName = filePathOrUrl.replace('/api/images/gallery/', '').replace(/^gallery\//, '');
        } else {
            // Assume it's a blob name or relative path
            blobName = path.basename(filePathOrUrl);
            if (!containerName) {
                if (filePathOrUrl.includes('cover')) containerName = CONTAINERS.cover;
                else if (filePathOrUrl.includes('ebook')) containerName = CONTAINERS.ebook;
                else if (filePathOrUrl.includes('audio')) containerName = CONTAINERS.audio;
                else if (filePathOrUrl.includes('rag')) containerName = CONTAINERS.rag;
                else containerName = CONTAINERS.cover;
            }
        }

        if (containerName && blobName) {
            const containerClient = blobServiceClient.getContainerClient(containerName);
            const blockBlobClient = containerClient.getBlockBlobClient(blobName);
            const exists = await blockBlobClient.exists();
            if (exists) {
                await blockBlobClient.delete();
                console.log(`☁️ [Azure Blob] Deleted blob: ${containerName}/${blobName}`);
                return true;
            }
        }
    } catch (err) {
        console.warn(`⚠️ [Azure Blob] Delete warning for ${filePathOrUrl}:`, err.message);
    }
    return false;
};

/**
 * Parse blob details from URL
 */
const parseBlobUrl = (url) => {
    if (!url || typeof url !== 'string') return null;
    if (url.includes('.blob.core.windows.net/')) {
        const parts = url.split('.blob.core.windows.net/')[1].split('/');
        return {
            container: parts[0],
            blobName: parts.slice(1).join('/')
        };
    }
    return null;
};

module.exports = {
    isConfigured,
    getContainerName,
    getContainerClient,
    getPublicUrl,
    uploadFile,
    uploadBuffer,
    streamBlob,
    deleteBlob,
    parseBlobUrl,
    CONTAINERS
};


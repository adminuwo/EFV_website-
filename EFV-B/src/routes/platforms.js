const express = require('express');
const router = express.Router();
const { ExternalPlatform } = require('../models');
const adminAuth = require('../middleware/adminAuth');
const { deleteFile } = require('../utils/storageCleanup');

/**
 * GET /api/platforms
 * Public route to fetch active external platforms (or all when ?all=true).
 */
router.get('/', async (req, res) => {
    try {
        const showAll = req.query.all === 'true';
        const filter = showAll ? {} : { isActive: { $ne: false } };
        const platforms = await ExternalPlatform.find(filter).sort({ order: 1, createdAt: 1 });
        res.json(platforms);
    } catch (error) {
        console.error('Error fetching external platforms:', error);
        res.status(500).json({ message: 'Failed to load external platforms' });
    }
});

/**
 * POST /api/platforms
 * Admin route to add a new external platform.
 */
router.post('/', adminAuth, async (req, res) => {
    try {
        const { name, url, logo, subtitle, editions, order, isActive } = req.body;
        if (!name || !url) {
            return res.status(400).json({ message: 'Platform name and URL are required' });
        }

        const normalizedUrl = /^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
        const cleanEditions = Array.isArray(editions)
            ? editions
                .filter(e => e && e.label && e.url)
                .map(e => ({
                    label: String(e.label).trim(),
                    url: /^https?:\/\//i.test(String(e.url).trim()) ? String(e.url).trim() : `https://${String(e.url).trim()}`
                }))
            : [];

        const platform = new ExternalPlatform({
            name: name.trim(),
            url: normalizedUrl,
            logo: (logo || '').trim(),
            subtitle: (subtitle || '').trim(),
            editions: cleanEditions,
            order: Number.isFinite(Number(order)) ? Number(order) : 0,
            isActive: isActive !== undefined ? Boolean(isActive) : true
        });

        await platform.save();
        res.status(201).json(platform);
    } catch (error) {
        console.error('Error creating external platform:', error);
        res.status(500).json({ message: 'Failed to create external platform' });
    }
});

/**
 * PUT /api/platforms/:id
 * Admin route to update an existing external platform.
 */
router.put('/:id', adminAuth, async (req, res) => {
    try {
        const existing = await ExternalPlatform.findById(req.params.id);
        if (!existing) {
            return res.status(404).json({ message: 'Platform not found' });
        }

        const { name, url, logo, subtitle, editions, order, isActive } = req.body;
        if (name !== undefined && !name.trim()) {
            return res.status(400).json({ message: 'Platform name cannot be empty' });
        }
        if (url !== undefined && !url.trim()) {
            return res.status(400).json({ message: 'Platform URL cannot be empty' });
        }

        const oldLogo = existing.logo;

        if (name !== undefined) existing.name = name.trim();
        if (url !== undefined) {
            existing.url = /^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
        }
        if (logo !== undefined) existing.logo = logo.trim();
        if (subtitle !== undefined) existing.subtitle = subtitle.trim();
        if (Array.isArray(editions)) {
            existing.editions = editions
                .filter(e => e && e.label && e.url)
                .map(e => ({
                    label: String(e.label).trim(),
                    url: /^https?:\/\//i.test(String(e.url).trim()) ? String(e.url).trim() : `https://${String(e.url).trim()}`
                }));
        }
        if (order !== undefined && Number.isFinite(Number(order))) existing.order = Number(order);
        if (isActive !== undefined) existing.isActive = Boolean(isActive);
        existing.updatedAt = new Date();

        await existing.save();

        if (oldLogo && logo !== undefined && logo.trim() !== oldLogo && !oldLogo.startsWith('http://') && !oldLogo.startsWith('https://')) {
            await deleteFile(oldLogo).catch(() => {});
        } else if (oldLogo && logo !== undefined && logo.trim() !== oldLogo && oldLogo.includes('.blob.core.windows.net/')) {
            await deleteFile(oldLogo).catch(() => {});
        }

        res.json(existing);
    } catch (error) {
        console.error('Error updating external platform:', error);
        res.status(500).json({ message: 'Failed to update external platform' });
    }
});

/**
 * DELETE /api/platforms/:id
 * Admin route to delete an external platform.
 */
router.delete('/:id', adminAuth, async (req, res) => {
    try {
        const existing = await ExternalPlatform.findByIdAndDelete(req.params.id);
        if (!existing) {
            return res.status(404).json({ message: 'Platform not found' });
        }

        if (existing.logo && (existing.logo.includes('uploads/') || existing.logo.includes('/api/images/') || existing.logo.includes('.blob.core.windows.net/'))) {
            await deleteFile(existing.logo).catch(() => {});
        }

        res.json({ message: 'Platform deleted successfully', id: req.params.id });
    } catch (error) {
        console.error('Error deleting external platform:', error);
        res.status(500).json({ message: 'Failed to delete external platform' });
    }
});

module.exports = router;

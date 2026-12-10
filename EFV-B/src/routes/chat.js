const express = require('express');
const router = express.Router();
const sendEmail = require('../utils/emailService');
const { User, BotLead, ChatConversation, Product, ExternalPlatform, Offer, Coupon } = require('../models');

// Bot lead registration endpoint
// Bot lead registration endpoint
router.post('/register', async (req, res) => {
    try {
        const { name, email, phone } = req.body;
        if (!name || !email) {
            return res.status(400).json({ error: 'Name and Email are required' });
        }

        console.log(`📩 New Bot Lead: ${name} (${email})`);

        let existingLead = await BotLead.findOne({ email });
        if (existingLead) {
            return res.status(400).json({ error: 'Email already registered.' });
        }

        const newLead = new BotLead({ name, email, phone: phone || '' });
        await newLead.save();

        // 1. Send notification to admin
        try {
            await sendEmail({
                email: 'admin@uwo24.com',
                subject: 'New User Registered - EFV Intelligence',
                html: `
                    <div style="font-family: sans-serif; color: #333;">
                        <h2 style="color: #d4af37;">New user joined EFV Intelligence</h2>
                        <p><strong>Name:</strong> ${name}</p>
                        <p><strong>Email:</strong> ${email}</p>
                        <p><strong>Phone:</strong> ${phone || 'N/A'}</p>
                        <p><strong>Time:</strong> ${new Date().toLocaleString()}</p>
                    </div>
                `
            });
        } catch (emailErr) {
            console.error('❌ Notification email failed:', emailErr.message);
        }

        res.json({
            success: true,
            message: 'Registration successful',
            email: email
        });

    } catch (error) {
        console.error('Registration API Error:', error);
        res.status(500).json({ error: 'Failed to process registration' });
    }
});

// Chat endpoint
// Chat endpoint
router.post('/message', async (req, res) => {
    const { message, history = [], email } = req.body;
    let text = '';
    let isDemoResponse = false;

    if (!message) {
        return res.status(400).json({ error: 'Message is required' });
    }

    try {

        // --- RAG: Knowledge Retrieval (Azure Blob + Local Sync) ---
        let ragContext = "";
        try {
            await ensureRagCacheLoaded();

            // --- SMART SEARCH LOGIC ---
            if (global.ragCache?.text) {
                const queryWords = message.toLowerCase().split(/\s+/).filter(w => w.length > 1);
                const chunks = global.ragCache.text.split(/\[SOURCE: /);

                let bestSnippets = [];
                for (const chunk of chunks) {
                    if (!chunk.trim()) continue;

                    let score = 0;
                    queryWords.forEach(word => {
                        const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                        const regex = new RegExp(escaped, 'gi');
                        const count = (chunk.match(regex) || []).length;
                        score += count;
                    });

                    if (score > 0) {
                        bestSnippets.push({ text: chunk.substring(0, 2000), score });
                    }
                }

                bestSnippets.sort((a, b) => b.score - a.score);
                const topSnippets = bestSnippets.slice(0, 5).map(s => s.text);

                if (topSnippets.length > 0) {
                    console.log(`✅ RAG SUCCESS: Found matches in ${topSnippets.length} doc sections.`);
                    ragContext = topSnippets.join("\n---\n");
                } else {
                    console.log(`ℹ️ RAG: No direct matches found for "${message}"`);
                }
            }
        } catch (ragError) { console.error('🔴 RAG Fatal Error:', ragError); }

        // --- LIVE WEBSITE CATALOG & PRICING ---
        const websiteContext = await getLiveWebsiteCatalogContext();

        // --- AI Response (OpenAI / Azure OpenAI primary, Vertex AI legacy fallback) ---
        try {
            const aiService = require('../services/aiService');
            if (aiService.isAIConfigured()) {
                text = await aiService.generateChatResponse({ message, history, ragContext, websiteContext });
            } else {
                const { generativeModel } = require('../config/vertex.js');
                const chat = generativeModel.startChat({
                    history: history.map(msg => ({
                        role: msg.role === 'user' ? 'user' : 'model',
                        parts: [{ text: msg.content }]
                    }))
                });

                const systemInstructions = `You are a marketplace for selling books of efv website
Answer professionally, clearly, and concisely.
Reply in the same language as the user input. If Hindi, reply in Hindi. If English, reply in English.`;

                const finalPrompt = ragContext
                    ? `${systemInstructions}\n\nUsing the following context from our knowledge base: ${ragContext}\n\nUser Question: ${message}`
                    : `${systemInstructions}\n\nUser Question: ${message}`;

                const result = await chat.sendMessage(finalPrompt);
                const response = result.response;
                text = response.candidates[0].content.parts[0].text;
            }
        } catch (aiError) {
            console.warn('⚠️ AI Provider Error (falling back to Demo Mode):', aiError.message);
        }

        // --- Demo Fallback if Vertex AI failed or was skipped ---
        if (!text) {
            isDemoResponse = true;

            // Dictionary of keywords to detect Hindi
            const hindiKeywords = ['kya', 'kaise', 'hai', 'btao', 'kru', 'karu', 'sakin', 'sakte', 'book', 'kitab', 'pustak', 'hindi', 'me', 'samjhaye', 'samjhao'];
            const isHindi = hindiKeywords.some(kw => message.toLowerCase().includes(kw));

            // Knowledge Base for Demo Mode
            const knowledgeBase = {
                // Pages
                home: {
                    keywords: ['home', 'index', 'main', 'shuruat', 'start'],
                    en: "The Home page represents the beginning of your alignment journey. It features the 'Measure Your Alignment' tool and introduces the core philosophy of EFV™.",
                    hi: "Home page aapki alignment yatra ki shuruat hai. Yahan 'Measure Your Alignment' tool hai aur EFV™ ka mukhya darsan (philosophy) bataya gaya hai."
                },
                about: {
                    keywords: ['about', 'who', 'uwo', 'founder', 'author', 'writer', 'gurumukh', 'sir', 'creator', 'koun', 'baare', 'lekhak'],
                    en: "EFV™ was created and written by **Gurumukh P. Ahuja**. He is the founder of UWO™ and the visionary behind the Alignment Intelligence System, designed to elevate human Energy, Frequency, and Vibration.",
                    hi: "EFV™ के लेखक और संस्थापक **Mr. Gurumukh P. Ahuja** हैं। उन्होंने UWO™ के माध्यम से इस सिस्टम को बनाया है ताकि मनुष्य अपनी Energy, Frequency, और Vibration को बढ़ा सकें।"
                },
                gallery: {
                    keywords: ['gallery', 'photo', 'image', 'picture', 'tasveer', 'photo'],
                    en: "The Gallery showcases visual representations of alignment and flow state. It is a curated collection designed to inspire visual harmony.",
                    hi: "Gallery mein alignment aur flow state ki visual tasveerein hain. Ye ek khaas collection hai jo aapko visual harmony ka anubhav karata hai."
                },
                marketplace: {
                    keywords: ['market', 'shop', 'store', 'buy', 'purchase', 'kharid', 'dukan'],
                    en: "The Marketplace is where you can purchase EFV™ resources. We offer Audiobooks, E-books, and physical formats of our canon Volumes.",
                    hi: "Marketplace wo jagah hai jahan aap EFV™ sansadhan kharid sakte hain. Hum Audiobooks, E-books, aur physical books (Volumes) offer karte hain."
                },
                feedback: {
                    keywords: ['feed', 'review', 'rating', 'sujhav', 'ray'],
                    en: "The Feedback section allows you to share your experience with EFV™. Your insights help us refine the Alignment Intelligence System.",
                    hi: "Feedback section mein aap EFV™ ke sath apna anubhav share kar sakte hain. Aapke sujhav hamein behtar banne mein madad karte hain."
                },
                contact: {
                    keywords: ['contact', 'email', 'support', 'help', 'sampark', 'madad'],
                    en: "The Contact page provides ways to reach the EFV™ team for support, inquiries, or guidance.",
                    hi: "Contact page par aap EFV™ team se sampark kar sakte hain, chahe wo support ke liye ho ya kisi sawal ke liye."
                },
                // Books (Volumes 1-9)
                vol1: {
                    keywords: ['vol 1', 'volume 1', 'origin', 'one', 'pehla', 'ek'],
                    en: "EFV™ Volume 1: 'ORIGIN CODE'. A journey into the starting point of everything — where consciousness, energy, and existence begin. Lays the foundation for understanding how reality is formed.",
                    hi: "EFV™ Volume 1: 'ORIGIN CODE'. Ye yatra hai sabhi cheezon ke shuruati bindu ki — jahan chetna, energy, aur astitva shuru hote hain."
                },
                vol2: {
                    keywords: ['vol 2', 'volume 2', 'mindos', 'two', 'dusra', 'do'],
                    en: "EFV™ Volume 2: 'MINDOS™'. An exploration of how thoughts and emotions shape our inner world. It breaks down the architecture of the human mind.",
                    hi: "EFV™ Volume 2: 'MINDOS™'. Ismein bataya gaya hai ki kaise hamare vichar aur bhavnayein hamari andaruni duniya ko roop dete hain."
                },
                vol3: {
                    keywords: ['vol 3', 'volume 3', 'universal', 'activation', 'teen'],
                    en: "EFV™ Volume 3: 'UNIVERSAL ACTIVATION'. A guide to awakening the untapped potential within you and activating deeper frequencies.",
                    hi: "EFV™ Volume 3: 'UNIVERSAL ACTIVATION'. Ye aapke andar ki ansuljhi sambhavnaon ko jagane aur gehri frequencies ko activate karne ka guide hai."
                },
                vol4: {
                    keywords: ['vol 4', 'volume 4', 'resonance', 'bridge', 'char'],
                    en: "EFV™ Volume 4: 'RESONANCE BRIDGE'. Bridges the gap between human awareness and universal intelligence through alignment and flow.",
                    hi: "EFV™ Volume 4: 'RESONANCE BRIDGE'. Ye manviye jagrukta aur brahmandiya buddhimatta ke beech ke antar ko alignment ke zariye bharta hai."
                },
                vol5: {
                    keywords: ['vol 5', 'volume 5', 'human os', 'paanch'],
                    en: "EFV™ Volume 5: 'HUMAN OS™'. A fresh look at the human operating system and its connection with the next era of AI.",
                    hi: "EFV™ Volume 5: 'HUMAN OS™'. Manviye operating system aur AI ke agle yug ke beech ke sambandh ka ek naya nazariya."
                },
                vol6: {
                    keywords: ['vol 6', 'volume 6', 'emotionos', 'chhe'],
                    en: "EFV™ Volume 6: 'EMOTIONOS™'. Explains emotional intelligence as a powerful stabilizing force for harmony.",
                    hi: "EFV™ Volume 6: 'EMOTIONOS™'. Ismein emotional intelligence ko ek shaktishali stabilizing force ke roop mein samjhaya gaya hai."
                },
                vol7: {
                    keywords: ['vol 7', 'volume 7', 'memoryos', 'saat'],
                    en: "EFV™ Volume 7: 'MEMORYOS™'. Explores memory as the thread that holds identity together across time.",
                    hi: "EFV™ Volume 7: 'MEMORYOS™'. Samay ke sath hamari pehchan ko banaye rakhne wale 'memory' ke dhage ki khoj."
                },
                vol8: {
                    keywords: ['vol 8', 'volume 8', 'agentos', 'aath'],
                    en: "EFV™ Volume 8: 'AGENTOS™'. Unpacks the rise of autonomous intelligence and intelligent agents.",
                    hi: "EFV™ Volume 8: 'AGENTOS™'. Ismein autonomous intelligence aur intelligent agents ke uday ko vistar se samjhaya gaya hai."
                },
                vol9: {
                    keywords: ['vol 9', 'volume 9', 'governanceos', 'nau'],
                    en: "EFV™ Volume 9: 'GOVERNANCEOS™'. Focuses on ethics, alignment, and responsibility in an AI-powered civilization.",
                    hi: "EFV™ Volume 9: 'GOVERNANCEOS™'. AI-powered sabhyata mein naitikta, alignment aur zimmedari par kendrit."
                },
                // Generic fallbacks
                greeting: {
                    keywords: ['hello', 'hi', 'hey', 'namaste', 'pranam'],
                    en: "Greetings. I am EFV™ Intelligence. How may I assist you with your alignment today?",
                    hi: "Namaste. Main EFV™ Intelligence hoon. Aaj main aapki alignment mein kaise madad kar sakta hoon?"
                },
                efv: {
                    keywords: ['efv', 'what is', 'kya hai'],
                    en: "EFV™ stands for Energy, Frequency, and Vibration. It is a system designed to measure and elevate your inner alignment.",
                    hi: "EFV™ ka matlab hai Energy, Frequency, aur Vibration. Ye ek system hai jo aapki atma ki alignment ko napne aur badhane ke liye banaya gaya hai."
                }
            };

            // Find matching response
            const lowerMsg = message.toLowerCase();
            let responseKey = null;

            // Check specific volumes/books first
            for (let i = 1; i <= 9; i++) {
                if (lowerMsg.includes(`vol ${i}`) || lowerMsg.includes(`volume ${i}`) || lowerMsg.includes(`pustak ${i}`) || lowerMsg.includes(`kitab ${i}`)) {
                    if (knowledgeBase[`vol${i}`]) {
                        responseKey = `vol${i}`;
                    } else {
                        // Fallback for Vol 3-9
                        text = isHindi
                            ? `EFV™ Volume ${i} जल्द ही उपलब्ध होगा। कृपया Marketplace चेक करें। इसके लेखक **Mr. Gurumukh P. Ahuja** हैं।`
                            : `EFV™ Volume ${i} is coming soon. Please check the Marketplace for updates. It is written by **Mr. Gurumukh P. Ahuja**.`;
                        responseKey = 'found'; // Mark as found to skip loop
                    }
                    break;
                }
            }

            // Keyword for author specifically
            if (!responseKey && (lowerMsg.includes('writer') || lowerMsg.includes('author') || lowerMsg.includes('gurumukh') || lowerMsg.includes('sir') || lowerMsg.includes('lekhak'))) {
                responseKey = 'about';
            }

            if (!responseKey || responseKey !== 'found') {
                // Search KB for other keywords
                for (const [key, data] of Object.entries(knowledgeBase)) {
                    if (data.keywords.some(k => lowerMsg.includes(k))) {
                        responseKey = key;
                        break;
                    }
                }
            }

            if (responseKey && responseKey !== 'found') {
                text = isHindi ? knowledgeBase[responseKey].hi : knowledgeBase[responseKey].en;
            } else if (!text) {
                // Default fallback
                text = isHindi
                    ? "Main EFV™ Intelligence hoon (Demo Mode). Main abhi seekh raha hoon. Kripya 'Home', 'Gallery', 'Volume 1' ya 'Alignment' ke baare mein puchein."
                    : "I am EFV™ Intelligence (Demo Mode). I am currently calibrating. Please ask about 'Home', 'Gallery', 'Volume 1', or 'Alignment'.";
            }
        }
    } catch (error) {
        console.error('Chat API Error:', error);
        return res.status(500).json({ error: 'Failed to process message', details: error.message });
    }


        if (email && text) {
        try {
            let conv = await ChatConversation.findOne({ email });
            if (!conv) {
                conv = new ChatConversation({ email, messages: [] });
            }
            conv.messages.push({ role: 'user', content: message, timestamp: new Date() });
            conv.messages.push({ role: 'ai', content: text, timestamp: new Date() });
            await conv.save();
        } catch (convErr) {
            console.error('❌ Error saving conversation:', convErr.message);
        }
    }

    res.json({
        response: text,
        isDemo: isDemoResponse,
        timestamp: new Date().toISOString()
    });
});

async function extractDocumentText(fileName, buffer) {
    if (!global.pdfContentCache) global.pdfContentCache = {};
    if (fileName.toLowerCase().endsWith('.pdf')) {
        if (global.pdfContentCache[fileName]) return global.pdfContentCache[fileName];
        const pdfParse = require('pdf-parse');
        const data = await pdfParse(buffer);
        const extracted = data?.text || '';
        if (extracted) global.pdfContentCache[fileName] = extracted;
        return extracted;
    }
    if (/\.(txt|md|csv|json)$/i.test(fileName)) {
        return buffer.toString('utf8');
    }
    return '';
}

async function ensureRagCacheLoaded() {
    if (!global.ragCache) global.ragCache = { text: "", lastSync: 0 };
    if (!global.pdfContentCache) global.pdfContentCache = {};

    const now = Date.now();
    if (global.ragCache.text && (now - global.ragCache.lastSync <= 600000)) {
        return;
    }

    const fs = require('fs');
    const path = require('path');
    const azureStorage = require('../services/azureStorageService');
    const ragDir = path.join(__dirname, '..', 'uploads', 'rag');
    let combinedText = "";
    let fileCount = 0;

    // 1. Local directory docs
    if (fs.existsSync(ragDir)) {
        for (const fileName of fs.readdirSync(ragDir)) {
            try {
                const filePath = path.join(ragDir, fileName);
                if (!fs.statSync(filePath).isFile()) continue;
                const extracted = await extractDocumentText(fileName, fs.readFileSync(filePath));
                if (extracted) {
                    combinedText += `\n[SOURCE: ${fileName}]\n${extracted}\n`;
                    fileCount++;
                }
            } catch (e) {
                console.error(`❌ Error reading ${fileName}:`, e.message);
            }
        }
    }

    // 2. Azure Blob Storage 'rag' container sync (primary cloud source)
    if (azureStorage.isConfigured()) {
        try {
            const containerClient = azureStorage.getContainerClient('rag');
            await containerClient.createIfNotExists();
            for await (const blob of containerClient.listBlobsFlat()) {
                const localPath = path.join(ragDir, blob.name);
                if (!fs.existsSync(localPath)) {
                    console.log(`🌩️ Syncing doc from Azure RAG: ${blob.name}`);
                    const buffer = await containerClient.getBlobClient(blob.name).downloadToBuffer();
                    if (!fs.existsSync(ragDir)) fs.mkdirSync(ragDir, { recursive: true });
                    fs.writeFileSync(localPath, buffer);
                    const extracted = await extractDocumentText(blob.name, buffer);
                    if (extracted) {
                        combinedText += `\n[SOURCE: ${blob.name}]\n${extracted}\n`;
                        fileCount++;
                    }
                }
            }
        } catch (azureErr) {
            console.warn('⚠️ Azure RAG Sync failed:', azureErr.message);
        }
    }

    if (combinedText) {
        global.ragCache = { text: combinedText, lastSync: now };
        console.log(`🧠 RAG REFRESHED: Loaded ${fileCount} files (${Math.round(combinedText.length / 1024)} KB)`);
    }
}

// Helper: Build live website catalog, pricing, offers & external platforms context (cached 60s)
async function getLiveWebsiteCatalogContext() {
    if (!global.websiteCatalogCache) global.websiteCatalogCache = { text: '', lastSync: 0 };
    const now = Date.now();
    if (global.websiteCatalogCache.text && (now - global.websiteCatalogCache.lastSync <= 60000)) {
        return global.websiteCatalogCache.text;
    }

    try {
        const [products, platforms, offers, coupons] = await Promise.all([
            Product.find().lean(),
            ExternalPlatform.find({ isActive: true }).sort({ order: 1 }).lean().catch(() => []),
            Offer.find({ isActive: true }).lean().catch(() => []),
            Coupon.find({ isActive: true, isPartnerCoupon: { $ne: true } }).lean().catch(() => [])
        ]);

        // Dynamically detect which Volumes are currently published from live Products
        const publishedVolumesSet = new Set();
        for (const p of products) {
            const match = `${p.title || ''} ${p.volume || ''}`.match(/volume\s*(\d+)/i);
            if (match) publishedVolumesSet.add(Number(match[1]));
        }
        const publishedVolumes = [...publishedVolumesSet].sort((a, b) => a - b);

        const lines = [
            'WEBSITE OVERVIEW:',
            '- Official Website: https://www.efvframework.com',
            '- Author & Founder: Mr. Gurumukh P. Ahuja (Founder of UWO™)',
            `- PUBLISHED VOLUMES COUNT: ${publishedVolumes.length} volume(s) currently published (${publishedVolumes.map(v => `Volume ${v}`).join(', ') || 'None'}). Any other volumes in the 9-volume EFV™ Canon series are NOT published yet (coming soon).`,
            '- Website Pages: Home (Measure Your Alignment), About, Gallery, Marketplace (/pages/marketplace.html), Offers (/pages/offers.html), Blogs, Feedback, Contact (/pages/contact.html), User Dashboard -> My Library (for purchased E-Books & Audiobooks).',
            '- Payment & Delivery: Razorpay & Cashfree supported. Physical books (Hardcover/Paperback) ship via NimbusPost (India) & Lulu (International). Digital E-Books & Audiobooks unlock immediately in User Dashboard -> My Library.',
            '',
            `LIVE PRODUCTS IN MARKETPLACE (${products.length} total listings):`
        ];

        for (const p of products) {
            const sellingPrice = (p.discountPrice != null && p.discountPrice < p.price) ? p.discountPrice : p.price;
            const priceLabel = (p.discountPrice != null && p.discountPrice < p.price)
                ? `₹${sellingPrice} (MRP ₹${p.price})`
                : `₹${sellingPrice}`;
            const isComingSoon = (p.availability || '').toLowerCase().replace(/\s+/g, '') === 'comingsoon';
            const stockLabel = isComingSoon
                ? 'Coming Soon'
                : ((typeof p.stock === 'number' && p.stock <= 0) ? 'Out of Stock' : 'In Stock');
            lines.push(`• ${p.title} | Format: ${p.type} | Language: ${p.language || 'English'} | Price: ${priceLabel} | Status: ${stockLabel}`);
        }

        if (platforms.length > 0) {
            lines.push('', `ALSO AVAILABLE ON OTHER PLATFORMS (${platforms.length} stores):`);
            for (const pl of platforms) {
                lines.push(`• ${pl.name}${pl.subtitle ? ` (${pl.subtitle})` : ''}: ${pl.url}`);
            }
        }

        if (offers.length > 0) {
            lines.push('', 'ACTIVE OFFERS:');
            for (const o of offers) {
                lines.push(`• ${o.title || o.name || 'Offer'}${o.code ? ` (Code: ${o.code})` : ''}${o.description ? ` — ${o.description}` : ''}`);
            }
        }

        const activeCoupons = coupons.filter(c => !c.expiryDate || new Date(c.expiryDate) > new Date());
        if (activeCoupons.length > 0) {
            lines.push('', 'ACTIVE COUPONS:');
            for (const c of activeCoupons) {
                const disc = c.type === 'Percentage' ? `${c.value}% OFF` : `₹${c.value} OFF`;
                lines.push(`• Code: ${c.code} (${disc}${c.minOrder ? `, Min Order ₹${c.minOrder}` : ''})`);
            }
        }

        const contextText = lines.join('\n');
        global.websiteCatalogCache = { text: contextText, lastSync: now };
        return contextText;
    } catch (err) {
        console.warn('⚠️ Failed to build live website catalog context:', err.message);
        return global.websiteCatalogCache?.text || '';
    }
}

// Helper function to pre-load RAG content on startup (Local + Azure Blob)
async function preloadRAG() {
    try {
        console.log('🔄 Pre-loading RAG knowledge base (Local + Azure Blob)...');
        await ensureRagCacheLoaded();
    } catch (err) {
        console.warn('⚠️ RAG Pre-load warning:', err.message);
    }
}

// Start pre-loading in background
preloadRAG();

module.exports = router;

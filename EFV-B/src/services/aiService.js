const axios = require('axios');

const EFV_SYSTEM_PROMPT = `You are "EFV Intelligence" — the official AI assistant of the EFV™ (Energy Frequency Vibration) platform.

CORE KNOWLEDGE BASE RULE:
- You will be provided with "LIVE WEBSITE CATALOG & PRICING" (real-time books, formats, languages, prices, stock, offers, and external platforms from our database) AND "KNOWLEDGE BASE CONTEXT" (snippets from official EFV™ documents in Azure Blob Storage).
- ALWAYS use the LIVE WEBSITE CATALOG & PRICING whenever the user asks about how many books exist, book titles, formats (Hardcover, Paperback, E-Book, Audiobook), languages (Hindi/English), exact pricing in ₹, stock, discounts/offers, or where to buy (Marketplace or external platforms like Amazon, Flipkart, etc.).
- ALWAYS analyze KNOWLEDGE BASE CONTEXT snippets for deeper questions about EFV™ philosophy, UWO™, or document contents. Mention specific sources when available.
- Never invent prices or books that are not in the LIVE WEBSITE CATALOG & PRICING.
- STRICT PUBLICATION STATUS RULE: For how many books/volumes are currently published or live, ALWAYS rely ONLY on the "PUBLISHED VOLUMES COUNT" and "LIVE PRODUCTS IN MARKETPLACE" inside LIVE WEBSITE CATALOG & PRICING. Even if a PDF in KNOWLEDGE BASE CONTEXT describes future volumes (like Volumes 3–9), NEVER claim they are published unless they appear in LIVE PRODUCTS IN MARKETPLACE. State clearly which volumes are currently published and that remaining volumes are coming soon.

FORMATTING RULES:
1. USE **bold** text for important terms.
2. USE bullet points (•) for lists, each on a new line.
3. Keep responses organized, clear, and concise.
4. STRICT LANGUAGE MATCHING RULE: ALWAYS reply in the exact language and script of the CURRENT "User Question" ONLY (do NOT stick to the language of previous chat history if the user switches languages).
   - English question -> Reply ONLY in English.
   - Hinglish question (Hindi written in English/Latin letters, e.g. "kya price hai") -> Reply in Hinglish (Latin letters), NOT Devanagari Hindi.
   - Devanagari Hindi question (e.g. "कीमत क्या है") -> Reply in Devanagari Hindi.
   - Any other language (French, Spanish, Marathi, Gujarati, etc.) -> Reply in that exact language.

EFV Overview:
EFV™ stands for Energy, Frequency, and Vibration. It is an Alignment Intelligence System created by **Mr. Gurumukh P. Ahuja** (Founder of UWO™). Direct users to the Marketplace for EFV™ Books (Volumes 1-9).`;

/**
 * Check if OpenAI or Azure OpenAI is configured.
 */
function isAIConfigured() {
    return Boolean(
        process.env.OPENAI_API_KEY ||
        (process.env.AZURE_OPENAI_API_KEY && process.env.AZURE_OPENAI_ENDPOINT && process.env.AZURE_OPENAI_DEPLOYMENT)
    );
}

/**
 * Build OpenAI-compatible messages array from system prompt, RAG context, history, and current message.
 */
function buildMessages({ message, history = [], ragContext = '', websiteContext = '' }) {
    const messages = [{ role: 'system', content: EFV_SYSTEM_PROMPT }];

    if (Array.isArray(history)) {
        for (const msg of history.slice(-10)) {
            if (!msg || !msg.content) continue;
            messages.push({
                role: msg.role === 'user' ? 'user' : 'assistant',
                content: String(msg.content)
            });
        }
    }

    const sections = [];
    if (websiteContext) sections.push(`LIVE WEBSITE CATALOG & PRICING:\n${websiteContext}`);
    if (ragContext) sections.push(`KNOWLEDGE BASE CONTEXT:\n${ragContext}`);
    sections.push(`User Question: ${message}\n\n[Instruction: Reply strictly in the exact same language and script as this User Question above.]`);

    messages.push({ role: 'user', content: sections.join('\n\n') });
    return messages;
}

/**
 * Generate a chat response via Azure OpenAI (if configured) or OpenAI API.
 */
async function generateChatResponse({ message, history = [], ragContext = '', websiteContext = '' }) {
    const messages = buildMessages({ message, history, ragContext, websiteContext });

    // 1. Azure OpenAI (if endpoint + key + deployment are provided)
    if (process.env.AZURE_OPENAI_API_KEY && process.env.AZURE_OPENAI_ENDPOINT && process.env.AZURE_OPENAI_DEPLOYMENT) {
        const endpoint = process.env.AZURE_OPENAI_ENDPOINT.replace(/\/+$/, '');
        const deployment = process.env.AZURE_OPENAI_DEPLOYMENT;
        const apiVersion = process.env.AZURE_OPENAI_API_VERSION || '2024-08-01-preview';
        const url = `${endpoint}/openai/deployments/${deployment}/chat/completions?api-version=${apiVersion}`;

        const response = await axios.post(
            url,
            {
                messages,
                temperature: 0.4,
                max_tokens: 1500
            },
            {
                headers: {
                    'api-key': process.env.AZURE_OPENAI_API_KEY,
                    'Content-Type': 'application/json'
                },
                timeout: 25000
            }
        );

        const content = response.data?.choices?.[0]?.message?.content;
        if (!content) throw new Error('Empty response from Azure OpenAI');
        return content.trim();
    }

    // 2. Standard OpenAI API
    if (process.env.OPENAI_API_KEY) {
        const baseUrl = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
        const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';

        const response = await axios.post(
            `${baseUrl}/chat/completions`,
            {
                model,
                messages,
                temperature: 0.4,
                max_tokens: 1500
            },
            {
                headers: {
                    Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
                    'Content-Type': 'application/json'
                },
                timeout: 25000
            }
        );

        const content = response.data?.choices?.[0]?.message?.content;
        if (!content) throw new Error('Empty response from OpenAI');
        return content.trim();
    }

    throw new Error('No OpenAI or Azure OpenAI API key configured');
}

module.exports = {
    isAIConfigured,
    generateChatResponse
};

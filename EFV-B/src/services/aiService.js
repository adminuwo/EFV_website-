const axios = require('axios');

const EFV_SYSTEM_PROMPT = `You are "EFV Intelligence" — the official AI assistant of the EFV™ (Energy Frequency Vibration) platform.

CORE KNOWLEDGE BASE RULE:
- You will be provided with "KNOWLEDGE BASE CONTEXT" which contains snippets from official EFV™ documents (PDFs/Text) stored in Azure Blob Storage.
- ALWAYS ANALYZE THESE SNIPPETS FIRST. If the answer is in the context, use it accurately.
- Mention specific details like "According to Volume 1..." or the source document if identified in the text.
- If the knowledge base does not contain the answer, answer helpfully using EFV™ overview knowledge while maintaining the EFV™ tone.

FORMATTING RULES:
1. USE **bold** text for important terms.
2. USE bullet points (•) for lists, each on a new line.
3. Keep responses organized, clear, and concise.
4. Language rule: Reply in the same language as the user input. If the user asks in Hindi or Hinglish, respond in Hindi/Hinglish; if English, respond in English.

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
function buildMessages({ message, history = [], ragContext = '' }) {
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

    const userContent = ragContext
        ? `KNOWLEDGE BASE CONTEXT:\n${ragContext}\n\nUser Question: ${message}`
        : message;

    messages.push({ role: 'user', content: userContent });
    return messages;
}

/**
 * Generate a chat response via Azure OpenAI (if configured) or OpenAI API.
 */
async function generateChatResponse({ message, history = [], ragContext = '' }) {
    const messages = buildMessages({ message, history, ragContext });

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

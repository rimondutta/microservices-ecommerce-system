import mongoose from 'mongoose';

export interface IAiProviderConfig {
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  headers?: string;
  temperature?: number;
  maxTokens?: number;
}

export interface IChatbotConfig {
  botName?: string;
  welcomeMessage?: string;
  placeholder?: string;
  quickPrompts?: string[];
  supportPhone?: string;
  deliveryInsideDhaka?: number;
  deliveryOutsideDhaka?: number;
  deliveryTime?: string;
  returnPolicy?: string;
  primaryColor?: string;
  position?: 'bottom-right' | 'bottom-left';
  badgeText?: string;
}

export interface IOrderAgentConfig {
  buttonText?: string;
  agentName?: string;
  agentTone?: 'professional' | 'friendly' | 'concise';
  promptExtra?: string;
  deliveryNote?: string;
  autoCreateOrder?: boolean;
}

export interface IAiSettings {
  key: string;
  isChatbotEnabled: boolean;
  isOrderAgentEnabled: boolean;
  isSuggestionsEnabled: boolean;
  globalTemperature?: number;
  strictLanguage?: boolean;
  activeProvider: 'gemini' | 'openrouter' | 'custom';
  fallbackProvider: 'gemini' | 'openrouter' | 'custom' | 'none';
  gemini: {
    apiKey?: string;
    model: string;
  };
  openrouter: {
    apiKey?: string;
    model: string;
  };
  custom: {
    apiKey?: string;
    model: string;
    baseUrl?: string;
    headers?: string;
    temperature?: number;
    maxTokens?: number;
  };
  storeName: string;
  systemPromptExtra: string;
  chatbot?: IChatbotConfig;
  orderAgent?: IOrderAgentConfig;
}

const AiSettingsSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, default: 'global' },
    isChatbotEnabled: { type: Boolean, default: true },
    isOrderAgentEnabled: { type: Boolean, default: false },
    isSuggestionsEnabled: { type: Boolean, default: false },
    activeProvider: {
      type: String,
      enum: ['gemini', 'openrouter', 'custom'],
      default: 'gemini',
    },
    fallbackProvider: {
      type: String,
      enum: ['gemini', 'openrouter', 'custom', 'none'],
      default: 'none',
    },
    gemini: {
      apiKey: { type: String, default: '' },
      model: { type: String, default: 'gemini-3-flash-preview' },
    },
    openrouter: {
      apiKey: { type: String, default: '' },
      model: { type: String, default: 'openrouter/free' },
    },
    custom: {
      apiKey: { type: String, default: '' },
      model: { type: String, default: 'gpt-4o-mini' },
      baseUrl: { type: String, default: '' },
      headers: { type: String, default: '' },
      temperature: { type: Number, default: 0.3 },
      maxTokens: { type: Number, default: 800 },
    },
    storeName: { type: String, default: 'Toy Hourse' },
    systemPromptExtra: { type: String, default: '' },
    globalTemperature: { type: Number, default: 0.15 },
    strictLanguage: { type: Boolean, default: true },
    orderAgent: {
      buttonText: { type: String, default: 'Order with AI' },
      agentName: { type: String, default: 'Toy Hourse AI Assistant' },
      agentTone: { type: String, enum: ['professional', 'friendly', 'concise'], default: 'professional' },
      promptExtra: { type: String, default: '' },
      deliveryNote: { type: String, default: 'Inside Dhaka ৳70, Outside Dhaka ৳130. Cash on Delivery (COD). 2-4 business days.' },
      autoCreateOrder: { type: Boolean, default: true },
    },
    chatbot: {
      botName: { type: String, default: 'Toy Hourse AI' },
      welcomeMessage: {
        type: String,
        default: 'Hello! Welcome to Toy Hourse. Ask me anything to find the best toys for your child or for any store information.'
      },
      placeholder: { type: String, default: 'Search toys or type a question...' },
      quickPrompts: {
        type: [String],
        default: [
          '🚗 Popular toys',
          '🧸 Toys for 1-3 years old?',
          '🚚 Delivery charges & time?',
          '💳 Cash on Delivery available?'
        ]
      },
      supportPhone: { type: String, default: '' },
      deliveryInsideDhaka: { type: Number, default: 70 },
      deliveryOutsideDhaka: { type: Number, default: 130 },
      deliveryTime: { type: String, default: 'Inside Dhaka 24-48 hours, Outside Dhaka 2-3 days' },
      returnPolicy: { type: String, default: '7-day easy return and replacement policy' },
      primaryColor: { type: String, default: '#7C3AED' },
      position: { type: String, enum: ['bottom-right', 'bottom-left'], default: 'bottom-right' },
      badgeText: { type: String, default: 'Chat with AI 🤖' },
    },
  },
  { timestamps: true }
);

export default mongoose.models.AiSettings || mongoose.model('AiSettings', AiSettingsSchema);


"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import {
  Sparkles,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Key,
  ShieldCheck,
  Server,
  Bot,
  MessageSquare,
  Palette,
  Plus,
  Trash2,
  Phone,
  Truck,
  RotateCcw,
  Eye,
  EyeOff,
  SlidersHorizontal,
  ShoppingBag,
} from "lucide-react";

export interface ChatbotConfigForm {
  botName: string;
  welcomeMessage: string;
  placeholder: string;
  quickPrompts: string[];
  supportPhone: string;
  deliveryInsideDhaka: number;
  deliveryOutsideDhaka: number;
  deliveryTime: string;
  returnPolicy: string;
  primaryColor: string;
  position: "bottom-right" | "bottom-left";
  badgeText: string;
}

export interface OrderAgentConfigForm {
  buttonText: string;
  agentName: string;
  agentTone: "professional" | "friendly" | "concise";
  promptExtra: string;
  deliveryNote: string;
  autoCreateOrder: boolean;
}

interface AiSettingsForm {
  isChatbotEnabled: boolean;
  isOrderAgentEnabled: boolean;
  isSuggestionsEnabled: boolean;
  globalTemperature: number;
  strictLanguage: boolean;
  activeProvider: "gemini" | "openrouter" | "custom";
  fallbackProvider: "gemini" | "openrouter" | "custom" | "none";
  gemini: {
    apiKey: string;
    model: string;
    isConfigured?: boolean;
    hasEnvFallback?: boolean;
  };
  openrouter: {
    apiKey: string;
    model: string;
    isConfigured?: boolean;
    hasEnvFallback?: boolean;
  };
  custom: {
    apiKey: string;
    model: string;
    baseUrl: string;
    headers: string;
    temperature: number;
    maxTokens: number;
    isConfigured?: boolean;
  };
  storeName: string;
  systemPromptExtra: string;
  orderAgent: OrderAgentConfigForm;
  chatbot: ChatbotConfigForm;
}

export default function AiSettingsPage() {
  const [config, setConfig] = useState<AiSettingsForm>({
    isChatbotEnabled: true,
    isOrderAgentEnabled: false,
    isSuggestionsEnabled: false,
    globalTemperature: 0.15,
    strictLanguage: true,
    activeProvider: "gemini",
    fallbackProvider: "none",
    gemini: {
      apiKey: "",
      model: "gemini-3-flash-preview",
    },
    openrouter: {
      apiKey: "",
      model: "openrouter/free",
    },
    custom: {
      apiKey: "",
      model: "gpt-4o-mini",
      baseUrl: "",
      headers: "",
      temperature: 0.3,
      maxTokens: 800,
    },
    storeName: "Toy Hourse",
    systemPromptExtra: "",
    orderAgent: {
      buttonText: "Order with AI",
      agentName: "Toy Hourse AI Assistant",
      agentTone: "professional",
      promptExtra: "",
      deliveryNote: "Inside Dhaka ৳70, Outside Dhaka ৳130. Cash on Delivery (COD). 2-4 business days.",
      autoCreateOrder: true,
    },
    chatbot: {
      botName: "Toy Hourse AI",
      welcomeMessage:
        "Hello! Welcome to Toy Hourse. Ask me anything to find the best toys for your child or for any store information.",
      placeholder: "Search toys or type a question...",
      quickPrompts: [
        "🚗 Show popular toys",
        "🧸 Toys for 1-3 years old?",
        "🚚 Delivery charge & time?",
        "💳 Is Cash on Delivery available?",
      ],
      supportPhone: "",
      deliveryInsideDhaka: 70,
      deliveryOutsideDhaka: 130,
      deliveryTime: "Inside Dhaka 24-48 hours, Outside Dhaka 2-3 days",
      returnPolicy: "7-day easy return and replacement policy",
      primaryColor: "#7C3AED",
      position: "bottom-right",
      badgeText: "Chat with AI 🤖",
    },
  });

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [showGeminiKey, setShowGeminiKey] = useState(false);
  const [showOpenRouterKey, setShowOpenRouterKey] = useState(false);
  const [showCustomKey, setShowCustomKey] = useState(false);
  const [testResult, setTestResult] = useState<{ success: boolean; message: string } | null>(null);
  const [toast, setToast] = useState<{ type: "success" | "error"; message: string } | null>(null);
  const [newPromptInput, setNewPromptInput] = useState("");
  const [previewTab, setPreviewTab] = useState<"chatbot" | "orderAgent">("chatbot");

  useEffect(() => {
    fetch("/api/admin/ai-settings")
      .then((r) => r.json())
      .then((data) => {
        if (data.settings) {
          setConfig((prev) => ({
            ...prev,
            ...data.settings,
            globalTemperature:
              typeof data.settings.globalTemperature === "number"
                ? data.settings.globalTemperature
                : prev.globalTemperature,
            strictLanguage:
              typeof data.settings.strictLanguage === "boolean"
                ? data.settings.strictLanguage
                : prev.strictLanguage,
            orderAgent: {
              ...prev.orderAgent,
              ...(data.settings.orderAgent || {}),
            },
            chatbot: {
              ...prev.chatbot,
              ...(data.settings.chatbot || {}),
              quickPrompts:
                Array.isArray(data.settings.chatbot?.quickPrompts) &&
                data.settings.chatbot.quickPrompts.length > 0
                  ? data.settings.chatbot.quickPrompts
                  : prev.chatbot.quickPrompts,
            },
          }));
        }
      })
      .catch((err) => console.error("Failed to load AI settings:", err))
      .finally(() => setLoading(false));
  }, []);

  const showToast = (message: string, type: "success" | "error" = "success") => {
    setToast({ type, message });
    setTimeout(() => setToast(null), 4000);
  };

  const handleAddPrompt = () => {
    const trimmed = newPromptInput.trim();
    if (!trimmed) return;
    if (config.chatbot.quickPrompts.includes(trimmed)) {
      showToast("This question is already in the list", "error");
      return;
    }
    setConfig((prev) => ({
      ...prev,
      chatbot: {
        ...prev.chatbot,
        quickPrompts: [...prev.chatbot.quickPrompts, trimmed],
      },
    }));
    setNewPromptInput("");
  };

  const handleRemovePrompt = (indexToRemove: number) => {
    setConfig((prev) => ({
      ...prev,
      chatbot: {
        ...prev.chatbot,
        quickPrompts: prev.chatbot.quickPrompts.filter((_, idx) => idx !== indexToRemove),
      },
    }));
  };

  const COLOR_PRESETS = [
    { label: "Purple", hex: "#7C3AED" },
    { label: "Emerald", hex: "#043224" },
    { label: "Royal Blue", hex: "#2563EB" },
    { label: "Rose", hex: "#E11D48" },
    { label: "Slate Dark", hex: "#0F172A" },
  ];

  const handleSave = async () => {
    const activeKey =
      config.activeProvider === "gemini"
        ? config.gemini.apiKey
        : config.activeProvider === "openrouter"
        ? config.openrouter.apiKey
        : config.custom.apiKey;

    if (activeKey && activeKey.includes("@")) {
      showToast("Cannot save: The API key looks like a browser-saved password or email. Please enter your real API key.", "error");
      return;
    }

    setSaving(true);
    setToast(null);
    try {
      const res = await fetch("/api/admin/ai-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(config),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save settings");
      if (data.settings) {
        setConfig((prev) => ({
          ...prev,
          ...data.settings,
          gemini: {
            ...prev.gemini,
            ...(data.settings.gemini || {}),
            apiKey: data.settings.gemini?.apiKey || prev.gemini.apiKey || "",
          },
          openrouter: {
            ...prev.openrouter,
            ...(data.settings.openrouter || {}),
            apiKey: data.settings.openrouter?.apiKey || prev.openrouter.apiKey || "",
          },
          custom: {
            ...prev.custom,
            ...(data.settings.custom || {}),
            apiKey: data.settings.custom?.apiKey || prev.custom.apiKey || "",
          },
        }));
      }
      showToast("AI settings saved successfully!");
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Error saving settings", "error");
    } finally {
      setSaving(false);
    }
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const provider = config.activeProvider;
      const providerData =
        provider === "gemini"
          ? { apiKey: config.gemini.apiKey, model: config.gemini.model }
          : provider === "openrouter"
          ? { apiKey: config.openrouter.apiKey, model: config.openrouter.model }
          : {
              apiKey: config.custom.apiKey,
              model: config.custom.model,
              baseUrl: config.custom.baseUrl,
              headers: config.custom.headers,
            };

      if (providerData.apiKey && providerData.apiKey.includes("@")) {
        setTestResult({
          success: false,
          message: "The entered API key looks like a browser-saved password or email. Please enter your real API key.",
        });
        setTesting(false);
        return;
      }

      const res = await fetch("/api/admin/ai-settings/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider,
          ...providerData,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        setTestResult({
          success: false,
          message: data.error || "Connection test failed.",
        });
      } else {
        setTestResult({
          success: true,
          message: `${data.message} Reply: "${data.reply}"`,
        });
      }
    } catch (err: unknown) {
      setTestResult({
        success: false,
        message: err instanceof Error ? err.message : "Error occurred during connection test.",
      });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="max-w-4xl space-y-6 pb-12">
      {/* Toast Notification */}
      {toast && (
        <div
          className={`fixed top-4 right-4 z-50 flex items-center gap-2 px-4 py-3 rounded-xl shadow-lg border text-sm font-semibold transition-all ${
            toast.type === "success"
              ? "bg-emerald-50 text-emerald-800 border-emerald-200"
              : "bg-red-50 text-red-800 border-red-200"
          }`}
        >
          {toast.type === "success" ? <CheckCircle2 size={18} /> : <AlertCircle size={18} />}
          <span>{toast.message}</span>
        </div>
      )}

      {/* Header & Tabs */}
      <div>
        <div className="flex items-center gap-2">
          <div className="p-2 rounded-xl bg-purple-100 text-purple-700">
            <Sparkles size={22} />
          </div>
          <div>
            <h1 className="text-xl font-bold text-gray-900">AI Settings & Configuration</h1>
            <p className="text-sm text-gray-500">
              Manage the store's "Order with AI" agent, live chatbot, and intelligent product recommendations
            </p>
          </div>
        </div>

        {/* Tab Navigation */}
        <div className="flex items-center gap-2 border-b border-gray-200 mt-6 pb-2 text-sm font-medium">
          <Link
            href="/admin/settings/shipping"
            className="px-3 py-1.5 text-gray-600 hover:text-gray-900 rounded-lg hover:bg-gray-100 transition-colors"
          >
            Delivery Rates
          </Link>
          <Link
            href="/admin/settings/pixel"
            className="px-3 py-1.5 text-gray-600 hover:text-gray-900 rounded-lg hover:bg-gray-100 transition-colors"
          >
            Pixel Settings
          </Link>
          <Link
            href="/admin/settings/couriers"
            className="px-3 py-1.5 text-gray-600 hover:text-gray-900 rounded-lg hover:bg-gray-100 transition-colors"
          >
            Courier APIs
          </Link>
          <span className="px-3 py-1.5 bg-purple-50 text-purple-700 font-bold rounded-lg border border-purple-200">
            AI Settings ✨
          </span>
        </div>
      </div>

      {loading ? (
        <div className="bg-white border border-gray-200 rounded-2xl p-12 flex items-center justify-center">
          <div className="w-8 h-8 border-3 border-purple-200 border-t-purple-600 rounded-full animate-spin" />
        </div>
      ) : (
        <div className="space-y-6">
          {/* Main Feature Toggles Card */}
          <div className="bg-white border border-gray-200 rounded-2xl p-6 shadow-xs space-y-4">
            <h2 className="text-base font-bold text-gray-900 flex items-center gap-2">
              <Server size={18} className="text-purple-600" />
              <span>Feature Switches</span>
            </h2>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
              <div className="flex items-center justify-between p-4 rounded-xl border border-gray-200 bg-gray-50/50 hover:bg-purple-50/30 transition-colors">
                <div>
                  <p className="font-bold text-sm text-gray-900 flex items-center gap-1.5">
                    <MessageSquare size={15} className="text-purple-600" />
                    Website Chatbot
                  </p>
                  <p className="text-xs text-gray-500 mt-0.5">
                    Enables floating AI live chatbot button at the bottom of the website
                  </p>
                </div>
                <label className="relative inline-flex items-center cursor-pointer shrink-0 ml-3">
                  <input
                    type="checkbox"
                    checked={config.isChatbotEnabled}
                    onChange={(e) =>
                      setConfig((p) => ({ ...p, isChatbotEnabled: e.target.checked }))
                    }
                    className="sr-only peer"
                  />
                  <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-purple-600"></div>
                </label>
              </div>

              <div className="flex items-center justify-between p-4 rounded-xl border border-gray-200 bg-gray-50/50 hover:bg-purple-50/30 transition-colors">
                <div>
                  <p className="font-bold text-sm text-gray-900 flex items-center gap-1.5">
                    <Bot size={15} className="text-purple-600" />
                    AI Order Agent
                  </p>
                  <p className="text-xs text-gray-500 mt-0.5">
                    Enables "Order with AI" button and drawer on product detail pages
                  </p>
                </div>
                <label className="relative inline-flex items-center cursor-pointer shrink-0 ml-3">
                  <input
                    type="checkbox"
                    checked={config.isOrderAgentEnabled}
                    onChange={(e) =>
                      setConfig((p) => ({ ...p, isOrderAgentEnabled: e.target.checked }))
                    }
                    className="sr-only peer"
                  />
                  <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-purple-600"></div>
                </label>
              </div>

              <div className="flex items-center justify-between p-4 rounded-xl border border-gray-200 bg-gray-50/50 hover:bg-purple-50/30 transition-colors">
                <div>
                  <p className="font-bold text-sm text-gray-900 flex items-center gap-1.5">
                    <Sparkles size={15} className="text-purple-600" />
                    AI Product Suggestions
                  </p>
                  <p className="text-xs text-gray-500 mt-0.5">
                    Shows intelligent product recommendation sections on product pages and post-checkout
                  </p>
                </div>
                <label className="relative inline-flex items-center cursor-pointer shrink-0 ml-3">
                  <input
                    type="checkbox"
                    checked={config.isSuggestionsEnabled}
                    onChange={(e) =>
                      setConfig((p) => ({ ...p, isSuggestionsEnabled: e.target.checked }))
                    }
                    className="sr-only peer"
                  />
                  <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-purple-600"></div>
                </label>
              </div>
            </div>
          </div>

          {/* Provider Selection Card */}
          <div className="bg-white border border-gray-200 rounded-2xl p-6 shadow-xs space-y-5">
            <h2 className="text-base font-bold text-gray-900 flex items-center gap-2">
              <ShieldCheck size={18} className="text-purple-600" />
              <span>Provider Settings</span>
            </h2>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1.5">
                  Active Provider
                </label>
                <select
                  value={config.activeProvider}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      activeProvider: e.target.value as "gemini" | "openrouter" | "custom",
                    }))
                  }
                  className="w-full px-3.5 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-sm font-semibold text-gray-900 focus:outline-none focus:ring-2 focus:ring-purple-600"
                >
                  <option value="gemini">Google Gemini (Recommended & Fastest)</option>
                  <option value="openrouter">OpenRouter (Multiple models e.g. DeepSeek, Claude, Llama)</option>
                  <option value="custom">Custom (OpenAI-compatible custom endpoint)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1.5">
                  Fallback Provider (Optional)
                </label>
                <select
                  value={config.fallbackProvider}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      fallbackProvider: e.target.value as "gemini" | "openrouter" | "custom" | "none",
                    }))
                  }
                  className="w-full px-3.5 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-sm font-semibold text-gray-900 focus:outline-none focus:ring-2 focus:ring-purple-600"
                >
                  <option value="none">No Fallback</option>
                  <option value="gemini">Google Gemini</option>
                  <option value="openrouter">OpenRouter</option>
                  <option value="custom">Custom Provider</option>
                </select>
              </div>
            </div>

            {/* Provider Configuration Tabs / Panels */}
            <div className="border border-purple-100 bg-purple-50/20 rounded-xl p-5 space-y-4">
              {/* Dummy hidden inputs to absorb browser autofill heuristics */}
              <input type="text" name="fake_username_prevent_autofill" className="hidden" tabIndex={-1} aria-hidden="true" autoComplete="off" />
              <input type="password" name="fake_password_prevent_autofill" className="hidden" tabIndex={-1} aria-hidden="true" autoComplete="off" />

              <div className="flex items-center gap-2">
                <span className="text-xs font-bold px-2 py-0.5 rounded bg-purple-600 text-white uppercase">
                  {config.activeProvider}
                </span>
                <span className="text-xs font-medium text-gray-600">
                  Configuration for selected provider:
                </span>
              </div>

              {/* Gemini Fields */}
              {config.activeProvider === "gemini" && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="block text-xs font-semibold text-gray-700">
                        Gemini API Key
                      </label>
                      <div className="flex items-center gap-2">
                        {config.gemini.apiKey && (
                          <button
                            type="button"
                            onClick={() =>
                              setConfig((p) => ({
                                ...p,
                                gemini: { ...p.gemini, apiKey: "" },
                              }))
                            }
                            className="text-[10px] text-gray-500 hover:text-red-600 transition-colors font-medium cursor-pointer"
                          >
                            Clear Key
                          </button>
                        )}
                        {config.gemini.isConfigured && (
                          <span className="text-[10px] text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md font-medium">
                            ✓ Key Configured
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="relative">
                      <input
                        type="text"
                        name="gemini_api_key_field"
                        id="gemini_api_key_field"
                        autoComplete="off"
                        autoCorrect="off"
                        autoCapitalize="off"
                        spellCheck={false}
                        data-form-type="other"
                        data-lpignore="true"
                        data-1p-ignore="true"
                        data-bwignore="true"
                        style={{
                          WebkitTextSecurity: showGeminiKey ? "none" : "disc",
                        } as React.CSSProperties}
                        value={config.gemini.apiKey}
                        placeholder="AIzaSy..."
                        onChange={(e) =>
                          setConfig((p) => ({
                            ...p,
                            gemini: { ...p.gemini, apiKey: e.target.value },
                          }))
                        }
                        className="w-full px-3.5 py-2 pr-10 border border-gray-300 rounded-xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-purple-600 font-mono"
                      />
                      <button
                        type="button"
                        onClick={() => setShowGeminiKey((prev) => !prev)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700 transition-colors p-1 cursor-pointer"
                        title={showGeminiKey ? "Hide Key" : "Show Key"}
                      >
                        {showGeminiKey ? <EyeOff size={16} /> : <Eye size={16} />}
                      </button>
                    </div>
                    {config.gemini.apiKey.includes('@') && (
                      <div className="mt-2 p-2.5 bg-amber-50 border border-amber-200 rounded-xl flex items-center justify-between text-xs text-amber-800">
                        <div className="flex items-center gap-1.5">
                          <AlertCircle size={15} className="text-amber-600 shrink-0" />
                          <span>Browser autofill detected ({config.gemini.apiKey}). Please clear and enter your Gemini API key.</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setConfig(p => ({ ...p, gemini: { ...p.gemini, apiKey: "" } }))}
                          className="px-2 py-1 bg-amber-200 hover:bg-amber-300 text-amber-900 rounded-md font-bold text-[11px] shrink-0 ml-2 cursor-pointer transition-colors"
                        >
                          Clear Key
                        </button>
                      </div>
                    )}
                    <p className="text-[11px] text-gray-400 mt-1">
                      {config.gemini.isConfigured
                        ? "Current key is encrypted in database. Enter a new key if you wish to change it."
                        : "API key will be encrypted and saved in the database."}
                    </p>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      Model Name
                    </label>
                    <input
                      type="text"
                      value={config.gemini.model}
                      placeholder="gemini-3-flash-preview"
                      onChange={(e) =>
                        setConfig((p) => ({
                          ...p,
                          gemini: { ...p.gemini, model: e.target.value },
                        }))
                      }
                      className="w-full px-3.5 py-2 border border-gray-300 rounded-xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-purple-600 font-mono"
                    />
                    <div className="flex flex-wrap gap-1.5 mt-1.5">
                      <span className="text-[10px] text-gray-400 py-0.5">Recommended:</span>
                      {["gemini-3-flash-preview", "gemini-3.1-flash-lite", "gemini-2.5-flash"].map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setConfig((p) => ({ ...p, gemini: { ...p.gemini, model: m } }))}
                          className={`text-[10px] px-2 py-0.5 rounded-md font-mono border transition-colors cursor-pointer ${
                            config.gemini.model === m
                              ? "bg-purple-600 text-white border-purple-600 font-bold"
                              : "bg-white text-gray-600 border-gray-200 hover:border-purple-300"
                          }`}
                        >
                          {m}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* OpenRouter Fields */}
              {config.activeProvider === "openrouter" && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="block text-xs font-semibold text-gray-700">
                        OpenRouter API Key
                      </label>
                      <div className="flex items-center gap-2">
                        {config.openrouter.apiKey && (
                          <button
                            type="button"
                            onClick={() =>
                              setConfig((p) => ({
                                ...p,
                                openrouter: { ...p.openrouter, apiKey: "" },
                              }))
                            }
                            className="text-[10px] text-gray-500 hover:text-red-600 transition-colors font-medium cursor-pointer"
                          >
                            Clear Key
                          </button>
                        )}
                        {config.openrouter.isConfigured && (
                          <span className="text-[10px] text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md font-medium">
                            ✓ Key Configured
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="relative">
                      <input
                        type="text"
                        name="openrouter_api_key_field"
                        id="openrouter_api_key_field"
                        autoComplete="off"
                        autoCorrect="off"
                        autoCapitalize="off"
                        spellCheck={false}
                        data-form-type="other"
                        data-lpignore="true"
                        data-1p-ignore="true"
                        data-bwignore="true"
                        style={{
                          WebkitTextSecurity: showOpenRouterKey ? "none" : "disc",
                        } as React.CSSProperties}
                        value={config.openrouter.apiKey}
                        placeholder="sk-or-v1-..."
                        onChange={(e) =>
                          setConfig((p) => ({
                            ...p,
                            openrouter: { ...p.openrouter, apiKey: e.target.value },
                          }))
                        }
                        className="w-full px-3.5 py-2 pr-10 border border-gray-300 rounded-xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-purple-600 font-mono"
                      />
                      <button
                        type="button"
                        onClick={() => setShowOpenRouterKey((prev) => !prev)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700 transition-colors p-1 cursor-pointer"
                        title={showOpenRouterKey ? "Hide Key" : "Show Key"}
                      >
                        {showOpenRouterKey ? <EyeOff size={16} /> : <Eye size={16} />}
                      </button>
                    </div>
                    {config.openrouter.apiKey.includes('@') && (
                      <div className="mt-2 p-2.5 bg-amber-50 border border-amber-200 rounded-xl flex items-center justify-between text-xs text-amber-800">
                        <div className="flex items-center gap-1.5">
                          <AlertCircle size={15} className="text-amber-600 shrink-0" />
                          <span>Browser autofill detected ({config.openrouter.apiKey}). Please clear and enter your OpenRouter API key.</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setConfig(p => ({ ...p, openrouter: { ...p.openrouter, apiKey: "" } }))}
                          className="px-2 py-1 bg-amber-200 hover:bg-amber-300 text-amber-900 rounded-md font-bold text-[11px] shrink-0 ml-2 cursor-pointer transition-colors"
                        >
                          Clear Key
                        </button>
                      </div>
                    )}
                    <p className="text-[11px] text-gray-400 mt-1">
                      {config.openrouter.isConfigured
                        ? "Current key is encrypted in database. Enter a new key if you wish to change it."
                        : "Enter API key obtained from OpenRouter."}
                    </p>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      Model Name
                    </label>
                    <input
                      type="text"
                      value={config.openrouter.model}
                      placeholder="google/gemini-2.0-flash-001"
                      onChange={(e) =>
                        setConfig((p) => ({
                          ...p,
                          openrouter: { ...p.openrouter, model: e.target.value },
                        }))
                      }
                      className="w-full px-3.5 py-2 border border-gray-300 rounded-xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-purple-600 font-mono"
                    />
                    <div className="flex flex-wrap gap-1.5 mt-1.5">
                      <span className="text-[10px] text-gray-400 py-0.5">Recommended:</span>
                      {[
                        "openrouter/free",
                        "nvidia/nemotron-3.5-lightning:free",
                        "baidu/ernie-5.5-flash-preview:free",
                        "openrouter/auto",
                        "meta-llama/llama-3.3-70b-instruct",
                      ].map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setConfig((p) => ({ ...p, openrouter: { ...p.openrouter, model: m } }))}
                          className={`text-[10px] px-2 py-0.5 rounded-md font-mono border transition-colors cursor-pointer ${
                            config.openrouter.model === m
                              ? "bg-purple-600 text-white border-purple-600 font-bold"
                              : "bg-white text-gray-600 border-gray-200 hover:border-purple-300"
                          }`}
                        >
                          {m}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* Custom Provider Fields */}
              {config.activeProvider === "custom" && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-gray-700 mb-1">
                        Base URL
                      </label>
                      <input
                        type="text"
                        value={config.custom.baseUrl}
                        placeholder="https://api.openai.com/v1"
                        onChange={(e) =>
                          setConfig((p) => ({
                            ...p,
                            custom: { ...p.custom, baseUrl: e.target.value },
                          }))
                        }
                        className="w-full px-3.5 py-2 border border-gray-300 rounded-xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-purple-600 font-mono"
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="block text-xs font-semibold text-gray-700">
                          Custom API Key
                        </label>
                        <div className="flex items-center gap-2">
                          {config.custom.apiKey && (
                            <button
                              type="button"
                              onClick={() =>
                                setConfig((p) => ({
                                  ...p,
                                  custom: { ...p.custom, apiKey: "" },
                                }))
                              }
                              className="text-[10px] text-gray-500 hover:text-red-600 transition-colors font-medium cursor-pointer"
                            >
                              Clear Key
                            </button>
                          )}
                          {config.custom.isConfigured && (
                            <span className="text-[10px] text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md font-medium">
                              ✓ Key Configured
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="relative">
                        <input
                          type="text"
                          name="custom_api_key_field"
                          id="custom_api_key_field"
                          autoComplete="off"
                          autoCorrect="off"
                          autoCapitalize="off"
                          spellCheck={false}
                          data-form-type="other"
                          data-lpignore="true"
                          data-1p-ignore="true"
                          data-bwignore="true"
                          style={{
                            WebkitTextSecurity: showCustomKey ? "none" : "disc",
                          } as React.CSSProperties}
                          value={config.custom.apiKey}
                          placeholder="sk-..."
                          onChange={(e) =>
                            setConfig((p) => ({
                              ...p,
                              custom: { ...p.custom, apiKey: e.target.value },
                            }))
                          }
                          className="w-full px-3.5 py-2 pr-10 border border-gray-300 rounded-xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-purple-600 font-mono"
                        />
                        <button
                          type="button"
                          onClick={() => setShowCustomKey((prev) => !prev)}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700 transition-colors p-1 cursor-pointer"
                          title={showCustomKey ? "Hide Key" : "Show Key"}
                        >
                          {showCustomKey ? <EyeOff size={16} /> : <Eye size={16} />}
                        </button>
                      </div>
                      {config.custom.apiKey.includes('@') && (
                        <div className="mt-2 p-2.5 bg-amber-50 border border-amber-200 rounded-xl flex items-center justify-between text-xs text-amber-800">
                          <div className="flex items-center gap-1.5">
                            <AlertCircle size={15} className="text-amber-600 shrink-0" />
                            <span>Browser autofill detected ({config.custom.apiKey}). Please clear and enter your API key.</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => setConfig(p => ({ ...p, custom: { ...p.custom, apiKey: "" } }))}
                            className="px-2 py-1 bg-amber-200 hover:bg-amber-300 text-amber-900 rounded-md font-bold text-[11px] shrink-0 ml-2 cursor-pointer transition-colors"
                          >
                            Clear Key
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-gray-700 mb-1">
                        Model Name
                      </label>
                      <input
                        type="text"
                        value={config.custom.model}
                        placeholder="gpt-4o-mini"
                        onChange={(e) =>
                          setConfig((p) => ({
                            ...p,
                            custom: { ...p.custom, model: e.target.value },
                          }))
                        }
                        className="w-full px-3.5 py-2 border border-gray-300 rounded-xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-purple-600 font-mono"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-gray-700 mb-1">
                        Temperature
                      </label>
                      <input
                        type="number"
                        step="0.1"
                        min="0"
                        max="1"
                        value={config.custom.temperature}
                        onChange={(e) =>
                          setConfig((p) => ({
                            ...p,
                            custom: { ...p.custom, temperature: parseFloat(e.target.value) || 0.3 },
                          }))
                        }
                        className="w-full px-3.5 py-2 border border-gray-300 rounded-xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-purple-600"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-gray-700 mb-1">
                        Max Tokens
                      </label>
                      <input
                        type="number"
                        value={config.custom.maxTokens}
                        onChange={(e) =>
                          setConfig((p) => ({
                            ...p,
                            custom: { ...p.custom, maxTokens: parseInt(e.target.value) || 800 },
                          }))
                        }
                        className="w-full px-3.5 py-2 border border-gray-300 rounded-xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-purple-600"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      Additional Headers (JSON format - Optional)
                    </label>
                    <textarea
                      rows={2}
                      value={config.custom.headers}
                      placeholder='{"X-Custom-Header": "value"}'
                      onChange={(e) =>
                        setConfig((p) => ({
                          ...p,
                          custom: { ...p.custom, headers: e.target.value },
                        }))
                      }
                      className="w-full px-3.5 py-2 border border-gray-300 rounded-xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-purple-600 font-mono"
                    />
                  </div>
                </div>
              )}

              {/* Test Connection Button */}
              <div className="pt-2 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-t border-purple-200/60">
                <button
                  type="button"
                  onClick={handleTestConnection}
                  disabled={testing}
                  className="px-4 py-2 bg-white border border-purple-300 text-purple-700 font-bold text-xs rounded-xl hover:bg-purple-50 transition-colors flex items-center gap-1.5 disabled:opacity-60 cursor-pointer shadow-xs"
                >
                  <RefreshCw size={14} className={testing ? "animate-spin" : ""} />
                  <span>{testing ? "Testing..." : "Test Connection"}</span>
                </button>

                {testResult && (
                  <div
                    className={`text-xs font-medium px-3 py-1.5 rounded-lg flex items-center gap-1.5 ${
                      testResult.success
                        ? "bg-emerald-100 text-emerald-800"
                        : "bg-red-100 text-red-800"
                    }`}
                  >
                    {testResult.success ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}
                    <span>{testResult.message}</span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Persona & Store Context Card */}
          <div className="bg-white border border-gray-200 rounded-2xl p-6 shadow-xs space-y-4">
            <h2 className="text-base font-bold text-gray-900 flex items-center gap-2">
              <Key size={18} className="text-purple-600" />
              <span>Store & Persona Context</span>
            </h2>

            <div className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1.5">
                  Store Name
                </label>
                <input
                  type="text"
                  value={config.storeName}
                  onChange={(e) => setConfig((p) => ({ ...p, storeName: e.target.value }))}
                  placeholder="Toy Hourse"
                  className="w-full px-3.5 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-purple-600"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1.5">
                  Additional System Prompt Instructions
                </label>
                <textarea
                  rows={3}
                  value={config.systemPromptExtra}
                  onChange={(e) =>
                    setConfig((p) => ({ ...p, systemPromptExtra: e.target.value }))
                  }
                  placeholder="e.g. Our delivery time is usually 2-3 business days. Office is closed on Fridays."
                  className="w-full px-3.5 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-purple-600"
                />
                <p className="text-xs text-gray-400 mt-1">
                  These instructions will be appended to the AI agent's main system prompt.
                </p>
              </div>
            </div>
          </div>

          {/* Global AI Precision & Creativity (Temperature) Card */}
          <div className="bg-white border border-gray-200 rounded-2xl p-6 shadow-xs space-y-5">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-xl bg-purple-50 text-purple-700 border border-purple-100">
                  <SlidersHorizontal size={18} />
                </div>
                <div>
                  <h2 className="text-base font-bold text-gray-900">
                    Precision & Temperature Control
                  </h2>
                  <p className="text-xs text-gray-500">
                    Control model hallucination and ensure accuracy of orders and information
                  </p>
                </div>
              </div>
              <div className="px-3 py-1 rounded-full text-xs font-bold border border-purple-200 bg-purple-50 text-purple-700">
                Temperature: {config.globalTemperature}
              </div>
            </div>

            <div className="space-y-4">
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-xs font-bold text-gray-800 flex items-center gap-1.5">
                    <span>Global Temperature: {config.globalTemperature}</span>
                  </label>
                  <span className="text-xs font-semibold text-purple-600">
                    {config.globalTemperature <= 0.2
                      ? "Strict & Factual"
                      : config.globalTemperature <= 0.6
                      ? "Balanced"
                      : "Creative"}
                  </span>
                </div>

                <input
                  type="range"
                  min="0.0"
                  max="1.0"
                  step="0.05"
                  value={config.globalTemperature}
                  onChange={(e) =>
                    setConfig((p) => ({ ...p, globalTemperature: parseFloat(e.target.value) }))
                  }
                  className="w-full h-2 bg-gray-200 rounded-lg appearance-none cursor-pointer accent-purple-600"
                />

                <div className="flex justify-between text-[11px] text-gray-400 mt-1">
                  <span className="text-emerald-700 font-medium">0.0 (100% Factual)</span>
                  <span className="text-purple-700 font-bold">0.15 (Recommended)</span>
                  <span className="text-amber-700 font-medium">0.5 (Standard)</span>
                  <span className="text-red-600 font-medium">1.0 (Highly Creative)</span>
                </div>

                <p className="text-xs text-gray-500 mt-2 bg-gray-50 p-2.5 rounded-xl border border-gray-200">
                  💡 <strong>Recommendation:</strong> For e-commerce and order-taking agents, keeping the temperature between <strong>0.10 - 0.20</strong> prevents the model from generating false or imagined information and ensures accurate stock and pricing.
                </p>
              </div>

              {/* Strict Language Toggle */}
              <div className="pt-2 border-t border-gray-100 flex items-center justify-between">
                <div>
                  <p className="text-xs font-bold text-gray-900">
                    Strict Language Integrity
                  </p>
                  <p className="text-xs text-gray-500">
                    Automatically filters unwanted mixed or foreign words when using multilingual or open-source models
                  </p>
                </div>
                <label className="relative inline-flex items-center cursor-pointer shrink-0 ml-3">
                  <input
                    type="checkbox"
                    checked={config.strictLanguage}
                    onChange={(e) =>
                      setConfig((p) => ({ ...p, strictLanguage: e.target.checked }))
                    }
                    className="sr-only peer"
                  />
                  <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-purple-600"></div>
                </label>
              </div>
            </div>
          </div>

          {/* AI Order Agent Configuration Card */}
          <div className="bg-white border border-gray-200 rounded-2xl p-6 shadow-xs space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-gray-100 pb-4">
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-xl bg-purple-50 text-purple-700 border border-purple-100">
                  <ShoppingBag size={18} />
                </div>
                <div>
                  <h2 className="text-base font-bold text-gray-900">
                    AI Order Agent Control
                  </h2>
                  <p className="text-xs text-gray-500">
                    Configure the "Order with AI" button on product pages, agent persona, conversation tone, and ordering policies
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-gray-500">Agent Status:</span>
                <span
                  className={`text-xs font-bold px-2.5 py-1 rounded-full ${
                    config.isOrderAgentEnabled
                      ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                      : "bg-gray-100 text-gray-600 border border-gray-200"
                  }`}
                >
                  {config.isOrderAgentEnabled ? "● Active" : "○ Disabled"}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Button Text */}
              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">
                  Product Page Button Label
                </label>
                <input
                  type="text"
                  value={config.orderAgent.buttonText}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      orderAgent: { ...p.orderAgent, buttonText: e.target.value },
                    }))
                  }
                  placeholder="Order with AI"
                  className="w-full px-3.5 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-sm font-semibold text-gray-900 focus:outline-none focus:ring-2 focus:ring-purple-600"
                />
                <p className="text-xs text-gray-400 mt-1">
                  Displayed on the button next to "Buy Now" on product detail pages.
                </p>
              </div>

              {/* Agent Persona Name */}
              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">
                  Agent Persona Name
                </label>
                <input
                  type="text"
                  value={config.orderAgent.agentName}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      orderAgent: { ...p.orderAgent, agentName: e.target.value },
                    }))
                  }
                  placeholder="Toy Hourse AI Assistant"
                  className="w-full px-3.5 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-sm font-semibold text-gray-900 focus:outline-none focus:ring-2 focus:ring-purple-600"
                />
                <p className="text-xs text-gray-400 mt-1">
                  Shown at the top of the drawer and in chat as the agent's identity.
                </p>
              </div>

              {/* Agent Tone */}
              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">
                  Agent Tone
                </label>
                <select
                  value={config.orderAgent.agentTone}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      orderAgent: {
                        ...p.orderAgent,
                        agentTone: e.target.value as "professional" | "friendly" | "concise",
                      },
                    }))
                  }
                  className="w-full px-3.5 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-sm font-semibold text-gray-900 focus:outline-none focus:ring-2 focus:ring-purple-600"
                >
                  <option value="professional">Professional - Respectful, polished, and institutional</option>
                  <option value="friendly">Friendly - Warm, welcoming, and conversational</option>
                  <option value="concise">Concise - Direct, to-the-point, and fast order processing</option>
                </select>
                <p className="text-xs text-gray-400 mt-1">
                  Define how the agent communicates with customers.
                </p>
              </div>

              {/* Delivery & Payment Note */}
              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">
                  Delivery & COD Note
                </label>
                <input
                  type="text"
                  value={config.orderAgent.deliveryNote}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      orderAgent: { ...p.orderAgent, deliveryNote: e.target.value },
                    }))
                  }
                  placeholder="Inside Dhaka ৳70, Outside Dhaka ৳130. Cash on Delivery (COD). 2-4 business days."
                  className="w-full px-3.5 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-purple-600"
                />
                <p className="text-xs text-gray-400 mt-1">
                  Used in delivery and payment information during order chat.
                </p>
              </div>
            </div>

            {/* Custom Guidelines / Prompt Extra */}
            <div>
              <label className="block text-xs font-bold text-gray-700 mb-1">
                Custom Order Taking Guidelines
              </label>
              <textarea
                rows={3}
                value={config.orderAgent.promptExtra}
                onChange={(e) =>
                  setConfig((p) => ({
                    ...p,
                    orderAgent: { ...p.orderAgent, promptExtra: e.target.value },
                  }))
                }
                placeholder="e.g. If customer asks for multiple toys, mention bundle discounts or special offers. Always verify the phone number is correct."
                className="w-full px-3.5 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-purple-600"
              />
              <p className="text-xs text-gray-400 mt-1">
                These custom rules are directly appended to the order agent's system prompt.
              </p>
            </div>

            {/* Auto-create order switch */}
            <div className="pt-2 border-t border-gray-100 flex items-center justify-between">
              <div>
                <p className="text-xs font-bold text-gray-900">
                  Auto-Create Store Order
                </p>
                <p className="text-xs text-gray-500">
                  Instantly create order in database and lock inventory upon customer confirmation
                </p>
              </div>
              <label className="relative inline-flex items-center cursor-pointer shrink-0 ml-3">
                <input
                  type="checkbox"
                  checked={config.orderAgent.autoCreateOrder}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      orderAgent: { ...p.orderAgent, autoCreateOrder: e.target.checked },
                    }))
                  }
                  className="sr-only peer"
                />
                <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-purple-600"></div>
              </label>
            </div>
          </div>

          {/* Website Chatbot Configuration Card */}
          <div className="bg-white border border-gray-200 rounded-2xl p-6 shadow-xs space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-gray-100 pb-4">
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-xl bg-purple-50 text-purple-700 border border-purple-100">
                  <MessageSquare size={18} />
                </div>
                <div>
                  <h2 className="text-base font-bold text-gray-900">
                    Website Chatbot Configuration
                  </h2>
                  <p className="text-xs text-gray-500">
                    Customize appearance, branding, quick questions, and policies for the floating live chatbot
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-gray-500">Chatbot Status:</span>
                <span
                  className={`text-xs font-bold px-2.5 py-1 rounded-full ${
                    config.isChatbotEnabled
                      ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                      : "bg-gray-100 text-gray-600 border border-gray-200"
                  }`}
                >
                  {config.isChatbotEnabled ? "● Active" : "○ Disabled"}
                </span>
              </div>
            </div>

            {/* Layout: Settings on Left, Live Preview on Right */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Form Controls (7 cols on lg) */}
              <div className="lg:col-span-7 space-y-5">
                {/* 1. Basic Info */}
                <div className="space-y-4">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-purple-700 flex items-center gap-1.5">
                    <Bot size={14} />
                    <span>1. Identity & Basic Settings</span>
                  </h3>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label className="block text-xs font-bold text-gray-700 mb-1">
                        Bot Name
                      </label>
                      <input
                        type="text"
                        value={config.chatbot.botName}
                        onChange={(e) =>
                          setConfig((p) => ({
                            ...p,
                            chatbot: { ...p.chatbot, botName: e.target.value },
                          }))
                        }
                        placeholder="Toy Hourse AI"
                        className="w-full px-3.5 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-purple-600"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-gray-700 mb-1">
                        Launcher Badge Text
                      </label>
                      <input
                        type="text"
                        value={config.chatbot.badgeText}
                        onChange={(e) =>
                          setConfig((p) => ({
                            ...p,
                            chatbot: { ...p.chatbot, badgeText: e.target.value },
                          }))
                        }
                        placeholder="Chat with AI 🤖"
                        className="w-full px-3.5 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-purple-600"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label className="block text-xs font-bold text-gray-700 mb-1">
                        Input Placeholder
                      </label>
                      <input
                        type="text"
                        value={config.chatbot.placeholder}
                        onChange={(e) =>
                          setConfig((p) => ({
                            ...p,
                            chatbot: { ...p.chatbot, placeholder: e.target.value },
                          }))
                        }
                        placeholder="Search toys or type a question..."
                        className="w-full px-3.5 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-purple-600"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-gray-700 mb-1">
                        Screen Position
                      </label>
                      <select
                        value={config.chatbot.position}
                        onChange={(e) =>
                          setConfig((p) => ({
                            ...p,
                            chatbot: {
                              ...p.chatbot,
                              position: e.target.value as "bottom-right" | "bottom-left",
                            },
                          }))
                        }
                        className="w-full px-3.5 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-purple-600"
                      >
                        <option value="bottom-right">Bottom-Right</option>
                        <option value="bottom-left">Bottom-Left</option>
                      </select>
                    </div>
                  </div>
                </div>

                {/* 2. Theme Color */}
                <div className="space-y-2 pt-2 border-t border-gray-100">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-purple-700 flex items-center gap-1.5">
                    <Palette size={14} />
                    <span>2. Chatbot Theme Color (Primary Accent)</span>
                  </h3>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {COLOR_PRESETS.map((preset) => {
                      const isSelected =
                        config.chatbot.primaryColor.toLowerCase() === preset.hex.toLowerCase();
                      return (
                        <button
                          key={preset.hex}
                          type="button"
                          onClick={() =>
                            setConfig((p) => ({
                              ...p,
                              chatbot: { ...p.chatbot, primaryColor: preset.hex },
                            }))
                          }
                          className={`flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-bold transition-all cursor-pointer ${
                            isSelected
                              ? "border-purple-600 ring-2 ring-purple-600/20 bg-purple-50 text-purple-900"
                              : "border-gray-200 bg-white text-gray-700 hover:border-gray-300"
                          }`}
                        >
                          <span
                            className="w-4 h-4 rounded-full border border-black/10 shrink-0"
                            style={{ backgroundColor: preset.hex }}
                          />
                          <span>{preset.label}</span>
                        </button>
                      );
                    })}

                    {/* Custom Hex / Color Picker */}
                    <div className="flex items-center gap-1.5 ml-auto bg-gray-50 border border-gray-300 rounded-xl px-2.5 py-1">
                      <input
                        type="color"
                        value={config.chatbot.primaryColor || "#7C3AED"}
                        onChange={(e) =>
                          setConfig((p) => ({
                            ...p,
                            chatbot: { ...p.chatbot, primaryColor: e.target.value },
                          }))
                        }
                        className="w-6 h-6 rounded cursor-pointer border-0 p-0 bg-transparent"
                      />
                      <input
                        type="text"
                        value={config.chatbot.primaryColor}
                        onChange={(e) =>
                          setConfig((p) => ({
                            ...p,
                            chatbot: { ...p.chatbot, primaryColor: e.target.value },
                          }))
                        }
                        placeholder="#7C3AED"
                        className="w-20 bg-transparent text-xs font-mono font-bold text-gray-800 focus:outline-none uppercase"
                      />
                    </div>
                  </div>
                </div>

                {/* 3. Welcome Message */}
                <div className="space-y-1.5 pt-2 border-t border-gray-100">
                  <label className="block text-xs font-bold uppercase tracking-wider text-purple-700">
                    3. Welcome Greeting
                  </label>
                  <p className="text-xs text-gray-500">
                    Customers see this initial greeting as soon as the chatbox is opened
                  </p>
                  <textarea
                    rows={3}
                    value={config.chatbot.welcomeMessage}
                    onChange={(e) =>
                      setConfig((p) => ({
                        ...p,
                        chatbot: { ...p.chatbot, welcomeMessage: e.target.value },
                      }))
                    }
                    placeholder="Hello! Welcome to Toy Hourse..."
                    className="w-full px-3.5 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-purple-600"
                  />
                </div>

                {/* 4. Quick Prompts */}
                <div className="space-y-2 pt-2 border-t border-gray-100">
                  <label className="block text-xs font-bold uppercase tracking-wider text-purple-700">
                    4. Quick Prompt Chips
                  </label>
                  <p className="text-xs text-gray-500">
                    Add common questions that customers can ask with a single click
                  </p>

                  <div className="flex flex-wrap gap-2 pt-1">
                    {config.chatbot.quickPrompts.map((prompt, idx) => (
                      <div
                        key={idx}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-purple-50 text-purple-800 border border-purple-200 text-xs font-medium shadow-xs"
                      >
                        <span>{prompt}</span>
                        <button
                          type="button"
                          onClick={() => handleRemovePrompt(idx)}
                          className="text-purple-400 hover:text-red-600 p-0.5 rounded-full hover:bg-purple-100 transition-colors cursor-pointer"
                          title="Delete"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    ))}
                  </div>

                  {/* Add New Prompt Input */}
                  <div className="flex items-center gap-2 pt-2">
                    <input
                      type="text"
                      value={newPromptInput}
                      onChange={(e) => setNewPromptInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleAddPrompt();
                        }
                      }}
                      placeholder="Enter new question (e.g. 💳 Is Cash on Delivery available?)"
                      className="flex-1 px-3.5 py-2 bg-gray-50 border border-gray-300 rounded-xl text-xs sm:text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-purple-600"
                    />
                    <button
                      type="button"
                      onClick={handleAddPrompt}
                      className="px-4 py-2 bg-purple-600 hover:bg-purple-700 text-white rounded-xl text-xs font-bold transition-colors cursor-pointer flex items-center gap-1 shrink-0"
                    >
                      <Plus size={14} />
                      <span>Add</span>
                    </button>
                  </div>
                </div>

                {/* 5. Business & Service Rules for AI */}
                <div className="space-y-3.5 pt-2 border-t border-gray-100">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-purple-700 flex items-center gap-1.5">
                    <Truck size={14} />
                    <span>5. Delivery & Policy Information (AI Instructions)</span>
                  </h3>
                  <p className="text-xs text-gray-500">
                    The chatbot automatically uses these charges and policies to assist customers
                  </p>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label className="block text-xs font-bold text-gray-700 mb-1">
                        Delivery Charge Inside Dhaka (BDT)
                      </label>
                      <input
                        type="number"
                        min="0"
                        value={config.chatbot.deliveryInsideDhaka}
                        onChange={(e) =>
                          setConfig((p) => ({
                            ...p,
                            chatbot: {
                              ...p.chatbot,
                              deliveryInsideDhaka: Number(e.target.value) || 0,
                            },
                          }))
                        }
                        className="w-full px-3.5 py-2 bg-gray-50 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-purple-600"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-gray-700 mb-1">
                        Delivery Charge Outside Dhaka (BDT)
                      </label>
                      <input
                        type="number"
                        min="0"
                        value={config.chatbot.deliveryOutsideDhaka}
                        onChange={(e) =>
                          setConfig((p) => ({
                            ...p,
                            chatbot: {
                              ...p.chatbot,
                              deliveryOutsideDhaka: Number(e.target.value) || 0,
                            },
                          }))
                        }
                        className="w-full px-3.5 py-2 bg-gray-50 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-purple-600"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label className="block text-xs font-bold text-gray-700 mb-1">
                        Delivery Timeframe
                      </label>
                      <input
                        type="text"
                        value={config.chatbot.deliveryTime}
                        onChange={(e) =>
                          setConfig((p) => ({
                            ...p,
                            chatbot: { ...p.chatbot, deliveryTime: e.target.value },
                          }))
                        }
                        placeholder="Inside Dhaka 24-48 hours, Outside Dhaka 2-3 days"
                        className="w-full px-3.5 py-2 bg-gray-50 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-purple-600"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-gray-700 mb-1 flex items-center gap-1">
                        <Phone size={12} className="text-purple-600" />
                        <span>Customer Helpline Phone (Hotline)</span>
                      </label>
                      <input
                        type="text"
                        value={config.chatbot.supportPhone}
                        onChange={(e) =>
                          setConfig((p) => ({
                            ...p,
                            chatbot: { ...p.chatbot, supportPhone: e.target.value },
                          }))
                        }
                        placeholder="01XXXXXXXXX"
                        className="w-full px-3.5 py-2 bg-gray-50 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-purple-600"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-gray-700 mb-1">
                      Return & Replacement Policy
                    </label>
                    <input
                      type="text"
                      value={config.chatbot.returnPolicy}
                      onChange={(e) =>
                        setConfig((p) => ({
                          ...p,
                          chatbot: { ...p.chatbot, returnPolicy: e.target.value },
                        }))
                      }
                      placeholder="7-day easy return and replacement policy"
                      className="w-full px-3.5 py-2 bg-gray-50 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-purple-600"
                    />
                  </div>
                </div>
              </div>

              {/* Live Preview Box (5 cols on lg) */}
              <div className="lg:col-span-5 bg-slate-100/70 border border-slate-200 rounded-2xl p-4 sticky top-6">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                    <Eye size={14} className="text-purple-600" />
                    <span>Live Preview</span>
                  </div>
                  <span className="text-[10px] text-slate-400 font-medium">Realtime Updates</span>
                </div>

                {/* Preview Tab Selector */}
                <div className="flex bg-slate-200/80 p-0.5 rounded-xl mb-3">
                  <button
                    type="button"
                    onClick={() => setPreviewTab("chatbot")}
                    className={`flex-1 py-1.5 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                      previewTab === "chatbot"
                        ? "bg-white text-purple-700 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Website Chatbot
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewTab("orderAgent")}
                    className={`flex-1 py-1.5 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                      previewTab === "orderAgent"
                        ? "bg-white text-purple-700 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    AI Order Drawer
                  </button>
                </div>

                {previewTab === "chatbot" ? (
                  <>
                    {/* Mock Chat Window */}
                    <div className="bg-white rounded-2xl border border-slate-200/90 shadow-lg overflow-hidden flex flex-col h-[460px]">
                      {/* Mock Header */}
                      <div className="px-4 py-3 bg-gradient-to-r from-slate-900 via-slate-800 to-slate-900 text-white flex items-center justify-between">
                        <div className="flex items-center gap-2.5">
                          <div
                            className="w-7 h-7 rounded-lg flex items-center justify-center text-white text-xs font-bold shadow-xs relative"
                            style={{ backgroundColor: config.chatbot.primaryColor || "#7C3AED" }}
                          >
                            AI
                            <span className="absolute -bottom-0.5 -right-0.5 w-2 h-2 bg-emerald-500 border border-slate-900 rounded-full" />
                          </div>
                          <div>
                            <div className="flex items-center gap-1.5">
                              <p className="text-xs font-bold leading-none">
                                {config.chatbot.botName || "Toy Hourse AI"}
                              </p>
                              <span className="text-[9px] bg-emerald-500/20 text-emerald-300 px-1 rounded-sm">
                                Online
                              </span>
                            </div>
                            <p className="text-[10px] text-slate-300 leading-none mt-0.5">
                              Instant reply
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-1 text-slate-400">
                          <div className="p-1 rounded hover:bg-white/10">
                            <RotateCcw size={12} />
                          </div>
                          <div className="p-1 rounded hover:bg-white/10">
                            <span className="text-xs font-bold leading-none">&times;</span>
                          </div>
                        </div>
                      </div>

                      {/* Mock Conversation Body */}
                      <div className="flex-1 p-3 overflow-y-auto space-y-3 bg-gradient-to-b from-slate-50/50 to-white text-xs">
                        {/* Welcome Card */}
                        <div className="p-3 rounded-xl bg-purple-50/60 border border-purple-100 text-slate-700 space-y-1.5">
                          <p className="font-bold text-[11px] text-purple-900 flex items-center gap-1">
                            <Sparkles size={12} className="text-purple-600" />
                            <span>Welcome to {config.chatbot.botName || "Toy Hourse AI"}!</span>
                          </p>
                          <p className="text-[11px] text-slate-600 leading-relaxed">
                            {config.chatbot.welcomeMessage ||
                              "Hello! Welcome to Toy Hourse..."}
                          </p>
                        </div>

                        {/* Quick Prompts */}
                        {config.chatbot.quickPrompts.length > 0 && (
                          <div className="space-y-1.5 pt-1">
                            <p className="text-[10px] font-bold text-slate-400 uppercase">
                              Frequently Asked Questions:
                            </p>
                            <div className="flex flex-wrap gap-1">
                              {config.chatbot.quickPrompts.slice(0, 4).map((q, idx) => (
                                <span
                                  key={idx}
                                  className="text-[10px] bg-white text-slate-700 border border-slate-200 px-2 py-1 rounded-full shadow-2xs font-medium"
                                >
                                  {q}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}

                        {/* Mock Assistant Message */}
                        <div className="flex gap-2 pt-1">
                          <div
                            className="w-5 h-5 rounded-md flex items-center justify-center text-[10px] text-white shrink-0"
                            style={{ backgroundColor: config.chatbot.primaryColor || "#7C3AED" }}
                          >
                            AI
                          </div>
                          <div className="bg-white border border-slate-200 px-3 py-2 rounded-xl rounded-tl-xs shadow-2xs text-[11px] text-slate-800 space-y-1">
                            <p>Certainly! Here are some of our most popular toys:</p>
                            <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-purple-50 text-purple-700 font-bold text-[10px] border border-purple-200">
                              <span>Electric Little Duck</span>
                              <span>↗</span>
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* Mock Input Bar */}
                      <div className="p-2.5 bg-white border-t border-slate-100">
                        <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-1.5 text-xs text-slate-400">
                          <span className="flex-1 truncate text-[11px]">
                            {config.chatbot.placeholder || "Search toys or type a question..."}
                          </span>
                          <div
                            className="w-6 h-6 rounded-lg flex items-center justify-center text-white shrink-0 text-[10px]"
                            style={{ backgroundColor: config.chatbot.primaryColor || "#7C3AED" }}
                          >
                            ➤
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Mock Floating Trigger Launcher */}
                    <div className="mt-4 pt-3 border-t border-slate-200 flex items-center justify-between">
                      <div className="text-[11px] font-semibold text-slate-600">
                        Floating button on website:
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-bold bg-white text-slate-800 px-2.5 py-1 rounded-full border border-slate-200 shadow-2xs">
                          {config.chatbot.badgeText || "Chat with AI 🤖"}
                        </span>
                        <div
                          className="w-8 h-8 rounded-full flex items-center justify-center text-white text-xs font-bold shadow-md"
                          style={{ backgroundColor: config.chatbot.primaryColor || "#7C3AED" }}
                        >
                          AI
                        </div>
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    {/* Mock Order Button on Product Page */}
                    <div className="mb-3 p-3 bg-white rounded-xl border border-slate-200 shadow-xs">
                      <p className="text-[10px] text-slate-400 font-bold uppercase mb-1.5">
                        Product Page Button Preview:
                      </p>
                      <div className="w-full py-2.5 bg-black text-white font-bold rounded-xl flex items-center justify-center gap-2 text-xs shadow-xs">
                        <Sparkles size={14} className="text-white" />
                        <span>{config.orderAgent.buttonText || "Order with AI"}</span>
                      </div>
                    </div>

                    {/* Mock Order Drawer Window */}
                    <div className="bg-white rounded-2xl border border-slate-200/90 shadow-lg overflow-hidden flex flex-col h-[400px]">
                      {/* Mock Header */}
                      <div className="px-4 py-3 bg-neutral-900 text-white flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <div className="w-7 h-7 rounded-lg bg-purple-600 flex items-center justify-center text-white text-xs font-bold shadow-xs">
                            <Sparkles size={14} />
                          </div>
                          <div>
                            <div className="flex items-center gap-1.5">
                              <p className="text-xs font-bold leading-none">
                                {config.orderAgent.agentName || "Toy Hourse AI Assistant"}
                              </p>
                              <span className="text-[9px] bg-emerald-500/20 text-emerald-300 px-1 rounded-sm">
                                Live
                              </span>
                            </div>
                            <p className="text-[10px] text-slate-300 leading-none mt-0.5">
                              Tone: {config.orderAgent.agentTone}
                            </p>
                          </div>
                        </div>
                        <span className="text-sm font-bold text-neutral-400">&times;</span>
                      </div>

                      {/* Mock Drawer Messages */}
                      <div className="flex-1 p-3 overflow-y-auto space-y-2.5 bg-neutral-50/50 text-xs">
                        {/* Bot greeting turn */}
                        <div className="bg-white border border-neutral-200 p-2.5 rounded-xl rounded-tl-xs shadow-2xs space-y-1">
                          <p className="text-neutral-800 leading-relaxed">
                            Hello! Welcome to "{config.storeName}". You are viewing "Electric Little Duck". To place an order, please enter your 11-digit mobile number.
                          </p>
                        </div>

                        {/* User reply */}
                        <div className="flex justify-end">
                          <div className="bg-neutral-900 text-white px-3 py-1.5 rounded-xl rounded-tr-xs text-[11px] shadow-2xs">
                            01712345678
                          </div>
                        </div>

                        {/* Bot tone response */}
                        <div className="bg-white border border-neutral-200 p-2.5 rounded-xl rounded-tl-xs shadow-2xs space-y-1">
                          <p className="text-neutral-800 leading-relaxed">
                            {config.orderAgent.agentTone === "friendly"
                              ? "Thank you so much! Please provide your name and delivery address, and we'll dispatch it quickly."
                              : config.orderAgent.agentTone === "concise"
                              ? "Thank you. Now please enter your delivery address."
                              : "Thank you. Please enter your full name and complete delivery address (house/road number, area, and district)."}
                          </p>
                          <div className="text-[10px] text-neutral-500 bg-neutral-100 p-1.5 rounded-md mt-1 border border-neutral-200">
                            🚚 {config.orderAgent.deliveryNote || "Inside Dhaka ৳70, Outside Dhaka ৳130. Cash on Delivery (COD)."}
                          </div>
                        </div>
                      </div>

                      {/* Mock Drawer Input */}
                      <div className="p-2.5 bg-white border-t border-neutral-100">
                        <div className="flex items-center gap-1.5 bg-neutral-50 border border-neutral-200 rounded-xl px-2.5 py-1.5 text-xs text-neutral-400">
                          <span className="flex-1 truncate text-[11px]">
                            Enter your address...
                          </span>
                          <div className="w-6 h-6 rounded-lg bg-neutral-900 flex items-center justify-center text-white shrink-0 text-[10px]">
                            ➤
                          </div>
                        </div>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="px-6 py-3 bg-purple-700 hover:bg-purple-800 text-white font-bold text-sm rounded-xl transition-all shadow-md disabled:opacity-60 cursor-pointer flex items-center gap-2"
            >
              {saving ? (
                <>
                  <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  <span>Saving...</span>
                </>
              ) : (
                <span>Save Settings</span>
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

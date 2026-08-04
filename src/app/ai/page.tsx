import { availableModels } from "@/lib/models";
import Chat from "./chat";

// Model availability depends on runtime secrets (provider API keys). This page
// MUST render per-request so newly-added keys show up immediately — a static
// prerender would freeze the model list at build time.
export const dynamic = "force-dynamic";

export default function AiPage() {
  const models = availableModels();
  return <Chat models={models} />;
}

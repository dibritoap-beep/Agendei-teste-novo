import {
  handleAnalyzeMeetingOptions,
  handleAnalyzeMeetingRequest,
} from "./functions/api/analyze-meeting";

interface AssetsBinding {
  fetch(request: Request | URL | string): Promise<Response>;
}

export interface WorkerEnv {
  GEMINI_API_KEY?: string;
  ASSETS?: AssetsBinding;
}

const jsonResponse = (body: Record<string, unknown>, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const method = request.method.toUpperCase();

    if (pathname === "/api/analyze-meeting" || pathname === "/analyze-meeting") {
      if (method === "OPTIONS") {
        return handleAnalyzeMeetingOptions();
      }
      if (method === "POST") {
        return handleAnalyzeMeetingRequest(request, env);
      }
      return jsonResponse({ error: "Método não permitido." }, 405);
    }

    if (pathname === "/api/health" || pathname === "/health") {
      return jsonResponse({
        status: "ok",
        runtime: "cloudflare-worker",
        hasGeminiKey: Boolean(env?.GEMINI_API_KEY?.trim()),
      });
    }

    if (pathname.startsWith("/api/")) {
      return jsonResponse({ error: "Rota de API não encontrada no Worker." }, 404);
    }

    if (env?.ASSETS && typeof env.ASSETS.fetch === "function") {
      const assetResponse = await env.ASSETS.fetch(request);
      if (assetResponse.status !== 404) {
        return assetResponse;
      }

      // Retorno SPA para a página inicial (index.html) em rotas do cliente
      if (method === "GET" || method === "HEAD") {
        const indexUrl = new URL("/index.html", url.origin);
        return env.ASSETS.fetch(
          new Request(indexUrl.toString(), {
            method,
            headers: request.headers,
          })
        );
      }
      return assetResponse;
    }

    return new Response("Not Found", { status: 404 });
  },
};

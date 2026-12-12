const SESSION_COOKIE = "patio_session";
const SESSION_DAYS = 7;
const PBKDF2_ITERATIONS = 310000;

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers }
  });
}
function b64(bytes) {
  let s = "";
  for (const byte of new Uint8Array(bytes)) s += String.fromCharCode(byte);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function unb64(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
async function sha256(value) {
  return b64(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}
async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: unb64(salt), iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    key, 256
  );
  return b64(bits);
}
function cookieValue(request, name) {
  const header = request.headers.get("Cookie") || "";
  const item = header.split(";").map(x => x.trim()).find(x => x.startsWith(name + "="));
  return item ? decodeURIComponent(item.slice(name.length + 1)) : null;
}
function sessionCookie(token, maxAge = SESSION_DAYS * 86400) {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}
function clearCookie() {
  return `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
}
function validEmail(email) {
  return typeof email === "string" && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}
function cleanText(value, max = 160) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}
async function createSession(db, userId) {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = b64(bytes);
  const tokenHash = await sha256(token);
  const expires = Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400;
  await db.prepare("INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)")
    .bind(crypto.randomUUID(), userId, tokenHash, expires).run();
  return token;
}
async function currentUser(request, env) {
  const token = cookieValue(request, SESSION_COOKIE);
  if (!token) return null;
  const tokenHash = await sha256(token);
  const now = Math.floor(Date.now() / 1000);
  const row = await env.DB.prepare(`
    SELECT u.id, u.email, u.name, u.role, u.company_id, u.active,
           c.name AS company_name, c.brands AS company_brands
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    JOIN companies c ON c.id = u.company_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1
  `).bind(tokenHash, now).first();
  if (!row) return null;
  return {
    id: row.id, email: row.email, name: row.name, role: row.role,
    companyId: row.company_id, companyName: row.company_name,
    brands: JSON.parse(row.company_brands || "[]")
  };
}
function requireUser(user) {
  return user ? null : json({ error: "Faça login para continuar." }, 401);
}
async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (!path.startsWith("/api/")) return json({ error: "Rota não encontrada." }, 404);
  if (request.method !== "GET") {
    const origin = request.headers.get("Origin");
    if (origin && new URL(origin).host !== url.host) return json({ error: "Origem não permitida." }, 403);
  }

  if (path === "/api/health" && request.method === "GET") return json({ status: "ok", app: "Patio API" });

  if (path === "/api/auth/register" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    const companyName = cleanText(body.companyName, 120);
    const name = cleanText(body.name, 120);
    const email = cleanText(body.email, 254).toLowerCase();
    const password = typeof body.password === "string" ? body.password : "";
    const brands = Array.isArray(body.brands) ? body.brands.map(x => cleanText(x, 60)).filter(Boolean).slice(0, 30) : [];
    if (!companyName || !name || !validEmail(email) || password.length < 10 || password.length > 128) {
      return json({ error: "Informe empresa, nome, e-mail válido e senha com pelo menos 10 caracteres." }, 400);
    }
    const exists = await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
    if (exists) return json({ error: "Não foi possível criar a conta com esses dados." }, 409);
    const companyId = crypto.randomUUID();
    const userId = crypto.randomUUID();
    const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
    const hash = await passwordHash(password, salt);
    try {
      await env.DB.batch([
        env.DB.prepare("INSERT INTO companies (id, name, brands) VALUES (?, ?, ?)").bind(companyId, companyName, JSON.stringify(brands)),
        env.DB.prepare("INSERT INTO users (id, company_id, name, email, password_hash, password_salt, role) VALUES (?, ?, ?, ?, ?, ?, 'owner')")
          .bind(userId, companyId, name, email, hash, salt)
      ]);
      const token = await createSession(env.DB, userId);
      return json({ user: { id: userId, name, email, role: "owner", companyName, brands } }, 201, { "set-cookie": sessionCookie(token) });
    } catch {
      return json({ error: "Não foi possível concluir o cadastro. Tente novamente." }, 500);
    }
  }

  if (path === "/api/auth/login" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    const email = cleanText(body.email, 254).toLowerCase();
    const password = typeof body.password === "string" ? body.password : "";
    if (!validEmail(email) || !password) return json({ error: "E-mail ou senha inválidos." }, 400);
    const row = await env.DB.prepare("SELECT id, password_hash, password_salt, active FROM users WHERE email = ?").bind(email).first();
    if (!row || !row.active) return json({ error: "E-mail ou senha inválidos." }, 401);
    const candidate = await passwordHash(password, row.password_salt);
    if (candidate !== row.password_hash) return json({ error: "E-mail ou senha inválidos." }, 401);
    const token = await createSession(env.DB, row.id);
    return json({ user: await currentUser(new Request(request.url, { headers: { Cookie: sessionCookie(token).split(";")[0] } }), env) }, 200, { "set-cookie": sessionCookie(token) });
  }

  if (path === "/api/auth/logout" && request.method === "POST") {
    const token = cookieValue(request, SESSION_COOKIE);
    if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
    return json({ ok: true }, 200, { "set-cookie": clearCookie() });
  }

  const user = await currentUser(request, env);
  const unauthorized = requireUser(user);
  if (unauthorized) return unauthorized;

  if (path === "/api/auth/me" && request.method === "GET") return json({ user });

  if (path === "/api/clients" && request.method === "GET") {
    const { results } = await env.DB.prepare(
      "SELECT id, name, phone, email, notes, stage, created_at, updated_at FROM clients WHERE company_id = ? ORDER BY updated_at DESC LIMIT 500"
    ).bind(user.companyId).all();
    return json({ clients: results });
  }

  if (path === "/api/clients" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    const name = cleanText(body.name, 120);
    if (!name) return json({ error: "O nome do cliente é obrigatório." }, 400);
    const id = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO clients (id, company_id, created_by, name, phone, email, notes, stage) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(id, user.companyId, user.id, name, cleanText(body.phone, 40), cleanText(body.email, 254), cleanText(body.notes, 2000), cleanText(body.stage, 40) || "Novo").run();
    return json({ id, ok: true }, 201);
  }

  if (path === "/api/ai/sales-coach" && request.method === "POST") {
    if (!env.AI) return json({ error: "A IA ainda não está configurada neste ambiente." }, 503);
    const body = await request.json().catch(() => ({}));
    const product = cleanText(body.productDetails, 5000);
    const situation = cleanText(body.customerSituation, 3000);
    const question = cleanText(body.question, 2000);
    if (!question) return json({ error: "Descreva sua dúvida sobre a venda." }, 400);
    const prompt = `Você é o assistente de vendas Pátio. Personalidade equilibrada e respostas de tamanho adaptável. Ajude o vendedor com clareza, ética e foco na necessidade do cliente. Não invente características, preços, condições, garantias ou dados do veículo. Use apenas os detalhes fornecidos; se faltar informação, diga o que precisa ser confirmado com a loja. Não prometa aprovação de crédito nem pressione o cliente.\n\nEMPRESA: ${user.companyName}\nMARCAS: ${user.brands.join(", ") || "não informadas"}\nDETALHES DO PRODUTO INFORMADOS PELO VENDEDOR:\n${product || "não informados"}\nSITUAÇÃO DO CLIENTE:\n${situation || "não informada"}\nDÚVIDA DO VENDEDOR:\n${question}\n\nResponda em português brasileiro com uma orientação prática e, quando útil, uma sugestão de frase para o vendedor usar.`;
    const result = await env.AI.run("@cf/meta/llama-3.1-8b-instruct", { messages: [{ role: "user", content: prompt }], max_tokens: 700 });
    return json({ answer: result.response || "Não consegui gerar uma resposta agora." });
  }

  if (path === "/api/team" && request.method === "GET") {
    if (!["owner", "admin"].includes(user.role)) return json({ error: "Apenas administradores podem consultar a equipe." }, 403);
    const { results } = await env.DB.prepare("SELECT id, name, email, role, active, created_at FROM users WHERE company_id = ? ORDER BY created_at")
      .bind(user.companyId).all();
    return json({ members: results });
  }

  if (path === "/api/team/deactivate" && request.method === "POST") {
    if (!["owner", "admin"].includes(user.role)) return json({ error: "Apenas administradores podem gerenciar a equipe." }, 403);
    const body = await request.json().catch(() => ({}));
    const targetId = cleanText(body.userId, 80);
    if (!targetId || targetId === user.id) return json({ error: "Não é possível desativar esta conta." }, 400);
    const target = await env.DB.prepare("SELECT id, role FROM users WHERE id = ? AND company_id = ?").bind(targetId, user.companyId).first();
    if (!target || target.role === "owner" || (user.role === "admin" && target.role === "admin")) return json({ error: "Usuário não encontrado ou sem permissão." }, 403);
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET active = 0 WHERE id = ? AND company_id = ?").bind(targetId, user.companyId),
      env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(targetId)
    ]);
    return json({ ok: true, message: "Acesso revogado. Os dados da empresa foram preservados." });
  }

  return json({ error: "Rota não encontrada." }, 404);
}

export default {
  async fetch(request, env) {
    try { return await handle(request, env); }
    catch (error) {
      console.error("Pátio API error:", error);
      return json({ error: "Erro interno. Tente novamente." }, 500);
    }
  }
};

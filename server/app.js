import { createMapProxy } from "./map-proxy.js";
import express from "express";
import session from "express-session";
import { rateLimit } from "express-rate-limit";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { loadContent, ContentError } from "../lib/content.js";
import { SessionStore, verifyPassword } from "./auth.js";
import { createLocationLookup, LocationLookupError } from "./location-lookup.js";

export async function createApp({ root = fileURLToPath(new URL("../", import.meta.url)), editor = null,
  basemapDir = process.env.BASEMAP_DIR || path.join(root, "assets/basemaps/generated"), basemapVersion = "development",
  passwordHash = "", sessionSecret = "", origin = "http://localhost:8000", production = false,
  revision = "development", mapProxy = null, loginLimit = 10, published = null, locationLookup = createLocationLookup() } = {}) {
  const content = published ? (await published.snapshot()).content : await loadContent(path.join(root, "info"));
  const app = express();
  app.disable("x-powered-by");
  const maps = mapProxy || createMapProxy({ origin });
  app.locals.closeMaps = () => maps.close();
  if (production) app.set("trust proxy", "loopback");
  app.use((_req, res, next) => {
    res.set({ "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "same-origin",
      "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'" }); next();
  });
  app.use("/map-data", (req, res) => {
    if (!["GET", "HEAD"].includes(req.method)) return res.sendStatus(405);
    return maps.serve(req, res);
  });
  app.get("/api/health", (_req, res) => res.set("Cache-Control", "no-store").json({ ok: true, revision }));
  app.get("/api/content", async (_req, res) => {
    const live = published ? await published.snapshot() : null;
    const current = live?.content || (production ? content : await loadContent(path.join(root, "info")));
    res.set("Cache-Control", "no-store").json({ regions: current.regions, revision: live?.revision || revision, appRevision: revision, basemapVersion });
  });
  const router = express.Router();
  app.use("/api/editor", router);
  router.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
  router.use((_req, _res, next) => {
    if (!editor) throw new ContentError("The editor is not configured on this server.", 503);
    next();
  });
  if (editor) {
    if (!/^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/u.test(passwordHash) || sessionSecret.length < 32) {
      throw new Error("Configure a password hash and a session secret of at least 32 characters.");
    }
    if (production && !origin.startsWith("https://")) throw new Error("Production APP_ORIGIN must use HTTPS.");
    router.use(express.json({ limit: "384kb", strict: true }));
    router.use(session({ name: "dance_session", secret: sessionSecret, store: new SessionStore(),
      resave: false, saveUninitialized: false,
      cookie: { httpOnly: true, secure: production, sameSite: "strict", maxAge: 8 * 60 * 60 * 1000, path: "/api/editor" } }));
    router.use((req, _res, next) => {
      if (!["GET", "HEAD"].includes(req.method) && (req.get("Origin") !== origin || !req.is("application/json"))) {
        throw new ContentError("This request must come from the editor on this site.", 403);
      }
      next();
    });
    router.post("/login", rateLimit({ windowMs: 15 * 60 * 1000, limit: loginLimit, standardHeaders: "draft-8", legacyHeaders: false,
      message: { error: "Too many login attempts. Try again in 15 minutes." } }), async (req, res, next) => {
      if (!await verifyPassword(req.body?.password, passwordHash)) throw new ContentError("Incorrect password.", 401);
      req.session.regenerate((error) => {
        if (error) return next(error);
        req.session.authenticated = true;
        req.session.csrf = randomBytes(32).toString("hex");
        req.session.save((saveError) => saveError ? next(saveError) : res.json({ csrf: req.session.csrf }));
      });
    });
    router.use((req, _res, next) => {
      if (!req.session.authenticated) throw new ContentError("Log in to edit the National Dance Ministry Map.", 401);
      if (!["GET", "HEAD"].includes(req.method)) {
        const supplied = Buffer.from(req.get("X-CSRF-Token") || "");
        const expected = Buffer.from(req.session.csrf);
        if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new ContentError("Your editor session changed. Log in again.", 403);
      }
      next();
    });
    router.get("/session", (req, res) => res.json({ csrf: req.session.csrf }));
    router.post("/logout", (req, res, next) => req.session.destroy((error) => {
      if (error) return next(error);
      res.clearCookie("dance_session", { path: "/api/editor" }).json({ ok: true });
    }));
    router.get("/status", rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: "draft-8", legacyHeaders: false }),
      async (req, res) => res.json(await editor.status(req.query.id)));
    router.use(rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: "draft-8", legacyHeaders: false,
      message: { error: "Too many editor requests. Try again in a minute." } }));
    router.get("/content", async (_req, res) => res.json(await editor.snapshot()));
    router.post("/find-location", rateLimit({ windowMs: 60_000, limit: 10, standardHeaders: "draft-8", legacyHeaders: false,
      message: { error: "Too many location searches. Wait a minute, or enter the location manually." } }), async (req, res) => {
      const { query, region, subregion = null, hint = "", greekQuery = "", includeWikipedia = false } = req.body || {};
      if (typeof query !== "string" || (!query.trim() && !String(greekQuery || "").trim() && !String(hint || "").trim()) || query.length > 200 || typeof region !== "string" ||
          (subregion !== null && typeof subregion !== "string") || typeof includeWikipedia !== "boolean" ||
          typeof hint !== "string" || hint.length > 200 || typeof greekQuery !== "string" || greekQuery.length > 200) {
        throw new ContentError("Enter a place name and select its region before searching.", 400);
      }
      const { records } = await editor.snapshot();
      if (!records.some(r => r.type === "region" && r.path === `regions/${region}`) ||
          (subregion && !records.some(r => r.type === "subregion" && r.path === `subregions/${subregion}` && r.metadata.region === region))) {
        throw new ContentError("The selected region or subregion is unavailable. Refresh map content before searching.", 400);
      }
      try { res.json(await locationLookup({ query, region, subregion, hint, greekQuery, includeWikipedia }, records)); }
      catch (error) {
        throw new ContentError(error instanceof LocationLookupError ? error.message : "Location lookup is unavailable. Enter the details manually or retry shortly.", 503);
      }
    });
    router.post("/preview", async (req, res) => res.json(await editor.preview(req.body)));
    router.post("/submit", async (req, res) => res.json(await editor.submit(req.body)));
  }
  app.use("/editor", (_req, res, next) => {
    res.set({ "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'" }); next();
  }, express.static(path.join(root, "editor"), { dotfiles: "deny" }));
  app.use("/basemaps", express.static(basemapDir, { dotfiles: "deny", index: false, immutable: true, maxAge: "1y" }));
  for (const directory of ["assets", "vendor"]) {
    app.use(`/${directory}`, express.static(path.join(root, directory), { dotfiles: "deny", index: false, maxAge: "1h" }));
  }
  for (const filename of ["index.html", "app.js", "styles.css", "region-presentation.js", "map-styles.js"]) {
    app.get(filename === "index.html" ? ["/", "/index.html"] : `/${filename}`, (_req, res) => res.sendFile(filename, { root, dotfiles: "deny" }));
  }
  app.use((_req, res) => res.status(404).json({ error: "Not found." }));
  app.use((error, _req, res, _next) => {
    const known = error instanceof ContentError;
    const status = known ? error.status : error.type === "entity.too.large" ? 413 : error instanceof SyntaxError ? 400 : 500;
    if (status === 500) console.error("Request failed; inspect application configuration and retry.");
    res.status(status).json({ error: known ? error.message : status === 413 ? "The submission is too large." : status === 400 ? "Invalid JSON request." : "The request failed. Check server logs.",
      ...(error.branch ? { branch: error.branch } : {}) });
  });
  return app;
}

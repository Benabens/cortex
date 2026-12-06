import { NextResponse } from "next/server";
import { adminWriteGate, adminNoSuchMethod } from "@/lib/admin/guard";
import { auditSqlQuery, runReadOnlySql } from "@/lib/admin/sql-run";
import { MAX_SQL_CHARS } from "@/lib/admin/sql-guard";
import { apiError } from "@/lib/i18n/api-error";
import { readJson, withBodyLimit } from "@/lib/upload-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PER_MINUTE = 30;
let window: number[] = [];

/**
 * Page « Données » : une requête en lecture seule (propriétaire seulement, même origine, JSON borné).
 * Refus du garde, du plan ou de la base : 422 avec la barrière et la raison. Chaque requête est notée
 * au journal d'audit ; 30 par minute au plus.
 */
export const POST = withBodyLimit(async function POST(req: Request) {
  const gate = await adminWriteGate(req);
  if ("denied" in gate) return gate.denied;
  const body = (await readJson(req, null)) as { sql?: unknown } | null;
  const sql = typeof body?.sql === "string" ? body.sql : null;
  if (sql === null || sql.length > MAX_SQL_CHARS * 2) return apiError(req, "admin_sql_missing", 400);
  const now = Date.now();
  window = window.filter((t) => now - t < 60_000);
  if (window.length >= PER_MINUTE) return apiError(req, "rate_limited", 429);
  window.push(now);
  const outcome = await runReadOnlySql(sql);
  await auditSqlQuery(gate.owner, sql, outcome);
  return NextResponse.json(outcome, { status: outcome.ok ? 200 : 422, headers: { "cache-control": "no-store" } });
});

// Toute autre méthode : 404 comme une adresse inconnue (lib/admin/guard).
export const GET = adminNoSuchMethod;
export const PUT = adminNoSuchMethod;
export const PATCH = adminNoSuchMethod;
export const DELETE = adminNoSuchMethod;
export const OPTIONS = adminNoSuchMethod;

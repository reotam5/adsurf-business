import { applyEntry, getLotBalances, totalBalance } from "../node-billing/ledger.js";
import { listPlanSales, savePlanSaleDraft, publishPlanSale } from "../node-billing/plan-sales.js";
import { PLAN_VALUES, type ValuePlanKey } from "../node-billing/plan-value-policy.js";
import { getTestStripe } from "../node-billing/stripe.js";
import type { FastifyInstance } from "fastify";
import { db } from "../db/index.js";
import { sql } from "drizzle-orm";
import { requireUser, requireAdmin } from "./access.js";
import { refreshAdminState, currentModelEnabled, currentNodeTypeEnabled } from "./admin-state.js";
import { STUDIO_MODELS, NODE_TYPES } from "./catalog.js";
import { StudioError } from "./types.js";
const n = (x: unknown) => Number(x ?? 0);
const date = (x: unknown) => (x ? new Date(String(x)).toISOString() : null);

async function principal(req: any) {
  await refreshAdminState();
  const u = await requireUser(req);
  requireAdmin(u);
  return u;
}

function modelDto(m: (typeof STUDIO_MODELS)[number], flags: any = {}) {
  const configured = m.executable && m.execution !== "none";
  return {
    id: m.id,
    label: m.label,
    maker: m.maker ?? "",
    makerGroup: m.makerGroup ?? "",
    kind: m.kind,
    enabled: currentModelEnabled(m.id),
    maxPreview: flags.max_preview === true,
    freeImageEligible: flags.free_image_eligible === true,
    configured,
    readiness: configured ? "configured_unverified" : "not_configured",
    readinessNote: configured ? "設定済み・実プロバイダー未検証" : "未設定",
    executable: m.executable,
    selectable: m.selectable !== false,
  };
}

async function settings() {
  const r = await db.execute(sql`SELECT value_int FROM studio_admin_settings WHERE key='usage_reward_bps'`);
  const e = await db.execute(sql`SELECT value_int FROM studio_admin_settings WHERE key='nav_explore_enabled'`);
  return {
    usageRewardPercent: n(r[0]?.value_int ?? 1000) / 100,
    exploreEnabled: n(e[0]?.value_int ?? 0) === 1,
    admins: await admins(),
  };
}

async function admins() {
  const r = await db.execute(
    sql`SELECT u.id,u.email,u.name,a.created_at FROM studio_admin_memberships a JOIN "user" u ON u.id=a.user_id ORDER BY a.created_at,u.id`,
  );
  return r.map((x: any) => ({ id: x.id, email: x.email, name: x.name, createdAt: date(x.created_at) }));
}

export function registerAdminControlRoutes(app: FastifyInstance) {
  app.post("/api/studio/admin/users/:id/access", async (req: any) => {
    const actor = await principal(req),
      body = req.body ?? {},
      id = String(req.params.id),
      adjustmentId = body.adjustmentId;
    if (
      !/^[a-f0-9-]{36}$/i.test(String(adjustmentId)) ||
      !["plan_intro", "plan_mid", "plan_pro", "none"].includes(body.planKey) ||
      !Number.isSafeInteger(body.credits) ||
      body.credits < 0 ||
      body.credits > 100000000 ||
      !Number.isSafeInteger(body.expectedCredits) ||
      typeof body.reason !== "string" ||
      body.reason.trim().length < 3 ||
      body.reason.length > 500
    )
      throw new StudioError(400, "invalid_adjustment", "プラン・残高・理由を確認してください。");
    const until = body.planKey === "none" ? null : new Date(body.activeUntil);
    if (
      until &&
      (!Number.isFinite(until.getTime()) ||
        until.getTime() <= Date.now() ||
        until.getTime() > Date.now() + 366 * 86400000)
    )
      throw new StudioError(400, "invalid_expiry", "有効期限は1年以内の未来を指定してください。");
    const request = {
      userId: id,
      planKey: body.planKey,
      activeUntil: until?.toISOString() ?? null,
      credits: body.credits,
      expectedCredits: body.expectedCredits,
      expectedPlanKey: body.expectedPlanKey ?? null,
      expectedActiveUntil: body.expectedActiveUntil ?? null,
      reason: body.reason.trim(),
    };
    return db.transaction(async (tx) => {
      const target = await tx.execute(sql`SELECT id FROM "user" WHERE id=${id} FOR NO KEY UPDATE`);
      if (!target.length) throw new StudioError(404, "user_not_found", "ユーザーが見つかりません。");
      const prior = await tx.execute(
        sql`SELECT actor_id,request,after_state FROM studio_admin_access_adjustments WHERE id=${adjustmentId}::uuid`,
      );
      if (prior.length) {
        if (
          prior[0].actor_id !== actor.id ||
          JSON.stringify(Object.entries(prior[0].request as Record<string, unknown>).sort()) !==
            JSON.stringify(Object.entries(request).sort())
        )
          throw new StudioError(409, "adjustment_conflict", "同じ操作IDの内容が一致しません。");
        return { adjustmentId, state: prior[0].after_state, alreadyApplied: true };
      }

      await tx.execute(
        sql`INSERT INTO studio_billing_customers(user_id) VALUES(${id}) ON CONFLICT(user_id) DO NOTHING`,
      );
      const rows = await tx.execute(
          sql`SELECT plan_key,plan_current_period_end,stripe_subscription_id,access_source FROM studio_billing_customers WHERE user_id=${id} FOR UPDATE`,
        ),
        row = rows[0];
      const active =
        row?.plan_current_period_end && new Date(row.plan_current_period_end as string).getTime() > Date.now();
      const planKey = active ? row.plan_key : null,
        activeUntil = active ? new Date(row.plan_current_period_end as string).toISOString() : null;
      const lots = await getLotBalances(tx, id),
        credits = totalBalance(lots);
      if (
        credits !== body.expectedCredits ||
        planKey !== (body.expectedPlanKey ?? null) ||
        activeUntil !== (body.expectedActiveUntil ?? null)
      )
        throw new StudioError(409, "state_changed", "ユーザー情報が更新されました。再読み込みして確認してください。");
      const planChanged =
        planKey !== (body.planKey === "none" ? null : body.planKey) || activeUntil !== (until?.toISOString() ?? null);
      if (planChanged && row?.stripe_subscription_id)
        throw new StudioError(
          409,
          "stripe_managed_account",
          "Stripe管理のプランはこの画面から変更できません。請求管理を使用してください。",
        );
      const before = { planKey, activeUntil, credits, accessSource: row?.access_source ?? null };
      if (planChanged)
        await tx.execute(
          sql`INSERT INTO studio_billing_customers(user_id,plan_key,plan_current_period_end,cancel_at_period_end,plan_grant_pending,access_source) VALUES(${id},${body.planKey === "none" ? null : body.planKey},${until?.toISOString() ?? null}::timestamp,false,false,'manual_admin') ON CONFLICT(user_id) DO UPDATE SET plan_key=excluded.plan_key,plan_current_period_end=excluded.plan_current_period_end,cancel_at_period_end=false,plan_grant_pending=false,access_source='manual_admin',updated_at=now()`,
        );
      const delta = body.credits - credits;
      if (delta)
        await applyEntry(tx, {
          userId: id,
          lot: "pack",
          amount: delta,
          entryType: "admin_adjustment",
          idempotencyKey: "admin-adjustment:" + adjustmentId,
          refType: "admin_adjustment",
          refId: adjustmentId,
          metadata: { actorId: actor.id, reason: body.reason.trim(), before: credits, after: body.credits },
        });
      const after = {
        planKey: body.planKey === "none" ? null : body.planKey,
        activeUntil: until?.toISOString() ?? null,
        credits: body.credits,
        accessSource: planChanged ? "manual_admin" : row.access_source,
      };
      await tx.execute(
        sql`INSERT INTO studio_admin_access_adjustments(id,actor_id,user_id,reason,request,before_state,after_state) VALUES(${adjustmentId}::uuid,${actor.id},${id},${body.reason.trim()},${JSON.stringify(request)}::jsonb,${JSON.stringify(before)}::jsonb,${JSON.stringify(after)}::jsonb)`,
      );
      return { adjustmentId, state: after, alreadyApplied: false };
    });
  });
  app.get("/api/studio/admin/free-image-models", async (req) => {
    await principal(req);
    const rows = await db.execute(
      sql`SELECT plan_key,model_id FROM studio_plan_free_image_models ORDER BY plan_key,model_id`,
    );
    return {
      plans: (Object.keys(PLAN_VALUES) as ValuePlanKey[]).map((key) => ({
        planKey: key,
        modelIds: rows.filter((r: any) => r.plan_key === key).map((r: any) => String(r.model_id)),
      })),
    };
  });
  app.put("/api/studio/admin/free-image-models/:key", async (req: any) => {
    await principal(req);
    const key = req.params.key,
      ids = req.body?.modelIds;
    if (
      !Object.hasOwn(PLAN_VALUES, key) ||
      !Array.isArray(ids) ||
      ids.length > 100 ||
      ids.some((id: unknown) => typeof id !== "string") ||
      new Set(ids).size !== ids.length
    )
      throw new StudioError(400, "invalid_request", "対象モデルを確認してください。");
    for (const id of ids) {
      const model = STUDIO_MODELS.find((m) => m.id === id);
      if (
        !model ||
        model.kind !== "image" ||
        !model.executable ||
        model.execution === "none" ||
        model.selectable === false
      )
        throw new StudioError(400, "invalid_request", "実行可能な画像モデルのみ選択できます。");
    }

    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${String("trial_models_")}||${key}))`);
      await tx.execute(sql`DELETE FROM studio_plan_free_image_models WHERE plan_key=${key}`);
      for (const id of ids)
        await tx.execute(sql`INSERT INTO studio_plan_free_image_models(plan_key,model_id) VALUES(${key},${id})`);
    });
    return { planKey: key, modelIds: ids };
  });
  app.get("/api/studio/admin/plan-sales", async (req) => {
    await principal(req);
    return listPlanSales();
  });
  app.put("/api/studio/admin/plan-sales/:key/draft", async (req: any) => {
    await principal(req);
    return { draft: await savePlanSaleDraft(req.params.key, req.body) };
  });
  app.post("/api/studio/admin/plan-sales/:key/publish", async (req: any) => {
    await principal(req);
    if (process.env.STUDIO_PLAN_SALE_PUBLISH_ENABLED !== "1")
      throw new StudioError(503, "publish_disabled", "価格公開はまだ有効になっていません。");
    if (typeof req.body?.saleId !== "string")
      throw new StudioError(400, "sale_review_required", "確認した下書きを指定してください。");
    return publishPlanSale(await getTestStripe(), req.params.key, req.body.saleId);
  });

  app.get("/api/studio/admin/settings", async (req) => {
    await principal(req);
    return settings();
  });
  app.patch("/api/studio/admin/settings", async (req: any) => {
    const u = await principal(req),
      p = req.body?.usageRewardPercent,
      ex = req.body?.exploreEnabled;
    if (p === undefined && ex === undefined)
      throw new StudioError(400, "invalid_request", "変更する設定を指定してください。");
    if (p !== undefined) {
      if (
        typeof p !== "number" ||
        !Number.isFinite(p) ||
        p < 0 ||
        p > 100 ||
        Math.abs(p * 100 - Math.round(p * 100)) > 0.00001
      )
        throw new StudioError(400, "invalid_reward_rate", "割合は0から100まで、小数点以下2桁以内で入力してください。");
      await db.execute(
        sql`INSERT INTO studio_admin_settings(key,value_int,updated_by) VALUES('usage_reward_bps',${Math.round(p * 100)},${u.id}) ON CONFLICT(key) DO UPDATE SET value_int=excluded.value_int,updated_by=excluded.updated_by,updated_at=now()`,
      );
    }

    if (ex !== undefined) {
      if (typeof ex !== "boolean") throw new StudioError(400, "invalid_request", "exploreEnabled は真偽値です。");
      await db.execute(
        sql`INSERT INTO studio_admin_settings(key,value_int,updated_by) VALUES('nav_explore_enabled',${ex ? 1 : 0},${u.id}) ON CONFLICT(key) DO UPDATE SET value_int=excluded.value_int,updated_by=excluded.updated_by,updated_at=now()`,
      );
    }

    return settings();
  });
  app.get("/api/studio/admin/admins", async (req) => {
    await principal(req);
    return { admins: await admins() };
  });
  app.post("/api/studio/admin/admins", async (req: any) => {
    const u = await principal(req),
      email = String(req.body?.email ?? "")
        .trim()
        .toLowerCase();
    if (!email || email.length > 320) throw new StudioError(400, "invalid_email", "メールアドレスを確認してください。");
    const matches = await db.execute(sql`SELECT id,email,name,email_verified FROM "user" WHERE lower(email)=${email}`);
    if (matches.length !== 1 || matches[0]?.email_verified !== true)
      throw new StudioError(
        404,
        "verified_account_required",
        "登録済みでメール確認済みのアカウントを指定してください。",
      );
    const target = matches[0];
    const inserted = await db.execute(
      sql`INSERT INTO studio_admin_memberships(user_id,added_by) VALUES(${String(target.id)},${u.id}) ON CONFLICT DO NOTHING RETURNING user_id`,
    );
    await refreshAdminState();
    return { admin: (await admins()).find((a) => a.id === target.id), alreadyAdmin: inserted.length === 0 };
  });
  app.get("/api/studio/admin/node-types", async (req) => {
    await principal(req);
    return {
      nodeTypes: NODE_TYPES.filter((t) => t.role !== "generation" && !STUDIO_MODELS.some((m) => m.kind === t.kind)).map(
        (t) => ({ kind: t.kind, enabled: currentNodeTypeEnabled(t.kind) }),
      ),
    };
  });
  app.patch("/api/studio/admin/node-types/:kind", async (req: any) => {
    const user = await principal(req),
      type = NODE_TYPES.find(
        (t) => t.kind === req.params.kind && t.role !== "generation" && !STUDIO_MODELS.some((m) => m.kind === t.kind),
      );
    if (!type) throw new StudioError(404, "node_type_not_found", "ノードの種類が見つかりません。");
    if (typeof req.body?.enabled !== "boolean") throw new StudioError(400, "invalid_request", "enabled は真偽値です。");
    await db.execute(
      sql`INSERT INTO studio_admin_settings(key,value_int,updated_by) VALUES(${"node_type_enabled:" + type.kind},${req.body.enabled ? 1 : 0},${user.id}) ON CONFLICT(key) DO UPDATE SET value_int=excluded.value_int,updated_by=excluded.updated_by,updated_at=now()`,
    );
    await refreshAdminState();
    return { nodeType: { kind: type.kind, enabled: currentNodeTypeEnabled(type.kind) } };
  });
  app.get("/api/studio/admin/models", async (req) => {
    await principal(req);
    const flags = await db.execute(
      sql`SELECT model_id,max_preview,free_image_eligible FROM studio_admin_model_overrides`,
    );
    return {
      models: STUDIO_MODELS.map((m) =>
        modelDto(
          m,
          flags.find((f: any) => f.model_id === m.id),
        ),
      ),
    };
  });
  app.patch("/api/studio/admin/models/:id", async (req: any) => {
    const u = await principal(req),
      model = STUDIO_MODELS.find((m) => m.id === req.params.id);
    if (!model) throw new StudioError(404, "model_not_found", "モデルが見つかりません。");
    if (typeof req.body?.enabled !== "boolean") throw new StudioError(400, "invalid_request", "enabled は真偽値です。");
    await db.execute(
      sql`INSERT INTO studio_admin_model_overrides(model_id,enabled,updated_by) VALUES(${model.id},${req.body.enabled},${u.id}) ON CONFLICT(model_id) DO UPDATE SET enabled=excluded.enabled,updated_by=excluded.updated_by,updated_at=now()`,
    );
    await refreshAdminState();
    const flags = await db.execute(
      sql`SELECT max_preview,free_image_eligible FROM studio_admin_model_overrides WHERE model_id=${model.id}`,
    );
    return { model: modelDto(model, flags[0]) };
  });
  app.patch("/api/studio/admin/models/:id/value-flags", async (req: any) => {
    const u = await principal(req),
      model = STUDIO_MODELS.find((m) => m.id === req.params.id);
    if (!model) throw new StudioError(404, "model_not_found", "モデルが見つかりません。");
    const body = req.body;
    if (!body || Object.keys(body).length !== 1 || typeof body.maxPreview !== "boolean")
      throw new StudioError(400, "invalid_request", "モデル設定を確認してください。");
    await db.execute(
      sql`INSERT INTO studio_admin_model_overrides(model_id,enabled,max_preview,updated_by) VALUES(${model.id},true,${body.maxPreview},${u.id}) ON CONFLICT(model_id) DO UPDATE SET max_preview=excluded.max_preview,updated_by=excluded.updated_by,updated_at=now()`,
    );
    await refreshAdminState();
    return { model: modelDto(model, { max_preview: body.maxPreview }) };
  });
  app.get("/api/studio/admin/users", async (req: any) => {
    await principal(req);
    const q = req.query ?? {},
      page = Math.max(1, Math.min(100000, n(q.page) || 1)) | 0,
      pageSize = Math.max(1, Math.min(100, n(q.pageSize) || 25)) | 0,
      needle = String(q.q ?? "").slice(0, 200),
      plan = String(q.plan ?? "all");
    const sorts: Record<string, string> = {
      email: "email",
      name: "name",
      credits: "credits",
      creditsUsed: "credits_used",
      plan: "plan_key",
      incentiveUsdMicros: "incentive_usd_micros",
      workflowCount: "workflow_count",
      generationCount: "generation_count",
      storageBytes: "storage_bytes",
      createdAt: "created_at",
    };
    const order = sorts[String(q.sort)] ?? "created_at",
      direction = q.direction === "asc" ? "ASC" : "DESC";
    if (!["all", "none", "plan_intro", "plan_mid", "plan_pro"].includes(plan))
      throw new StudioError(400, "invalid_filter", "プランを確認してください。");
    const base = sql`WITH directory AS(SELECT u.id,u.email,u.name,u.created_at,coalesce(b.credits,0)::bigint AS credits,coalesce(c.credits_used,0)::bigint AS credits_used,CASE WHEN bc.plan_current_period_end>now() THEN bc.plan_key ELSE NULL END AS plan_key,CASE WHEN bc.plan_current_period_end>now() THEN bc.plan_current_period_end ELSE NULL END AS active_until,coalesce(r.earned,0)::bigint AS incentive_usd_micros,coalesce(w.total,0)::bigint AS workflow_count,coalesce(g.total,0)::bigint AS generation_count,coalesce(s.bytes,0)::bigint AS storage_bytes FROM "user" u LEFT JOIN(SELECT user_id,sum(balance) credits FROM studio_billing_lots GROUP BY user_id)b ON b.user_id=u.id LEFT JOIN(SELECT user_id,greatest(0,-sum(amount)) credits_used FROM studio_billing_ledger WHERE entry_type IN('debit_generation','refund_generation') GROUP BY user_id)c ON c.user_id=u.id LEFT JOIN studio_billing_customers bc ON bc.user_id=u.id LEFT JOIN(SELECT r.creator_id,sum(r.amount_usd_micros) earned FROM studio_creator_usage_rewards r JOIN studio_billing_tickets t ON t.id=r.ticket_id WHERE t.status='settled' GROUP BY r.creator_id)r ON r.creator_id=u.id LEFT JOIN(SELECT owner_id,count(*) total FROM studio_workflows GROUP BY owner_id)w ON w.owner_id=u.id LEFT JOIN(SELECT user_id,count(*) total FROM studio_node_runs WHERE status='succeeded' GROUP BY user_id)g ON g.user_id=u.id LEFT JOIN(SELECT user_id,sum(size_bytes) bytes FROM studio_assets GROUP BY user_id)s ON s.user_id=u.id), filtered AS(SELECT * FROM directory WHERE (${needle}='' OR strpos(lower(email),lower(${needle}))>0 OR strpos(lower(name),lower(${needle}))>0) AND(${plan}='all' OR (${plan}='none' AND plan_key IS NULL) OR plan_key=${plan}))`;
    const counts = await db.execute(sql`${base} SELECT count(*) total FROM filtered`);
    const total = n(counts[0]?.total);
    const rows = await db.execute(
      sql`${base} SELECT * FROM filtered ORDER BY ${sql.raw(order)} ${sql.raw(direction)} NULLS LAST,id ASC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
    );
    return {
      users: rows.map((r: any) => ({
        id: r.id,
        email: r.email,
        name: r.name,
        credits: n(r.credits),
        creditsUsed: n(r.credits_used),
        planKey: r.plan_key ?? null,
        activeUntil: date(r.active_until),
        incentiveUsdMicros: n(r.incentive_usd_micros),
        workflowCount: n(r.workflow_count),
        generationCount: n(r.generation_count),
        storageBytes: n(r.storage_bytes),
        createdAt: date(r.created_at),
      })),
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
    };
  });
}

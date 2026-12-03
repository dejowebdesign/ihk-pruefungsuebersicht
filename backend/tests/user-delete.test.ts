// Soft-delete of user accounts — integration tests against the real Hono app.
//
// Covers the admin-only DELETE endpoint, login/session blocking, normal-list
// filtering, idempotent repeated requests and preservation of oral-exam history.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PrismaClient } from "@prisma/client";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { execSync } from "node:child_process";
import { setPrismaClient, disconnectPrisma } from "../src/db/prisma";
import { seedOralPool } from "../src/oral/seed";
import { createApp } from "../src/api/app";
import { SESSION_COOKIE, bootstrapAdmin } from "../src/auth/service";

const TEST_TOKEN = "user-delete-test-token-do-not-use-in-prod-0123456789";
const ADMIN_PW = "admin-passwort-123";
const EXAMINER_PW = "pruefer-passwort-456";

let dbPath: string;
let client: PrismaClient;
let app: ReturnType<typeof createApp>;

let adminId: string;
let secondAdminId: string;
let examinerId: string;
let examinerCookie: string;
let examId: string;
let examBefore: Awaited<ReturnType<typeof loadExam>>;

beforeAll(async () => {
  dbPath = path.join(os.tmpdir(), `ihk-user-delete-test-${Date.now()}.db`);
  if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
  process.env.DATABASE_URL = `file:${dbPath}`;
  process.env.ADMIN_TOKEN = TEST_TOKEN;
  process.env.ADMIN_PASSWORD = ADMIN_PW;
  execSync("npx prisma db push --skip-generate --force-reset --accept-data-loss", {
    cwd: path.resolve(__dirname, ".."),
    stdio: "ignore",
    env: { ...process.env },
  });
  client = new PrismaClient();
  setPrismaClient(client);
  await seedOralPool(client);
  app = createApp();
  await bootstrapAdmin(client);

  for (const [username, role] of [
    ["second-admin", "admin"],
    ["del-examiner", "examiner"],
    ["other-examiner", "examiner"],
    ["victim-examiner", "examiner"],
  ] as const) {
    const res = await app.request("/api/users", {
      method: "POST",
      headers: { ...adminToken(), "Content-Type": "application/json" },
      body: JSON.stringify({ username, password: EXAMINER_PW, role }),
    });
    expect(res.status).toBe(201);
  }

  adminId = (await client.user.findUnique({ where: { username: "admin" } }))!.id;
  secondAdminId = (await client.user.findUnique({ where: { username: "second-admin" } }))!.id;
  examinerId = (await client.user.findUnique({ where: { username: "del-examiner" } }))!.id;
}, 120_000);

afterAll(async () => {
  await disconnectPrisma();
  if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
  delete process.env.ADMIN_PASSWORD;
});

async function login(username: string, password: string) {
  const res = await app.request("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const setCookie = res.headers.get("set-cookie") ?? "";
  const match = setCookie.match(new RegExp(`${SESSION_COOKIE}=([^;]+)`));
  return {
    res,
    cookie: match ? `${SESSION_COOKIE}=${match[1]}` : null,
  };
}

function asUser(cookie: string | null, path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers as Record<string, string> | undefined);
  if (cookie) headers.set("cookie", cookie);
  return Promise.resolve(app.request(path, { ...init, headers }));
}

const adminToken = () => ({ Authorization: `Bearer ${TEST_TOKEN}` });

async function loadExam() {
  return client.oralExam.findUnique({
    where: { id: examId },
    include: { items: { orderBy: { orderKey: "asc" } } },
  });
}

describe("user soft delete", () => {
  it("an administrator can delete an examiner and revoke their session", async () => {
    const { res: loginRes, cookie } = await login("del-examiner", EXAMINER_PW);
    expect(loginRes.status).toBe(200);
    examinerCookie = cookie!;

    const created = await asUser(cookie, "/api/oral/exams", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ candidateName: "Historische Prüfung" }),
    });
    expect(created.status).toBe(201);
    examId = ((await created.json()) as { examId: string }).examId;
    examBefore = await loadExam();
    expect(examBefore).not.toBeNull();

    const res = await app.request(`/api/users/${examinerId}`, {
      method: "DELETE",
      headers: adminToken(),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { user: { active: boolean } }).user.active).toBe(false);

    const row = await client.user.findUnique({ where: { id: examinerId } });
    expect(row).toBeTruthy();
    expect(row!.active).toBe(false);
    expect(row!.deletedAt).toBeInstanceOf(Date);
    expect(row!.disabledAt).toBeInstanceOf(Date);
  });

  it("a deleted user cannot log in", async () => {
    const { res } = await login("del-examiner", EXAMINER_PW);
    expect(res.status).toBe(401);
  });

  it("a deleted user's existing session cannot call protected endpoints", async () => {
    expect((await asUser(examinerCookie, "/api/auth/me")).status).toBe(401);
    expect((await asUser(examinerCookie, "/api/oral/exams")).status).toBe(401);
  });

  it("a deleted user disappears from the normal list and detail endpoint", async () => {
    const list = await app.request("/api/users", { headers: adminToken() });
    expect(list.status).toBe(200);
    const names = ((await list.json()) as { data: Array<{ username: string }> }).data.map(
      (u) => u.username,
    );
    expect(names).not.toContain("del-examiner");
    expect((await app.request(`/api/users/${examinerId}`, { headers: adminToken() })).status).toBe(
      404,
    );
  });

  it("a deleted user cannot be reactivated through a normal PATCH", async () => {
    const res = await app.request(`/api/users/${examinerId}`, {
      method: "PATCH",
      headers: { ...adminToken(), "Content-Type": "application/json" },
      body: JSON.stringify({ active: true }),
    });
    expect(res.status).toBe(404);
    const row = await client.user.findUnique({ where: { id: examinerId } });
    expect(row!.active).toBe(false);
    expect(row!.deletedAt).toBeInstanceOf(Date);
  });

  it("repeated delete requests leave a consistent soft-deleted row", async () => {
    const before = await client.user.findUnique({ where: { id: examinerId } });
    const res = await app.request(`/api/users/${examinerId}`, {
      method: "DELETE",
      headers: adminToken(),
    });
    expect(res.status).toBe(404);
    const after = await client.user.findUnique({ where: { id: examinerId } });
    expect(after).toEqual(before);
    expect(await client.user.count({ where: { username: "del-examiner" } })).toBe(1);
  });

  it("preserves the deleted user's historical exams, items and audit reference", async () => {
    const examAfter = await loadExam();
    expect(examAfter).toEqual(examBefore);
    expect(examAfter!.userId).toBe(examinerId);
    expect(examAfter!.items.length).toBeGreaterThan(0);
  });

  it("a normal examiner cannot delete users", async () => {
    const { cookie } = await login("other-examiner", EXAMINER_PW);
    const victim = await client.user.findUnique({ where: { username: "victim-examiner" } });
    const res = await asUser(cookie, `/api/users/${victim!.id}`, { method: "DELETE" });
    expect(res.status).toBe(403);
    const after = await client.user.findUnique({ where: { id: victim!.id } });
    expect(after!.active).toBe(true);
    expect(after!.deletedAt).toBeNull();
  });

  it("an administrator cannot delete their own account", async () => {
    const { cookie } = await login("admin", ADMIN_PW);
    const res = await asUser(cookie, `/api/users/${adminId}`, { method: "DELETE" });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/own account/i);
    const row = await client.user.findUnique({ where: { id: adminId } });
    expect(row!.active).toBe(true);
    expect(row!.deletedAt).toBeNull();
  });

  it("the last active administrator cannot be deleted", async () => {
    // admin is the only active admin after deactivating second-admin.
    const off = await app.request(`/api/users/${secondAdminId}`, {
      method: "PATCH",
      headers: { ...adminToken(), "Content-Type": "application/json" },
      body: JSON.stringify({ active: false }),
    });
    expect(off.status).toBe(200);

    const res = await app.request(`/api/users/${adminId}`, {
      method: "DELETE",
      headers: adminToken(),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(
      /last active administrator/i,
    );
    const row = await client.user.findUnique({ where: { id: adminId } });
    expect(row!.active).toBe(true);
    expect(row!.deletedAt).toBeNull();

    const on = await app.request(`/api/users/${secondAdminId}`, {
      method: "PATCH",
      headers: { ...adminToken(), "Content-Type": "application/json" },
      body: JSON.stringify({ active: true }),
    });
    expect(on.status).toBe(200);
  });
});

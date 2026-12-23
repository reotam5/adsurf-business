import { captureAccountTimezone } from "./node-billing/plan-value.js";
import { jwt } from "better-auth/plugins"; // MCP: signing keys + /jwks
import { mcp } from "@better-auth/mcp"; // MCP
import { cimd } from "@better-auth/cimd"; // MCP
import { fetchClientMetadataResource as nodeFetchClientMetadataResource } from "@better-auth/cimd/node"; // MCP: DNS-pinned SSRF-safe metadata transport (production)
import { selectMetadataTransport } from "./mcp-clone-cimd-transport.js"; // MCP: clone-only seam; identity when the clone gate is off
import * as oauthSchema from "./db/oauth-plugin-schema.js"; // MCP
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { emailOTP } from "better-auth/plugins";
import { db } from "./db/index.js";
import * as schema from "./db/schema.js";
import { Resend } from "resend";
import { checkStudioSignup } from "./studio-signup.js";
import { devAuthHosts, isDevelopment } from "./auth-dev-origin.js";

const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;

const trustedOrigins = [
  process.env.PUBLIC_URL,
  ...(process.env.STUDIO_AUTH_TRUSTED_ORIGINS ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean),
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:5174",
  "http://127.0.0.1:5174",
].filter(Boolean) as string[];

const webURL = process.env.PUBLIC_URL; // MCP: web app origin; OAuth page redirects (loginPage/consentPage) must be absolute on the web origin

const authBaseURL =
  process.env.NODE_ENV === "development"
    ? (process.env.API_URL ?? `http://localhost:${process.env.API_PORT ?? 3100}`)
    : process.env.API_URL;

// Development serves two browser origins (http://localhost:5173 and the tailnet
// preview), so the base URL follows the request Host header, limited to the known
// dev hosts: the OAuth state cookie and redirect_uri then stay on the origin the
// browser used. Unknown hosts fall back to API_URL, and every non-development
// build keeps the single static API_URL. See auth-dev-origin.ts.
const authBaseURLConfig = isDevelopment()
  ? { allowedHosts: devAuthHosts(), fallback: authBaseURL, protocol: "auto" as const }
  : authBaseURL;

export const auth = betterAuth({
  appName: "AdSurf",
  baseURL: authBaseURLConfig,
  secret: process.env.BETTER_AUTH_SECRET,
  trustedOrigins,
  disabledPaths: ["/token"], // MCP: OAuth provider mode hardening (TOP-LEVEL betterAuth option, not a jwt option)
  database: drizzleAdapter(db, {
    provider: "pg",
    schema: {
      ...schema,
      ...oauthSchema,
      user: schema.users,
      session: schema.sessions,
      account: schema.accounts,
      verification: schema.verifications,
    },
  }),
  databaseHooks: {
    user: {
      create: {
        before: async (user, context) => {
          await checkStudioSignup(user, context?.headers ?? context?.request?.headers);
        },
        after: async (user, context) => {
          const zone = (context?.headers ?? context?.request?.headers)?.get("x-adsurf-signup-timezone");
          if (zone) await captureAccountTimezone(user.id, zone);
        },
      },
    },
  },
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: true,
    autoSignIn: false,
    sendResetPassword: async ({ user, url }) => {
      if (!resend || !process.env.EMAIL_FROM) throw new Error("パスワード再設定メールの設定がありません");
      const { error } = await resend.emails.send({
        from: process.env.EMAIL_FROM,
        to: user.email,
        subject: "AdSurf パスワードの再設定",
        html: `<div style="font-family:sans-serif;line-height:1.8"><h2>パスワードを再設定</h2><p>以下のリンクからパスワードを再設定してください。</p><p><a href="${url}">パスワードを再設定する</a></p><p>心当たりがない場合、このメールは破棄してください。</p></div>`,
        text: `以下のリンクからパスワードを再設定してください。\n${url}\n\n心当たりがない場合、このメールは破棄してください。`,
      });
      if (error) throw new Error(error.message);
    },
  },
  emailVerification: {
    sendOnSignUp: true,
    sendOnSignIn: true,
    autoSignInAfterVerification: true,
  },
  plugins: [
    emailOTP({
      overrideDefaultEmailVerification: true,
      otpLength: 6,
      expiresIn: 300,
      async sendVerificationOTP({ email, otp, type }, context) {
        if (!resend || !process.env.EMAIL_FROM) throw new Error("認証メールの設定がありません");
        const language = context?.request?.headers.get("accept-language") ?? context?.headers?.get("accept-language");
        const english = language?.split(/[,;-]/, 1)[0].trim().toLowerCase() === "en";
        const isVerification = type === "email-verification";
        const codeLabel = english ? "Verification code" : "認証コード";
        const subject = isVerification
          ? english
            ? "AdSurf email verification code"
            : "AdSurf メール認証コード"
          : `AdSurf ${codeLabel}`;
        const heading = isVerification ? (english ? "Verify your email address" : "メールアドレスの確認") : subject;
        const instruction = isVerification
          ? english
            ? "Enter this verification code to finish creating your account."
            : "アカウント作成を続けるには、次の認証コードを入力してください。"
          : english
            ? "Enter the verification code below."
            : "次の認証コードを入力してください。";
        const note = english
          ? "This code expires in 5 minutes. If you didn’t request it, you can ignore this email."
          : "このコードは5分間有効です。心当たりがない場合は、このメールを破棄してください。";
        const html = `<div lang="${english ? "en" : "ja"}" style="font-family:Arial,sans-serif;line-height:1.8;color:#292724;max-width:520px;margin:0 auto"><h2>${heading}</h2><p>${instruction}</p><p style="font-size:32px;font-weight:700;letter-spacing:8px;padding:16px 20px;background:#f8f5f1;border-radius:8px;text-align:center">${otp}</p><p>${note}</p></div>`;
        const text = `${heading}\n\n${instruction}\n\n${codeLabel}: ${otp}\n\n${note}`;
        const { error } = await resend.emails.send({ from: process.env.EMAIL_FROM, to: email, subject, html, text });
        if (error) throw new Error(error.message);
      },
    }),
    // MCP block: mcp() IS the OAuth provider - do NOT also register oauthProvider().
    jwt({ disableSettingJwtHeader: true }), // MCP: OAuth provider mode hardening
    mcp({
      loginPage: `${webURL}/login`,
      consentPage: `${webURL}/oauth/consent`,
      resource: `${authBaseURL}/mcp`, // MUST equal mcpResource in the server wiring (node-studio-app.ts)
      scopes: ["openid", "profile", "email", "offline_access"],
    }),
    cimd({
      fetchClientMetadataResource: selectMetadataTransport(process.env, nodeFetchClientMetadataResource),
      metadataProfile: "mcp-2026-07-28",
    }),
  ],
  socialProviders:
    process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
      ? {
          google: { clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET },
        }
      : {},
});

import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { db } from "./db/index.js";
import * as schema from "./db/schema.js";
import { Resend } from "resend";

const resend=process.env.RESEND_API_KEY?new Resend(process.env.RESEND_API_KEY):null;

const trustedOrigins = [process.env.PUBLIC_URL, "http://localhost:5173", "http://127.0.0.1:5173"].filter(Boolean) as string[];
export const auth = betterAuth({
  appName: "AdSurf",
  baseURL: process.env.API_URL,
  secret: process.env.BETTER_AUTH_SECRET,
  trustedOrigins,
  database: drizzleAdapter(db, { provider: "pg", schema: { ...schema, user: schema.users, session: schema.sessions, account: schema.accounts, verification: schema.verifications } }),
  emailAndPassword: { enabled: true, requireEmailVerification: false, sendResetPassword: async({user,url})=>{if(!resend||!process.env.EMAIL_FROM)throw new Error("パスワード再設定メールの設定がありません");await resend.emails.send({from:process.env.EMAIL_FROM,to:user.email,subject:"AdSurf パスワードの再設定",html:`<div style="font-family:sans-serif;line-height:1.8"><h2>パスワードを再設定</h2><p>以下のリンクからパスワードを再設定してください。</p><p><a href="${url}">パスワードを再設定する</a></p><p>心当たりがない場合、このメールは破棄してください。</p></div>`});} },
  socialProviders: process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET ? {
    google: { clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET },
  } : {},
});

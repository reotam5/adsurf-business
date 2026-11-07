import i18n from "i18next";
import { initReactI18next } from "react-i18next";

export type Lang = "ja" | "en";
export function storedLang(): Lang {
  try { return localStorage.getItem("adsurf-lang") === "en" ? "en" : "ja"; } catch { return "ja"; }
}

const resources = {
  ja: { translation: {
    auth: {
      crumb: "ACCOUNT / アカウント",
      tagLogin: "LOGIN / ログイン", tagSignup: "SIGN UP / 新規登録", tagVerify: "VERIFY / メール確認",
      titleLogin: "おかえりなさい。", titleSignup: "はじめよう。",
      leadLogin: "ログインして、つづきから。", leadSignup: "無料でアカウントを作成して、最初のワークフローを動かそう。",
      stepBuild: "造る", stepBuildD: "ノードをつないで作品を造る",
      stepShare: "共有する", stepShareD: "造り方を世界中に教える",
      stepEarn: "受け取る", stepEarnD: "共有した作品から報酬を受け取る",
      strip: "想像力が、作品になる。",
      headLogin: "ログイン", headSignup: "無料登録",
      tabLogin: "ログイン", tabSignup: "新規登録", tablist: "ログインまたは新規登録",
      googleLogin: "Googleでログイン", googleSignup: "Googleで登録",
      orEmail: "OR / メールで",
      labelName: "NAME / 名前", labelEmail: "EMAIL / メールアドレス", labelPassword: "PASSWORD / パスワード", labelCode: "CODE / 確認コード",
      phName: "名前", phPassword: "8文字以上", phCode: "確認コード",
      submitLogin: "ログイン", submitSignup: "登録して始める", sending: "送信中…",
      signupNote: "登録にはメールアドレスの確認が必要です。",
      verifyHead: "メールアドレスの確認",
      verifyLead: "{{email}} に確認コードを送信しました。メールに記載されたコードを入力してください。",
      verifySubmit: "確認して始める", verifying: "確認中…",
      resend: "コードを再送信", back: "戻る", backHome: "トップに戻る",
      brandTop: "AdSurf トップへ", footerLabel: "フッター",
      errSignup: "登録できませんでした。メールアドレスを確認してください。",
      errCred: "メールアドレスまたはパスワードが違います。",
      errNet: "通信に失敗しました。時間をおいて試してください。", errNetShort: "通信に失敗しました。",
      errNoOtp: "確認コード機能を利用できません。", errCode: "コードが正しくありません。",
      errResend: "再送信できませんでした。時間をおいて試してください。", errGoogle: "Googleログインに失敗しました。",
    },
  } },
  en: { translation: {
    auth: {
      crumb: "ACCOUNT",
      tagLogin: "LOGIN", tagSignup: "SIGN UP", tagVerify: "VERIFY",
      titleLogin: "Welcome back.", titleSignup: "Let's begin.",
      leadLogin: "Log in and pick up where you left off.", leadSignup: "Create a free account and run your first workflow.",
      stepBuild: "Build", stepBuildD: "Connect nodes to create.",
      stepShare: "Share", stepShareD: "Show the world how you made it.",
      stepEarn: "Earn", stepEarnD: "Get paid for what you share.",
      strip: "Imagination, made real.",
      headLogin: "Log in", headSignup: "Sign up",
      tabLogin: "Log in", tabSignup: "Sign up", tablist: "Log in or sign up",
      googleLogin: "Log in with Google", googleSignup: "Sign up with Google",
      orEmail: "OR / EMAIL",
      labelName: "NAME", labelEmail: "EMAIL", labelPassword: "PASSWORD", labelCode: "CODE",
      phName: "Name", phPassword: "8+ characters", phCode: "Verification code",
      submitLogin: "Log in", submitSignup: "Create account", sending: "Sending…",
      signupNote: "Email verification is required.",
      verifyHead: "Verify your email",
      verifyLead: "We sent a verification code to {{email}}. Enter the code from the email.",
      verifySubmit: "Verify and start", verifying: "Verifying…",
      resend: "Resend code", back: "Back", backHome: "Back to home",
      brandTop: "AdSurf home", footerLabel: "Footer",
      errSignup: "Could not sign you up. Check the email address.",
      errCred: "Incorrect email or password.",
      errNet: "Network error. Try again later.", errNetShort: "Network error.",
      errNoOtp: "Verification codes are unavailable.", errCode: "Incorrect code.",
      errResend: "Could not resend. Try again later.", errGoogle: "Google sign-in failed.",
    },
  } },
};

i18n.use(initReactI18next).init({
  resources,
  lng: storedLang(),
  fallbackLng: "ja",
  interpolation: { escapeValue: false },
});

function applyLangMeta(l: string) {
  const lang: Lang = l === "en" ? "en" : "ja";
  try { localStorage.setItem("adsurf-lang", lang); } catch { /* noop */ }
  document.documentElement.lang = lang;
}
i18n.on("languageChanged", applyLangMeta);
applyLangMeta(i18n.language);

export default i18n;

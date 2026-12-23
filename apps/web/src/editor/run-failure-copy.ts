import i18n from "../i18n";

// Provider-declared timeout failures: the server tags the stored error with a
// stable code prefix (apps/api/src/node-studio/execution.ts failureMessage),
// and the banner shows localized copy instead of raw provider English. Rows
// stored before the prefix existed are recognized by the old JA message shape
// with an embedded English timeout detail. All other failures render the
// server message unchanged. Message-only: no billing or status change.
export const PROVIDER_TIMEOUT_ERROR_CODE = "provider_timeout";

const PROVIDER_TIMEOUT_COPY_JA =
  "プロバイダの生成がタイムアウトしました。料金は発生せず、クレジットは返却されました。時間をおいて再生成してください。";

const LEGACY_FAILURE_PREFIX_JA = "生成に失敗しました。クレジットは請求されません。";

export function isProviderTimeoutError(error: string): boolean {
  if (error.startsWith(PROVIDER_TIMEOUT_ERROR_CODE + ":")) return true;
  return error.startsWith(LEGACY_FAILURE_PREFIX_JA) && /\btimeout\b|\btimed out\b/i.test(error);
}

export function runFailureCopy(error: string): string {
  return isProviderTimeoutError(error) ? i18n.t(PROVIDER_TIMEOUT_COPY_JA) : error;
}

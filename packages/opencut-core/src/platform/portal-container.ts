export function vedPortalContainer(): HTMLElement | undefined {
  return typeof document === "undefined"
    ? undefined
    : (document.querySelector<HTMLElement>(".ved-editor-veil") ?? undefined);
}

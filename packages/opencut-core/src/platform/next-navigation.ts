// Seam: replaces next/navigation in the OpenCut fork.
// The fork only uses useRouter().push for in-app navigation
// (components/providers/editor-provider.tsx). AdSurf routes with
// @tanstack/react-router; this adapter keeps the fork file unchanged and
// lets the host inject its navigate function once at mount.
// Host wiring (HIS integration): call bindVedNavigation with the navigate
// function from the editor route's useNavigate().

type Navigate = (to: string) => void;

let hostNavigate: Navigate | null = null;

export function bindVedNavigation(navigate: Navigate): void {
  hostNavigate = navigate;
}

export function useRouter(): { push: (href: string) => void; replace: (href: string) => void; back: () => void } {
  return {
    push: (href: string) => {
      if (hostNavigate) hostNavigate(href);
      else window.location.assign(href);
    },
    replace: (href: string) => {
      if (hostNavigate) hostNavigate(href);
      else window.location.replace(href);
    },
    back: () => window.history.back(),
  };
}

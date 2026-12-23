import type { ButtonHTMLAttributes } from "react";
export function CompactSelectionButton({
  selected,
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { selected: boolean }) {
  return (
    <button
      type="button"
      {...props}
      aria-pressed={selected}
      className={`btn btn-sm compact-selection-button ${selected ? "btn-primary" : ""} ${className}`}
    />
  );
}

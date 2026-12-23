import { useId, useLayoutEffect, useRef, type ChangeEvent } from "react";
import "./capability-text-field.css";

type Props = {
  label: string;
  path: string;
  value: unknown;
  disabled?: boolean;
  required?: boolean;
  multiline?: boolean;
  nested?: boolean;
  type?: "text" | "url";
  onChange: (value: string) => void;
};

/** One presentation for scalar text, including nested advanced fields. */
export function CapabilityTextField({
  label,
  path,
  value,
  disabled,
  required,
  multiline,
  nested,
  type = "text",
  onChange,
}: Props) {
  const id = useId();
  const textarea = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const element = textarea.current;
    if (!element) return;
    const resize = () => {
      element.style.height = "0";
      element.style.height = Math.min(82, Math.max(26, element.scrollHeight)) + "px";
    };
    resize();
    let width = element.clientWidth;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth !== width) {
        width = element.clientWidth;
        resize();
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [value, multiline]);
  const input = {
    id,
    value: typeof value === "string" ? value : "",
    disabled,
    placeholder: type === "url" ? "https://" : undefined,
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(event.target.value),
  };
  return (
    <div className={`cfg-text-field${nested ? " is-nested" : ""}`} data-capability-path={path}>
      <label htmlFor={id} title={label}>
        {label}
        {required ? " *" : ""}
      </label>
      {multiline ? <textarea {...input} ref={textarea} rows={1} /> : <input {...input} type={type} />}
    </div>
  );
}

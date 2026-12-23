import { Children, isValidElement, useEffect, useState, useRef, type ReactNode, type CSSProperties } from "react";
import { MenuVeil } from "./menu-veil";
import { useTranslation } from "react-i18next";
import * as Select from "@radix-ui/react-select";
import { Check, ChevronDown, ChevronRight } from "lucide-react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
export function OptionMenu({
  value,
  onChange,
  children,
  title,
  fieldLabel,
  className = "",
  style,
  disabled,
  hideFieldLabel = false,
  selectedLabel,
  triggerLabel,
  menuNote,
  touchOpenOnRelease = false,
  stableWidth = false,
}: {
  value: string;
  onChange: (e: { target: { value: string } }) => void;
  children: ReactNode;
  title?: string;
  fieldLabel?: ReactNode;
  className?: string;
  style?: CSSProperties;
  disabled?: boolean;
  hideFieldLabel?: boolean;
  selectedLabel?: ReactNode;
  triggerLabel?: ReactNode;
  menuNote?: ReactNode;
  touchOpenOnRelease?: boolean;
  stableWidth?: boolean;
}) {
  const { t } = useTranslation();
  const options = Children.toArray(children)
    .filter(isValidElement)
    .map(
      (e) =>
        e.props as { value: string | number; children: ReactNode; disabled?: boolean; "data-sizing-exclude"?: boolean },
    );
  const selected = options.find((o) => String(o.value) === value);
  // Shared menu veil (FOC2): Radix Select.Portal is asChild and slots onto its single
  // child, so the veil CANNOT live inside the Portal. Track open state and portal the
  // veil separately; Radix keeps full keyboard/dismissal semantics on the menu itself.
  const [open, setOpen] = useState(false);
  // Opt-in for gesture-heavy viewers: browsers may omit the compatibility click
  // after a drag. A short same-pointer release opens without relying on that click.
  // Existing menus retain their normal Radix behavior.
  const touchStart = useRef<{ id: number; x: number; y: number; wasOpen: boolean } | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const suppressTouchClickUntil = useRef(0);
  // A Select is modal: while open the veil receives taps over its trigger.
  // Handle that same-trigger touch before dismissal can close then reopen it.
  useEffect(() => {
    if (!touchOpenOnRelease || !open) return;
    const onDown = (e: PointerEvent) => {
      if (e.pointerType !== "touch" || disabled) return;
      if (e.target instanceof Element && e.target.closest(".option-menu")) return;
      const r = triggerRef.current?.getBoundingClientRect();
      if (!r || e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return;
      suppressTouchClickUntil.current = Date.now() + 800;
      touchStart.current = null;
      e.preventDefault();
      e.stopImmediatePropagation();
      setOpen(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [touchOpenOnRelease, open, disabled]);
  return (
    <>
      {open && <MenuVeil anchor={triggerRef} lightOnly={!!menuNote} />}
      <Select.Root
        open={open}
        onOpenChange={setOpen}
        value={value === "" ? "__empty__" : value}
        onValueChange={(v) => onChange({ target: { value: v === "__empty__" ? "" : v } })}
        disabled={disabled}
      >
        <Select.Trigger
          ref={triggerRef}
          onClick={(e) => {
            if (touchOpenOnRelease && Date.now() < suppressTouchClickUntil.current) {
              e.preventDefault();
              e.stopPropagation();
            }
          }}
          onPointerDown={(e) => {
            if (touchOpenOnRelease && e.pointerType === "touch")
              touchStart.current = { id: e.pointerId, x: e.clientX, y: e.clientY, wasOpen: open };
          }}
          onPointerCancel={() => {
            touchStart.current = null;
          }}
          onPointerUp={(e) => {
            const start = touchStart.current;
            touchStart.current = null;
            if (
              touchOpenOnRelease &&
              !disabled &&
              start?.id === e.pointerId &&
              Math.hypot(e.clientX - start.x, e.clientY - start.y) <= 8
            ) {
              suppressTouchClickUntil.current = Date.now() + 800;
              setOpen(!start.wasOpen);
            }
          }}
          className={`option-trigger nodrag ${fieldLabel != null ? "has-field-label " : ""}${className}`}
          aria-label={title ?? t("選択")}
          title={title}
          style={style}
        >
          <Select.Value>
            {title && !hideFieldLabel && (fieldLabel != null || title !== t("モデル")) && (
              <small className="option-field-label">{fieldLabel ?? title} </small>
            )}
            {stableWidth ? (
              <span style={{ display: "inline-grid", verticalAlign: "middle", maxWidth: 96, minWidth: 0 }}>
                <span
                  title={
                    typeof (selected?.children ?? selectedLabel) === "string"
                      ? String(selected?.children ?? selectedLabel)
                      : undefined
                  }
                  style={{
                    gridArea: "1/1",
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    width: 0,
                    minWidth: "100%",
                    maxWidth: 96,
                  }}
                >
                  {selected?.children ?? selectedLabel ?? t("選択してください")}
                </span>
                {options
                  .filter((o) => !o["data-sizing-exclude"])
                  .map((o) => (
                    <span
                      key={String(o.value)}
                      aria-hidden="true"
                      style={{ gridArea: "1/1", visibility: "hidden", whiteSpace: "nowrap", pointerEvents: "none" }}
                    >
                      {o.children}
                    </span>
                  ))}
              </span>
            ) : (
              (triggerLabel ?? selected?.children ?? selectedLabel ?? t("選択してください"))
            )}
          </Select.Value>
          <Select.Icon>
            <ChevronDown size={12} />
          </Select.Icon>
        </Select.Trigger>
        <Select.Portal>
          <Select.Content
            className="option-menu nodrag nopan nowheel"
            style={{
              minWidth: menuNote ? "min(180px, calc(100vw - 24px))" : "max(180px, var(--radix-select-trigger-width))",
              width: menuNote ? "min(340px, calc(100vw - 24px))" : undefined,
              maxWidth: menuNote ? "calc(100vw - 24px)" : undefined,
              maxHeight: "min(340px, var(--radix-select-content-available-height))",
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
            }}
            position="popper"
            sideOffset={5}
            collisionPadding={12}
          >
            <Select.Viewport
              className="option-scroll-viewport"
              style={{
                maxHeight: "min(320px, calc(var(--radix-select-content-available-height) - 12px))",
                overflowY: "auto",
                overscrollBehavior: "contain",
                touchAction: "pan-y",
                WebkitOverflowScrolling: "touch",
              }}
            >
              {menuNote && (
                <div
                  className="option-note"
                  style={{
                    padding: "10px 12px",
                    fontSize: 13,
                    lineHeight: 1.45,
                    whiteSpace: "normal",
                    overflowWrap: "anywhere",
                  }}
                >
                  {menuNote}
                </div>
              )}
              {options.map((o) => (
                <Select.Item
                  style={
                    menuNote
                      ? { whiteSpace: "normal", overflowWrap: "anywhere", paddingRight: 32, minHeight: 44 }
                      : undefined
                  }
                  className="option-item"
                  value={String(o.value) === "" ? "__empty__" : String(o.value)}
                  key={String(o.value)}
                  disabled={o.disabled}
                >
                  <Select.ItemText>{o.children}</Select.ItemText>
                  <Select.ItemIndicator>
                    <Check size={12} />
                  </Select.ItemIndicator>
                </Select.Item>
              ))}
            </Select.Viewport>
          </Select.Content>
        </Select.Portal>
      </Select.Root>
    </>
  );
}

export function GroupedOptionMenu({
  value,
  onChange,
  groups,
  title,
  className = "",
  disabled,
  selectedLabel,
}: {
  value: string;
  onChange: (e: { target: { value: string } }) => void;
  groups: {
    label: string;
    items: { value: string; label: ReactNode; disabled?: boolean; note?: string; locked?: boolean }[];
  }[];
  title?: string;
  className?: string;
  disabled?: boolean;
  selectedLabel?: ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [compact, setCompact] = useState(() => window.innerWidth <= 600);
  const [activeGroup, setActiveGroup] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 600px)");
    const update = () => setCompact(mq.matches);
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) setActiveGroup(null);
  };
  groups = groups
    .map((g) => ({ ...g, items: g.items.filter((i) => !i.disabled || i.locked) }))
    .filter((g) => g.items.length > 0);
  const selected = groups.flatMap((g) => g.items).find((i) => i.value === value);
  return (
    <>
      {open && <MenuVeil anchor={triggerRef} />}
      <DropdownMenu.Root open={open} onOpenChange={changeOpen}>
        <DropdownMenu.Trigger
          ref={triggerRef}
          className={`option-trigger nodrag ${className}`}
          aria-label={title ?? t("\u9078\u629e")}
          title={title}
          disabled={disabled}
        >
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {selected?.label ?? selectedLabel ?? t("\u9078\u629e\u3057\u3066\u304f\u3060\u3055\u3044")}
          </span>
          <ChevronDown size={12} />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            className="option-menu nodrag nopan nowheel"
            side="bottom"
            align="start"
            sideOffset={5}
            collisionPadding={
              compact ? 12 : { left: 12, right: Math.max(12, window.innerWidth / 2 + 4), top: 12, bottom: 12 }
            }
            style={{
              width: compact ? "min(280px, calc(100vw - 24px))" : "min(220px, calc(50vw - 20px))",
              maxHeight: "min(480px, var(--radix-dropdown-menu-content-available-height, calc(100dvh - 24px)))",
              overflowY: "auto",
              overscrollBehavior: "contain",
              touchAction: "pan-y",
              fontSize: 12,
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
            }}
          >
            {compact ? (
              activeGroup ? (
                <>
                  <DropdownMenu.Item
                    className="option-item"
                    onSelect={(e) => {
                      e.preventDefault();
                      setActiveGroup(null);
                    }}
                  >
                    ← {t("モデル")}
                  </DropdownMenu.Item>
                  <DropdownMenu.Label className="option-item" style={{ fontWeight: 700 }}>
                    {activeGroup}
                  </DropdownMenu.Label>
                  {groups
                    .find((g) => g.label === activeGroup)
                    ?.items.map((i) => (
                      <DropdownMenu.Item
                        className="option-item"
                        key={i.value}
                        disabled={i.disabled}
                        onSelect={() => onChange({ target: { value: i.value } })}
                        style={{ display: "flex", alignItems: "center", gap: 8 }}
                      >
                        <span
                          style={{
                            flex: "1 1 auto",
                            minWidth: 0,
                            whiteSpace: "normal",
                            overflowWrap: "anywhere",
                            lineHeight: 1.3,
                          }}
                        >
                          {i.label}
                          {i.locked && <small style={{ display: "block", fontSize: 10, marginTop: 2 }}>{i.note}</small>}
                        </span>
                        {i.value === value && <Check size={12} />}
                      </DropdownMenu.Item>
                    ))}
                </>
              ) : (
                groups.map((g) => (
                  <DropdownMenu.Item
                    className="option-item"
                    key={g.label}
                    onSelect={(e) => {
                      e.preventDefault();
                      setActiveGroup(g.label);
                    }}
                    style={{ display: "flex", alignItems: "center", gap: 8 }}
                  >
                    {g.label}
                    <ChevronRight size={12} style={{ marginLeft: "auto" }} />
                  </DropdownMenu.Item>
                ))
              )
            ) : (
              groups.map((g) => (
                <DropdownMenu.Sub key={g.label}>
                  <DropdownMenu.SubTrigger
                    className="option-item"
                    style={{ display: "flex", alignItems: "center", gap: 8 }}
                  >
                    {g.label}
                    <ChevronRight size={12} style={{ marginLeft: "auto" }} />
                  </DropdownMenu.SubTrigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.SubContent
                      className="option-menu nodrag nopan nowheel"
                      sideOffset={4}
                      collisionPadding={12}
                      style={{
                        width: "min(200px, calc(50vw - 20px))",
                        maxHeight:
                          "min(480px, var(--radix-dropdown-menu-content-available-height, calc(100dvh - 24px)))",
                        overflowY: "auto",
                        overscrollBehavior: "contain",
                        touchAction: "pan-y",
                        fontSize: 12,
                      }}
                    >
                      {g.items.map((i) => (
                        <DropdownMenu.Item
                          className="option-item"
                          key={i.value}
                          disabled={i.disabled}
                          onSelect={() => onChange({ target: { value: i.value } })}
                          style={{ display: "flex", alignItems: "center", gap: 8 }}
                        >
                          <span
                            style={{
                              flex: "1 1 auto",
                              minWidth: 0,
                              whiteSpace: "normal",
                              overflowWrap: "anywhere",
                              lineHeight: 1.3,
                            }}
                          >
                            {i.label}
                            {i.locked && (
                              <small style={{ display: "block", fontSize: 10, marginTop: 2 }}>{i.note}</small>
                            )}
                          </span>
                          {i.value === value && <Check size={12} style={{ marginLeft: "auto" }} />}
                        </DropdownMenu.Item>
                      ))}
                    </DropdownMenu.SubContent>
                  </DropdownMenu.Portal>
                </DropdownMenu.Sub>
              ))
            )}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </>
  );
}

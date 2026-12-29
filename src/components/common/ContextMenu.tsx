import type { ReactNode } from "react";
import * as RadixContextMenu from "@radix-ui/react-context-menu";
import styles from "./ContextMenu.module.css";

export interface ContextMenuItem {
  label: string;
  onSelect: () => void;
}

/** A choice of one: opens to the side, with a check at the current one. */
export interface ContextMenuChoice {
  label: string;
  /** Undefined while it isn't known. */
  value: string | undefined;
  options: { value: string; label: string }[];
  onChoose: (value: string) => void;
}

export type ContextMenuEntry = ContextMenuItem | ContextMenuChoice | "separator";

interface ContextMenuProps {
  items: ContextMenuEntry[];
  onOpen?: () => void;
  children: ReactNode;
}

export function ContextMenu({ items, onOpen, children }: ContextMenuProps) {
  return (
    <RadixContextMenu.Root onOpenChange={(open) => open && onOpen?.()}>
      <RadixContextMenu.Trigger asChild>{children}</RadixContextMenu.Trigger>
      <RadixContextMenu.Portal>
        <RadixContextMenu.Content
          className={styles.content}
          onCloseAutoFocus={(e) => {
            // Prevent Radix from returning focus to the trigger row on close,
            // which would steal focus away from an inline-rename input an
            // onSelect handler (e.g. "Rename") just opened and focused.
            e.preventDefault();
          }}
        >
          {items.map((item, i) => {
            if (item === "separator") return <RadixContextMenu.Separator key={`sep-${i}`} className={styles.separator} />;
            if ("options" in item) return <Choice key={item.label} {...item} />;
            return (
              <RadixContextMenu.Item key={item.label} className={styles.item} onSelect={item.onSelect}>
                {item.label}
              </RadixContextMenu.Item>
            );
          })}
        </RadixContextMenu.Content>
      </RadixContextMenu.Portal>
    </RadixContextMenu.Root>
  );
}

function Choice({ label, value, options, onChoose }: ContextMenuChoice) {
  return (
    <RadixContextMenu.Sub>
      <RadixContextMenu.SubTrigger className={`${styles.item} ${styles.subTrigger}`}>
        {label}
        <span aria-hidden="true">›</span>
      </RadixContextMenu.SubTrigger>
      <RadixContextMenu.Portal>
        <RadixContextMenu.SubContent className={styles.content}>
          <RadixContextMenu.RadioGroup value={value ?? "?"} onValueChange={onChoose}>
            {options.map((option) => (
              <RadixContextMenu.RadioItem
                key={option.value}
                value={option.value}
                className={`${styles.item} ${styles.choice}`}
              >
                <RadixContextMenu.ItemIndicator className={styles.check}>✓</RadixContextMenu.ItemIndicator>
                {option.label}
              </RadixContextMenu.RadioItem>
            ))}
          </RadixContextMenu.RadioGroup>
        </RadixContextMenu.SubContent>
      </RadixContextMenu.Portal>
    </RadixContextMenu.Sub>
  );
}

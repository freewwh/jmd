import { Moon, Sun } from "@phosphor-icons/react";
import type { ReactNode } from "react";

import type { EngineStatus } from "../lib/types";
import { EnginePill, IconButton } from "./ui";

export function PageHeader({
  title,
  description,
  engine,
  resolvedTheme,
  onToggleTheme,
  actions,
  showThemeToggle = true,
}: {
  title: string;
  description: string;
  engine: EngineStatus;
  resolvedTheme: "light" | "dark";
  onToggleTheme: () => void;
  actions?: ReactNode;
  showThemeToggle?: boolean;
}) {
  return (
    <header className="page-header">
      <div className="page-header-copy">
        <h1 className="page-title">{title}</h1>
        <p className="page-desc">{description}</p>
      </div>
      <div className="page-header-actions">
        {actions}
        <EnginePill engine={engine} />
        {showThemeToggle ? (
          <IconButton
            label={resolvedTheme === "light" ? "切换到深色模式" : "切换到浅色模式"}
            variant="secondary"
            onClick={onToggleTheme}
          >
            {resolvedTheme === "light" ? <Moon size={18} /> : <Sun size={18} />}
          </IconButton>
        ) : null}
      </div>
    </header>
  );
}

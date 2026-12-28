// src/components/PanelHeader.tsx
import type { ReactNode } from "react";

interface PanelHeaderProps {
  icon: ReactNode;
  title: string;
  subtitle: string;
  action?: ReactNode;
  // #197: when present, the whole title/subtitle block is clickable and runs
  // this (the Co-Writer header opens and focuses the chat).
  onTitleClick?: () => void;
  titleButtonLabel?: string;
}

export function PanelHeader({ icon, title, subtitle, action, onTitleClick, titleButtonLabel }: PanelHeaderProps) {
  const headingBody = (
    <>
      <div className="panel-icon">{icon}</div>
      <div>
        <h3>{title}</h3>
        <p>{subtitle}</p>
      </div>
    </>
  );

  return (
    <div className="panel-header">
      {onTitleClick ? (
        // Stretched-button pattern: a valid <button> hit area overlays the
        // heading, so the title/subtitle block is clickable without nesting
        // a heading inside a button.
        <div className="panel-heading panel-heading-clickable">
          <button
            className="panel-heading-hit-area"
            type="button"
            onClick={onTitleClick}
            aria-label={titleButtonLabel ?? title}
            title={titleButtonLabel ?? title}
          />
          {headingBody}
        </div>
      ) : (
        <div className="panel-heading">{headingBody}</div>
      )}
      {action}
    </div>
  );
}

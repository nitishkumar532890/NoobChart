import * as React from 'react';
import { createPortal } from 'react-dom';
import {
  CircleHelp,
  Cloud,
  House,
  LogIn,
  LogOut,
  Moon,
  PencilRuler,
  SlidersHorizontal,
  Sun,
  Upload,
  User,
} from 'lucide-react';

interface IconTarget {
  el: HTMLElement;
  kind: string;
}

const ICONS: Record<string, React.ComponentType<{ className?: string; strokeWidth?: number }>> = {
  user: User,
  login: LogIn,
  logout: LogOut,
  home: House,
  help: CircleHelp,
  cloud: Cloud,
  settings: SlidersHorizontal,
  upload: Upload,
  pencil: PencilRuler,
  moon: Moon,
  sun: Sun,
};

/**
 * Replaces the hardcoded inline SVG icons inside `#workspace-menu` with uniform Lucide/shadcn icons.
 */
export function MenuLucideIcons() {
  const [targets, setTargets] = React.useState<IconTarget[]>([]);
  const [isDark, setIsDark] = React.useState(
    () => typeof document !== 'undefined' && document.documentElement.dataset.theme !== 'light',
  );

  React.useEffect(() => {
    const found: IconTarget[] = [];
    for (const el of document.querySelectorAll<HTMLElement>('[data-nc-menu-icon]')) {
      const kind = el.dataset.ncMenuIcon || '';
      if (ICONS[kind]) {
        el.innerHTML = '';
        found.push({ el, kind });
      }
    }
    setTargets(found);

    const obs = new MutationObserver(() => {
      setIsDark(document.documentElement.dataset.theme !== 'light');
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);

  return (
    <>
      {targets.map((t, idx) => {
        const effectiveKind = t.kind === 'moon' && !isDark ? 'sun' : t.kind;
        const Icon = ICONS[effectiveKind] || ICONS.moon;
        return createPortal(<Icon className="size-4 shrink-0" strokeWidth={1.9} />, t.el, `${t.kind}-${idx}`);
      })}
    </>
  );
}

const host = document.querySelector('.vela-host');
const menu = document.querySelector('[data-chart-menu]');
const importDialog = document.querySelector('.csv-modal-backdrop');
const menuButtonSelector = '[data-action-id="chart.menu"]';
let desktopTrigger;
let mobileTrigger;

function decorateTrigger(trigger) {
  if (!trigger || trigger.querySelector('.nc-tv-avatar-btn')) return;
  const badge = document.createElement('span');
  badge.className = 'nc-tv-avatar-btn';
  badge.setAttribute('data-nav-avatar', '');
  badge.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>`;
  trigger.replaceChildren(badge);
  trigger.setAttribute('aria-label', 'Account and workspace menu');
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-controls', menu.id);
  trigger.setAttribute('aria-expanded', String(!menu.hidden));
  window.dispatchEvent(new CustomEvent('noobchart:nav-avatar-mounted'));
}

function prepareToolbars() {
  if (desktopTrigger?.isConnected && mobileTrigger?.isConnected) return;
  if (!desktopTrigger?.isConnected) {
    const toolbar = host.querySelector('.vela-widget-topbar');
    desktopTrigger = toolbar?.querySelector(menuButtonSelector);
    if (desktopTrigger) {
      decorateTrigger(desktopTrigger);
      toolbar.querySelector('[data-action-id="indicators"]')?.setAttribute('aria-label', 'Indicators');
      toolbar.querySelector('[data-action-id="chart.replay"]')?.setAttribute('aria-label', 'Bar Replay');
    }
  }
  if (!mobileTrigger?.isConnected) {
    const toolbar = host.querySelector('.vela-mobilebar');
    mobileTrigger = toolbar?.querySelector(menuButtonSelector);
    if (mobileTrigger) {
      decorateTrigger(mobileTrigger);
      toolbar.querySelector('[data-action-id="chart.replay"]')?.setAttribute('aria-label', 'Bar Replay');
    }
  }
}

function activeTrigger() {
  return mobileTrigger?.getClientRects().length ? mobileTrigger : desktopTrigger;
}

prepareToolbars();
let toolbarRaf = 0;
new MutationObserver(() => {
  if (desktopTrigger?.isConnected && mobileTrigger?.isConnected) return;
  if (!toolbarRaf) {
    toolbarRaf = requestAnimationFrame(() => {
      toolbarRaf = 0;
      prepareToolbars();
    });
  }
}).observe(host, { childList: true, subtree: true });

const menuItems = [...menu.querySelectorAll('[role^="menuitem"]')];
for (const item of menuItems) item.tabIndex = -1;
new MutationObserver(() => {
  const expanded = String(!menu.hidden);
  desktopTrigger?.setAttribute('aria-expanded', expanded);
  mobileTrigger?.setAttribute('aria-expanded', expanded);
  if (!menu.hidden) {
    menuItems.find((item) => !item.hidden)?.focus();
  }
}).observe(menu, { attributeFilter: ['hidden'] });

menu.addEventListener('keydown', (event) => {
  const visibleItems = menuItems.filter((item) => !item.hidden);
  const index = visibleItems.indexOf(document.activeElement);
  const { key } = event;
  if (key === 'Escape' || key === 'Tab') {
    if (key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
    }
    menu.hidden = true;
    activeTrigger()?.focus();
    return;
  }

  let next;
  if (key === 'ArrowDown') next = (index + 1) % visibleItems.length;
  else if (key === 'ArrowUp') next = (index - 1 + visibleItems.length) % visibleItems.length;
  else if (key === 'Home') next = 0;
  else if (key === 'End') next = visibleItems.length - 1;
  if (next === undefined) return;
  event.preventDefault();
  event.stopPropagation();
  visibleItems[next]?.focus();
});

menu.addEventListener('click', (event) => {
  if (!event.target.closest('[data-preset]')) return;
  activeTrigger()?.focus();
});

menu.querySelector('[data-menu-csv]')?.addEventListener('click', () => {
  menu.hidden = true;
  host.querySelector('[data-action-id="chart.csv"]')?.click();
});

new MutationObserver(() => {
  if (!importDialog.hidden) importDialog.querySelector('[data-csv-input]')?.focus();
  else if (document.activeElement === document.body || importDialog.contains(document.activeElement)) {
    activeTrigger()?.focus();
  }
}).observe(importDialog, { attributeFilter: ['hidden'] });

importDialog.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    importDialog.querySelector('[data-csv-close]')?.click();
    return;
  }
  if (event.key !== 'Tab') return;
  const controls = [...importDialog.querySelectorAll('button, input')];
  const first = controls[0];
  const last = controls.at(-1);
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
});

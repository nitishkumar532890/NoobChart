import * as React from 'react';
import {
  Bell,
  ChevronDown,
  ChevronRight,
  HelpCircle,
  LayoutGrid,
  Pause,
  Pencil,
  Play,
  Plus,
  Trash2,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { SymbolLogoBadge, cleanBaseTicker } from '@/lib/symbol-icons';
import { openUnifiedSymbolSearch } from '@/components/SymbolSearchModal';
import {
  ALERT_CONDITIONS,
  TRIGGER_MODES,
  conditionLabel,
  drawingTypeDisplayName,
  formatAlertPrice,
  formatAlertPriceDisplay,
} from '../../chart/alerts-manager.js';

interface DrawingAlertMeta {
  id: string;
  type: 'trendline' | 'hray' | 'hline';
  label: string;
  price: number;
  anchors: Array<{ time: number; price: number }>;
  extendLeft?: boolean;
  extendRight?: boolean;
}

interface AlertItem {
  id: string;
  symbol: string;
  condition: string;
  price: number;
  frequency: string;
  expiresAt?: number | null;
  note?: string;
  drawingId?: string | null;
  drawingType?: 'trendline' | 'hray' | 'hline' | null;
  drawingLabel?: string | null;
  drawingSnapshot?: {
    type: 'trendline' | 'hray' | 'hline';
    anchors: Array<{ time: number; price: number }>;
    extendLeft?: boolean;
    extendRight?: boolean;
  } | null;
  active: boolean;
  triggerCount?: number;
  notifications?: {
    app?: boolean;
    toast?: boolean;
    sound?: boolean;
    telegram?: boolean;
  };
}

function defaultExpirationValue(): string {
  const dt = new Date(Date.now() + 30 * 86_400_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

function formatExpirationPretty(value: string, openEnded: boolean): string {
  if (openEnded || !value) return 'Open-ended';
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return 'In 30 days';
  return dt.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) +
    ' at ' +
    dt.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
}

declare global {
  interface Window {
    __ncAlertsBridge?: {
      getAlerts: () => AlertItem[];
      open: (opts?: { symbol?: string; price?: number; alertId?: string; tab?: string; drawing?: DrawingAlertMeta | null }) => void;
      createAlert: (payload: {
        symbol: string;
        condition: string;
        price: number;
        frequency: string;
        expiresAt: number | null;
        note: string;
        drawing?: DrawingAlertMeta | null;
        notifications: { app: boolean; toast: boolean; sound: boolean; telegram: boolean };
      }) => AlertItem | null;
      updateAlert: (id: string, patch: Partial<AlertItem>) => AlertItem | null;
      toggleAlert: (id: string) => void;
      deleteAlert: (id: string) => void;
      clearInactive: () => void;
    };
  }
}

export function AlertDialog() {
  const [open, setOpen] = React.useState(false);
  const [tab, setTab] = React.useState<'create' | 'list'>('create');
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [symbol, setSymbol] = React.useState('PEPPERSTONE:XAUUSD');
  const [condition, setCondition] = React.useState('crossing');
  const [priceStr, setPriceStr] = React.useState('');
  const [frequency, setFrequency] = React.useState('once');
  const [expiresInput, setExpiresInput] = React.useState(defaultExpirationValue);
  const [openEnded, setOpenEnded] = React.useState(false);
  const [showExpPicker, setShowExpPicker] = React.useState(false);
  const [note, setNote] = React.useState('');
  const [showMessageEditor, setShowMessageEditor] = React.useState(false);
  const [showNotifPanel, setShowNotifPanel] = React.useState(false);
  const [notifToast, setNotifToast] = React.useState(true);
  const [notifSound, setNotifSound] = React.useState(true);
  const [drawingMeta, setDrawingMeta] = React.useState<DrawingAlertMeta | null>(null);
  const [alerts, setAlerts] = React.useState<AlertItem[]>([]);

  const syncList = React.useCallback(() => {
    setAlerts(window.__ncAlertsBridge?.getAlerts() || []);
  }, []);

  React.useEffect(() => {
    syncList();
    const onChanged = () => syncList();
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<{ symbol?: string; price?: number; alertId?: string; tab?: 'create' | 'list'; drawing?: DrawingAlertMeta | null }>).detail || {};
      const list = window.__ncAlertsBridge?.getAlerts() || [];
      setAlerts(list);
      setShowExpPicker(false);
      setShowMessageEditor(false);
      setShowNotifPanel(false);

      if (detail.alertId) {
        const found = list.find((a) => a.id === detail.alertId);
        if (found) {
          setEditingId(found.id);
          setSymbol(found.symbol);
          setCondition(found.condition || 'crossing');
          setPriceStr(formatAlertPrice(found.price));
          setFrequency(found.frequency || 'once');
          setNote(found.note || '');
          setOpenEnded(!found.expiresAt);
          if (found.expiresAt) {
            const d = new Date(found.expiresAt);
            const pad = (n: number) => String(n).padStart(2, '0');
            setExpiresInput(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`);
          }
          setDrawingMeta(
            found.drawingType && found.drawingSnapshot
              ? {
                  id: found.drawingId || '',
                  type: found.drawingType,
                  label: found.drawingLabel || drawingTypeDisplayName(found.drawingType),
                  price: found.price,
                  anchors: found.drawingSnapshot.anchors || [],
                  extendLeft: found.drawingSnapshot.extendLeft,
                  extendRight: found.drawingSnapshot.extendRight,
                }
              : null
          );
          setNotifToast(found.notifications?.toast !== false);
          setNotifSound(found.notifications?.sound !== false);
          setTab('create');
          setOpen(true);
          return;
        }
      }

      setEditingId(null);
      setSymbol((detail.symbol || 'PEPPERSTONE:XAUUSD').toUpperCase());
      setCondition('crossing');
      setDrawingMeta(detail.drawing || null);
      const initPrice = detail.drawing?.price ?? detail.price;
      setPriceStr(initPrice != null && Number.isFinite(initPrice) ? formatAlertPrice(initPrice) : '');
      setFrequency('once');
      setOpenEnded(false);
      setExpiresInput(defaultExpirationValue());
      setNote('');
      setTab(detail.tab === 'list' ? 'list' : 'create');
      setOpen(true);
    };

    window.addEventListener('noobchart:alerts-changed', onChanged);
    window.addEventListener('noobchart:open-alerts', onOpen);
    return () => {
      window.removeEventListener('noobchart:alerts-changed', onChanged);
      window.removeEventListener('noobchart:open-alerts', onOpen);
    };
  }, [syncList]);

  const ticker = cleanBaseTicker(symbol);
  const activeCount = alerts.filter((a) => a.active).length;
  const parsedPrice = Number(priceStr);
  const drawingFriendlyName = drawingMeta ? drawingTypeDisplayName(drawingMeta.type) : '';
  const autoMsg = drawingMeta
    ? `${ticker} ${conditionLabel(condition)} ${drawingFriendlyName.toLowerCase()}`
    : `${ticker} ${conditionLabel(condition)} ${Number.isFinite(parsedPrice) && priceStr ? formatAlertPriceDisplay(parsedPrice) : '0.00'}`;
  const notifSummary = [
    notifToast ? 'App, Toasts' : 'App',
    notifSound ? 'Sound' : null,
  ].filter(Boolean).join(', ');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const p = Number(priceStr);
    if (!symbol || (!Number.isFinite(p) && !drawingMeta)) return;
    const expMs = openEnded ? null : new Date(expiresInput).getTime();
    const payload = {
      symbol: symbol.toUpperCase(),
      condition,
      price: Number.isFinite(p) ? p : (drawingMeta?.price ?? 0),
      frequency,
      expiresAt: expMs && Number.isFinite(expMs) ? expMs : null,
      note: note.trim(),
      drawing: drawingMeta,
      notifications: {
        app: true,
        toast: notifToast,
        sound: notifSound,
        telegram: false,
      },
    };
    if (editingId) {
      window.__ncAlertsBridge?.updateAlert(editingId, payload);
    } else {
      window.__ncAlertsBridge?.createAlert(payload);
    }
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        data-nc-alert-dialog
        className="nc-ui w-[min(95vw,470px)] sm:max-w-[470px] gap-0 overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--popover)] p-0 text-[var(--popover-foreground)] shadow-2xl z-[2147483260]"
      >
        {/* Header matching TradingView SS 6 */}
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-3.5 pr-12">
          <div className="flex min-w-0 items-center gap-2">
            <DialogTitle className="text-[17px] font-bold tracking-tight text-[var(--foreground)] whitespace-nowrap">
              {tab === 'list' ? `Alerts (${alerts.length})` : editingId ? 'Edit alert on' : 'Create alert on'}
            </DialogTitle>
            {tab === 'create' && (
              <span className="inline-flex items-center gap-1.5 px-1 py-0.5 text-[16px] font-bold text-[var(--foreground)] select-none">
                <SymbolLogoBadge symbol={symbol} size={20} />
                <span>{ticker}</span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {activeCount > 0 && (
              <button
                type="button"
                onClick={() => setTab((t) => (t === 'list' ? 'create' : 'list'))}
                className="inline-flex size-7 items-center justify-center rounded-full bg-amber-500/15 text-amber-500 font-bold text-xs cursor-pointer hover:bg-amber-500/25"
                title={`${activeCount} active alerts`}
              >
                <Bell className="size-3.5 fill-amber-500 text-amber-500" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setTab((t) => (t === 'list' ? 'create' : 'list'))}
              className={`inline-flex size-7 items-center justify-center rounded-md text-[var(--foreground)]/80 hover:bg-[var(--secondary)] cursor-pointer ${
                tab === 'list' ? 'bg-[var(--secondary)] text-[var(--foreground)]' : ''
              }`}
              title={tab === 'list' ? 'Create new alert' : 'Manage saved alerts'}
              aria-label="Toggle alerts list"
            >
              <LayoutGrid className="size-4" />
            </button>
          </div>
        </div>

        {tab === 'list' ? (
          <div className="p-4 space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="text-[var(--muted-foreground)]">{activeCount} active of {alerts.length} alerts</span>
              <div className="flex items-center gap-2">
                <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => window.__ncAlertsBridge?.clearInactive()}>
                  Clear Triggered
                </Button>
                <Button type="button" size="sm" className="h-7 text-xs bg-[#2962ff] text-white hover:bg-[#1e53e5]" onClick={() => { setEditingId(null); setNote(''); setTab('create'); }}>
                  <Plus className="size-3.5 mr-1" /> New Alert
                </Button>
              </div>
            </div>

            <div className="max-h-[340px] overflow-y-auto space-y-2 pr-1">
              {alerts.length === 0 ? (
                <div className="py-10 text-center text-xs text-[var(--muted-foreground)]">
                  No alerts yet. Switch to Create alert or right-click any price level on the chart.
                </div>
              ) : (
                alerts.map((a) => (
                  <div
                    key={a.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--secondary)]/45 px-3 py-2.5"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <SymbolLogoBadge symbol={a.symbol} size={26} />
                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-semibold text-[var(--foreground)]">
                          {cleanBaseTicker(a.symbol)} {conditionLabel(a.condition)} {a.drawingType ? `${drawingTypeDisplayName(a.drawingType)}` : formatAlertPriceDisplay(a.price)}
                        </div>
                        <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                          {a.active ? 'Active' : `Triggered (${a.triggerCount || 0}x)`}
                          {a.drawingType && Number.isFinite(a.price) ? ` @ ${formatAlertPriceDisplay(a.price)}` : ''}
                          {a.note ? ` · ${a.note}` : ''}
                        </div>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => window.__ncAlertsBridge?.toggleAlert(a.id)}
                        className="inline-flex size-7 items-center justify-center rounded-md text-[var(--foreground)]/80 hover:bg-[var(--secondary)] cursor-pointer"
                        title={a.active ? 'Pause' : 'Resume'}
                      >
                        {a.active ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => window.__ncAlertsBridge?.open({ alertId: a.id })}
                        className="inline-flex size-7 items-center justify-center rounded-md text-[var(--foreground)]/80 hover:bg-[var(--secondary)] cursor-pointer"
                        title="Edit"
                      >
                        <Pencil className="size-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => window.__ncAlertsBridge?.deleteAlert(a.id)}
                        className="inline-flex size-7 items-center justify-center rounded-md text-red-400 hover:bg-red-500/15 cursor-pointer"
                        title="Delete"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="px-5 py-4 space-y-4">
            {/* Condition Grid matching SS 6 */}
            <div className="grid grid-cols-[110px_1fr] items-start gap-3">
              <label className="pt-2 text-[13px] font-medium text-[var(--muted-foreground)]">
                Condition
              </label>
              <div className="space-y-2.5">
                <div className="flex h-9 w-full items-center rounded-lg bg-[var(--secondary)] px-3 text-[13.5px] font-medium text-[var(--foreground)]">
                  Price
                </div>

                <div className="relative">
                  <select
                    value={condition}
                    onChange={(e) => setCondition(e.target.value)}
                    aria-label="Alert condition"
                    className="h-9 w-full appearance-none rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 pr-8 text-[13.5px] font-medium text-[var(--foreground)] outline-none focus:border-[#2962ff]"
                  >
                    {ALERT_CONDITIONS.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 size-4 opacity-60" />
                </div>

                {drawingMeta ? (
                  <div className="flex h-10 w-full items-center justify-between gap-2 rounded-lg border-2 border-[#2962ff] bg-[var(--background)] px-3 text-[13.5px] font-semibold text-[var(--foreground)]">
                    <span className="truncate">{drawingFriendlyName}{drawingMeta.label && drawingMeta.label !== drawingFriendlyName ? ` · ${drawingMeta.label}` : ''}</span>
                    <span className="shrink-0 font-mono text-xs text-[var(--muted-foreground)]">
                      {Number.isFinite(parsedPrice) ? formatAlertPriceDisplay(parsedPrice) : ''}
                    </span>
                  </div>
                ) : (
                  <Input
                    type="number"
                    step="any"
                    required
                    autoFocus
                    value={priceStr}
                    onChange={(e) => setPriceStr(e.target.value)}
                    aria-label="Alert target price"
                    className="h-10 rounded-lg border-2 border-[#2962ff] bg-[var(--background)] px-3 text-[14px] font-semibold text-[var(--foreground)] tabular-nums focus-visible:ring-0"
                  />
                )}

                <button
                  type="button"
                  onClick={() => setShowMessageEditor((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#2962ff] hover:text-[#1e53e5] cursor-pointer"
                >
                  <Plus className="size-3.5" />
                  <span>Add condition note</span>
                  <HelpCircle className="size-3.5 opacity-60 text-[var(--muted-foreground)]" />
                </button>
              </div>
            </div>

            <div className="h-px bg-[var(--border)]" />

            {/* Trigger / Expiration / Message / Notifications Rows matching SS 6 */}
            <div className="space-y-3 text-[13px]">
              <div className="grid grid-cols-[110px_1fr] items-center gap-3">
                <span className="font-medium text-[var(--muted-foreground)]">Trigger</span>
                <div className="relative w-fit">
                  <select
                    value={frequency}
                    onChange={(e) => setFrequency(e.target.value)}
                    aria-label="Trigger mode"
                    className="h-7 appearance-none rounded-md bg-transparent pr-5 text-[13.5px] font-medium text-[var(--foreground)] outline-none cursor-pointer"
                  >
                    {TRIGGER_MODES.map((m) => (
                      <option key={m.id} value={m.id} className="bg-[var(--popover)] text-[var(--popover-foreground)]">
                        {m.label}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-0 top-1/2 -translate-y-1/2 size-3.5 opacity-70" />
                </div>
              </div>

              <div className="grid grid-cols-[110px_1fr] items-start gap-3">
                <span className="pt-0.5 font-medium text-[var(--muted-foreground)]">Expiration</span>
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => setShowExpPicker((v) => !v)}
                    className="inline-flex items-center gap-1.5 text-[13.5px] font-medium text-[var(--foreground)] hover:opacity-80 cursor-pointer text-left"
                  >
                    <span>{formatExpirationPretty(expiresInput, openEnded)}</span>
                    <ChevronDown className="size-3.5 opacity-70" />
                  </button>
                  {showExpPicker && (
                    <div className="rounded-lg border border-[var(--border)] bg-[var(--secondary)]/55 p-2.5 space-y-2">
                      <label className="flex items-center justify-between text-xs">
                        <span>Open-ended (no expiry)</span>
                        <Switch checked={openEnded} onCheckedChange={setOpenEnded} />
                      </label>
                      {!openEnded && (
                        <Input
                          type="datetime-local"
                          value={expiresInput}
                          onChange={(e) => setExpiresInput(e.target.value)}
                          className="h-8 text-xs"
                        />
                      )}
                    </div>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-[110px_1fr] items-start gap-3">
                <span className="pt-0.5 font-medium text-[var(--muted-foreground)]">Message</span>
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => setShowMessageEditor((v) => !v)}
                    className="inline-flex items-center gap-1.5 text-[13.5px] font-medium text-[var(--foreground)] hover:opacity-80 cursor-pointer text-left"
                  >
                    <span className="truncate max-w-[270px]">{note.trim() || autoMsg}</span>
                    <ChevronRight className={`size-3.5 opacity-70 transition-transform ${showMessageEditor ? 'rotate-90' : ''}`} />
                  </button>
                  {showMessageEditor && (
                    <Input
                      type="text"
                      maxLength={120}
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder={autoMsg}
                      className="h-8 text-xs"
                    />
                  )}
                </div>
              </div>

              <div className="grid grid-cols-[110px_1fr] items-start gap-3">
                <span className="pt-0.5 font-medium text-[var(--muted-foreground)]">Notifications</span>
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => setShowNotifPanel((v) => !v)}
                    className="inline-flex items-center gap-1.5 text-[13.5px] font-medium text-[var(--foreground)] hover:opacity-80 cursor-pointer text-left"
                  >
                    <span>{notifSummary}</span>
                    <ChevronRight className={`size-3.5 opacity-70 transition-transform ${showNotifPanel ? 'rotate-90' : ''}`} />
                  </button>
                  {showNotifPanel && (
                    <div className="rounded-lg border border-[var(--border)] bg-[var(--secondary)]/55 p-2.5 space-y-2 text-xs">
                      <label className="flex items-center justify-between">
                        <span>Show toast popup</span>
                        <Switch checked={notifToast} onCheckedChange={setNotifToast} />
                      </label>
                      <label className="flex items-center justify-between">
                        <span>Play sound chime</span>
                        <Switch checked={notifSound} onCheckedChange={setNotifSound} />
                      </label>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 border-t border-[var(--border)] pt-3.5">
              <Button type="button" variant="outline" onClick={() => setOpen(false)} className="h-9 px-4 rounded-lg">
                Cancel
              </Button>
              <Button
                type="submit"
                className="h-9 px-5 rounded-lg bg-[var(--foreground)] text-[var(--background)] font-semibold hover:opacity-90"
              >
                {editingId ? 'Save' : 'Create'}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

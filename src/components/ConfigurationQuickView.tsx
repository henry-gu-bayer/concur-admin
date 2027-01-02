import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Button } from './ui/Button';
import { ArrowSquareOutIcon, CaretLeftIcon, CaretRightIcon, XIcon } from './ui/icons';
import { ResizableDetailLayout } from './ui/Resizable';

interface QuickViewProps {
  list: ReactNode;
  detail: ReactNode;
  label: string;
  index: number;
  count: number;
  onMove: (index: number) => void;
  onClose: () => void;
  resizeLabel: string;
  title?: ReactNode;
}

export function QuickViewCard({ title, children }: { title: string; children: ReactNode }) {
  return <details open className="group rounded-2xl border bg-card shadow-sm">
    <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm font-semibold group-open:border-b focus-visible:outline-primary [&::-webkit-details-marker]:hidden">
      <CaretRightIcon size={16} aria-hidden="true" className="text-action group-open:rotate-90"/>
      {title}
    </summary>
    {children}
  </details>;
}

/** Keep the active row visible under the sticky heading as a pane changes size. */
export function useQuickViewRow(container: RefObject<HTMLDivElement>, selected: string, selector: string) {
  useEffect(() => {
    const box = container.current;
    if (!box || !selected) return;
    const reveal = () => {
      const row = box.querySelector<HTMLElement>(selector);
      if (!row || !box.clientHeight) return;
      const bounds = box.getBoundingClientRect();
      const rect = row.getBoundingClientRect();
      const heading = box.querySelector('thead')?.getBoundingClientRect().height ?? 0;
      if (rect.top < bounds.top + heading || rect.bottom > bounds.bottom) {
        box.scrollTop += rect.top - bounds.top - heading;
      }
    };
    reveal();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(reveal);
    observer.observe(box);
    return () => observer.disconnect();
  }, [container, selected, selector]);
}

/** Keep the list mounted so closing or expanding a detail preserves the scroll position. */
export function ConfigurationQuickView({ list, detail, label, index, count, onMove, onClose, resizeLabel, title }: QuickViewProps) {
  const [expanded, setExpanded] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const open = index >= 0;
  useEffect(() => {
    if (!open) setExpanded(false);
    if (body.current) body.current.scrollTop = 0;
  }, [index, open]);

  return <ResizableDetailLayout
    label={resizeLabel}
    detailOnly={open && expanded}
    initialListPercent={61}
    minListPercent={42}
    maxListPercent={76}
    minListWidth={420}
    minDetailWidth={300}
    list={<div className={open && expanded ? 'hidden' : 'flex min-h-0 min-w-0 flex-col ' + (open && title ? 'max-xl:hidden' : '')}>{list}</div>}
    detail={open && <aside aria-label={label + ' quick view'}
      className={`flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border bg-card ${expanded ? 'row-span-full xl:col-span-full' : title ? 'max-xl:row-span-full' : ''}`}
      onKeyDown={event => { if (event.key === 'Escape') onClose(); }}>
      <div className={title ? "flex shrink-0 items-center justify-between gap-1 border-b px-4 py-3" : "flex shrink-0 items-center justify-between gap-1 border-b px-3 py-2"}>
        <span className={title ? "font-semibold" : "text-xs font-semibold text-muted-foreground"}>{title ? "Quick View" : label}</span>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon" aria-label={'Previous ' + label.toLowerCase()} disabled={index === 0} onClick={() => onMove(index - 1)}><CaretLeftIcon size={17}/></Button>
          <span aria-live="polite" className="whitespace-nowrap text-xs tabular-nums">{index + 1} / {count}</span>
          <Button variant="ghost" size="icon" aria-label={'Next ' + label.toLowerCase()} disabled={index + 1 >= count} onClick={() => onMove(index + 1)}><CaretRightIcon size={17}/></Button>
          <Button variant="ghost" size="icon" className={title ? 'max-xl:hidden' : ''} aria-label={expanded ? 'Restore split view' : 'Expand quick view'} aria-pressed={expanded} onClick={() => setExpanded(value => !value)}><ArrowSquareOutIcon size={17}/></Button>
          <Button variant="ghost" size="icon" aria-label="Close quick view" onClick={onClose}><XIcon size={17}/></Button>
        </div>
      </div>
      <div ref={body} className={'min-h-0 flex-1 overflow-auto ' + (title ? 'bg-muted/45' : '')} tabIndex={0}>
        {title && <div className="border-b bg-card px-5 py-4">{title}</div>}
        {detail}
      </div>
    </aside>}
  />;
}

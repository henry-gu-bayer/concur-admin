import {
  CSSProperties,
  KeyboardEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
  useCallback,
  useRef,
  useState,
} from 'react';

const COLUMN_STEP = 16;

export function useColumnWidths<const T extends readonly number[]>(defaults: T) {
  const [widths, setWidthsState] = useState<number[]>([...defaults]);
  const totalWidth = widths.reduce((sum, width) => sum + width, 0);
  const setWidth = useCallback((index: number, width: number) => {
    setWidthsState((current) => current.map((value, columnIndex) => (columnIndex === index ? width : value)));
  }, []);
  const setWidths = useCallback((nextWidths: readonly number[]) => {
    setWidthsState((current) => (
      current.length === nextWidths.length && current.every((width, index) => width === nextWidths[index])
        ? current
        : [...nextWidths]
    ));
  }, []);
  const resetWidth = useCallback((index: number) => setWidth(index, defaults[index]), [defaults, setWidth]);

  return { widths, totalWidth, setWidth, setWidths, resetWidth };
}

export function useKeyedColumnWidths(initialWidths: Record<string, number> = {}) {
  const [widths, setWidths] = useState<Record<string, number>>(initialWidths);
  const setWidth = useCallback((key: string, width: number) => {
    setWidths((current) => ({ ...current, [key]: width }));
  }, []);
  const resetWidth = useCallback((key: string) => {
    setWidths((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
  }, []);

  return { widths, setWidth, resetWidth };
}

export function ColumnResizeHandle({
  label,
  width,
  minWidth = 72,
  maxWidth = 640,
  onChange,
  onReset,
}: {
  label: string;
  width: number;
  minWidth?: number;
  maxWidth?: number;
  onChange: (width: number) => void;
  onReset: () => void;
}) {
  const drag = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);

  const clamp = (value: number) => Math.min(maxWidth, Math.max(minWidth, value));
  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    drag.current = null;
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    let nextWidth: number | null = null;
    if (event.key === 'ArrowLeft') nextWidth = width - COLUMN_STEP;
    if (event.key === 'ArrowRight') nextWidth = width + COLUMN_STEP;
    if (event.key === 'Home') nextWidth = minWidth;
    if (event.key === 'End') nextWidth = maxWidth;
    if (nextWidth === null) return;
    event.preventDefault();
    onChange(clamp(nextWidth));
  };

  return (
    <div
      role="separator"
      aria-label={`Resize ${label} column`}
      aria-orientation="vertical"
      aria-valuemin={minWidth}
      aria-valuemax={maxWidth}
      aria-valuenow={Math.round(width)}
      tabIndex={0}
      title={`Drag to resize ${label}. Double-click to reset.`}
      onDoubleClick={onReset}
      onKeyDown={handleKeyDown}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: width };
      }}
      onPointerMove={(event) => {
        if (drag.current?.pointerId !== event.pointerId) return;
        onChange(clamp(drag.current.startWidth + event.clientX - drag.current.startX));
      }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={() => { drag.current = null; }}
      className="group absolute inset-y-0 right-0 z-20 w-3 translate-x-1/2 cursor-col-resize touch-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
    >
      <span className="absolute inset-y-1 left-1/2 w-px -translate-x-1/2 bg-border transition-colors group-hover:w-0.5 group-hover:bg-primary group-focus-visible:w-0.5 group-focus-visible:bg-primary" />
    </div>
  );
}

export function ResizableDetailLayout({
  list,
  detail,
  label,
  initialListPercent = 58,
  minListPercent = 38,
  maxListPercent = 72,
  minListWidth = 420,
  minDetailWidth = 320,
  resizeTitle = 'Drag to resize the result list and detail panes. Double-click to reset.',
}: {
  list: ReactNode;
  detail: ReactNode;
  label: string;
  initialListPercent?: number;
  minListPercent?: number;
  maxListPercent?: number;
  minListWidth?: number;
  minDetailWidth?: number;
  resizeTitle?: string;
}) {
  const [listPercent, setListPercent] = useState(initialListPercent);
  const containerRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointerId: number; startX: number; startPercent: number; width: number } | null>(null);
  const clamp = (value: number) => Math.min(maxListPercent, Math.max(minListPercent, value));
  const layout = `minmax(${minListWidth}px, ${listPercent}fr) 10px minmax(${minDetailWidth}px, ${100 - listPercent}fr)`;
  const style = { '--pane-layout': layout } as CSSProperties;

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    drag.current = null;
  };
  const updateFromKeyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!containerRef.current) return;
    const stepPercent = (24 / containerRef.current.clientWidth) * 100;
    let next: number | null = null;
    if (event.key === 'ArrowLeft') next = listPercent - stepPercent;
    if (event.key === 'ArrowRight') next = listPercent + stepPercent;
    if (event.key === 'Home') next = minListPercent;
    if (event.key === 'End') next = maxListPercent;
    if (next === null) return;
    event.preventDefault();
    setListPercent(clamp(next));
  };

  return (
    <div
      ref={containerRef}
      style={style}
      // The panes only split side by side from `xl`; below that they stack, and
      // the stacked rows are weighted so the list keeps most of the height and
      // the detail gets a readable share rather than an even split.
      // The container has to own the height in both cases, otherwise a pane's
      // `overflow-auto` never activates and the whole page scrolls instead of
      // the pane — which is what a long relationship list did.
      className="grid min-h-0 flex-1 grid-rows-[minmax(0,3fr)_minmax(0,2fr)] gap-y-4 overflow-hidden xl:grid-cols-[var(--pane-layout)] xl:grid-rows-1 xl:gap-y-0"
    >
      {list}
      <div
        role="separator"
        aria-label={label}
        aria-orientation="vertical"
        aria-valuemin={minListPercent}
        aria-valuemax={maxListPercent}
        aria-valuenow={Math.round(listPercent)}
        tabIndex={0}
        title={resizeTitle}
        onDoubleClick={() => setListPercent(initialListPercent)}
        onKeyDown={updateFromKeyboard}
        onPointerDown={(event) => {
          if (event.button !== 0 || !containerRef.current) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startPercent: listPercent,
            width: containerRef.current.clientWidth,
          };
        }}
        onPointerMove={(event) => {
          if (drag.current?.pointerId !== event.pointerId) return;
          setListPercent(clamp(drag.current.startPercent + ((event.clientX - drag.current.startX) / drag.current.width) * 100));
        }}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={() => { drag.current = null; }}
        className="group relative hidden cursor-col-resize touch-none rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary xl:block"
      >
        <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border transition-colors group-hover:w-1 group-hover:rounded-full group-hover:bg-primary/70 group-focus-visible:w-1 group-focus-visible:rounded-full group-focus-visible:bg-primary" />
      </div>
      {detail}
    </div>
  );
}

import { clampColumnWidth, keyboardColumnWidth } from '../src/shared/columnWidth';

const min = 72;

export interface ColumnWidths {
  initial: number[];
  changes: Map<number, number>;
}

/** Keep the browser's automatic layout until the first resize. A fixed table
 * then lets the last column grow and keeps neighboring widths independent. */
export function resizeColumns(table: HTMLTableElement, labels: string[], widths: ColumnWidths) {
  const headers = Array.from(table.tHead!.rows[0].cells);
  const group = document.createElement('colgroup');
  const columns = headers.map(() => group.appendChild(document.createElement('col')));
  table.prepend(group);

  function applyWidths() {
    const fixed = widths.changes.size > 0;
    let total = 0;
    columns.forEach((column, index) => {
      const width = widths.changes.get(index) ?? widths.initial[index];
      column.style.width = fixed ? width + 'px' : '';
      total += width;
    });
    table.classList.toggle('resized', fixed);
    table.style.width = fixed ? total + 'px' : '';
  }

  function change(index: number, width: number, max: number) {
    if (!widths.changes.size) {
      widths.initial = headers.map(header => Math.max(min, header.offsetWidth));
    }
    widths.changes.set(index, clampColumnWidth(width, min, max));
    applyWidths();
  }

  headers.forEach((header, index) => {
    const max = Math.max(640, table.parentElement!.clientWidth, widths.initial[index] ?? 0);
    const handle = document.createElement('div');
    handle.className = 'column-resize';
    handle.tabIndex = 0;
    handle.title = 'Drag to resize. Double-click to reset.';
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-label', 'Resize ' + labels[index] + ' column');
    handle.setAttribute('aria-orientation', 'vertical');
    handle.setAttribute('aria-valuemin', String(min));
    handle.setAttribute('aria-valuemax', String(max));
    const currentWidth = () => widths.changes.get(index) ?? Math.max(min, header.offsetWidth);
    const announce = () => handle.setAttribute('aria-valuenow', String(currentWidth()));
    header.append(handle);
    announce();

    let drag: { id: number; x: number; width: number } | undefined;
    handle.onpointerdown = event => {
      if (event.button !== 0) return;
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      drag = { id: event.pointerId, x: event.clientX, width: currentWidth() };
    };
    handle.onpointermove = event => {
      if (drag?.id !== event.pointerId) return;
      change(index, drag.width + event.clientX - drag.x, max);
      announce();
    };
    const endDrag = () => { drag = undefined; };
    handle.onpointerup = endDrag;
    handle.onpointercancel = endDrag;
    handle.onlostpointercapture = endDrag;
    handle.ondblclick = () => {
      widths.changes.delete(index);
      applyWidths();
      announce();
    };
    handle.onkeydown = event => {
      const next = keyboardColumnWidth(event.key, currentWidth(), min, max);
      if (next === null) return;
      event.preventDefault();
      change(index, next, max);
      announce();
    };
    handle.onfocus = announce;
  });
  if (widths.changes.size) applyWidths();
}

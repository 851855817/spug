import React, {useEffect, useRef, useState} from 'react';
import styles from './GroupListSplit.module.less';

const GUTTER = 12;
const MIN_SIDEBAR = 230;
const MAX_SIDEBAR = 620;
const MIN_TABLE = 540;
const MIN_SPLIT = MIN_SIDEBAR + GUTTER + MIN_TABLE;

function readWidth(key) {
  try {
    const width = Number(window.localStorage.getItem(key));
    return width >= MIN_SIDEBAR && width <= MAX_SIDEBAR ? width : null;
  } catch (_) {
    return null;
  }
}

export default function GroupListSplit({preference, sidebar, children, className, defaultWidth}) {
  const storageKey = 'spug:group-list-width:v1:' + preference;
  const container = useRef(null);
  const cancelDrag = useRef(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [savedWidth, setSavedWidth] = useState(() => readWidth(storageKey));
  const [dragWidth, setDragWidth] = useState(null);
  const stacked = containerWidth < MIN_SPLIT;
  const limit = Math.min(MAX_SIDEBAR, containerWidth - MIN_TABLE - GUTTER);
  const clamp = width => Math.max(MIN_SIDEBAR, Math.min(limit, Math.round(width)));
  const width = clamp(dragWidth ?? savedWidth ?? defaultWidth ?? containerWidth / 4);

  useEffect(() => {
    const element = container.current;
    function measure() {setContainerWidth(Math.floor(element.getBoundingClientRect().width));}
    measure();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    if (observer) observer.observe(element);
    else window.addEventListener('resize', measure);
    return () => {
      if (observer) observer.disconnect();
      window.removeEventListener('resize', measure);
      if (cancelDrag.current) cancelDrag.current();
    };
  }, []);

  function save(value) {
    setSavedWidth(value);
    try {
      if (value === null) window.localStorage.removeItem(storageKey);
      else window.localStorage.setItem(storageKey, String(value));
    } catch (_) {
      // Width remains adjustable when browser storage is unavailable.
    }
  }

  function start(event) {
    if (event.button !== 0 || cancelDrag.current) return;
    event.preventDefault();
    event.currentTarget.focus();
    const {clientX, pointerId} = event;
    const body = document.body;
    const {cursor, userSelect} = body.style;
    body.style.cursor = 'col-resize';
    body.style.userSelect = 'none';
    setDragWidth(width);

    function move(next) {
      if (next.pointerId === pointerId) setDragWidth(clamp(width + next.clientX - clientX));
    }
    function finish(next) {
      if (next.pointerId !== pointerId) return;
      const actualWidth = Math.floor(container.current.getBoundingClientRect().width);
      if (next.clientX !== clientX && actualWidth >= MIN_SPLIT) {
        const updated = Math.max(MIN_SIDEBAR, Math.min(MAX_SIDEBAR, actualWidth - MIN_TABLE - GUTTER,
          Math.round(width + next.clientX - clientX)));
        save(updated);
      }
      cancel();
    }
    function abort(next) {
      if (next.pointerId === pointerId) cancel();
    }
    function cleanup() {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', finish);
      document.removeEventListener('pointercancel', abort);
      window.removeEventListener('blur', cancel);
      body.style.cursor = cursor;
      body.style.userSelect = userSelect;
      cancelDrag.current = null;
    }
    function cancel() {
      cleanup();
      setDragWidth(null);
    }
    cancelDrag.current = cleanup;
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', finish);
    document.addEventListener('pointercancel', abort);
    window.addEventListener('blur', cancel);
  }

  function keyDown(event) {
    if (event.key === 'Home') save(null);
    else if (event.key === 'ArrowLeft') save(clamp(width - 20));
    else if (event.key === 'ArrowRight') save(clamp(width + 20));
    else return;
    event.preventDefault();
  }

  const sidebarId = `group-list-${preference}`;
  return (
    <div ref={container} className={[styles.layout, className].filter(Boolean).join(' ')}
         data-stacked={stacked ? 'true' : undefined}
         style={{'--group-list-width': `${width}px`, '--group-list-gutter': `${GUTTER}px`}}>
      <div id={sidebarId} className={styles.sidebar}>{sidebar}</div>
      <div className={styles.divider} role={stacked ? undefined : 'separator'} aria-hidden={stacked ? true : undefined}
           aria-label="调整分组列表宽度" aria-controls={sidebarId} aria-orientation="vertical"
           aria-valuemin={MIN_SIDEBAR} aria-valuemax={stacked ? MIN_SIDEBAR : limit} aria-valuenow={width}
           tabIndex={stacked ? -1 : 0} title="拖动调整分组列表宽度，双击恢复默认"
           onPointerDown={start} onKeyDown={keyDown} onDoubleClick={() => save(null)}/>
      <div className={styles.main}>{children}</div>
    </div>
  );
}

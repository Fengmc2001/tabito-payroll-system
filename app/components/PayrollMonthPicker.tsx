'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { apiRequest } from '../lib/api-client';
import { currentMonth, defaultPayrollMonth, monthIsValid } from '../lib/payroll';

// Carry an outstanding response from the home page to the salary page. Only
// a picker that is still visible may consume it, even on a slow connection.
const pendingHints = new Map<string, Promise<boolean>>();

function requestHint(key: string, userId: string, month: string) {
  const pending = pendingHints.get(key);
  if (pending) return pending;
  const request = apiRequest<{ show: boolean; month: string }>('/api/users/payroll-month-hint', {
    method: 'POST', body: { userId, month },
  }).then(result => result.show && result.month === month);
  pendingHints.set(key, request);
  return request;
}

export function PayrollMonthPicker({ userId, month, onChange }: {
  userId: string; month: string; onChange: (month: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const tipId = useId();
  const [shownFor, setShownFor] = useState('');
  const period = defaultPayrollMonth();
  const eligible = !!userId && period === currentMonth() && month === period;
  const key = userId + ':' + period;
  const visible = eligible && shownFor === key;

  useEffect(() => {
    const field = input.current;
    if (!eligible || !field) return;
    let disposed = false;
    let started = false;
    let inView = false;
    function tryShow() {
      if (started || disposed || !inView || document.visibilityState !== 'visible') return;
      started = true;
      const request = requestHint(key, userId, period);
      void request.then(show => {
        if (pendingHints.get(key) !== request) return;
        if (show && (disposed || !inView || document.visibilityState !== 'visible')) {
          started = false;
          return;
        }
        pendingHints.delete(key);
        if (show) setShownFor(key);
      }).catch(() => {
        // An optional tip must never block salary entry.
        if (pendingHints.get(key) === request) pendingHints.delete(key);
        started = false;
      });
    }
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      tryShow();
    });
    observer.observe(field);
    document.addEventListener('visibilitychange', tryShow);
    return () => {
      disposed = true;
      observer.disconnect();
      document.removeEventListener('visibilitychange', tryShow);
    };
  }, [eligible, key, period, userId]);

  useEffect(() => {
    if (!visible) return;
    const hide = () => setShownFor('');
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') hide(); };
    const timer = window.setTimeout(hide, 9000);
    // Capture without cancelling, so the first tap still activates its target.
    document.addEventListener('pointerdown', hide, true);
    document.addEventListener('click', hide, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('pointerdown', hide, true);
      document.removeEventListener('click', hide, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [visible]);

  return <div className="payroll-month-field">
    <label className="month-picker"><span>申报月份</span>
      <input ref={input} type="month" value={month} aria-describedby={visible ? tipId : undefined}
        onChange={event => {
          setShownFor('');
          if (monthIsValid(event.target.value)) onChange(event.target.value);
        }} />
    </label>
    {visible && <MonthHint id={tipId} month={period} />}
  </div>;
}

function MonthHint({ id, month }: { id: string; month: string }) {
  const bubble = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const tip = bubble.current;
    const anchor = tip?.parentElement;
    const card = anchor?.closest('.content-card');
    if (!tip || !anchor || !card) return;
    const position = () => {
      const field = anchor.getBoundingClientRect();
      const bounds = card.getBoundingClientRect();
      const middle = field.left + field.width / 2;
      const left = Math.max(bounds.left + 8, Math.min(middle - tip.offsetWidth / 2, bounds.right - tip.offsetWidth - 8));
      const title = card.querySelector('h1')?.getBoundingClientRect();
      const beside = title && field.left - title.right > tip.offsetWidth + 28;
      tip.classList.toggle('is-beside', !!beside);
      tip.style.left = (beside ? -tip.offsetWidth - 12 : left - field.left) + 'px';
      tip.style.setProperty('--tip-arrow', (middle - left) + 'px');
      tip.classList.toggle('is-above', !beside && field.top >= Math.max(0, bounds.top) + tip.offsetHeight + 14);
    };
    position();
    const resize = new ResizeObserver(position);
    resize.observe(card);
    resize.observe(tip);
    window.addEventListener('resize', position);
    return () => { resize.disconnect(); window.removeEventListener('resize', position); };
  }, []);
  return <div className="payroll-month-hint" ref={bubble} role="status" id={id}>
    <strong>申报月份已切换到 {Number(month.slice(5))} 月</strong>
    切换月份，可查看往期已通过的工资。
  </div>;
}

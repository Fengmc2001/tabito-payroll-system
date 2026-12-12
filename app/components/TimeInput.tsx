'use client';

import {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {useModalFocus} from './interaction-guards';

const HOURS = Array.from({length: 24}, (_, hour) => String(hour).padStart(2, '0'));
const MINUTES = Array.from({length: 12}, (_, minute) => String(minute * 5).padStart(2, '0'));

export function TimeInput({value, onChange, label, required = false, allowEndOfDay = false}: {
  value: string; onChange: (value: string) => void; label: string; required?: boolean; allowEndOfDay?: boolean;
}) {
  const [open, setOpen] = useState<'mobile' | 'desktop' | null>(null);
  const [draft, setDraft] = useState('12:00');
  const root = useRef<HTMLDivElement>(null);
  const hour = useRef<HTMLSelectElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open !== 'desktop') return;
    hour.current?.focus();
    const close = (event: PointerEvent) => {if (!root.current?.contains(event.target as Node)) setOpen(null);};
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  const show = () => {
    // Touch browsers don't always focus the tapped button. Restore focus here after dismissal.
    trigger.current?.focus({preventScroll: true});
    const mobile = window.matchMedia('(max-width: 900px), (pointer: coarse)').matches;
    // 24:00 has its own single-tap shortcut. Keep the last regular hour available for edits.
    setDraft(mobile && value === '24:00' ? '23:00' : value || '12:00');
    setOpen(mobile ? 'mobile' : 'desktop');
  };
  const commit = (time: string) => {
    onChange(time);
    setOpen(null);
    if (open === 'desktop') trigger.current?.focus({preventScroll: true});
  };
  const [hours, minutes] = draft.split(':');
  const minuteOptions = hours === '24' ? ['00'] : [...new Set([...MINUTES, minutes])].sort();
  return <div className="time-input" ref={root} data-modal-escape-layer={open === 'desktop' ? 'true' : undefined} onKeyDown={event => {
    if (open === 'desktop' && event.key === 'Escape') {event.preventDefault(); event.stopPropagation(); setOpen(null); trigger.current?.focus();}
  }}>
    <button ref={trigger} type="button" className="time-input__trigger" aria-label={label} aria-expanded={Boolean(open)}
      onClick={() => open ? setOpen(null) : show()}>{value || '选择时间'}</button>
    <input className="time-input__validation" tabIndex={-1} aria-label={`${label}数值`} required={required} value={value} onChange={() => {}}
      onInvalid={event => {
        event.preventDefault();
        // A submit validates both empty time fields. Only the first invalid control may open a picker.
        const field = event.currentTarget;
        if (field.form?.querySelector('input:invalid, select:invalid, textarea:invalid') === field) show();
      }} />
    {open === 'mobile' && createPortal(<MobileTimePicker label={label} value={value} hours={hours} minuteOptions={minuteOptions}
      allowEndOfDay={allowEndOfDay} onHour={item => setDraft(`${item}:${minutes}`)}
      onSelect={commit} onClose={() => setOpen(null)} />, document.body)}
    {open === 'desktop' && <div className="time-input__popover" role="group" aria-label={`${label}选择`}>
      <div className="time-input__parts">
        <select ref={hour} aria-label={`${label}小时`} value={hours} onChange={e => setDraft(`${e.target.value}:${e.target.value === '24' ? '00' : minutes}`)}>{(allowEndOfDay ? [...HOURS, '24'] : HOURS).map(item => <option key={item}>{item}</option>)}</select>
        <span>:</span>
        <select aria-label={`${label}分钟`} value={minutes} onChange={e => setDraft(`${hours}:${e.target.value}`)}>{minuteOptions.map(item => <option key={item}>{item}</option>)}</select>
      </div>
      <button type="button" className="primary-button" onClick={() => commit(draft)}>确定</button>
    </div>}
  </div>;
}

// Outside the wrapping label and scrollable salary form, taps cannot reactivate the trigger.
function MobileTimePicker({label, value, hours, minuteOptions, allowEndOfDay, onHour, onSelect, onClose}: {
  label: string; value: string; hours: string; minuteOptions: string[]; allowEndOfDay: boolean;
  onHour: (hour: string) => void; onSelect: (time: string) => void; onClose: () => void;
}) {
  const ref = useModalFocus(onClose);
  return <div className="time-picker-backdrop" onClick={event => {
    event.stopPropagation();
    if (event.target === event.currentTarget) onClose();
  }}>
    <section ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={`${label}选择`} className="time-picker">
      <header>
        <strong>选择{label}</strong>
        {allowEndOfDay && <button type="button" aria-pressed={value === '24:00'} onClick={() => onSelect('24:00')}>24:00</button>}
        <button type="button" className="time-picker__cancel" onClick={onClose}>取消</button>
      </header>
      <div className="time-picker__columns">
        <div>
          <p>小时</p>
          <div className="time-picker__hours" role="group" aria-label={`${label}小时`}>
            {HOURS.map(item => <button key={item} type="button" aria-pressed={hours === item} onClick={() => onHour(item)}>{item}</button>)}
          </div>
        </div>
        <div>
          <p>点选时刻即完成</p>
          <div className="time-picker__times" role="group" aria-label={`${label}时刻`}>
            {minuteOptions.map(minute => {
              const time = `${hours}:${minute}`;
              return <button key={time} type="button" aria-pressed={value === time} onClick={() => onSelect(time)}>{time}</button>;
            })}
          </div>
        </div>
      </div>
    </section>
  </div>;
}
